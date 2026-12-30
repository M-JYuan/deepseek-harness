/** Layout in logical desktop coordinates. Keep the pet anchored when a panel opens. */
import { CELL_H, CELL_W } from '../pet-engine.ts'
import type { PetLayout, PetSurface } from '../pet-ipc.ts'

/** Fixed transparent surface covering either a settings panel or one bubble and the pet. */
export const PET_WINDOW = { width: 344, height: 408 }
interface Area { x: number; y: number; width: number; height: number }

/**
 * Wayland cannot sample the global pointer to pass through empty space. Fit the
 * native surface to the controls, independent of the compositor's last resize.
 * @param size - Configured cell height in logical pixels.
 * @param surface - The renderer's visible controls.
 * @returns Native size and local cell center with room for the drag handle.
 */
export function waylandPet(size: number, surface: PetSurface) {
  // 2px cell padding, plus the handle's 10px overhang. The bubble is 280×64
  // with a 4px margin and an 8px arrow gap; settings cover the cell, not the handle.
  const bounds = surface === 'settings' ? { width: 328, height: 406 }
    : surface === 'pet' ? { width: Math.ceil(size * CELL_W / CELL_H) + 4, height: size + 14 }
      : { width: 288, height: size + 88 }
  const layout: PetLayout = { x: bounds.width / 2, y: bounds.height - 12 - size / 2, below: false }
  return { bounds, layout }
}

/**
 * @param position - Saved center in screen coordinates, or null to use the bottom right corner.
 * @param work - Current monitor excluding docks and menu bars.
 * @param size - Height of a single pet cell.
 * @param snap - Snap while dragging, without trapping a slowly walking pet at the edge.
 * @returns Window origin and inner center; a dropped pet snaps to nearby edges.
 */
export function placePet(position: [number, number] | null, work: Area, size: number, snap = true) {
  const half = Math.ceil(size / 2)
  function anchor(start: number, length: number, wanted?: number) {
    const min = start + half + 4
    const max = start + length - half - 4
    if (wanted === undefined) return max - 28
    const margin = snap ? 10 : 0
    if (wanted <= min + margin) return min
    if (wanted >= max - margin) return max
    return Math.round(wanted)
  }
  const x = anchor(work.x, work.width, position?.[0])
  const y = anchor(work.y, work.height, position?.[1])
  const below = y - work.y < half + 78
  const left = Math.max(work.x, Math.min(work.x + work.width - PET_WINDOW.width, x - PET_WINDOW.width / 2))
  const top = Math.max(work.y, Math.min(work.y + work.height - PET_WINDOW.height, y - (below ? 196 : 212)))
  const layout: PetLayout = { x: x - left, y: y - top, below }
  return { left, top, layout, center: [x, y] as [number, number] }
}
