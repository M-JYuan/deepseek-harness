/** Deployment configuration of the local collector. */
import z from '@deepseek-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'

/** Local runtime, dependency and deadline settings; every deployment-varying choice lives here. */
export interface Config {
  /** Python 3.10+ interpreter used to run the bundled `runtime/wx_export.py`. */
  pythonBin: string
  /** Replacement for the bundled runtime script; omit to use the packaged one. */
  runtimeScript?: string | undefined
  /** wxkit executable; omit to resolve `wxkit` from the scrubbed PATH or `WXKIT_BIN`. */
  wxkitBin?: string | undefined
  /** Absolute directory for keys, memory dumps, the decrypted mirror and collection shards. */
  workDir: string
  /** Extra `keys_found.json` files merged read-only after the workDir copy (workDir keys win). */
  keyFiles: string[]
  /** Directory for the decrypted plaintext mirror; defaults to `<workDir>/mirror`. */
  mirrorDir?: string | undefined
  /** Deadline for `status` and `list` runs. */
  statusTimeoutMs: number
  /** Deadline for one key acquisition or collection run. */
  collectTimeoutMs: number
  /** Managed process termination grace period. */
  graceMs: number
  /** Maximum retained runtime diagnostic bytes. */
  maxLogBytes: number
  /** Absolute directory that exports may be written into; created on first use. */
  exportRoot: string
}

/** Validate deployment-varying runtime choices at plugin activation. */
export const Config: z<Partial<Config>, Config> = z.object({
  pythonBin: z.string().min(1).default('python3'),
  runtimeScript: z.union([z.string().min(1), z.const(undefined)]),
  wxkitBin: z.union([z.string().min(1), z.const(undefined)]),
  workDir: z.string().min(1).required(),
  keyFiles: z.array(z.string().min(1)).default([]),
  mirrorDir: z.union([z.string().min(1), z.const(undefined)]),
  statusTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(30_000),
  collectTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(1_800_000),
  graceMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(5_000),
  maxLogBytes: z.number().min(1_024).default(65_536),
  exportRoot: z.string().min(1).default('~/微信聊天导出'),
})
