/** Shared archive service for the owner-facing panel and opt-in read tools. */
import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { Archive } from './archive.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Local workbench state, never mounted on the client. */
    wxchatHub: WxchatHub
  }
}

interface Config {
  /** Directory holding the archive's `hub.sqlite`. */
  dataRoot: string
}

/** A single archive connection. Model access must be re-enabled after a host restart. */
export default class WxchatHub extends Service {
  /** The web bundle supplies a dedicated subdirectory of the Harness home. */
  static Config: z<Config> = z.object({ dataRoot: z.string().required() })
  /** Owner of the local query and import transactions. */
  readonly archive: Archive
  /** Consent applies only to this running host and can be withdrawn at any time. */
  aiEnabled: boolean = false

  constructor(ctx: Context, config: Config) {
    super(ctx, 'wxchatHub')
    this.archive = new Archive(config.dataRoot)
    ctx.effect(() => () => { this.archive.close() }, 'wxchat: close local index')
  }
}
