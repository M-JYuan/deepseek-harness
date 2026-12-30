/** Device-local preferences for the pet, separate from update and account settings. */
import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type { PetConfig, PetOptions, PetRequest } from '../pet-ipc.ts'

const options = z.strictObject({
  pet: z.string().min(1).max(120), size: z.int().min(64).max(240), notifications: z.boolean(),
  notificationSound: z.boolean(), gaze: z.boolean(), clickThrough: z.boolean(), chatOpen: z.boolean(),
  chatOpacity: z.number().min(0.3).max(1), wanderMode: z.enum(['off', 'wander', 'follow']),
}) satisfies z.ZodType<PetOptions>
const schema = options.extend({ enabled: z.boolean(), petsDir: z.string().refine(isAbsolute).nullable(),
  position: z.tuple([z.int(), z.int()]).nullable(), affection: z.int().min(0).max(9999) })
const defaults: PetConfig = {
  enabled: true, petsDir: null, pet: 'pink-fox', size: 112, position: null, notifications: false, notificationSound: false,
  gaze: true, clickThrough: false, chatOpen: true, chatOpacity: 0.78, wanderMode: 'off', affection: 0,
}

/** Only the native chooser can change the directory; no caller can supply a file or notification body. */
export const petRequest: z.ZodType<PetRequest> = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('input'), capture: z.boolean() }),
  z.strictObject({ kind: z.literal('surface'), surface: z.enum(['pet', 'bubble', 'ask', 'settings']) }),
  z.strictObject({ kind: z.literal('drag'), dx: z.int().min(-16384).max(16384), dy: z.int().min(-16384).max(16384) }),
  z.strictObject({ kind: z.literal('session'), id: z.string().min(1).max(256) }),
  z.strictObject({ kind: z.literal('prompt'), text: z.string().trim().min(1).max(2000) }),
  z.strictObject({ kind: z.literal('configure'), patch: z.record(z.string(), z.unknown()).transform((patch, ctx) => {
    const result: Partial<PetOptions> = {}
    for (const [key, value] of Object.entries(patch)) {
      const field = Object.hasOwn(options.shape, key) && options.shape[key as keyof PetOptions].safeParse(value)
      if (!field || !field.success) { ctx.addIssue({ code: 'custom', message: 'Invalid pet preference' }); return z.NEVER }
      Object.assign(result, { [key]: field.data })
    }
    return result
  }) }),
  z.strictObject({
    kind: z.enum([
      'dragStart', 'savePosition', 'resetPosition', 'choose', 'defaultDirectory',
      'focus', 'menu', 'affection', 'hide', 'invalidAsset', 'fetch',
    ]),
  }),
])

/** Serializes atomic writes and recovers valid individual fields from stale preferences. */
export class PetPreferences {
  private pending = Promise.resolve()
  private readonly path: string
  /** @param userData - Electron's local app data directory. */
  constructor(userData: string) { this.path = join(userData, 'desktop', 'pet.json') }

  /** @returns Valid preferences, preserving defaults for missing or corrupt fields. */
  async read(): Promise<PetConfig> {
    const config = { ...defaults }
    try {
      const raw: unknown = JSON.parse(await readFile(this.path, 'utf8'))
      if (raw && typeof raw === 'object') {
        for (const [key, validator] of Object.entries(schema.shape)) {
          const result = validator.safeParse(Reflect.get(raw, key))
          if (result.success) Object.assign(config, { [key]: result.data })
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Desktop pet: preferences unavailable; using defaults')
    }
    return config
  }

  /** @param config - Current settings snapshot. @returns Completion of the corresponding write. */
  save(config: PetConfig): Promise<void> {
    const data = `${JSON.stringify(config, null, 2)}\n`
    const write = this.pending.then(() => writeFileAtomic(this.path, data, { mode: 0o600, dirMode: 0o700 }))
    this.pending = write.catch(() => { console.warn('Desktop pet: preferences not saved') })
    return write
  }

  /** @returns Completion of all queued writes, including the final position. */
  drain(): Promise<void> { return this.pending }
}
