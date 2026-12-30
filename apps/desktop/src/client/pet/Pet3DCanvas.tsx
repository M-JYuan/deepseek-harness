/** Real-time Three.js 3D pet canvas with raycast click-through, 0ms combo clicks, wheel spin/zoom, hug, sleep and GLB support. */
import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { CELL_H, CELL_W, type Mood } from '../../pet-engine.ts'
import type { PetCursor, PetRendererState, PetWindowBridge } from '../../pet-ipc.ts'
import { createFox3DModel, type Fox3DRig, type FoxBodyPart, type FoxGesture } from './Fox3DModel.ts'

interface Canvas3DProps {
  state: PetRendererState
  bridge: PetWindowBridge
  mood: Mood
  sleeping: boolean
  gesture: { kind: FoxGesture; at: number } | null
  panel: boolean
  tap(part: FoxBodyPart): void
  stroke(): void
  play(kind: FoxGesture, silent?: boolean): void
  wake(): void
  onFallback(): void
}

function decodeBase64DataUrl(dataUrl: string): ArrayBuffer {
  const comma = dataUrl.indexOf(',')
  const raw = atob(comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes.buffer
}

function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return
    obj.geometry?.dispose()
    const list = Array.isArray(obj.material) ? obj.material : [obj.material]
    for (const mat of list) {
      if (!mat) continue
      for (const value of Object.values(mat)) {
        if (value instanceof THREE.Texture) value.dispose()
      }
      mat.dispose()
    }
  })
}

/**
 * @param props - Current activity, preferences, gesture state and WebGL fallback handler.
 * @returns Transparent, raycast-aware 3D WebGL viewport for the built-in plush fox or an external GLB model.
 */
export function Pet3DCanvas(props: Canvas3DProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const latest = useRef(props)
  latest.current = props
  const { state, bridge } = props
  const { size } = state.options
  const canvasW = state.wayland ? Math.round(size * CELL_W / CELL_H) : Math.round(size * 1.16)
  const canvasH = state.wayland ? size : Math.round(size * 1.12)

  useEffect(() => {
    const node = canvas.current
    if (!node) return
    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ canvas: node, alpha: true, antialias: true, powerPreference: 'low-power' })
    } catch {
      latest.current.onFallback()
      return
    }
    renderer.setClearColor(0x000000, 0)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.08

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(33, 1, 0.1, 30)
    camera.position.set(0, 0.2, 5.15)
    camera.lookAt(0, 0.08, 0)

    // Soft warm 3-point plush studio lighting + rosy rim highlight for velvety fur depth.
    const hemi = new THREE.HemisphereLight(0xfff9f5, 0xe8d0de, 1.35)
    scene.add(hemi)
    const key = new THREE.DirectionalLight(0xfff8f0, 1.35)
    key.position.set(2.2, 3.4, 4.2)
    scene.add(key)
    const fill = new THREE.DirectionalLight(0xf6e6ff, 0.65)
    fill.position.set(-2.8, 1.6, 2.6)
    scene.add(fill)
    const rim = new THREE.DirectionalLight(0xffdae6, 0.85)
    rim.position.set(-0.6, 2.8, -3.5)
    scene.add(rim)

    const raycaster = new THREE.Raycaster()
    const ndc = new THREE.Vector2()
    let alive = true
    let rig: Fox3DRig | undefined
    let glbRoot: THREE.Group | undefined
    let glbMixer: THREE.AnimationMixer | undefined
    let glbHits: THREE.Object3D[] = []

    const format = latest.current.state.assetFormat
    if (format === 'model-3d' && latest.current.state.asset) {
      const loader = new GLTFLoader()
      try {
        const buffer = decodeBase64DataUrl(latest.current.state.asset)
        loader.parse(buffer, '', (gltf) => {
          if (!alive) { disposeObject3D(gltf.scene); return }
          const wrapper = new THREE.Group()
          const model = gltf.scene
          const box = new THREE.Box3().setFromObject(model)
          const boxSize = new THREE.Vector3()
          const boxCenter = new THREE.Vector3()
          box.getSize(boxSize)
          box.getCenter(boxCenter)
          const maxDim = Math.max(0.001, boxSize.x, boxSize.y, boxSize.z)
          const scale = 1.9 / maxDim
          model.scale.setScalar(scale)
          model.position.set(-boxCenter.x * scale, -boxCenter.y * scale, -boxCenter.z * scale)
          wrapper.add(model)
          scene.add(wrapper)
          glbRoot = wrapper
          glbHits = []
          model.traverse((obj) => {
            if (obj instanceof THREE.Mesh) {
              obj.userData.part = 'head'
              glbHits.push(obj)
            }
          })
          if (gltf.animations.length > 0) {
            glbMixer = new THREE.AnimationMixer(model)
            const clip = gltf.animations[0]
            if (clip) glbMixer.clipAction(clip).play()
          }
        }, () => {
          if (alive) bridge.send({ kind: 'invalidAsset' })
        })
      } catch {
        bridge.send({ kind: 'invalidAsset' })
      }
    } else {
      rig = createFox3DModel()
      scene.add(rig.root)
    }

    // Separate pointer coordinates from Main's smooth walk velocity so DOM pointermove never stalls running!
    let pointerPos = { x: -1, y: -1 }
    let walkState: {
      vx: number
      vy: number
      speed: number
      motion: number
      dragging: boolean
      flinging: boolean
      fetchPhase?: 'toss' | 'chase' | 'catch' | 'return'
      toyX?: number
      toyY?: number
    } = { vx: 0, vy: 0, speed: 0, motion: 0, dragging: false, flinging: false }
    let movedAt = -Infinity
    let lastFrameAt = performance.now()
    let lastStroke = -Infinity
    let lastHover = -Infinity
    let localGesture: { kind: FoxGesture; at: number } | null = null
    let inspectYawTarget = 0
    let inspectYaw = 0
    let lastInspectAt = -Infinity
    let entered = false
    let captured = false
    let stroked = 0
    let direction = 0
    let turns = 0
    let comboCount = 0
    let lastClickAt = -Infinity
    let focusTimer: ReturnType<typeof setTimeout> | undefined
    let holdTimer: ReturnType<typeof setTimeout> | undefined
    let pointer: { id: number; startX: number; startY: number; dragging: boolean; hugged: boolean; part: FoxBodyPart } | undefined
    let raf = 0
    let sizedW = 0
    let sizedH = 0
    let sizedDpr = 0

    const syncViewport = () => {
      const rect = node.getBoundingClientRect()
      const w = Math.max(1, Math.round(rect.width))
      const h = Math.max(1, Math.round(rect.height))
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      if (w === sizedW && h === sizedH && dpr === sizedDpr) return
      sizedW = w
      sizedH = h
      sizedDpr = dpr
      renderer.setPixelRatio(dpr)
      renderer.setSize(w, h, false)
      const aspect = w / h
      camera.aspect = aspect
      camera.position.z = aspect < 1 ? 5.15 / aspect : 5.15
      camera.updateProjectionMatrix()
    }

    const hitTest = (clientX: number, clientY: number, forgiving = false): FoxBodyPart | null => {
      const rect = node.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return null
      if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return null
      const targets = rig ? rig.hitTargets : glbHits
      if (!targets.length) return null
      const probe = (px: number, py: number): FoxBodyPart | null => {
        ndc.set(((px - rect.left) / rect.width) * 2 - 1, -((py - rect.top) / rect.height) * 2 + 1)
        raycaster.setFromCamera(ndc, camera)
        const hits = raycaster.intersectObjects(targets, false)
        return (hits[0]?.object.userData.part as FoxBodyPart | undefined) ?? null
      }
      const exact = probe(clientX, clientY)
      if (exact || !forgiving) return exact
      // Small plush-edge halo so clicks & right-clicks near ears or paws never miss.
      for (const [ox, oy] of [[-10, 0], [10, 0], [0, -10], [0, 10]] as const) {
        const nearby = probe(clientX + ox, clientY + oy)
        if (nearby) return nearby
      }
      return null
    }

    const updateInput = (now: number): FoxBodyPart | null => {
      const next = latest.current
      const { x, y } = pointerPos
      const control = document.elementFromPoint(x, y)?.closest('[data-control]')
      const hitPart = !next.panel && !control && !next.state.options.clickThrough ? hitTest(x, y, true) : null
      const over = hitPart !== null
      const shouldCapture = !!pointer || !!control || over
      if (shouldCapture !== captured) {
        bridge.send({ kind: 'input', capture: shouldCapture })
        captured = shouldCapture
      }
      if (over && !entered && !pointer && walkState.speed < 0.08) {
        if (next.sleeping) {
          next.wake()
        } else if (now - lastHover > 3200) {
          localGesture = { kind: 'hover', at: now }
          lastHover = now
        }
      }
      entered = over
      if (!over) { turns = stroked = direction = 0 }
      return hitPart
    }

    const handlePointerPosition = (x: number, y: number, now: number) => {
      const dx = x - pointerPos.x
      if (dx || y !== pointerPos.y) movedAt = now
      pointerPos = { x, y }
      const hitPart = updateInput(now)
      // Gentle back-and-forth rub across head or ears triggers affectionate petting!
      const pettable = hitPart === 'head' || hitPart === 'ear'
      if (!pettable || pointer || walkState.speed > 0.12 || Math.abs(dx) < 2 || now - lastStroke < 1100) return
      if (direction && direction !== Math.sign(dx)) turns++
      direction = Math.sign(dx)
      stroked += Math.min(20, Math.abs(dx))
      if (turns >= 2 && stroked > latest.current.state.options.size * 0.52) {
        turns = stroked = 0
        lastStroke = now
        latest.current.stroke()
      }
    }

    const onCursor = (next: PetCursor) => {
      const prevFlinging = walkState.flinging
      const prevDragging = walkState.dragging
      const prevFetch = walkState.fetchPhase
      walkState = {
        vx: next.vx, vy: next.vy, speed: next.speed, motion: next.motion,
        dragging: Boolean(next.dragging), flinging: Boolean(next.flinging),
        ...(next.fetchPhase ? { fetchPhase: next.fetchPhase } : {}),
        ...(next.toyX !== undefined ? { toyX: next.toyX } : {}),
        ...(next.toyY !== undefined ? { toyY: next.toyY } : {}),
      }
      if (walkState.speed > 0.1 || walkState.dragging || walkState.flinging || walkState.fetchPhase) {
        inspectYawTarget = 0
        if (latest.current.sleeping) latest.current.wake()
      }
      // Crisp Q-elastic landing bounce when a fling glide or drag settles!
      if (prevFlinging && !walkState.flinging) {
        latest.current.play('land')
      } else if (prevDragging && !walkState.dragging && !walkState.flinging) {
        localGesture = { kind: 'land', at: performance.now() }
      }
      // Joyful celebration when she trots back with the fetched toy!
      if (prevFetch === 'return' && !walkState.fetchPhase) {
        latest.current.play('fetchCatch')
      }
      handlePointerPosition(next.x, next.y, performance.now())
    }
    const unsubscribe = bridge.cursor(onCursor)

    const localMove = (event: PointerEvent) => {
      // Never overwrite walkState here; only refresh local pointer position and detect drag start!
      if (event.pointerType === 'mouse' && !pointer) {
        handlePointerPosition(event.clientX, event.clientY, performance.now())
      }
      if (!pointer || event.pointerId !== pointer.id || latest.current.state.wayland) return
      if (!pointer.dragging) {
        const dist = Math.hypot(event.screenX - pointer.startX, event.screenY - pointer.startY)
        if (dist < 5) return
        clearTimeout(holdTimer)
        holdTimer = undefined
        pointer.dragging = true
        node.dataset.drag = 'true'
        if (latest.current.sleeping) latest.current.wake()
        bridge.send({ kind: 'dragStart' })
      }
    }

    const down = (event: PointerEvent) => {
      if (pointer) return
      const part = hitTest(event.clientX, event.clientY, true)
      if (!part) return
      // Middle-click tosses a 3D toy for the fox to chase and fetch!
      if (event.button === 1) {
        event.preventDefault()
        if (latest.current.sleeping) latest.current.wake()
        bridge.send({ kind: 'fetch' })
        return
      }
      if (event.button !== 0) return
      node.setPointerCapture(event.pointerId)
      pointer = { id: event.pointerId, startX: event.screenX, startY: event.screenY, dragging: false, hugged: false, part }
      // Long-press (>= 420ms without dragging) triggers affectionate "lift me up / hug" cuddle!
      clearTimeout(holdTimer)
      holdTimer = setTimeout(() => {
        if (!pointer || pointer.dragging) return
        pointer.hugged = true
        latest.current.play('hug')
      }, 420)
    }

    const up = (event: PointerEvent) => {
      if (!pointer || pointer.id !== event.pointerId) return
      // On Linux X11, moving the BrowserWindow during drag can fire lostpointercapture while the button is still held.
      if (event.type === 'lostpointercapture' && pointer.dragging && (event.buttons & 1)) return
      clearTimeout(holdTimer)
      holdTimer = undefined
      const { dragging, hugged, part } = pointer
      pointer = undefined
      delete node.dataset.drag
      if (dragging) {
        bridge.send({ kind: 'savePosition' })
        return
      }
      if (hugged || event.type !== 'pointerup') return
      if (event.altKey) {
        if (latest.current.sleeping) latest.current.wake()
        bridge.send({ kind: 'fetch' })
        return
      }
      // Zero-latency click response + combo easter eggs (double-click focuses workspace, 3x spins 360°, 5x gets shy/dizzy!).
      const now = performance.now()
      comboCount = now - lastClickAt < 650 ? comboCount + 1 : 1
      lastClickAt = now
      clearTimeout(focusTimer)
      focusTimer = undefined
      if (comboCount === 1) {
        latest.current.tap(part)
      } else if (comboCount === 2) {
        localGesture = { kind: 'poke', at: now }
        focusTimer = setTimeout(() => {
          focusTimer = undefined
          comboCount = 0
          bridge.send({ kind: 'focus' })
        }, 260)
      } else if (comboCount === 3 || comboCount === 4) {
        latest.current.play('spin')
      } else {
        latest.current.play('dizzy')
      }
    }

    const wheel = (event: WheelEvent) => {
      if (latest.current.panel || !hitTest(event.clientX, event.clientY)) return
      event.preventDefault()
      if (latest.current.sleeping) latest.current.wake()
      if (event.ctrlKey || event.metaKey) {
        const step = event.deltaY < 0 ? 12 : -12
        const nextSize = Math.max(64, Math.min(240, latest.current.state.options.size + step))
        if (nextSize !== latest.current.state.options.size) {
          bridge.send({ kind: 'configure', patch: { size: nextSize } })
        }
      } else {
        // Free 360° 3D turntable rotation to admire ears, lavender flower, paw pads and fluffy tail!
        inspectYawTarget += (event.deltaY > 0 ? 1 : -1) * 0.44
        lastInspectAt = performance.now()
      }
    }

    const context = (event: MouseEvent) => {
      event.preventDefault()
      if (hitTest(event.clientX, event.clientY, true)) bridge.send({ kind: 'menu' })
    }

    const onContextLost = (event: Event) => {
      event.preventDefault()
      if (alive) latest.current.onFallback()
    }

    node.addEventListener('pointerdown', down)
    window.addEventListener('pointermove', localMove)
    window.addEventListener('pointerup', up)
    node.addEventListener('wheel', wheel, { passive: false })
    node.addEventListener('contextmenu', context)
    node.addEventListener('webglcontextlost', onContextLost)
    for (const name of ['pointercancel', 'lostpointercapture'] as const) node.addEventListener(name, up)

    let glbYaw = 0
    let glbPhase = 0
    const render = (now: number) => {
      raf = requestAnimationFrame(render)
      const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameAt) / 1000))
      lastFrameAt = now
      syncViewport()

      const { mood, state: current, gesture, sleeping } = latest.current
      if (inspectYawTarget !== 0 && now - lastInspectAt > 3600) {
        // Gently unwind turntable rotation back to nearest forward orientation.
        inspectYawTarget = Math.round(inspectYawTarget / (Math.PI * 2)) * Math.PI * 2
        if (Math.abs(inspectYaw - inspectYawTarget) < 0.02) inspectYaw = inspectYawTarget = 0
      }
      inspectYaw += (inspectYawTarget - inspectYaw) * (1 - Math.exp(-9 * dt))

      const gazeActive = current.options.gaze && !sleeping && now - movedAt < 3800
      const gazeX = gazeActive ? Math.max(-1, Math.min(1, (pointerPos.x - current.layout.x) / Math.max(70, current.options.size))) : 0
      const gazeY = gazeActive ? Math.max(-1, Math.min(1, (pointerPos.y - current.layout.y) / Math.max(70, current.options.size))) : 0
      const activeGesture = gesture && localGesture
        ? (gesture.at >= localGesture.at ? gesture : localGesture)
        : (gesture ?? localGesture)
      const isDragging = Boolean(pointer?.dragging || walkState.dragging)
      const isFlinging = walkState.flinging
      const running = !isDragging && !isFlinging && walkState.speed > 0.08
      node.dataset.running = running ? 'true' : 'false'
      node.dataset.sleeping = sleeping ? 'true' : 'false'
      node.dataset.gesture = activeGesture?.kind ?? ''
      node.dataset.pose = isDragging ? 'drag' : isFlinging ? 'fling' : sleeping ? 'sleep'
        : running ? (walkState.vx < 0 ? 'run-left' : 'run-right') : mood

      if (rig) {
        rig.update({
          mood, vx: walkState.vx, vy: walkState.vy, speed: walkState.speed,
          dragging: isDragging, flinging: isFlinging, sleeping, inspectYaw,
          ...(walkState.fetchPhase ? { fetchPhase: walkState.fetchPhase } : {}),
          ...(walkState.toyX !== undefined ? { toyX: walkState.toyX } : {}),
          ...(walkState.toyY !== undefined ? { toyY: walkState.toyY } : {}),
          gazeX, gazeY, gazeActive, gesture: activeGesture, now,
        }, dt)
      } else if (glbRoot) {
        glbMixer?.update(dt)
        const targetYaw = running
          ? Math.max(-0.85, Math.min(0.85, Math.atan2(walkState.vx, 120)))
          : inspectYaw + (gazeActive ? gazeX * 0.35 : 0)
        glbYaw += (targetYaw - glbYaw) * (1 - Math.exp(-10 * dt))
        if (running) glbPhase += dt * (9 + walkState.speed * 8)
        glbRoot.rotation.y = glbYaw
        glbRoot.rotation.x = running ? 0.14 * walkState.speed : 0
        glbRoot.position.y = running ? Math.abs(Math.sin(glbPhase)) * 0.14 * walkState.speed : Math.sin(now / 420) * 0.02
      }

      renderer.render(scene, camera)
      updateInput(now)
    }
    raf = requestAnimationFrame(render)

    return () => {
      alive = false
      clearTimeout(focusTimer)
      clearTimeout(holdTimer)
      cancelAnimationFrame(raf)
      unsubscribe()
      node.removeEventListener('pointerdown', down)
      window.removeEventListener('pointermove', localMove)
      window.removeEventListener('pointerup', up)
      node.removeEventListener('wheel', wheel)
      node.removeEventListener('contextmenu', context)
      node.removeEventListener('webglcontextlost', onContextLost)
      for (const name of ['pointercancel', 'lostpointercapture'] as const) node.removeEventListener(name, up)
      if (pointer?.dragging) bridge.send({ kind: 'savePosition' })
      if (captured) bridge.send({ kind: 'input', capture: false })
      rig?.dispose()
      if (glbRoot) disposeObject3D(glbRoot)
      renderer.dispose()
    }
  }, [bridge, state.asset, state.assetFormat])

  return <canvas ref={canvas} className="fox fox-3d" data-mode="3d" data-mood={props.mood}
    aria-label={state.catalog.find(pet => pet.id === state.options.pet)?.displayName}
    style={{ width: canvasW, height: canvasH }} />
}
