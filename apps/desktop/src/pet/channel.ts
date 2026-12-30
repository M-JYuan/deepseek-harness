/** Main's private, replaceable desktop pet channel on the existing Host IPC transport. */
import { z } from 'zod'
import type { DesktopPetStatusHostMessage, DesktopPetStatusMainMessage, DesktopPetStatusSnapshot } from '@deepseek-ai/dsh-desktop-host/types'
import type { DesktopHostChannel } from '../host-process.ts'

const STATUS = 'pet-status' satisfies DesktopPetStatusHostMessage['type']
const sessionId = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,255}$/)
const timestamp = z.int().nonnegative()
const item = z.strictObject({
  sessionId,
  parentSessionId: sessionId.exactOptional(),
  title: z.string(),
  state: z.enum(['blocked', 'error', 'working', 'done', 'idle']),
  updatedAt: timestamp,
  isSubagent: z.boolean(),
}).refine(row => row.title === `#${row.sessionId.slice(-8)}`)
  .refine(row => row.parentSessionId === undefined || (row.isSubagent && row.parentSessionId !== row.sessionId))
const statusMessage: z.ZodType<DesktopPetStatusHostMessage> = z.strictObject({
  type: z.literal(STATUS),
  snapshot: z.strictObject({
    items: z.array(item).refine(rows => new Set(rows.map(row => row.sessionId)).size === rows.length),
    scheduledCount: z.int().nonnegative(),
    updatedAt: timestamp,
  }),
})

/**
 * Claim pet messages without allowing a malformed or retired sender to affect the shell.
 * @param publish - Receives validated snapshots only from the most recently attached, live Host.
 * @returns A channel with a best-effort refresh request for that same Host.
 */
export function createPetStatusChannel(
  publish: (snapshot: DesktopPetStatusSnapshot) => void,
): DesktopHostChannel & { requestRefresh(): void } {
  let request: (() => void) | undefined
  return {
    requestRefresh() { request?.() },
    attach(child, host) {
      const live = (): boolean => child.connected && !host.stopping()
      const refresh = (): void => {
        if (!live()) return
        const message = { type: 'pet-status-request' } satisfies DesktopPetStatusMainMessage
        const onError = (): void => {
          if (request === refresh && live()) console.warn('Could not request desktop pet status')
        }
        try { child.send(message, (error) => { if (error !== null) onError() }) }
        catch { onError() }
      }
      request = refresh
      let latest = -1
      return (message) => {
        if (typeof message !== 'object' || message === null || !('type' in message) || message.type !== STATUS) return false
        if (request !== refresh || !live()) return true
        const parsed = statusMessage.safeParse(message)
        if (!parsed.success || parsed.data.snapshot.updatedAt < latest) return true
        latest = parsed.data.snapshot.updatedAt
        try { publish(parsed.data.snapshot) }
        catch { console.warn('Could not apply desktop pet status') }
        return true
      }
    },
  }
}
