/** Main owns exactly one live Host sender for its pet, independent of the core Host protocol. */
import { expect, it, vi } from 'vitest'
import { createPetStatusChannel } from '../src/pet/channel.ts'

const item = { sessionId: 'session-a', title: '#ession-a', state: 'working', isSubagent: false, updatedAt: 12 }
const snapshot = { items: [item], updatedAt: 15, scheduledCount: 1 }
const message = { type: 'pet-status', snapshot }

function fixture() {
  const child = { connected: true, send: vi.fn(() => true), kill: vi.fn(() => true) }
  const host = { stopping: vi.fn(() => false), fail: vi.fn() }
  return { child, host }
}

it('leaves shell traffic alone, claims invalid pet envelopes, and publishes validated replacements', () => {
  const publish = vi.fn()
  const channel = createPetStatusChannel(publish)
  const { child, host } = fixture()
  const receive = channel.attach(child, host)
  for (const unrelated of [null, 2, {}, { type: 'ready' }, { type: 'platform-session' }]) expect(receive(unrelated)).toBe(false)
  expect(receive({ type: 'pet-status' })).toBe(true)
  for (const invalid of [
    { ...snapshot, scheduledCount: -1 }, { ...snapshot, updatedAt: 1.5 }, { ...snapshot, items: [item, item] },
    ...[
      { state: 'unknown' }, { message: 'private' }, { title: 'a\nb' }, { title: '/private/path' }, { title: 'private' },
      { sessionId: '' }, { parentSessionId: 'parent' }, { isSubagent: true, parentSessionId: item.sessionId },
    ].map(change => ({ ...snapshot, items: [{ ...item, ...change }] })),
  ]) expect(receive({ type: 'pet-status', snapshot: invalid })).toBe(true)
  expect(publish).not.toHaveBeenCalled()
  expect(receive(message)).toBe(true)
  expect(publish).toHaveBeenCalledWith(snapshot)
  expect(publish.mock.calls[0]?.[0]).not.toBe(snapshot)
  const childSnapshot = { ...snapshot, items: [{ ...item, isSubagent: true, parentSessionId: 'parent' }] }
  expect(receive({ type: 'pet-status', snapshot: childSnapshot })).toBe(true)
  expect(publish).toHaveBeenLastCalledWith(childSnapshot)
  expect(host.fail).not.toHaveBeenCalled()
  expect(child.kill).not.toHaveBeenCalled()
})

it('refreshes only the currently attached live Host, rejecting stale events even after replacement', () => {
  const publish = vi.fn()
  const channel = createPetStatusChannel(publish)
  const first = fixture()
  const second = fixture()
  channel.requestRefresh()
  const retired = channel.attach(first.child, first.host)
  retired(message)
  channel.requestRefresh()
  expect(first.child.send).toHaveBeenCalledWith({ type: 'pet-status-request' }, expect.any(Function))
  const receive = channel.attach(second.child, second.host)
  expect(retired(message)).toBe(true)
  const newer = { type: 'pet-status', snapshot: { ...snapshot, updatedAt: 14 } }
  receive(newer)
  receive({ type: 'pet-status', snapshot: { ...snapshot, updatedAt: 13 } })
  channel.requestRefresh()
  second.host.stopping.mockReturnValue(true)
  receive(message)
  channel.requestRefresh()
  second.host.stopping.mockReturnValue(false)
  second.child.connected = false
  receive(message)
  channel.requestRefresh()
  expect(first.child.send).toHaveBeenCalledOnce()
  expect(second.child.send).toHaveBeenCalledOnce()
  expect(publish).toHaveBeenCalledTimes(2)
  expect(publish).toHaveBeenLastCalledWith(newer.snapshot)
})

it('contains a failing optional status sink and a refresh racing disconnect', () => {
  const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const channel = createPetStatusChannel(() => { throw new Error('private application details') })
    const { child, host } = fixture()
    child.send.mockImplementation(() => { throw new Error('private transport details') })
    const receive = channel.attach(child, host)
    expect(receive(message)).toBe(true)
    channel.requestRefresh()
    expect(host.fail).not.toHaveBeenCalled()
    expect(warnings).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(warnings.mock.calls)).not.toContain('private')
  } finally { warnings.mockRestore() }
})
