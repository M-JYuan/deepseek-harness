/** Host status tests use live, in-memory Sessions and scoped Agent lifecycle dispatch. */
import { resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { agentEvents, type AgentPauseId, type AgentStatus } from '@deepseek-ai/dsh-agent'
import { createLiveSession, mountAgentLoopTestDependencies, registerTestAgent, scopedAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { JobId, type JobEventListener, type JobView } from '@deepseek-ai/dsh-jobs'
import { SessionId, type SessionHeaderMeta } from '@deepseek-ai/dsh-session'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installDesktopPetStatus } from '../src/pet-status.ts'
import type { DesktopPetStatusSnapshot } from '../src/types.ts'

let ctx: Context
let snapshots: DesktopPetStatusSnapshot[]
const last = () => snapshots.at(-1)
const state = () => last()?.items[0]?.state
const install = () => installDesktopPetStatus(ctx, snapshot => snapshots.push(snapshot))

beforeEach(async () => {
  ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  snapshots = []
  vi.useFakeTimers()
})

afterEach(async () => {
  vi.useRealTimers()
  await ctx.fiber.dispose()
})

async function fixture(id = 'session-12345678', meta: SessionHeaderMeta = {}) {
  const session = await createLiveSession(ctx, { id: SessionId(id), meta: { cwd: resolve('private-directory'), ...meta } })
  const agent = Object.assign(await scopedAgent(ctx, session), { status: 'idle' as AgentStatus })
  const detach = await registerTestAgent(ctx, agent)
  const events = agentEvents(ctx, agent)
  function status(value: AgentStatus): void {
    agent.status = value
    events.emit('agent/status', { status: value })
  }
  return { agent, session, events, status, detach }
}

it('seeds the roster, reports only direct subagent lineage, and coalesces normal changes', async () => {
  const parent = await fixture()
  await fixture('private/path')
  parent.status('running')
  const pet = install()
  expect(last()?.items).toEqual([{
    sessionId: parent.agent.id, title: '#12345678', state: 'working', updatedAt: Date.now(), isSubagent: false,
  }])
  const child = await fixture('child', { origin: 'subagent', parentSession: parent.agent.id })
  await fixture('side', { origin: 'side', parentSession: parent.agent.id })
  vi.advanceTimersByTime(119)
  expect(snapshots).toHaveLength(1)
  vi.advanceTimersByTime(1)
  expect(last()?.items[1]).toMatchObject({ sessionId: 'child', parentSessionId: parent.agent.id, isSubagent: true })
  expect(last()?.items[2]).not.toHaveProperty('parentSessionId')
  expect(JSON.stringify(snapshots)).not.toContain('private-directory')
  await child.detach()
  pet.refresh()
  expect(last()?.items.map(row => row.sessionId)).toEqual([parent.agent.id, 'side'])
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps concurrent waits blocked through partial or unknown resumes, then returns to work', async () => {
  const { status, events } = await fixture()
  install()
  const a = brandString<AgentPauseId>('a')
  const b = brandString<AgentPauseId>('b')
  status('running')
  events.emit('agent/paused', { id: a })
  expect(state()).toBe('blocked')
  events.emit('agent/paused', { id: b })
  events.emit('agent/resumed', { id: a, cancelled: true })
  events.emit('agent/resumed', { id: a })
  vi.advanceTimersByTime(120)
  expect(state()).toBe('blocked')
  events.emit('agent/resumed', { id: b })
  vi.advanceTimersByTime(120)
  expect(state()).toBe('working')
  expect(snapshots).toHaveLength(3)
})

it('requires a final completed turn, not just running → idle, to publish done', async () => {
  const { status, session } = await fixture()
  const pet = install()
  status('running')
  status('idle')
  vi.advanceTimersByTime(120)
  expect(state()).toBe('idle')
  status('running')
  session.append('turn/start', { turn: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  session.append('turn/start', { turn: 2 })
  session.append('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  status('idle')
  vi.advanceTimersByTime(120)
  expect(snapshots.some(value => value.items.some(row => row.state === 'done'))).toBe(false)
  status('running')
  session.append('turn/start', { turn: 3 })
  session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
  status('idle')
  expect(state()).toBe('done')
  const completedAt = last()?.items[0]?.updatedAt
  vi.advanceTimersByTime(10_000)
  pet.refresh()
  expect(last()?.items[0]?.updatedAt).toBe(completedAt)
})

it('publishes failures promptly without leaking details, and clears them for the next run', async () => {
  const { events, status, session } = await fixture()
  install()
  status('running')
  session.append('turn/start', { turn: 1 })
  events.emit('agent/error', { turn: 1, step: 1, error: new Error('private failure') })
  expect(state()).toBe('error')
  session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { code: 'UNKNOWN', message: 'private failure' } } })
  status('idle')
  expect(state()).toBe('error')
  expect(JSON.stringify(snapshots)).not.toContain('private failure')
  expect(snapshots).toHaveLength(2)
  status('running')
  vi.advanceTimersByTime(120)
  expect(state()).toBe('working')
  session.append('turn/start', { turn: 2 })
  session.append('turn/end', { turn: 2, reason: { kind: 'max-tokens' } })
  status('idle')
  vi.advanceTimersByTime(120)
  expect(state()).toBe('idle')
})

function jobFixture(owner: SessionId) {
  const job: JobView = {
    owner, id: JobId('bash-abc'), kind: 'bash', label: 'private command', status: 'running',
    startedAt: 1, output: { total: 10, earliest: 0 },
  }
  let send!: JobEventListener
  const unsubscribe = vi.fn()
  const list = vi.fn(() => [job])
  ctx.provide('jobs', { list, events: { subscribe: (_filter: object, listener: JobEventListener) => {
    send = listener
    return unsubscribe
  } } } as never)
  const pet = install()
  return { send, job, pet, list, unsubscribe }
}

it.each(['failed', 'killed'] as const)('does not turn an unawaited %s job into success when the driver goes idle', async (result) => {
  const { agent, session, status } = await fixture()
  const { send, job } = jobFixture(agent.id)
  status('running')
  session.append('turn/start', { turn: 1 })
  const settle = () => send({ type: 'settled', job: { ...job, status: result }, cause: 'producer', awaited: false })
  if (result === 'killed') settle()
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  if (result === 'failed') settle()
  status('idle')
  vi.advanceTimersByTime(120)
  expect(state()).toBe(result === 'failed' ? 'error' : 'idle')
  expect(snapshots.some(value => value.items.some(row => row.state === 'done'))).toBe(false)
  status('running')
  session.append('turn/start', { turn: 2 })
  send({ type: 'registered', job })
  send({ type: 'settled', job: { ...job, status: 'failed' }, cause: 'producer', awaited: true })
  session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  status('idle')
  expect(state()).toBe('done')
})

it.each(['agent', 'job'])('keeps an existing %s error when a background job is killed while idle', async (source) => {
  const { agent, events } = await fixture()
  const { send, job } = jobFixture(agent.id)
  if (source === 'agent') events.emit('agent/error', { turn: 1, step: 0, error: 'failure' })
  else {
    const other = { ...job, id: JobId('bash-def') }
    send({ type: 'registered', job: other })
    send({ type: 'settled', job: { ...other, status: 'failed' }, cause: 'producer', awaited: false })
  }
  expect(state()).toBe('error')
  send({ type: 'settled', job: { ...job, status: 'killed' }, cause: 'kill', awaited: false })
  vi.advanceTimersByTime(120)
  expect(state()).toBe('error')
})

it('accounts for owned background work without sending output or projecting unowned jobs onto every session', async () => {
  const { agent } = await fixture()
  const { send, job, pet, list, unsubscribe } = jobFixture(agent.id)
  expect(state()).toBe('working')
  send({ type: 'settled', job: { ...job, status: 'completed' }, cause: 'producer', awaited: false })
  vi.advanceTimersByTime(120)
  expect(state()).toBe('idle')
  const { owner: _owner, ...unowned } = job
  send({ type: 'registered', job: unowned })
  send({ type: 'progress', job })
  expect(vi.getTimerCount()).toBe(0)
  send({ type: 'registered', job })
  vi.advanceTimersByTime(120)
  expect(state()).toBe('working')
  send({ type: 'settled', job: { ...job, status: 'failed' }, cause: 'producer', awaited: false })
  expect(state()).toBe('error')
  expect(list).toHaveBeenCalledOnce()
  expect(JSON.stringify(snapshots)).not.toContain('private command')
  await pet.dispose()
  expect(unsubscribe).toHaveBeenCalledOnce()
})

it('coalesces schedule invalidations, suppresses stale reads, and drains an outstanding read on disposal', async () => {
  const first = Promise.withResolvers<{ total: number }>()
  const pending = Promise.withResolvers<{ total: number }>()
  const list = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce({ total: 4 }).mockReturnValueOnce(pending.promise)
  ctx.provide('schedule', { list } as never)
  const pet = install()
  expect(list).toHaveBeenCalledWith({ active: true, limit: 1 })
  ctx.emit('schedule/changed')
  ctx.emit('schedule/changed')
  first.resolve({ total: 7 })
  await vi.advanceTimersByTimeAsync(120)
  expect(list).toHaveBeenCalledTimes(2)
  expect(snapshots.map(value => value.scheduledCount)).toEqual([0, 4])
  ctx.emit('schedule/changed')
  const disposal = pet.dispose()
  pending.resolve({ total: 9 })
  await disposal
  pet.refresh()
  ctx.emit('schedule/changed')
  expect(list).toHaveBeenCalledTimes(3)
  expect(snapshots).toHaveLength(2)
  expect(vi.getTimerCount()).toBe(0)
})

it('detaches on context teardown, cancelling queued work and ignoring late events', async () => {
  const { status, events } = await fixture()
  const pet = install()
  status('running')
  await ctx.fiber.dispose()
  events.emit('agent/error', { turn: 1, step: 1, error: 'late' })
  pet.refresh()
  vi.advanceTimersByTime(120)
  expect(snapshots).toHaveLength(1)
})
