/** Activity bubble, quick draft and local play interactions. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { resolveDesktopLocale } from '../../locale.ts'
import { petStatusKeys } from '../../pet-locale.ts'
import { aggregatePetMood, rankBubbleItems, type Reaction } from '../../pet-engine.ts'
import type { PetRendererState, PetWindowBridge } from '../../pet-ipc.ts'
import { PetCanvas } from './PetCanvas.tsx'
import { PetSettingsCard } from './PetSettingsCard.tsx'

type Panel = 'settings' | 'ask' | null
type Effect = { action: Reaction; at: number }

/** @param props - Isolated pet capability. @returns The interactive transparent surface. */
export function PetApp({ bridge }: { bridge: PetWindowBridge }) {
  const [state, setState] = useState<PetRendererState>()
  const [selected, select] = useState<string>()
  const [panel, setPanel] = useState<Panel>(null)
  const [draft, setDraft] = useState('')
  const [reaction, setReaction] = useState<Effect | null>(null)
  const [greeting, greet] = useState(true)
  const input = useRef<HTMLInputElement>(null)
  const play = useCallback((action: Reaction) => {
    setReaction({ action, at: performance.now() })
    if (action === 'berry' || action === 'stroke') bridge.send({ kind: 'affection' })
  }, [bridge])
  const stroke = useCallback(() => { play('stroke') }, [play])
  const close = useCallback(() => { setPanel(null) }, [])
  const seen = new Set(state?.seen)
  const ranked = rankBubbleItems(state?.items ?? [], seen)
  const current = ranked.find(item => item.sessionId === selected) ?? ranked[0]
  const urgent = ranked.some(item => item.state !== 'working')
  const showTask = current && (urgent || (!state?.mainActive && state?.options.chatOpen))
  const tap = useCallback(() => {
    if (panel) close()
    else if (current && showTask) bridge.send({ kind: 'session', id: current.sessionId })
    else play('poke')
  }, [bridge, close, panel, play, current, showTask])
  useLayoutEffect(() => {
    let active = true
    const stopState = bridge.state((next) => {
      setState(old => ({ ...next, ...(next.asset || !old?.asset ? {} : { asset: old.asset }) }))
    })
    const stopAction = bridge.action((action) => {
      if (action === 'settings' || action === 'ask') setPanel(action)
      else play(action)
    })
    void bridge.initial().then((first) => {
      if (active) setState(current => current?.asset ? current : first)
    })
    const timer = setTimeout(() => { greet(false) }, 4800)
    const keys = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.isComposing) setPanel(null) }
    window.addEventListener('keydown', keys)
    return () => { active = false; clearTimeout(timer); stopState(); stopAction(); window.removeEventListener('keydown', keys) }
  }, [bridge, play])
  const ready = !!state?.asset
  const surface = panel ?? (showTask || ((reaction || greeting) && state?.options.chatOpen) ? 'bubble' : 'pet')
  useLayoutEffect(() => {
    if (!ready) return
    // Report only content transitions, never the viewport or the layout sent back by Main.
    bridge.send({ kind: 'surface', surface })
    if (surface === 'ask') input.current?.focus()
  }, [bridge, ready, surface])
  useEffect(() => {
    if (!reaction) return
    const timer = setTimeout(() => { setReaction(null) }, 1950)
    return () => { clearTimeout(timer) }
  }, [reaction])
  useEffect(() => {
    if (selected && !state?.items.some(item => item.sessionId === selected && item.state !== 'idle' && !state.seen.includes(selected))) select(undefined)
  }, [state, selected])
  if (!state?.asset) return null
  const { layout, options, items } = state
  const m = resolveDesktopLocale(state.locale).messages
  const mood = aggregatePetMood(items, seen)
  const name = state.catalog.find(entry => entry.id === options.pet)?.displayName
  const cycle = (by: number) => {
    if (current) select(ranked[(ranked.indexOf(current) + by + ranked.length) % ranked.length]?.sessionId)
  }
  const say = { poke: m.petHi, stroke: m.petHappy, berry: m.petYum, hover: m.petHi }
  const line = reaction ? say[reaction.action] : m.petHi
  const left = state.wayland ? 4 : Math.max(12, Math.min(52, layout.x - 140))
  const anchor = state.wayland ? { top: 4, height: 64 }
    : layout.below ? { top: layout.y + options.size / 2 + 5 } : { bottom: 408 - layout.y + options.size / 2 + 5 }
  const bubbleStyle: CSSProperties & { '--opacity': number; '--arrow': string } = {
    left, ...anchor, '--opacity': options.chatOpacity, '--arrow': `${Math.min(258, Math.max(21, layout.x - left))}px`,
  }
  return <main lang={state.locale} data-wayland={state.wayland ? surface : undefined}>
    <div className="pet" style={{ left: layout.x, top: layout.y }}>
      <PetCanvas state={state} bridge={bridge} mood={mood} reaction={reaction} panel={!!panel} tap={tap} stroke={stroke} />
      {state.wayland && <div className="handle" data-control="" title={m.petWayland} />}
      {reaction && <div className="effects" key={reaction.at} aria-hidden="true">
        {reaction.action === 'berry' && <span className="berry">🍓</span>}
        {['♥', '✦', '♥', '✧', '♥'].map((text, i) => <i key={i} style={{ '--n': i - 2, animationDelay: `${i * 70 + (reaction.action === 'berry' ? 360 : 0)}ms` } as CSSProperties}>{text}</i>)}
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
        <button className="message" onClick={tap}>
          <b>{showTask ? `${current.isSubagent ? m.petChild : m.petSession} ${current.title}` : name}</b>
          <span role="status"><i className={`dot ${showTask ? current.state : 'idle'}`} />{showTask ? m[petStatusKeys[current.state]] : line}</span>
        </button>
        {showTask && ranked.length > 1 && <><button aria-label={m.petPrevious} onClick={() => { cycle(-1) }}>‹</button>
          <button aria-label={m.petNext} onClick={() => { cycle(1) }}>›</button></>}
        <button title={m.petAsk} aria-label={m.petAsk} onClick={() => { setPanel('ask') }}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"><path d="M5 4h14a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H9l-5 4v-4a3 3 0 0 1-2-3V7a3 3 0 0 1 3-3Z"/><path d="M7 10h10m-10 4h6"/></svg>
        </button>
        {!urgent && <button title={m.petBubble} aria-label={m.petBubble} onClick={() => {
          greet(false); setReaction(null)
          if (showTask) bridge.send({ kind: 'configure', patch: { chatOpen: false } })
        }}>×</button>}
      </>}
    </div>}
  </main>
}
