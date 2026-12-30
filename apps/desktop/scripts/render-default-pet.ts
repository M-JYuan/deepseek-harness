/** Animate the supplied plush portrait with a continuous mesh; no external renderer is needed at runtime. */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const source = fileURLToPath(new URL('./pet-portrait.png', import.meta.url))
const destination = fileURLToPath(new URL('../resources/pets/pink-fox', import.meta.url))
const side = 225
const width = 192
const height = 208
const columns = 8
const rows = 11
const clamp = (x: number) => Math.min(1, Math.max(0, x))
const smooth = (x: number) => clamp(x) ** 2 * (3 - 2 * clamp(x))

// Only the contiguous white studio backdrop is transparent. Preserve white face, paws and belly.
async function cutout(photo: string) {
  const { data, info } = await sharp(photo).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  if (info.width !== side || info.height !== side) throw new Error('Expected a 225 × 225 source portrait')
  const queue = [0]
  const visited = new Set<number>()
  while (queue.length > 0) {
    const i = queue.pop()!
    if (i < 0 || i >= side * side || visited.has(i)) continue
    visited.add(i)
    const p = i * 4
    const darkness = 255 - Math.min(data[p]!, data[p + 1]!, data[p + 2]!)
    if (darkness > 22) continue
    const alpha = smooth((darkness - 5) / 17)
    data[p + 3] = Math.round(255 * alpha)
    for (let c = 0; c < 3; c++) data[p + c] = Math.max(0, 255 - Math.round((255 - data[p + c]!) / Math.max(0.14, alpha)))
    if (darkness < 17) queue.push(i - side, i + side, i - 1, i + 1)
  }
  await sharp(data, { raw: { width: side, height: side, channels: 4 } }).png().toFile(source)
}

function pose(row: number, col: number) {
  const count = [6, 8, 8, 4, 5, 8, 6, 6, 6, 8, 8][row]!
  const t = col % count
  const phase = t * 2 * Math.PI / count
  const beat = Math.sin(phase)
  const stride = row === 1 || row === 2 || row === 7
  const bounce = row === 4 ? [0, 10, 19, 11, 0][t]! : 0
  const angle = ((row - 9) * 8 + col) * Math.PI / 8
  const lookX = row >= 9 ? Math.sin(angle) : Number(row === 1) - Number(row === 2)
  const lookY = row >= 9 ? -Math.cos(angle) : -Number(row === 6) * 0.65
  const lift = stride ? 7 * Math.abs(beat) : bounce
  let tilt = lookX * 0.075
  if (row === 3 || row === 6) tilt = 0.055 + beat * 0.075
  if (row === 5) tilt = -0.095 + beat * 0.04
  if (row === 8) tilt = beat * 0.075
  let squash = row < 9 ? beat * 0.016 : 0
  if (row === 4) squash = [-0.085, 0.025, 0.005, 0.03, -0.06][t]!
  if (row === 5) squash -= 0.065
  return { beat, stride, lift, lookX, lookY, tilt, squash, wave: row === 3 ? [12, 28, 10, 26][t]! : 0,
    blink: (row === 0 && t === 4) || (row === 4 && t === 2) || (row === 5 && t === 3),
    swing: row < 9 ? Math.cos(phase) : 0 }
}

function frame(pixels: Buffer, row: number, col: number) {
  const p = pose(row, col)
  const output = Buffer.alloc(width * height * 4)
  const scale = 0.814
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = (x - 96) / (scale * (1 - p.squash * 0.45)) + 113
      const v = (y - 199 + p.lift) / (scale * (1 + p.squash)) + 218
      const head = smooth((125 - v) / 30) * smooth((u - 56) / 30) * smooth((196 - u) / 24)
      const ear = smooth((55 - v) / 43)
      const arm = smooth((Math.abs(u - 124) - 28) / 45) * smooth((158 - v) / 34) * smooth((v - 39) / 40)
      const tail = smooth((85 - u) / 60) * smooth((v - 46) / 34)
      const foot = smooth((v - 150) / 42)
      const sign = u < 120 ? -1 : 1
      let sx = u + head * ((v - 75) * p.tilt - p.lookX * 4) - sign * ear * (p.beat * 5 + Number(row === 5) * 10)
      let sy = v - head * ((u - 120) * p.tilt + p.lookY * 4) - tail * p.swing * 10
      sy += arm * (u > 120 ? p.wave : 0) + arm * (row === 4 ? p.lift * 0.6 : 0)
      if (p.stride) {
        sy += (arm * 10 - foot * 9) * sign * p.beat
        sx += foot * p.swing * 4
      }
      if (row === 5) sy -= arm * 12 + ear * 8
      if (row === 6) sy += arm * (8 + 3 * p.swing)
      if (row === 8) sy += arm * (9 + 8 * p.beat)
      const ex = sx < 125 ? 109 : 141
      const ey = sx < 125 ? 77 : 75
      const eye = smooth((14 - Math.hypot(sx - ex, sy - ey)) / 7)
      const arc = Math.abs(sy - ey + 1.8 - ((sx - ex) / 3.4) ** 2)
      const lid = p.blink ? smooth((2.3 - arc) / 1.2) * smooth((7 - Math.abs(sx - ex)) / 2) : 0
      sx -= p.lookX * 2.4 * eye
      sy -= p.lookY * 2.1 * eye
      if (p.blink && eye > 0) sy += Math.tanh((sy - ey) * 1.7) * eye * 7.6
      if (sx < 0 || sy < 0 || sx >= side - 1 || sy >= side - 1) continue
      const ix = Math.floor(sx)
      const iy = Math.floor(sy)
      const dx = sx - ix
      const dy = sy - iy
      const start = (iy * side + ix) * 4
      const bottom = start + side * 4
      for (let c = 0; c < 4; c++) {
        const a = start + c
        const b = bottom + c
        const color = (pixels[a]! * (1 - dx) + pixels[a + 4]! * dx) * (1 - dy)
          + (pixels[b]! * (1 - dx) + pixels[b + 4]! * dx) * dy
        const shading = c === 3 ? 0 : lid
        output[(y * width + x) * 4 + c] = Math.round(color * (1 - shading) + [56, 33, 67, 255][c]! * shading)
      }
    }
  }
  return output
}

const badges: Record<number, string> = {
  3: '<path fill="#ffc04e" d="M0 -12 Q1 -1 11 0 Q1 1 0 12 Q-1 1 -11 0 Q-1 -1 0 -12Z"/>',
  4: '<path fill="#f45384" d="M0 10C-23 -5 -7 -16 0 -6C7 -16 23 -5 0 10Z"/>',
  5: '<path fill="#67bff5" d="M0 -12Q15 9 0 10Q-15 9 0 -12Z"/>',
  6: '<circle r="11" fill="#ef9535"/><path d="M0 -6V1M0 6V5" stroke-width="3.5"/>',
  7: '<path fill="#8d86fc" d="M0 -12L3 -3L11 0L3 3L0 12L-3 3L-11 0L-3 -3Z"/>',
  8: '<circle r="11" fill="#23b38a"/><path fill="none" d="M-5 0L-1 4L6 -4" stroke-width="3"/>',
}

if (process.argv[2]) await cutout(process.argv[2])
const portrait = await sharp(source).ensureAlpha().raw().toBuffer()
const tiles: Parameters<ReturnType<typeof sharp>['composite']>[0] = []
for (let row = 0; row < rows; row++) {
  for (let col = 0; col < columns; col++) {
    const tile = sharp(frame(portrait, row, col), { raw: { width, height, channels: 4 } })
    if (badges[row]) {
      const y = Math.round(35 + 6 * Math.cos(col * Math.PI / 3))
      const svg = `<svg width="192" height="208" xmlns="http://www.w3.org/2000/svg"><g transform="translate(165 ${y})" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${badges[row]}</g></svg>`
      tile.composite([{ input: Buffer.from(svg) }])
    }
    tiles.push({ input: await tile.png().toBuffer(), left: col * width, top: row * height })
  }
}
await mkdir(destination, { recursive: true })
const manifest = { id: 'pink-fox', displayName: '玲娜贝儿', description: 'Pink plush fox', spriteVersionNumber: 2, spritesheetPath: 'spritesheet.webp' }
const file = join(destination, manifest.spritesheetPath)
await sharp({ create: { width: columns * width, height: rows * height, channels: 4, background: '#00000000' } })
  .composite(tiles).webp({ quality: 93, alphaQuality: 100, effort: 5 }).toFile(file)
const meta = await sharp(file).metadata()
if (meta.width !== 1536 || meta.height !== 2288 || !meta.hasAlpha) throw new Error('Invalid pet sheet')
await writeFile(join(destination, 'pet.json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log('Built 88 transparent fox frames, 1536 × 2288')
