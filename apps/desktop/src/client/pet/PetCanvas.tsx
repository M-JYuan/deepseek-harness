/** Cursor capture uses the alpha of the visible tile, including when a frame changes under a stationary mouse. */
import { useEffect, useRef } from 'react'
import { ATLAS_COLS, CELL_H, CELL_W, gazeCell, MIN_ROWS, PetAnimator, type Mood, type Reaction } from '../../pet-engine.ts'
import type { PetCursor, PetRendererState, PetWindowBridge } from '../../pet-ipc.ts'

interface CanvasProps {
  state: PetRendererState
  bridge: PetWindowBridge
  mood: Mood
  reaction: { action: Reaction; at: number } | null
  panel: boolean
  tap(): void
  stroke(): void
}

/**
 * @param props - Current activity, preferences and local gesture callbacks.
 * @returns One transparent, pointer-aware atlas cell, independent of the application renderer.
 */
export function PetCanvas(props: CanvasProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const latest = useRef(props)
  latest.current = props
  const { state, bridge } = props
  const { size } = state.options
  useEffect(() => {
    const node = canvas.current
    const ctx = node?.getContext('2d', { willReadFrequently: true })
    if (!node || !ctx) return
    const animator = new PetAnimator()
    const image = new Image()
    let alive = true
    let loaded = false
    let pixels: Uint8ClampedArray | undefined
    let tile = -1
    let pointerPos = { x: -1, y: -1 }
    let walkState = { motion: 0, vx: 0, vy: 0, speed: 0, dragging: false }
    let movedAt = -Infinity
    let last = -Infinity
    let lastStroke = -Infinity
    let lastHover = -Infinity
    let entered = false
    let captured = false
    let stroked = 0
    let direction = 0
    let turns = 0
    let pointer: { id: number; x: number; y: number; dragging: boolean; motion: number } | undefined
    let reaction: CanvasProps['reaction'] = null
    let click: ReturnType<typeof setTimeout> | undefined
    let frame = 0
    const failed = () => { if (alive) bridge.send({ kind: 'invalidAsset' }) }
    image.onload = () => {
      if (!alive) return
      const rows = image.naturalHeight / CELL_H
      if (image.naturalWidth !== CELL_W * ATLAS_COLS || !Number.isInteger(rows) || rows < MIN_ROWS || rows > 32) { failed(); return }
      loaded = true
    }
    image.onerror = failed
    image.src = state.asset ?? ''

    const hit = (x: number, y: number) => {
      const rect = node.getBoundingClientRect()
      const px = Math.floor((x - rect.left) * CELL_W / rect.width)
      const py = Math.floor((y - rect.top) * CELL_H / rect.height)
      return px >= 0 && px < CELL_W && py >= 0 && py < CELL_H && (pixels?.[(py * CELL_W + px) * 4 + 3] ?? 0) >= 24
    }
    function updateInput(now: number) {
      const next = latest.current
      const { x, y } = pointerPos
      const control = document.elementFromPoint(x, y)?.closest('[data-control]')
      const over = !next.panel && !control && !next.state.options.clickThrough && hit(x, y)
      const shouldCapture = !!pointer || !!control || over
      if (shouldCapture !== captured) {
        bridge.send({ kind: 'input', capture: shouldCapture })
        captured = shouldCapture
      }
      if (over && !entered && !pointer && walkState.speed < 0.08 && now - lastHover > 3200) {
        animator.react('hover', now)
        lastHover = now
      }
      entered = over
      if (!over) { turns = stroked = direction = 0 }
    }
    function handlePointer(x: number, y: number, now: number) {
      const dx = x - pointerPos.x
      const { layout, options } = latest.current.state
      if (dx || y !== pointerPos.y) movedAt = now
      pointerPos = { x, y }
      updateInput(now)
      if (!entered || pointer || walkState.motion || Math.abs(dx) < 2 || y > layout.y || now - lastStroke < 1100) return
      if (direction && direction !== Math.sign(dx)) turns++
      direction = Math.sign(dx)
      stroked += Math.min(20, Math.abs(dx))
      if (turns >= 2 && stroked > options.size * 0.58) {
        turns = stroked = 0
        lastStroke = now
        latest.current.stroke()
      }
    }
    function move(next: PetCursor) {
      walkState = { motion: next.motion, vx: next.vx, vy: next.vy, speed: next.speed, dragging: Boolean(next.dragging) }
      handlePointer(next.x, next.y, performance.now())
    }
    const unsubscribe = bridge.cursor(move)
    const localMove = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && !pointer) handlePointer(event.clientX, event.clientY, performance.now())
      if (!pointer || event.pointerId !== pointer.id || latest.current.state.wayland) return
      const dx = Math.round(event.screenX - pointer.x)
      const dy = Math.round(event.screenY - pointer.y)
      if (!pointer.dragging && Math.hypot(dx, dy) < 5) return
      if (!pointer.dragging) {
        pointer.dragging = true
        bridge.send({ kind: 'dragStart' })
      }
      pointer.x = event.screenX
      pointer.y = event.screenY
      pointer.motion = Math.sign(dx) || pointer.motion || 1
      node.dataset.drag = pointer.motion > 0 ? 'right' : 'left'
    }
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || !hit(event.clientX, event.clientY) || pointer) return
      node.setPointerCapture(event.pointerId)
      pointer = { id: event.pointerId, x: event.screenX, y: event.screenY, dragging: false, motion: 0 }
    }
    const up = (event: PointerEvent) => {
      if (!pointer || pointer.id !== event.pointerId) return
      const { dragging } = pointer
      pointer = undefined
      delete node.dataset.drag
      if (dragging) bridge.send({ kind: 'savePosition' })
      else if (event.type === 'pointerup') {
        if (click) {
          clearTimeout(click)
          click = undefined
          bridge.send({ kind: 'focus' })
        } else click = setTimeout(() => { click = undefined; latest.current.tap() }, 260)
      }
    }
    const context = (event: MouseEvent) => {
      event.preventDefault()
      if (hit(event.clientX, event.clientY)) bridge.send({ kind: 'menu' })
    }
    node.addEventListener('pointerdown', down)
    window.addEventListener('pointermove', localMove)
    node.addEventListener('contextmenu', context)
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) node.addEventListener(name, up)
    const paint = (now: number) => {
      frame = requestAnimationFrame(paint)
      if (!loaded || now - last < 40) return
      last = now
      const { mood, state: current, reaction: effect } = latest.current
      if (reaction?.at !== effect?.at) {
        reaction = effect
        if (effect && now - effect.at < 1000) animator.react(effect.action, now)
      }
      const look = current.options.gaze && image.naturalHeight >= 11 * CELL_H && now - movedAt < 3500
      const gaze = look ? gazeCell(pointerPos.x - current.layout.x, pointerPos.y - current.layout.y) : undefined
      const activeMotion = pointer?.motion || walkState.motion
      node.dataset.running = !pointer?.dragging && walkState.speed > 0.08 ? 'true' : 'false'
      const { row, col } = animator.sample(now, mood, activeMotion, gaze)
      if (tile !== row * ATLAS_COLS + col) {
        tile = row * ATLAS_COLS + col
        node.dataset.pose = `${row}:${col}`
        ctx.clearRect(0, 0, CELL_W, CELL_H)
        ctx.drawImage(image, col * CELL_W, row * CELL_H, CELL_W, CELL_H, 0, 0, CELL_W, CELL_H)
        pixels = ctx.getImageData(0, 0, CELL_W, CELL_H).data
      }
      updateInput(now)
    }
    frame = requestAnimationFrame(paint)
    return () => {
      alive = false
      clearTimeout(click)
      cancelAnimationFrame(frame)
      unsubscribe()
      node.removeEventListener('pointerdown', down)
      window.removeEventListener('pointermove', localMove)
      node.removeEventListener('contextmenu', context)
      for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) node.removeEventListener(name, up)
      if (pointer?.dragging) bridge.send({ kind: 'savePosition' })
      if (captured) bridge.send({ kind: 'input', capture: false })
    }
  }, [bridge, state.asset])
  return <canvas ref={canvas} width={CELL_W} height={CELL_H} className="fox" data-mode="2d" data-mood={props.mood}
    aria-label={state.catalog.find(pet => pet.id === state.options.pet)?.displayName}
    style={{ width: size * CELL_W / CELL_H, height: size }} />
}
