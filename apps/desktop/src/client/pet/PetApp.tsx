/** Activity bubble, quick draft and rich local 3D/2D play interactions. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { resolveDesktopLocale } from '../../locale.ts'
import { petStatusKeys } from '../../pet-locale.ts'
import { aggregatePetMood, rankBubbleItems, type Reaction } from '../../pet-engine.ts'
import type { PetRendererState, PetWindowBridge } from '../../pet-ipc.ts'
import type { FoxBodyPart, FoxGesture } from './Fox3DModel.ts'
import { Pet3DCanvas } from './Pet3DCanvas.tsx'
import { PetCanvas } from './PetCanvas.tsx'
import { PetSettingsCard } from './PetSettingsCard.tsx'

type Panel = 'settings' | 'ask' | null
type Effect = { kind: FoxGesture; at: number }

const IDLE_SLEEP_MS = 35_000

function to2DReaction(kind: FoxGesture): Reaction {
  if (kind === 'berry' || kind === 'stroke' || kind === 'hover') return kind
  return 'poke'
}

function effectDurationMs(kind: FoxGesture): number {
  if (kind === 'dance') return 3400
  if (kind === 'charm') return 2300
  if (kind === 'dizzy') return 2100
  return 1950
}

function particlesFor(kind: FoxGesture): readonly string[] {
  if (kind === 'dance') return ['♪', '♫', '♥', '♪', '♫']
  if (kind === 'dizzy') return ['★', '✦', '☆', '✧', '★']
  if (kind === 'charm' || kind === 'hug') return ['♥', '♥', '✦', '♥', '♥']
  return ['♥', '✦', '♥', '✧', '♥']
}

/** @param props - Isolated pet capability. @returns The interactive transparent surface. */
export function PetApp({ bridge }: { bridge: PetWindowBridge }) {
  const [state, setState] = useState<PetRendererState>()
  const [selected, select] = useState<string>()
  const [panel, setPanel] = useState<Panel>(null)
  const [draft, setDraft] = useState('')
  const [gesture, setGesture] = useState<Effect | null>(null)
  const [sleeping, setSleeping] = useState(false)
  const [greeting, greet] = useState(true)
  const [webglFailed, setWebglFailed] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const sleepTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const sleepingRef = useRef(false)
  sleepingRef.current = sleeping

  const bumpIdleTimer = useCallback(() => {
    clearTimeout(sleepTimer.current)
    sleepTimer.current = setTimeout(() => { setSleeping(true) }, IDLE_SLEEP_MS)
  }, [])

  const play = useCallback((kind: FoxGesture, silent = false) => {
    if (sleepingRef.current) setSleeping(false)
    bumpIdleTimer()
    if (!silent) setGesture({ kind, at: performance.now() })
    if (kind === 'berry' || kind === 'stroke' || kind === 'spin' || kind === 'hug' || kind === 'charm' || kind === 'dance') {
      bridge.send({ kind: 'affection' })
    }
  }, [bridge, bumpIdleTimer])

  const wake = useCallback(() => {
    if (!sleepingRef.current) { bumpIdleTimer(); return }
    setSleeping(false)
    bumpIdleTimer()
    setGesture({ kind: 'wake', at: performance.now() })
  }, [bumpIdleTimer])

  const stroke = useCallback(() => { play('stroke') }, [play])
  const close = useCallback(() => { setPanel(null) }, [])
  const onFallback = useCallback(() => { setWebglFailed(true) }, [])

  const seen = new Set(state?.seen)
  const ranked = rankBubbleItems(state?.items ?? [], seen)
  const current = ranked.find(item => item.sessionId === selected) ?? ranked[0]
  const urgent = ranked.some(item => item.state !== 'working')
  const showTask = current && (urgent || (!state?.mainActive && state?.options.chatOpen))
  const mood = aggregatePetMood(state?.items ?? [], seen)

  const tapPart = useCallback((part: FoxBodyPart) => {
    if (panel) close()
    else if (sleepingRef.current) wake()
    else if (current && showTask) bridge.send({ kind: 'session', id: current.sessionId })
    else if (part === 'ear') play('pokeEar')
    else if (part === 'belly') play('pokeBelly')
    else if (part === 'tail') play('pokeTail')
    else play('poke')
  }, [bridge, close, panel, play, wake, current, showTask])
  const tap2D = useCallback(() => { tapPart('head') }, [tapPart])

  useLayoutEffect(() => {
    let active = true
    const stopState = bridge.state((next) => {
      setState(old => ({ ...next, ...(next.asset || !old?.asset ? {} : { asset: old.asset }) }))
    })
    const stopAction = bridge.action((action) => {
      if (action === 'settings' || action === 'ask') { setSleeping(false); setPanel(action) }
      else if (action === 'nap') { clearTimeout(sleepTimer.current); setGesture(null); setSleeping(true) }
      else if (action === 'fetch') play('fetchToss')
      else play(action)
    })
    void bridge.initial().then((first) => {
      if (active) setState(currentState => currentState?.asset ? currentState : first)
    })
    const timer = setTimeout(() => { greet(false) }, 4800)
    bumpIdleTimer()
    const keys = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.isComposing) setPanel(null) }
    window.addEventListener('keydown', keys)
    return () => {
      active = false
      clearTimeout(timer)
      clearTimeout(sleepTimer.current)
      stopState()
      stopAction()
      window.removeEventListener('keydown', keys)
    }
  }, [bridge, play, bumpIdleTimer])

  // Active AI work or open panels automatically wake a napping fox.
  useEffect(() => {
    if (panel || (mood !== 'idle' && mood !== 'done')) {
      clearTimeout(sleepTimer.current)
      if (sleepingRef.current) setSleeping(false)
    } else if (!sleepingRef.current) {
      bumpIdleTimer()
    }
  }, [panel, mood, bumpIdleTimer])

  // Close settings or ask popover cleanly when clicking outside its card.
  useEffect(() => {
    if (!panel) return
    const outside = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target?.closest('[data-control]')) setPanel(null)
    }
    window.addEventListener('pointerdown', outside)
    return () => { window.removeEventListener('pointerdown', outside) }
  }, [panel])

  // If WebGL fails while an external 3D GLB model is active, ask Main to fall back to the built-in pet.
  useEffect(() => {
    if (webglFailed && state?.assetFormat === 'model-3d') bridge.send({ kind: 'invalidAsset' })
  }, [bridge, webglFailed, state?.assetFormat])

  const ready = !!state?.asset
  const surface = panel ?? (showTask || ((gesture || greeting || sleeping) && state?.options.chatOpen) ? 'bubble' : 'pet')
  useLayoutEffect(() => {
    if (!ready) return
    // Report only content transitions, never the viewport or the layout sent back by Main.
    bridge.send({ kind: 'surface', surface })
    if (surface === 'ask') input.current?.focus()
  }, [bridge, ready, surface])
  useEffect(() => {
    if (!gesture) return
    const timer = setTimeout(() => { setGesture(null) }, effectDurationMs(gesture.kind))
    return () => { clearTimeout(timer) }
  }, [gesture])
  useEffect(() => {
    if (selected && !state?.items.some(item => item.sessionId === selected && item.state !== 'idle' && !state.seen.includes(selected))) select(undefined)
  }, [state, selected])

  if (!state?.asset) return null
  const { layout, options } = state
  const m = resolveDesktopLocale(state.locale).messages
  const name = state.catalog.find(entry => entry.id === options.pet)?.displayName
  const use3D = state.assetFormat !== 'atlas-2d' && !webglFailed
  const cycle = (by: number) => {
    if (current) select(ranked[(ranked.indexOf(current) + by + ranked.length) % ranked.length]?.sessionId)
  }
  const say: Record<FoxGesture, string> = {
    poke: m.petHi, pokeEar: m.petEar, pokeBelly: m.petBelly, pokeTail: m.petTail,
    stroke: m.petHappy, berry: m.petYum, hover: m.petHi,
    spin: m.petSpinLine, dizzy: m.petDizzyLine, dance: m.petDanceLine, charm: m.petCharmLine,
    hug: m.petHugLine, land: m.petFlingLine, wake: m.petWakeLine,
    fetchToss: m.petFetchGo, fetchCatch: m.petFetchBack,
  }
  const line = sleeping ? m.petNapLine : gesture ? say[gesture.kind] : m.petHi
  const reaction2D = gesture ? { action: to2DReaction(gesture.kind), at: gesture.at } : null
  const left = state.wayland ? 4 : Math.max(12, Math.min(52, layout.x - 140))
  const halfH = use3D && !state.wayland ? Math.round(options.size * 0.57) : options.size / 2
  const anchor = state.wayland ? { top: 4, height: 64 }
    : layout.below ? { top: layout.y + halfH + 6 } : { bottom: 408 - layout.y + halfH + 6 }
  const bubbleStyle: CSSProperties & { '--opacity': number; '--arrow': string } = {
    left, ...anchor, '--opacity': options.chatOpacity, '--arrow': `${Math.min(258, Math.max(21, layout.x - left))}px`,
  }
  const particles = gesture ? particlesFor(gesture.kind) : []
  return <main lang={state.locale} data-wayland={state.wayland ? surface : undefined}>
    <div className="pet" style={{ left: layout.x, top: layout.y }}>
      {use3D
        ? <Pet3DCanvas state={state} bridge={bridge} mood={mood} sleeping={sleeping} gesture={gesture} panel={!!panel}
          tap={tapPart} stroke={stroke} play={play} wake={wake} onFallback={onFallback} />
        : <PetCanvas state={state} bridge={bridge} mood={mood} reaction={reaction2D} panel={!!panel}
          tap={tap2D} stroke={stroke} />}
      {state.wayland && <div className="handle" data-control="" title={m.petWayland} />}
      {sleeping && <div className="sleep-zzz" aria-hidden="true">
        {['Z', 'z', 'z'].map((text, i) => <i key={i} style={{ animationDelay: `${i * 700}ms` }}>{text}</i>)}
      </div>}
      {gesture && gesture.kind !== 'land' && <div className="effects" key={gesture.at} aria-hidden="true">
        {!use3D && gesture.kind === 'berry' && <span className="berry">🍓</span>}
        {particles.map((text, i) => <i key={i} style={{ '--n': i - 2, animationDelay: `${i * 70 + (gesture.kind === 'berry' ? 360 : 0)}ms` } as CSSProperties}>{text}</i>)}
      </div>}
    </div>
    {panel === 'settings' && <PetSettingsCard state={state} bridge={bridge} m={m} close={close} />}
    {(surface === 'bubble' || surface === 'ask') && <div className="bubble glass" data-below={layout.below} data-control="" style={bubbleStyle}>
      {panel === 'ask' ? <form onSubmit={(event) => {
        event.preventDefault()
        if (!draft.trim()) return
        bridge.send({ kind: 'prompt', text: draft.trim() })
        setPanel(null)
      }}>
        <input ref={input} value={draft} placeholder={m.petAsk} aria-label={m.petAsk} maxLength={2000}
          onChange={(event) => { setDraft(event.currentTarget.value) }} onKeyDown={(event) => {
            if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault()
          }} />
        <button type="submit" disabled={!draft.trim()} aria-label={m.petDraft} title={m.petDraft}>↗</button>
        <button type="button" aria-label={m.cliCommandClose} onClick={() => { setPanel(null) }}>×</button>
      </form> : <>
        <button className="message" onClick={tap2D}>
          <b>{showTask ? `${current.isSubagent ? m.petChild : m.petSession} ${current.title}` : name}</b>
          <span role="status"><i className={`dot ${showTask ? current.state : 'idle'}`} />{showTask ? m[petStatusKeys[current.state]] : line}</span>
        </button>
        {showTask && ranked.length > 1 && <><button aria-label={m.petPrevious} onClick={() => { cycle(-1) }}>‹</button>
          <button aria-label={m.petNext} onClick={() => { cycle(1) }}>›</button></>}
        <button title={m.petAsk} aria-label={m.petAsk} onClick={() => { setPanel('ask') }}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"><path d="M5 4h14a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H9l-5 4v-4a3 3 0 0 1-2-3V7a3 3 0 0 1 3-3Z"/><path d="M7 10h10m-10 4h6"/></svg>
        </button>
        {!urgent && <button title={m.petBubble} aria-label={m.petBubble} onClick={() => {
          greet(false); setGesture(null); setSleeping(false)
          if (showTask) bridge.send({ kind: 'configure', patch: { chatOpen: false } })
        }}>×</button>}
      </>}
    </div>}
  </main>
}
