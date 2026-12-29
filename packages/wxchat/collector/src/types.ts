/** Shared declarations of the collector that Client code may import without loading Host Cordis types. */
import type {} from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The Python runtime, wxkit or the WeChat installation is missing. */
    'wxchat-collector/unavailable': Record<string, never>
    /** WeChat is running, so memory cannot be dumped for keys. */
    'wxchat-collector/wechat-running': Record<string, never>
    /** No message store has a key; keys must be acquired first. */
    'wxchat-collector/keys-missing': Record<string, never>
    /** The runtime failed or answered unexpectedly. */
    'wxchat-collector/failed': Record<string, never>
    /** Another acquisition or collection is active. */
    'wxchat-collector/busy': Record<string, never>
    /** The current connection is not the local owner. */
    'wxchat-collector/owner-required': Record<string, never>
  }
}
