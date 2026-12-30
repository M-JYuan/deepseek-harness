/** Headless motion, attention order and multi-display positioning. */
import { expect, it } from 'vitest'
import { aggregatePetMood, gazeCell, PetAnimator, rankBubbleItems, type PetSession } from '../src/pet-engine.ts'
import { placePet } from '../src/pet/position.ts'

it('maps sixteen clockwise directions from north, ignoring small movements', () => {
  expect(gazeCell(23, 0)).toBeUndefined()
  for (let i = 0; i < 16; i++) {
    const angle = i * Math.PI / 8
    expect(gazeCell(100 * Math.sin(angle), -100 * Math.cos(angle))).toEqual({ row: i < 8 ? 9 : 10, col: i % 8 })
  }
})

it('times a blink loop, three hover jumps, head pats, treats and directional drags', () => {
  const pet = new PetAnimator()
  expect(pet.sample(1679, 'idle', 0)).toEqual({ row: 0, col: 0 })
  expect(pet.sample(1680, 'idle', 0).col).toBe(1)
  pet.react('hover', 2000)
  expect(pet.sample(4519, 'idle', 0)).toEqual({ row: 4, col: 4 })
  expect(pet.sample(4520, 'idle', 0).row).toBe(0)
  pet.react('stroke', 5000)
  expect(pet.sample(5100, 'idle', 0).row).toBe(4)
  pet.react('poke', 5300)
  expect(pet.sample(5400, 'idle', 0).row).toBe(3)
  pet.react('berry', 5500)
  expect(pet.sample(5600, 'idle', 0).row).toBe(4)
  expect(pet.sample(5800, 'idle', -1).row).toBe(2)
  expect(pet.sample(6000, 'idle', 1).row).toBe(1)
  expect(pet.sample(6450, 'idle', 0, gazeCell(0, -100))).toEqual({ row: 9, col: 0 })
})

it('interrupts play for approval and transitions between waiting, work, failure and review', () => {
  const pet = new PetAnimator()
  pet.react('hover', 5)
  expect(pet.sample(10, 'blocked', 0).row).toBe(3)
  expect(pet.sample(710, 'blocked', 0).row).toBe(6)
  expect(pet.sample(720, 'working', 0).row).toBe(7)
  expect(pet.sample(760, 'error', 0).row).toBe(5)
  expect(pet.sample(900, 'review', 0).row).toBe(4)
  expect(pet.sample(1740, 'review', 0).row).toBe(8)
  expect(pet.sample(1900, 'done', 0).row).toBe(0)
})

it('prioritizes work for animation but unread results for the bubble, preserving subagent priority', () => {
  const item = (state: PetSession['state'], sessionId: string, isSubagent = false): PetSession =>
    ({ state, sessionId, isSubagent, title: sessionId, updatedAt: 123 })
  const done = item('done', 'd')
  const work = item('working', 'w')
  const child = item('working', 'c', true)
  const error = item('error', 'e')
  const waiting = item('blocked', 'b')
  const seen = new Set<string>()
  expect(aggregatePetMood([work, done], seen)).toBe('working')
  expect(aggregatePetMood([work, error], seen)).toBe('error')
  expect(aggregatePetMood([error, waiting], seen)).toBe('blocked')
  expect(aggregatePetMood([done], seen)).toBe('review')
  expect(rankBubbleItems([work, done, error, waiting, child], seen)).toEqual([waiting, error, done, child, work])
  seen.add('d')
  expect(rankBubbleItems([work, done], seen)).toEqual([work])
  expect(aggregatePetMood([done], seen)).toBe('done')
  expect(aggregatePetMood([], seen)).toBe('idle')
})

it('keeps a pet on the selected display and flips the bubble near its top edge', () => {
  const area = { x: -1920, y: 30, width: 1920, height: 1000 }
  const top = placePet([-9999, -1000], area, 240)
  expect(top.center).toEqual([-1796, 154])
  expect(top.layout.below).toBe(true)
  const bottom = placePet(null, area, 112)
  expect(bottom.layout.below).toBe(false)
  expect(bottom.top + bottom.layout.y).toBe(bottom.center[1])
  expect(bottom.left + bottom.layout.x).toBe(bottom.center[0])
})
