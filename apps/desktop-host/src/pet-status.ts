/** Event-driven, process-local activity summaries for Electron's desktop pet. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentPauseId } from '@deepseek-ai/dsh-agent'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-schedule'
import type { DesktopPetSessionItem, DesktopPetSessionState, DesktopPetStatusSnapshot } from './types.ts'

// Custom agents can supply their own IDs. Do not forward paths or free-form text.
const safeId = /^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,255}$/

interface Activity {
  readonly agent: Agent
  readonly pauses: Set<AgentPauseId>
  readonly jobs: Set<JobId>
  outcome: 'idle' | 'error' | 'done'
  jobFailure: 'error' | 'cancelled' | undefined
  updatedAt: number
}

function stateOf(activity: Activity): DesktopPetSessionState {
  if (activity.pauses.size > 0) return 'blocked'
  if (activity.outcome === 'error' || activity.jobFailure === 'error') return 'error'
  if (activity.agent.status === 'running' || activity.jobs.size > 0) return 'working'
  if (activity.jobFailure === 'cancelled') return 'idle'
  return activity.outcome
}

function summary(activity: Activity): DesktopPetSessionItem {
  const { agent, updatedAt } = activity
  const { origin, parentSession } = agent.session.header
  const isSubagent = origin === 'subagent'
  const hasParent = isSubagent && parentSession !== undefined && parentSession !== agent.id && safeId.test(parentSession)
  // User-supplied titles and automatic titles can both repeat prompt text.
  return {
    sessionId: agent.id,
    ...hasParent ? { parentSessionId: parentSession } : {},
    title: `#${agent.id.slice(-8)}`,
    isSubagent, state: stateOf(activity), updatedAt,
  }
}

/**
 * Observe live agents and their owned jobs without opening sessions or reading their histories.
 * @param ctx - Booted Host context; disposal also stops observation and drains any schedule read.
 * @param publish - Receives an initial replacement, coalesced changes and immediate attention or completion updates.
 * @returns Refresh the current snapshot on request or detach all listeners and cancel pending publication.
 */
export function installDesktopPetStatus(
  ctx: Context, publish: (snapshot: DesktopPetStatusSnapshot) => void,
): { refresh(): void; dispose(): Promise<void> } {
  const agents = new Map<Agent['id'], Activity>()
  const jobs = ctx.get('jobs')
  let scheduledCount = 0
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined

  function refresh(): void {
    if (closed) return
    clearTimeout(timer)
    timer = undefined
    const items = Array.from(agents.values(), summary)
    try { publish({ items, scheduledCount, updatedAt: Date.now() }) }
    catch { ctx.logger('desktop-pet').warn('Could not publish desktop pet status') }
  }

  function changed(activity?: Activity): void {
    if (closed) return
    if (activity !== undefined) {
      activity.updatedAt = Date.now()
      const state = stateOf(activity)
      if (state === 'blocked' || state === 'error' || state === 'done') { refresh(); return }
    }
    clearTimeout(timer)
    timer = setTimeout(refresh, 120)
    timer.unref()
  }

  function track(agent: Agent): void {
    if (!safeId.test(agent.id)) return
    const owned = new Set<JobId>()
    for (const job of jobs?.list(agent.id) ?? []) {
      if (job.owner === agent.id && (job.status === 'running' || job.status === 'stopping')) owned.add(job.id)
    }
    agents.set(agent.id, { agent, pauses: new Set(), jobs: owned, outcome: 'idle', jobFailure: undefined, updatedAt: Date.now() })
  }

  function current(agent: Agent): Activity | undefined {
    const activity = agents.get(agent.id)
    return activity?.agent === agent ? activity : undefined
  }

  // A change during a read invalidates that result and requests just one more read.
  let reading: Promise<void> | undefined
  let invalidated = false
  function readSchedule(): void {
    if (closed) return
    if (reading !== undefined) { invalidated = true; return }
    const schedule = ctx.get('schedule')
    if (schedule === undefined) return
    reading = schedule.list({ active: true, limit: 1 }).then(({ total }) => {
      if (closed || invalidated || scheduledCount === total) return
      scheduledCount = total
      changed()
    }, () => {
      if (!closed) ctx.logger('desktop-pet').warn('Could not refresh scheduled task count')
    }).finally(() => {
      reading = undefined
      if (invalidated) { invalidated = false; readSchedule() }
    })
  }

  const dispose = ctx.effect(function* () {
    yield async () => { await reading }
    const global = { global: true }
    yield ctx.on('agent/created', ({ agent }) => { track(agent); changed() }, global)
    yield ctx.on('agent/disposed', ({ agent }) => {
      if (current(agent) === undefined) return
      agents.delete(agent.id)
      changed()
    }, global)
    yield ctx.on('agent/status', ({ agent, status }) => {
      const activity = current(agent)
      if (activity === undefined) return
      if (status === 'running') {
        activity.outcome = 'idle'
        activity.jobFailure = undefined
      } else if (activity.outcome === 'error' || activity.jobFailure === 'error') return
      changed(activity)
    }, global)
    yield ctx.on('agent/paused', ({ agent, id }) => {
      const activity = current(agent)
      if (activity === undefined) return
      const wasBlocked = activity.pauses.size > 0
      activity.pauses.add(id)
      if (!wasBlocked) changed(activity)
    }, global)
    yield ctx.on('agent/resumed', ({ agent, id }) => {
      const activity = current(agent)
      if (activity?.pauses.delete(id) && activity.pauses.size === 0) changed(activity)
    }, global)
    yield ctx.on('agent/error', ({ agent }) => {
      const activity = current(agent)
      if (activity === undefined) return
      activity.outcome = 'error'
      changed(activity)
    }, global)
    // A single running interval can span several turns. Only its final, successful
    // turn may announce completion when the driver and owned jobs are both idle.
    yield ctx.on('session/event', (session, event) => {
      if (event.type !== 'turn/start' && event.type !== 'turn/end') return
      const activity = agents.get(session.id)
      if (activity === undefined || activity.agent.session !== session) return
      if (event.type === 'turn/start') { activity.outcome = 'idle'; return }
      if (activity.outcome === 'error') return
      const { kind } = event.data.reason
      if (kind === 'error') { activity.outcome = 'error'; changed(activity) }
      else activity.outcome = kind === 'completed' ? 'done' : 'idle'
    }, global)
    if (jobs !== undefined) yield jobs.events.subscribe({ owners: 'all' }, (event) => {
      if (event.type !== 'registered' && event.type !== 'settled') return
      const { job } = event
      if (job.owner === undefined) return
      const activity = agents.get(job.owner)
      if (activity === undefined) return
      if (event.type === 'registered') {
        if (activity.agent.status === 'idle' && activity.outcome === 'done') activity.outcome = 'idle'
        activity.jobs.add(job.id)
      } else if (event.type === 'settled') {
        if (!activity.jobs.delete(job.id)) return
        // A foreground waiter owns the result. Uncollected failures belong to
        // the whole run, including the interval between turn/end and idle.
        if (!event.awaited && job.status === 'failed') activity.jobFailure = 'error'
        if (!event.awaited && job.status === 'killed') activity.jobFailure ??= 'cancelled'
      }
      changed(activity)
    })
    yield ctx.on('schedule/changed', readSchedule, global)
    yield () => {
      closed = true
      clearTimeout(timer)
      agents.clear()
    }
    for (const agent of ctx.get('agents')?.list() ?? []) track(agent)
    refresh()
    readSchedule()
  }, 'desktop-host: pet status')
  return { refresh, dispose }
}
