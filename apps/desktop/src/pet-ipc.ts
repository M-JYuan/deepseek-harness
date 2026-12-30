/** Private messages for the standalone, sandboxed pet window. */
import type { DesktopLocale } from './locale.ts'
import type { PetSession } from './pet-engine.ts'

/** Channels shared only between Main and the companion preload. */
export const PET_IPC = {
  getState: 'dsh-desktop:pet-state', request: 'dsh-desktop:pet-request', stateChanged: 'dsh-desktop:pet-changed',
  cursorUpdate: 'dsh-desktop:pet-cursor', actionTrigger: 'dsh-desktop:pet-action',
} as const

/** Editable subset of preferences. Filesystem paths and window movement stay in Main. */
export interface PetOptions {
  pet: string
  size: number
  notifications: boolean
  notificationSound: boolean
  gaze: boolean
  clickThrough: boolean
  chatOpen: boolean
  chatOpacity: number
  wanderMode: 'off' | 'wander' | 'follow'
}
/** Local state saved in the desktop userData directory. */
export interface PetConfig extends PetOptions {
  enabled: boolean
  petsDir: string | null
  position: [number, number] | null
  affection: number
}
/** Rendering format of a discovered pet entry. */
export type PetFormat = 'builtin-3d' | 'model-3d' | 'atlas-2d'
/** Safe presentation of a discovered manifest. */
export interface PetCatalogEntry { id: string; displayName: string; builtin: boolean; gazeEnabled: boolean; format: PetFormat }
/** Alignment of the pet's bounding cell within the transparent window. */
export interface PetLayout { x: number; y: number; below: boolean }
/** Public preferences, live roster and rendering data. The asset is only resent when changed. */
export interface PetRendererState {
  options: PetOptions
  affection: number
  customDirectory: boolean
  catalog: PetCatalogEntry[]
  asset?: string
  assetFormat: PetFormat
  layout: PetLayout
  mainActive: boolean
  items: readonly PetSession[]
  seen: string[]
  scheduledCount: number
  locale: DesktopLocale['id']
  wayland: boolean
  error: 'load' | 'save' | null
}
/** Pointer position relative to the pet viewport, plus smooth 2D travel velocity and play states. */
export interface PetCursor {
  x: number
  y: number
  motion: number
  vx: number
  vy: number
  speed: number
  dragging?: boolean
  flinging?: boolean
  fetchPhase?: 'toss' | 'chase' | 'catch' | 'return'
  toyX?: number
  toyY?: number
}
/** Native menu and tray actions. */
export type PetAction = 'ask' | 'settings' | 'berry' | 'stroke' | 'dance' | 'spin' | 'charm' | 'fetch' | 'nap'
/** Visible controls, not arbitrary native window dimensions. */
export type PetSurface = 'pet' | 'bubble' | 'ask' | 'settings'
/** Validated on arrival in Main. */
export type PetRequest =
  | { kind: 'input'; capture: boolean }
  | { kind: 'surface'; surface: PetSurface }
  | { kind: 'drag'; dx: number; dy: number }
  | { kind: 'configure'; patch: Partial<PetOptions> }
  | { kind: 'session'; id: string }
  | { kind: 'prompt'; text: string }
  | { kind: 'dragStart' | 'savePosition' | 'resetPosition' | 'choose' | 'defaultDirectory' | 'focus' | 'menu' | 'affection' | 'hide' | 'invalidAsset' | 'fetch' }
/** The companion has no product API, Node access, or arbitrary IPC. */
export interface PetWindowBridge {
  initial(): Promise<PetRendererState>
  send(request: PetRequest): void
  state(listener: (state: PetRendererState) => void): () => void
  cursor(listener: (cursor: PetCursor) => void): () => void
  action(listener: (action: PetAction) => void): () => void
}
