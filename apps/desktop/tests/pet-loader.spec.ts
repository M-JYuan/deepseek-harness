/** Synthetic directory, validation and persistence cases for the optional pet. */
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { discoverPets, loadPet } from '../src/pet/loader.ts'
import { PetPreferences, petRequest } from '../src/pet/config.ts'

const builtin = join(import.meta.dirname, '../resources/pets')
const sheet = join(builtin, 'pink-fox', 'spritesheet.webp')
let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'dsh-pet-test-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })
async function external(id: string, spritesheetPath = 'spritesheet.webp') {
  const dir = join(root, id)
  await mkdir(dir)
  await writeFile(join(dir, 'pet.json'), JSON.stringify({ id, displayName: id, spritesheetPath }))
  return join(dir, 'spritesheet.webp')
}

async function externalGlb(id: string, modelPath = 'model.glb', bytes?: Buffer) {
  const dir = join(root, id)
  await mkdir(dir)
  await writeFile(join(dir, 'pet.json'), JSON.stringify({ id, displayName: id, modelPath }))
  const target = join(dir, 'model.glb')
  if (bytes) await writeFile(target, bytes)
  return target
}

function minimalGlb(): Buffer {
  const buf = Buffer.alloc(16)
  buf.write('glTF', 0, 'ascii')
  buf.writeUInt32LE(2, 4)
  buf.writeUInt32LE(16, 8)
  return buf
}

it('loads the packaged 3D fox, optional 2D atlas and external 3D GLB without filesystem URLs', async () => {
  await copyFile(sheet, await external('momo'))
  await externalGlb('fox3d', 'model.glb', minimalGlb())
  const entries = await discoverPets(builtin, root)
  expect(entries.map(e => [e.id, e.format, e.gazeEnabled, e.builtin])).toEqual([
    ['pink-fox', 'builtin-3d', true, true],
    ['fox3d', 'model-3d', true, false],
    ['momo', 'atlas-2d', true, false],
  ])
  expect(await loadPet(entries[0]!)).toMatch(/^data:image\/webp;base64,/u)
  expect(await loadPet(entries[1]!)).toMatch(/^data:model\/gltf-binary;base64,/u)
  expect(await loadPet(entries[2]!)).toBe(await loadPet(entries[0]!))
})

it('rejects duplicate ids, traversal, malformed or oversized assets and out-of-tree links', async () => {
  await copyFile(sheet, await external('pink-fox'))
  await external('relative', '../pink-fox/spritesheet.webp')
  await external('absolute', sheet)
  await writeFile(await external('invalid'), Buffer.alloc(32))
  const large = await external('large')
  await copyFile(sheet, large)
  await truncate(large, 20 * 1024 * 1024 + 1)
  const invalid = await readFile(sheet)
  invalid.writeUIntLE(300, 24, 3)
  await writeFile(await external('small'), invalid)
  await externalGlb('badglb', 'model.glb', Buffer.from('not-a-glb-header!!'))
  if (process.platform !== 'win32') await symlink(sheet, await external('escape'))
  expect((await discoverPets(builtin, root)).map(file => file.id)).toEqual(['pink-fox'])
})

it('recovers individual fields and serializes preference saves in request order', async () => {
  const prefs = new PetPreferences(root)
  const file = join(root, 'desktop', 'pet.json')
  const config = await prefs.read()
  expect(config).toMatchObject({ enabled: true, size: 112, notifications: false })
  await Promise.all([prefs.save({ ...config, size: 90 }), prefs.save({ ...config, size: 162 })])
  await prefs.drain()
  expect((await prefs.read()).size).toBe(162)
  if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600)
  await writeFile(file, '{"gaze":false,"size":-3}')
  expect(await prefs.read()).toMatchObject({ gaze: false, size: 112 })
  await writeFile(file, 'corrupt')
  expect(await prefs.read()).toEqual(config)
})

it('limits IPC to editable fields and bounded offsets and drafts', () => {
  for (const patch of [{ size: 60 }, { chatOpacity: 2 }, { petsDir: '/outside' }, { enabled: false }, { gaze: undefined }]) {
    expect(petRequest.safeParse({ kind: 'configure', patch }).success).toBe(false)
  }
  expect(petRequest.safeParse({ kind: 'configure', patch: { size: 200, gaze: false } }).success).toBe(true)
  expect(petRequest.safeParse({ kind: 'prompt', text: 'x'.repeat(2001) }).success).toBe(false)
  expect(petRequest.safeParse({ kind: 'drag', dx: Infinity, dy: 3 }).success).toBe(false)
})
