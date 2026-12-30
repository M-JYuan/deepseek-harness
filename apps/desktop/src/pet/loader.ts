/** Bounded, local-only pet discovery supporting built-in 3D, external GLB 3D, and Codex 2D atlases. */
import { open, opendir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { z } from 'zod'
import { ATLAS_COLS, CELL_H, CELL_W, LOOK_ROWS, MIN_ROWS } from '../pet-engine.ts'
import type { PetCatalogEntry, PetFormat } from '../pet-ipc.ts'

const manifest = z.object({
  id: z.string().trim().min(1).max(120),
  displayName: z.string().trim().min(1).max(64),
  spritesheetPath: z.string().min(1).max(512).default('spritesheet.webp'),
  modelPath: z.string().min(1).max(512).optional(),
})
const maxAtlasBytes = 20 * 1024 * 1024
const maxModelBytes = 25 * 1024 * 1024

/** Local path stays in Main and is revalidated before the actual asset read. */
export interface PetFile extends PetCatalogEntry { directory: string }

function validateGlb(header: Buffer) {
  if (header.length < 12) throw new Error('Truncated GLB model')
  if (header.toString('ascii', 0, 4) !== 'glTF' || header.readUInt32LE(4) !== 2) throw new Error('Expected binary glTF 2.0 (.glb)')
  return { mime: 'model/gltf-binary', gazeEnabled: true, format: 'model-3d' as PetFormat }
}

function atlas(header: Buffer) {
  if (header.length < 30) throw new Error('Truncated pet image')
  let width: number
  let height: number
  let mime = 'image/webp'
  if (header.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) && header.toString('ascii', 12, 16) === 'IHDR') {
    mime = 'image/png'
    width = header.readUInt32BE(16)
    height = header.readUInt32BE(20)
  } else if (header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP') {
    switch (header.toString('ascii', 12, 16)) {
      case 'VP8X':
        if (header.readUInt8(20) & 2) throw new Error('Animated WebP is not an atlas')
        width = header.readUIntLE(24, 3) + 1
        height = header.readUIntLE(27, 3) + 1
        break
      case 'VP8L':
        if (header[20] !== 0x2f) throw new Error('Invalid lossless WebP')
        width = (header.readUInt16LE(21) & 0x3fff) + 1
        height = ((header.readUInt32LE(21) >>> 14) & 0x3fff) + 1
        break
      case 'VP8 ':
        if (header.readUIntLE(23, 3) !== 0x2a019d) throw new Error('Invalid WebP')
        width = header.readUInt16LE(26) & 0x3fff
        height = header.readUInt16LE(28) & 0x3fff
        break
      default: throw new Error('Unsupported WebP')
    }
  } else throw new Error('Expected WebP or PNG')
  const rows = height / CELL_H
  if (width !== CELL_W * ATLAS_COLS || !Number.isInteger(rows) || rows < MIN_ROWS || rows > 32) throw new Error('Invalid atlas size')
  return { mime, gazeEnabled: rows >= LOOK_ROWS, format: 'atlas-2d' as PetFormat }
}

async function readInside(root: string, name: string, limit: number, headerOnly = false) {
  if (isAbsolute(name) || name.split(/[\\/]/u).includes('..')) throw new Error('Invalid pet file path')
  const path = await realpath(join(root, name))
  const rel = relative(root, path)
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) throw new Error('Pet file outside directory')
  const info = await stat(path)
  if (!info.isFile() || info.size > limit) throw new Error('Invalid pet file')
  const file = await open(path, 'r')
  try {
    const current = await file.stat()
    if (current.ino !== info.ino || current.dev !== info.dev || current.size !== info.size) throw new Error('Pet file changed')
    const data = Buffer.alloc(headerOnly ? Math.min(32, info.size) : info.size)
    let start = 0
    while (start < data.length) {
      const { bytesRead } = await file.read(data, start, data.length - start, start)
      if (!bytesRead) throw new Error('Incomplete pet file')
      start += bytesRead
    }
    return data
  } finally { await file.close() }
}

async function readPet(directory: string, headerOnly: boolean, builtin: boolean) {
  const root = await realpath(directory)
  const meta = manifest.parse(JSON.parse((await readInside(root, 'pet.json', 64 * 1024)).toString('utf8')))
  if (meta.modelPath !== undefined) {
    const data = await readInside(root, meta.modelPath, maxModelBytes, headerOnly)
    return { ...validateGlb(data), data, id: meta.id, displayName: meta.displayName }
  }
  const data = await readInside(root, meta.spritesheetPath, maxAtlasBytes, headerOnly)
  const checked = atlas(data)
  const format: PetFormat = builtin && meta.id === 'pink-fox' ? 'builtin-3d' : checked.format
  return { ...checked, format, data, id: meta.id, displayName: meta.displayName }
}

/**
 * @param resources - App's packaged resources/pets folder.
 * @param custom - Explicit root directory, otherwise the Codex default.
 * @returns Valid built-in and external choices, with the built-in id reserved.
 */
export async function discoverPets(resources: string, custom: string | null): Promise<PetFile[]> {
  const catalog = new Map<string, PetFile>()
  const external = custom ?? join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'pets')
  for (const [root, builtin] of [[resources, true], [external, false]] as const) {
    try {
      const entries = await opendir(root)
      let scanned = 0
      for await (const entry of entries) {
        if (++scanned > 256) break
        if (!entry.isDirectory()) continue
        const directory = join(root, entry.name)
        try {
          const { id, displayName, gazeEnabled, format } = await readPet(directory, true, builtin)
          if (!catalog.has(id) && (builtin || id !== 'pink-fox')) {
            catalog.set(id, { directory, id, displayName, gazeEnabled, format, builtin })
          }
        } catch { /* A malformed optional pet must not obscure the remaining choices. */ }
      }
    } catch (error) {
      if (builtin || custom !== null) console.warn('Desktop pet: cannot list pet directory', (error as NodeJS.ErrnoException).code)
    }
  }
  return [...catalog.values()].sort((a, b) => Number(b.builtin) - Number(a.builtin) || a.displayName.localeCompare(b.displayName))
}

/**
 * @param pet - Entry selected from Main's catalog, never a renderer-provided path.
 * @returns A validated inline asset (WebP/PNG fallback or GLB binary); no local path or remote URL enters the renderer.
 */
export async function loadPet(pet: PetFile): Promise<string> {
  const asset = await readPet(pet.directory, false, pet.builtin)
  if (asset.id !== pet.id || asset.gazeEnabled !== pet.gazeEnabled || asset.format !== pet.format) {
    throw new Error('Pet changed since discovery')
  }
  return `data:${asset.mime};base64,${asset.data.toString('base64')}`
}
