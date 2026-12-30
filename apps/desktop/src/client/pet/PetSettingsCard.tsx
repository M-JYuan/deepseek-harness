/** Compact native-window controls, kept separate from account and workspace settings. */
import type { DesktopMessages } from '../../locale.ts'
import type { PetOptions, PetRendererState, PetWindowBridge } from '../../pet-ipc.ts'

interface SettingsProps {
  state: PetRendererState
  bridge: PetWindowBridge
  m: DesktopMessages
  close(): void
}

/** @param props - Preferences and private window actions. @returns A local settings popover. */
export function PetSettingsCard({ state, bridge, m, close }: SettingsProps) {
  const { options } = state
  const patch = (next: Partial<PetOptions>) => { bridge.send({ kind: 'configure', patch: next }) }
  const toggles = [
    ['gaze', m.petGaze, !state.catalog.find(entry => entry.id === options.pet)?.gazeEnabled],
    ['chatOpen', m.petBubble, false], ['notifications', m.petAlerts, false],
    ['notificationSound', m.petSound, !options.notifications], ['clickThrough', m.petThrough, false],
  ] as const
  return <section className="settings glass" role="dialog" aria-label={m.petSettings} data-control="">
    <header><strong>{m.petSettings}</strong><span className="bond" title={m.petLove}>♥ {state.affection}</span>
      <button type="button" aria-label={m.cliCommandClose} onClick={close}>×</button></header>
    <div className="fields">
      <select aria-label={m.petSettings} value={options.pet} onChange={(event) => { patch({ pet: event.currentTarget.value }) }}>
        {state.catalog.map(entry => <option value={entry.id} key={entry.id}>{entry.displayName}</option>)}
      </select>
      <div className="actions"><button onClick={() => { bridge.send({ kind: 'choose' }) }}>{m.petDirectory}</button>
        <button disabled={!state.customDirectory} onClick={() => { bridge.send({ kind: 'defaultDirectory' }) }}>{m.petDefault}</button></div>
      {state.error && <p role="alert">{state.error === 'load' ? m.petLoadError : m.petSaveError}</p>}
      <label>{m.petSize}<input type="range" min="64" max="240" value={options.size}
        onChange={(e) => { patch({ size: e.currentTarget.valueAsNumber }) }} /><output>{options.size}px</output></label>
      <label>{m.petOpacity}<input type="range" min="30" max="100" value={Math.round(options.chatOpacity * 100)}
        onChange={(e) => { patch({ chatOpacity: e.currentTarget.valueAsNumber / 100 }) }} />
      <output>{Math.round(options.chatOpacity * 100)}%</output></label>
      <label>{m.petWalk}<select value={state.wayland ? 'off' : options.wanderMode} disabled={state.wayland}
        onChange={(e) => { patch({ wanderMode: e.currentTarget.value as PetOptions['wanderMode'] }) }}>
        <option value="off">{m.petOff}</option><option value="wander">{m.petWander}</option><option value="follow">{m.petFollow}</option>
      </select></label>
      {state.wayland && <small>{m.petWayland}</small>}
      {toggles.map(([key, text, disabled]) => <label key={key}>{text}
        <input type="checkbox" role="switch" disabled={disabled} checked={options[key]} onChange={(e) => { patch({ [key]: e.currentTarget.checked }) }} />
      </label>)}
      <footer><span>{m.petScheduled} · {state.scheduledCount}</span>
        <button disabled={state.wayland} onClick={() => { bridge.send({ kind: 'resetPosition' }) }}>{m.petReset}</button></footer>
    </div>
  </section>
}
