/** Animation timing, gaze and attention order for a Codex-format desktop companion. */
export const CELL_W = 192
/** Logical height of an atlas cell. */
export const CELL_H = 208
/** Number of frames per atlas row including padding. */
export const ATLAS_COLS = 8
/** The first nine rows contain the standard actions. */
export const MIN_ROWS = 9
/** Two additional rows provide sixteen gaze directions. */
export const LOOK_ROWS = 11

/** The renderer only receives non-content identifiers and activity. */
export interface PetSession {
  readonly sessionId: string
  readonly title: string
  readonly state: 'blocked' | 'error' | 'working' | 'done' | 'idle'
  readonly updatedAt: number
  readonly isSubagent: boolean
}

/** Review means the last completion has not yet been acknowledged. */
export type Mood = PetSession['state'] | 'review'
/** A temporary reaction never changes the session state. */
export type Reaction = 'hover' | 'poke' | 'stroke' | 'berry'
/** One tile in a transparent animation sheet. */
export interface Cell { row: number; col: number }

const trot = [120, 120, 120, 120, 120, 120, 120, 220]
const timing = [
  [1680, 660, 660, 840, 840, 1920], trot, trot, [140, 140, 140, 280], [140, 140, 140, 140, 280],
  [140, 140, 140, 140, 140, 140, 140, 240], [150, 150, 150, 150, 150, 260],
  [120, 120, 120, 120, 120, 220], [150, 150, 150, 150, 150, 280],
]
const periods = timing.map(frames => frames.reduce((sum, ms) => sum + ms, 0))
const loops = { idle: 0, working: 7, blocked: 6, done: 0, review: 8, error: 5 }
function frame(row: number, elapsed: number): Cell {
  const frames = timing[row]
  const duration = periods[row]
  if (!frames || !duration) return { row: 0, col: 0 }
  let at = Math.max(0, elapsed) % duration
  for (const [col, length] of frames.entries()) {
    if (at < length) return { row, col }
    at -= length
  }
  return { row, col: 0 }
}

/**
 * @param dx - Pointer displacement right from the pet in logical pixels.
 * @param dy - Pointer displacement down from the pet in logical pixels.
 * @returns Clockwise tile from twelve o'clock, or nothing inside the dead zone.
 */
export function gazeCell(dx: number, dy: number): Cell | undefined {
  if (dx * dx + dy * dy < 24 * 24) return undefined
  const index = (Math.round(Math.atan2(dx, -dy) * 8 / Math.PI) + 16) % 16
  return { row: 9 + Math.floor(index / 8), col: index % 8 }
}

/**
 * @param items - Current live roster.
 * @param seen - Acknowledged completions in this snapshot.
 * @returns Animation priority, independent of the selected bubble.
 */
export function aggregatePetMood(items: readonly PetSession[], seen: ReadonlySet<string>): Mood {
  for (const state of ['blocked', 'error', 'working'] as const) if (items.some(item => item.state === state)) return state
  if (items.some(item => item.state === 'done' && !seen.has(item.sessionId))) return 'review'
  return items.some(item => item.state === 'done') ? 'done' : 'idle'
}

/**
 * @param items - Current live roster.
 * @param seen - Completions already opened via the pet.
 * @returns Attention order: within a tier prefer children, then oldest alert or latest work.
 */
export function rankBubbleItems(items: readonly PetSession[], seen: ReadonlySet<string>): PetSession[] {
  const rank = { blocked: 0, error: 1, done: 2, working: 3, idle: 4 }
  return items.filter(item => item.state !== 'idle' && (item.state !== 'done' || !seen.has(item.sessionId)))
    .sort((a, b) => rank[a.state] - rank[b.state] || Number(b.isSubagent) - Number(a.isSubagent)
      || (a.state === 'working' ? b.updatedAt - a.updatedAt : a.updatedAt - b.updatedAt))
}

/** Monotonic animation clock. A change of mood interrupts gestures, not the reverse. */
export class PetAnimator {
  private mood: Mood = 'idle'
  private since = 0
  private nextGesture = 0
  private reaction: { row: number; start: number; end: number } | undefined

  /** @param action - Mouse or menu gesture. @param now - Milliseconds on the animation clock. */
  react(action: Reaction, now: number): void {
    if (action === 'hover' && ((this.mood !== 'idle' && this.mood !== 'done') || this.reaction !== undefined)) return
    const row = action === 'poke' ? 3 : 4
    const repeats = action === 'hover' ? 3 : 1
    this.reaction = { row, start: now, end: now + repeats * (periods[row] ?? 0) }
    this.nextGesture = 0
  }

  /**
   * @param now - Monotonic milliseconds.
   * @param mood - Aggregate task state.
   * @param motion - Left, still or right.
   * @param gaze - Optional directional cell from a compatible atlas.
   * @returns Current action tile.
   */
  sample(now: number, mood: Mood, motion: number, gaze?: Cell): Cell {
    if (mood !== this.mood) {
      this.mood = mood
      this.since = now
      this.reaction = undefined
      this.nextGesture = 0
    }
    if (motion !== 0) return frame(motion < 0 ? 2 : 1, now)
    if (this.reaction && now < this.reaction.end) return frame(this.reaction.row, now - this.reaction.start)
    this.reaction = undefined
    const elapsed = now - this.since
    if (mood === 'blocked' && elapsed < (periods[3] ?? 0)) return frame(3, elapsed)
    if (mood === 'review' && elapsed < (periods[4] ?? 0)) return frame(4, elapsed)
    if (mood === 'idle' || mood === 'done') {
      if (!this.nextGesture) this.nextGesture = now + 15_000 + Math.random() * 15_000
      if (now >= this.nextGesture) {
        this.react(Math.random() < 0.5 ? 'poke' : 'stroke', now)
        return this.sample(now, mood, motion)
      }
      if (gaze && (mood === 'idle' || (elapsed >= 30_000 && elapsed < 90_000))) return gaze
    }
    return frame(loops[mood], elapsed)
  }
}
