/** Sculpted 3D plush pink fox (LinaBell-inspired) with articulated rig and 60fps procedural animation. */
import * as THREE from 'three'
import type { Mood } from '../../pet-engine.ts'

/** Interactive anatomical region detected via 3D raycasting. */
export type FoxBodyPart = 'head' | 'ear' | 'belly' | 'tail' | 'limb'

/** Local transient animation gesture triggered by pointer or menu actions. */
export type FoxGesture =
  | 'hover' | 'poke' | 'pokeEar' | 'pokeBelly' | 'pokeTail' | 'stroke' | 'berry'
  | 'spin' | 'dizzy' | 'dance' | 'charm' | 'hug' | 'land' | 'wake' | 'fetchToss' | 'fetchCatch'

/** Per-frame input driving the articulated 3D plush fox. */
export interface FoxAnimInput {
  mood: Mood
  vx: number
  vy: number
  speed: number
  dragging: boolean
  flinging: boolean
  sleeping: boolean
  inspectYaw: number
  fetchPhase?: 'toss' | 'chase' | 'catch' | 'return'
  toyX?: number
  toyY?: number
  gazeX: number
  gazeY: number
  gazeActive: boolean
  gesture: { kind: FoxGesture; at: number } | null
  now: number
}

/** Articulated 3D fox rig with interactive hit targets and cleanup hook. */
export interface Fox3DRig {
  readonly root: THREE.Group
  readonly hitTargets: THREE.Object3D[]
  update(input: FoxAnimInput, dt: number): void
  dispose(): void
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt))
}

function tagPart(object: THREE.Object3D, part: FoxBodyPart, hitTargets: THREE.Object3D[]): void {
  object.userData.part = part
  if (object instanceof THREE.Mesh) hitTargets.push(object)
}

/** Generate a soft micro-velvet bump texture so plush surfaces diffuse light like brushed fur. */
function createFurBumpTexture(): THREE.CanvasTexture {
  const size = 128
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (ctx) {
    ctx.fillStyle = '#808080'
    ctx.fillRect(0, 0, size, size)
    let seed = 1337
    const rand = () => {
      seed = (seed * 16807) % 2147483647
      return (seed - 1) / 2147483646
    }
    for (let i = 0; i < 1600; i++) {
      const x = rand() * size
      const y = rand() * size
      const len = 3 + rand() * 5
      const shade = Math.floor(104 + rand() * 56)
      ctx.strokeStyle = `rgb(${shade},${shade},${shade})`
      ctx.lineWidth = 1.2
      ctx.beginPath()
      ctx.moveTo(x, y)
      ctx.lineTo(x + (rand() - 0.5) * 2.4, y + len)
      ctx.stroke()
    }
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(4, 4)
  return tex
}

/** Soft radial ground shadow texture so the 3D plush feels grounded without hard cutout edges. */
function createShadowTexture(): THREE.CanvasTexture {
  const size = 128
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 6, size / 2, size / 2, size / 2)
    grad.addColorStop(0, 'rgba(66, 28, 56, 0.34)')
    grad.addColorStop(0.55, 'rgba(66, 28, 56, 0.14)')
    grad.addColorStop(1, 'rgba(66, 28, 56, 0)')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, size, size)
  }
  return new THREE.CanvasTexture(canvas)
}

/** Sculpt a smooth plush fox head with fuller cheeks and a gentle jawline taper. */
function createHeadGeometry(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(0.56, 36, 28)
  const pos = geo.attributes.position
  if (pos) {
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i)
      let y = pos.getY(i)
      let z = pos.getZ(i)
      // Slightly wider chubby cheeks below center and gentler forehead rounding.
      const cheek = Math.exp(-Math.pow((y + 0.1) / 0.28, 2))
      x *= 1.07 + 0.08 * cheek
      y *= 0.94
      z *= y < 0 ? 0.98 : 0.93
      if (z > 0.22 && y < -0.02) z += 0.04 * cheek
      pos.setXYZ(i, x, y, z)
    }
    pos.needsUpdate = true
    geo.computeVertexNormals()
  }
  return geo
}

/** Sculpt a rounded pear-shaped plush torso. */
function createTorsoGeometry(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(0.42, 32, 24)
  const pos = geo.attributes.position
  if (pos) {
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i)
      let y = pos.getY(i)
      let z = pos.getZ(i)
      const lower = clamp((-y + 0.15) / 0.55, 0, 1)
      const swell = 0.88 + lower * 0.24
      x *= swell * 1.03
      y *= 1.12
      z *= swell * 0.92
      pos.setXYZ(i, x, y, z)
    }
    pos.needsUpdate = true
    geo.computeVertexNormals()
  }
  return geo
}

/** Create a flared, gently cupped fox ear shell with plush rounded bevel. */
function createEarGeometry(scale = 1, depth = 0.1): THREE.BufferGeometry {
  const shape = new THREE.Shape()
  shape.moveTo(-0.27 * scale, 0)
  shape.bezierCurveTo(-0.34 * scale, 0.26 * scale, -0.18 * scale, 0.64 * scale, 0, 0.78 * scale)
  shape.bezierCurveTo(0.18 * scale, 0.64 * scale, 0.34 * scale, 0.26 * scale, 0.27 * scale, 0)
  shape.bezierCurveTo(0.12 * scale, -0.08 * scale, -0.12 * scale, -0.08 * scale, -0.27 * scale, 0)
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: true, bevelThickness: 0.045 * scale, bevelSize: 0.036 * scale, bevelSegments: 5, curveSegments: 16,
  })
  geo.translate(0, 0, -depth / 2)
  const pos = geo.attributes.position
  if (pos) {
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i)
      const y = pos.getY(i)
      const z = pos.getZ(i)
      // Gently cup the outer edges forward and curve the tip subtly back for a plush look.
      const cup = (x * x) * 0.62 - Math.max(0, y - 0.35 * scale) * 0.12
      pos.setXYZ(i, x, y, z + cup)
    }
    pos.needsUpdate = true
    geo.computeVertexNormals()
  }
  return geo
}

/** Create a plump teardrop flower petal for the signature lavender ear blossom. */
function createPetalGeometry(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(0.105, 16, 12)
  const pos = geo.attributes.position
  if (pos) {
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i)
      let y = pos.getY(i)
      let z = pos.getZ(i)
      const taper = clamp((y + 0.105) / 0.21, 0.35, 1)
      x *= 0.72 * (0.65 + taper * 0.45)
      y *= 1.24
      z *= 0.42
      pos.setXYZ(i, x, y + 0.1, z)
    }
    pos.needsUpdate = true
    geo.computeVertexNormals()
  }
  return geo
}

/** Create a plump 3D beveled heart for the charm / send-love pose. */
function createHeartGeometry(): THREE.BufferGeometry {
  const s = new THREE.Shape()
  s.moveTo(0, -0.1)
  s.bezierCurveTo(0.02, -0.07, 0.16, 0.02, 0.16, 0.1)
  s.bezierCurveTo(0.16, 0.18, 0.05, 0.2, 0, 0.12)
  s.bezierCurveTo(-0.05, 0.2, -0.16, 0.18, -0.16, 0.1)
  s.bezierCurveTo(-0.16, 0.02, -0.02, -0.07, 0, -0.1)
  const geo = new THREE.ExtrudeGeometry(s, {
    depth: 0.06, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.024, bevelSegments: 4, curveSegments: 14,
  })
  geo.center()
  return geo
}

/**
 * Build the complete articulated 3D plush pink fox and its procedural animation driver.
 * @returns Rig root group, raycast hit meshes, per-frame updater and GPU disposal hook.
 */
export function createFox3DModel(): Fox3DRig {
  const geometries: THREE.BufferGeometry[] = []
  const materials: THREE.Material[] = []
  const textures: THREE.Texture[] = []
  const hitTargets: THREE.Object3D[] = []

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => { geometries.push(g); return g }
  const trackMat = <T extends THREE.Material>(m: T): T => { materials.push(m); return m }
  const trackTex = <T extends THREE.Texture>(t: T): T => { textures.push(t); return t }

  const furBump = trackTex(createFurBumpTexture())
  const shadowTex = trackTex(createShadowTexture())

  const pinkFur = trackMat(new THREE.MeshPhysicalMaterial({
    color: 0xeba6ae, roughness: 0.86, metalness: 0, sheen: 0.95, sheenRoughness: 0.65,
    sheenColor: new THREE.Color(0xffe8ed), bumpMap: furBump, bumpScale: 0.016,
  }))
  const softPinkFur = trackMat(new THREE.MeshPhysicalMaterial({
    color: 0xf2bec4, roughness: 0.86, metalness: 0, sheen: 0.9, sheenRoughness: 0.68,
    sheenColor: new THREE.Color(0xfff1f4), bumpMap: furBump, bumpScale: 0.012,
  }))
  const creamFur = trackMat(new THREE.MeshPhysicalMaterial({
    color: 0xfcf4ec, roughness: 0.85, metalness: 0, sheen: 0.9, sheenRoughness: 0.64,
    sheenColor: new THREE.Color(0xffffff), bumpMap: furBump, bumpScale: 0.013,
  }))
  const innerEarMat = trackMat(new THREE.MeshPhysicalMaterial({
    color: 0xd88396, roughness: 0.84, metalness: 0, sheen: 0.72, sheenRoughness: 0.65,
    sheenColor: new THREE.Color(0xf8cdd6), bumpMap: furBump, bumpScale: 0.01,
  }))
  const petalMat = trackMat(new THREE.MeshPhysicalMaterial({
    color: 0xc9a4e4, roughness: 0.66, metalness: 0, sheen: 0.75, sheenRoughness: 0.55,
    sheenColor: new THREE.Color(0xf6ecff),
  }))
  const flowerCenterMat = trackMat(new THREE.MeshPhysicalMaterial({
    color: 0xf7cb3c, roughness: 0.58, metalness: 0, sheen: 0.6, sheenRoughness: 0.5,
    sheenColor: new THREE.Color(0xfff4bc),
  }))
  const eyeMat = trackMat(new THREE.MeshPhysicalMaterial({
    color: 0x16246f, roughness: 0.07, metalness: 0.05, clearcoat: 1, clearcoatRoughness: 0.05,
  }))
  const eyeRimMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x1c2860, roughness: 0.45 }))
  const catchlightMat = trackMat(new THREE.MeshBasicMaterial({ color: 0xffffff }))
  const noseMat = trackMat(new THREE.MeshPhysicalMaterial({
    color: 0xe6918b, roughness: 0.52, clearcoat: 0.28, clearcoatRoughness: 0.4,
  }))
  const stitchMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x6f4c53, roughness: 0.65 }))
  const pawPadMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xcf8998, roughness: 0.78 }))
  const blushMat = trackMat(new THREE.MeshBasicMaterial({ color: 0xff7f9f, transparent: true, opacity: 0.22 }))

  const root = new THREE.Group()

  // Ground shadow stays near floor plane while body hops & turns above it.
  const shadow = new THREE.Mesh(
    trackGeo(new THREE.PlaneGeometry(1.45, 1.05)),
    trackMat(new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false })),
  )
  shadow.rotation.x = -Math.PI / 2
  shadow.position.set(0, -0.98, 0)
  root.add(shadow)

  // Main articulated body hierarchy.
  const body = new THREE.Group()
  body.position.set(0, -0.26, 0)
  root.add(body)

  const torso = new THREE.Mesh(trackGeo(createTorsoGeometry()), pinkFur)
  tagPart(torso, 'belly', hitTargets)
  body.add(torso)

  // Plush cream hourglass belly patch hugging the front torso.
  const bellyGeo = trackGeo(new THREE.SphereGeometry(0.32, 24, 18))
  const belly = new THREE.Mesh(bellyGeo, creamFur)
  belly.scale.set(0.92, 1.18, 0.56)
  belly.position.set(0, -0.02, 0.25)
  tagPart(belly, 'belly', hitTargets)
  body.add(belly)

  // Head pivot perched softly on the torso.
  const head = new THREE.Group()
  head.position.set(0, 0.66, 0.02)
  body.add(head)

  const cranium = new THREE.Mesh(trackGeo(createHeadGeometry()), pinkFur)
  tagPart(cranium, 'head', hitTargets)
  head.add(cranium)

  // Fluffy cheek tufts on left & right of head.
  const tuftGeo = trackGeo(new THREE.ConeGeometry(0.14, 0.24, 12))
  for (const side of [-1, 1] as const) {
    const tuft = new THREE.Mesh(tuftGeo, pinkFur)
    tuft.position.set(side * 0.56, -0.1, 0.04)
    tuft.rotation.z = -side * 1.38
    tuft.scale.set(0.9, 1, 0.68)
    tagPart(tuft, 'head', hitTargets)
    head.add(tuft)
  }

  // Two distinct cream-white eye mask patches flanking the pink nose bridge.
  const patchGeo = trackGeo(new THREE.SphereGeometry(0.24, 24, 18))
  for (const side of [-1, 1] as const) {
    const patch = new THREE.Mesh(patchGeo, creamFur)
    patch.scale.set(0.96, 1.08, 0.42)
    patch.position.set(side * 0.22, 0.02, 0.44)
    patch.rotation.y = side * 0.22
    patch.rotation.z = -side * 0.08
    tagPart(patch, 'head', hitTargets)
    head.add(patch)
  }

  // Glossy sapphire eyes + blinking eyelids + happy ^ ^ arcs.
  const eyePivotL = new THREE.Group()
  const eyePivotR = new THREE.Group()
  const eyelidL = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.104, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.55)), creamFur)
  const eyelidR = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.104, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.55)), creamFur)
  const happyEyes = new THREE.Group()
  const sleepEyes = new THREE.Group()
  const happyArcGeo = trackGeo(new THREE.TorusGeometry(0.082, 0.017, 8, 18, Math.PI * 0.85))
  const eyeBallGeo = trackGeo(new THREE.SphereGeometry(0.095, 22, 18))
  const rimGeo = trackGeo(new THREE.TorusGeometry(0.092, 0.012, 8, 20))
  const shineBigGeo = trackGeo(new THREE.SphereGeometry(0.028, 10, 10))
  const shineSmallGeo = trackGeo(new THREE.SphereGeometry(0.014, 8, 8))

  for (const [side, pivot, lid] of [[-1, eyePivotL, eyelidL], [1, eyePivotR, eyelidR]] as const) {
    pivot.position.set(side * 0.215, 0.02, 0.518)
    pivot.rotation.y = side * 0.16
    const ball = new THREE.Mesh(eyeBallGeo, eyeMat)
    ball.scale.set(0.98, 1.08, 0.76)
    pivot.add(ball)
    const rim = new THREE.Mesh(rimGeo, eyeRimMat)
    rim.position.z = 0.025
    pivot.add(rim)
    const shine1 = new THREE.Mesh(shineBigGeo, catchlightMat)
    shine1.position.set(-0.03, 0.035, 0.068)
    pivot.add(shine1)
    const shine2 = new THREE.Mesh(shineSmallGeo, catchlightMat)
    shine2.position.set(0.028, -0.026, 0.069)
    pivot.add(shine2)

    lid.position.set(0, 0.004, 0.008)
    lid.rotation.x = -Math.PI * 0.58
    lid.scale.set(1.06, 1.1, 0.84)
    pivot.add(lid)
    head.add(pivot)

    const arc = new THREE.Mesh(happyArcGeo, stitchMat)
    arc.position.set(side * 0.215, 0.005, 0.565)
    arc.rotation.z = Math.PI * 0.08
    arc.rotation.y = side * 0.16
    happyEyes.add(arc)

    const sleepArc = new THREE.Mesh(happyArcGeo, stitchMat)
    sleepArc.position.set(side * 0.215, 0.035, 0.565)
    sleepArc.rotation.z = Math.PI * 1.08
    sleepArc.rotation.y = side * 0.16
    sleepEyes.add(sleepArc)
  }
  happyEyes.visible = false
  sleepEyes.visible = false
  head.add(happyEyes, sleepEyes)

  // Soft rosy blushes floating cleanly on the outer cheeks without z-clipping.
  const blushGeo = trackGeo(new THREE.SphereGeometry(0.078, 16, 12))
  for (const side of [-1, 1] as const) {
    const blush = new THREE.Mesh(blushGeo, blushMat)
    blush.scale.set(1.38, 0.68, 0.26)
    blush.position.set(side * 0.355, -0.105, 0.455)
    blush.rotation.y = side * 0.46
    head.add(blush)
  }

  // Plump cream muzzle, peach nose and sweet upturned "w" smile.
  const muzzle = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.215, 24, 18)), creamFur)
  muzzle.scale.set(1.18, 0.84, 0.8)
  muzzle.position.set(0, -0.15, 0.48)
  tagPart(muzzle, 'head', hitTargets)
  head.add(muzzle)

  const nose = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.056, 16, 12)), noseMat)
  nose.scale.set(1.22, 0.88, 0.76)
  nose.position.set(0, -0.092, 0.642)
  head.add(nose)

  // Stitched fox smile (cheerful upturned "ω" curve + tiny philtrum sitting cleanly on muzzle surface).
  const philtrum = new THREE.Mesh(trackGeo(new THREE.CapsuleGeometry(0.0085, 0.036, 4, 8)), stitchMat)
  philtrum.position.set(0, -0.132, 0.652)
  head.add(philtrum)
  for (const side of [-1, 1] as const) {
    const curve = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(0, -0.152, 0.654),
      new THREE.Vector3(side * 0.056, -0.186, 0.65),
      new THREE.Vector3(side * 0.108, -0.142, 0.63),
    )
    const smile = new THREE.Mesh(trackGeo(new THREE.TubeGeometry(curve, 14, 0.0095, 6, false)), stitchMat)
    head.add(smile)
  }

  // Big flared plush fox ears + signature 5-petal lavender flower on viewer's-left ear.
  const outerEarGeo = trackGeo(createEarGeometry(1, 0.09))
  const innerEarGeo = trackGeo(createEarGeometry(0.7, 0.04))
  const earFluffGeo = trackGeo(new THREE.SphereGeometry(0.085, 12, 10))
  const leftEar = new THREE.Group()
  const rightEar = new THREE.Group()
  leftEar.position.set(-0.33, 0.34, 0.01)
  leftEar.rotation.set(0.08, 0.18, 0.36)
  rightEar.position.set(0.33, 0.34, 0.01)
  rightEar.rotation.set(0.08, -0.18, -0.36)

  for (const [side, ear] of [[-1, leftEar], [1, rightEar]] as const) {
    const outer = new THREE.Mesh(outerEarGeo, pinkFur)
    tagPart(outer, 'ear', hitTargets)
    ear.add(outer)
    const inner = new THREE.Mesh(innerEarGeo, innerEarMat)
    inner.position.set(0, 0.08, 0.055)
    tagPart(inner, 'ear', hitTargets)
    ear.add(inner)
    const fluff = new THREE.Mesh(earFluffGeo, softPinkFur)
    fluff.scale.set(1.08, 0.68, 0.48)
    fluff.position.set(-side * 0.06, 0.1, 0.062)
    ear.add(fluff)
    head.add(ear)
  }

  // 5-petal lavender blossom with sunshine-yellow center nestled on viewer's-left ear.
  const flower = new THREE.Group()
  flower.position.set(0.09, 0.16, 0.125)
  flower.rotation.set(-0.08, 0.12, -0.16)
  const petalGeo = trackGeo(createPetalGeometry())
  for (let i = 0; i < 5; i++) {
    const petalPivot = new THREE.Group()
    petalPivot.rotation.z = (i * Math.PI * 2) / 5 + 0.15
    const petal = new THREE.Mesh(petalGeo, petalMat)
    petal.rotation.x = 0.22
    tagPart(petal, 'ear', hitTargets)
    petalPivot.add(petal)
    flower.add(petalPivot)
  }
  const flowerCenter = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.068, 16, 12)), flowerCenterMat)
  flowerCenter.scale.set(1, 1, 0.65)
  flowerCenter.position.z = 0.036
  tagPart(flowerCenter, 'ear', hitTargets)
  flower.add(flowerCenter)
  leftEar.add(flower)

  // Articulated stubby plush arms with cream palm patches.
  const armGeo = trackGeo(new THREE.CapsuleGeometry(0.132, 0.22, 10, 18))
  const palmGeo = trackGeo(new THREE.SphereGeometry(0.1, 14, 12))
  const leftArm = new THREE.Group()
  const rightArm = new THREE.Group()
  leftArm.position.set(-0.37, 0.16, 0.05)
  rightArm.position.set(0.37, 0.16, 0.05)
  for (const [side, arm] of [[-1, leftArm], [1, rightArm]] as const) {
    const limb = new THREE.Mesh(armGeo, pinkFur)
    limb.position.set(side * 0.14, -0.06, 0.02)
    limb.rotation.z = -side * 1.05
    tagPart(limb, 'limb', hitTargets)
    arm.add(limb)
    const palm = new THREE.Mesh(palmGeo, creamFur)
    palm.scale.set(0.95, 1.05, 0.55)
    palm.position.set(side * 0.24, -0.1, 0.09)
    palm.rotation.y = -side * 0.28
    tagPart(palm, 'limb', hitTargets)
    arm.add(palm)
    body.add(arm)
  }

  // Articulated chubby legs + cream-soled feet with embroidered pink paw pads.
  const legGeo = trackGeo(new THREE.CapsuleGeometry(0.145, 0.16, 10, 18))
  const footGeo = trackGeo(new THREE.SphereGeometry(0.175, 18, 14))
  const mainPadGeo = trackGeo(new THREE.SphereGeometry(0.056, 12, 10))
  const toePadGeo = trackGeo(new THREE.SphereGeometry(0.028, 10, 8))
  const leftLeg = new THREE.Group()
  const rightLeg = new THREE.Group()
  leftLeg.position.set(-0.22, -0.35, 0.03)
  rightLeg.position.set(0.22, -0.35, 0.03)
  for (const [side, leg] of [[-1, leftLeg], [1, rightLeg]] as const) {
    const thigh = new THREE.Mesh(legGeo, pinkFur)
    thigh.position.set(0, -0.1, 0)
    tagPart(thigh, 'limb', hitTargets)
    leg.add(thigh)
    const foot = new THREE.Mesh(footGeo, creamFur)
    foot.scale.set(1.02, 0.88, 1.12)
    foot.position.set(side * 0.015, -0.23, 0.08)
    tagPart(foot, 'limb', hitTargets)
    leg.add(foot)
    // Embroidered paw pads visible on front-bottom of plush feet.
    const pad = new THREE.Mesh(mainPadGeo, pawPadMat)
    pad.scale.set(1.12, 0.86, 0.34)
    pad.position.set(side * 0.015, -0.25, 0.255)
    leg.add(pad)
    for (const [tx, ty] of [[-0.055, -0.185], [0, -0.168], [0.055, -0.185]] as const) {
      const toe = new THREE.Mesh(toePadGeo, pawPadMat)
      toe.scale.set(0.95, 1.05, 0.34)
      toe.position.set(side * 0.015 + tx, ty, 0.255)
      leg.add(toe)
    }
    body.add(leg)
  }

  // 3-segment ultra-fluffy articulated fox tail centered at lower back, sweeping out gracefully to viewer's left.
  const tail1 = new THREE.Group()
  tail1.position.set(-0.04, -0.26, -0.32)
  body.add(tail1)
  const tailBase = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.24, 18, 14)), pinkFur)
  tailBase.scale.set(1.15, 0.96, 1.15)
  tailBase.position.set(-0.14, 0.04, -0.1)
  tagPart(tailBase, 'tail', hitTargets)
  tail1.add(tailBase)

  const tail2 = new THREE.Group()
  tail2.position.set(-0.26, 0.08, -0.16)
  tail1.add(tail2)
  const tailMid = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.27, 20, 16)), pinkFur)
  tailMid.scale.set(1.18, 1.02, 1.04)
  tailMid.position.set(-0.16, 0.07, -0.02)
  tagPart(tailMid, 'tail', hitTargets)
  tail2.add(tailMid)

  const tail3 = new THREE.Group()
  tail3.position.set(-0.28, 0.12, -0.02)
  tail2.add(tail3)
  const tailTip = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.26, 20, 16)), creamFur)
  tailTip.scale.set(1.18, 1.04, 1.0)
  tailTip.position.set(-0.11, 0.05, 0.01)
  tagPart(tailTip, 'tail', hitTargets)
  tail3.add(tailTip)

  // 3D strawberry prop for feeding interaction.
  const berry = new THREE.Group()
  const berryBody = new THREE.Mesh(
    trackGeo(new THREE.ConeGeometry(0.11, 0.21, 14)),
    trackMat(new THREE.MeshPhysicalMaterial({ color: 0xf03d61, roughness: 0.35, clearcoat: 0.5 })),
  )
  berryBody.rotation.x = Math.PI
  berry.add(berryBody)
  const berryLeaf = new THREE.Mesh(
    trackGeo(new THREE.ConeGeometry(0.095, 0.06, 6)),
    trackMat(new THREE.MeshStandardMaterial({ color: 0x3eb368, roughness: 0.6 })),
  )
  berryLeaf.position.y = 0.11
  berry.add(berryLeaf)
  berry.visible = false
  root.add(berry)

  // 3D glowing pink heart prop for charm / send-love trick.
  const loveHeart = new THREE.Mesh(
    trackGeo(createHeartGeometry()),
    trackMat(new THREE.MeshPhysicalMaterial({
      color: 0xff5489, emissive: 0xd82864, emissiveIntensity: 0.28, roughness: 0.3, clearcoat: 0.7,
    })),
  )
  loveHeart.visible = false
  root.add(loveHeart)

  // 3D spinning golden stars above head for dizzy combo reaction.
  const dizzyGroup = new THREE.Group()
  const dizzyStarGeo = trackGeo(new THREE.OctahedronGeometry(0.068, 0))
  const dizzyStarMat = trackMat(new THREE.MeshStandardMaterial({
    color: 0xffd54f, emissive: 0xf59e0b, emissiveIntensity: 0.5, roughness: 0.25,
  }))
  const dizzyStars: THREE.Mesh[] = []
  for (let i = 0; i < 4; i++) {
    const s = new THREE.Mesh(dizzyStarGeo, dizzyStarMat)
    dizzyGroup.add(s)
    dizzyStars.push(s)
  }
  dizzyGroup.visible = false
  root.add(dizzyGroup)

  // 3D bouncy plush toy ball for toss-and-fetch quests!
  const toyBall = new THREE.Group()
  const ballCore = new THREE.Mesh(
    trackGeo(new THREE.SphereGeometry(0.145, 20, 16)),
    trackMat(new THREE.MeshPhysicalMaterial({ color: 0xff7ca8, roughness: 0.38, clearcoat: 0.55 })),
  )
  const ballBand = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(0.142, 0.028, 10, 24)),
    trackMat(new THREE.MeshStandardMaterial({ color: 0xfff3b0, roughness: 0.45 })),
  )
  const ballDot = new THREE.Mesh(
    trackGeo(new THREE.SphereGeometry(0.05, 12, 10)),
    trackMat(new THREE.MeshStandardMaterial({ color: 0x7be0c3, roughness: 0.4 })),
  )
  ballDot.position.z = 0.13
  toyBall.add(ballCore, ballBand, ballDot)
  toyBall.visible = false
  root.add(toyBall)

  // 3D status accents (working sparkles, blocked alert orb, done halo, error sweat drop).
  const workingGroup = new THREE.Group()
  const sparkGeo = trackGeo(new THREE.OctahedronGeometry(0.075, 0))
  const sparkMats = [
    trackMat(new THREE.MeshStandardMaterial({ color: 0xa78bfa, emissive: 0x6d4aff, emissiveIntensity: 0.45, roughness: 0.3 })),
    trackMat(new THREE.MeshStandardMaterial({ color: 0xf9c74f, emissive: 0xf59e0b, emissiveIntensity: 0.4, roughness: 0.3 })),
    trackMat(new THREE.MeshStandardMaterial({ color: 0xff8fab, emissive: 0xf43f5e, emissiveIntensity: 0.35, roughness: 0.3 })),
  ]
  const sparks: THREE.Mesh[] = []
  for (let i = 0; i < 3; i++) {
    const spark = new THREE.Mesh(sparkGeo, sparkMats[i])
    workingGroup.add(spark)
    sparks.push(spark)
  }
  workingGroup.visible = false
  root.add(workingGroup)

  const blockedBadge = new THREE.Group()
  const alertMat = trackMat(new THREE.MeshStandardMaterial({
    color: 0xffa62b, emissive: 0xf59e0b, emissiveIntensity: 0.35, roughness: 0.3,
  }))
  const alertBar = new THREE.Mesh(trackGeo(new THREE.CapsuleGeometry(0.036, 0.12, 6, 10)), alertMat)
  alertBar.position.y = 0.07
  const alertDot = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.038, 10, 10)), alertMat)
  alertDot.position.y = -0.07
  blockedBadge.add(alertBar, alertDot)
  blockedBadge.position.set(0.56, 0.92, 0.25)
  blockedBadge.visible = false
  root.add(blockedBadge)

  const errorDrop = new THREE.Mesh(
    trackGeo(new THREE.ConeGeometry(0.055, 0.14, 12)),
    trackMat(new THREE.MeshPhysicalMaterial({ color: 0x60a5fa, roughness: 0.15, clearcoat: 0.9 })),
  )
  errorDrop.position.set(0.46, 0.56, 0.4)
  errorDrop.visible = false
  root.add(errorDrop)

  // Persistent animation state for silky smooth blending.
  let time = 0
  let runPhase = 0
  let runBlend = 0
  let bodyYaw = 0
  let bodyLeanX = 0
  let bodyRollZ = 0
  let headYaw = 0
  let headPitch = 0
  let headRoll = 0
  let dragSwayZ = 0
  let dragPitchX = 0
  let nextBlink = 2.6
  let blinkProgress = 0
  let nextEarTwitch = 5.4
  let earTwitch = 0
  let twitchSide = 1
  let blushAlpha = 0.22
  let sleepBlend = 0

  function gestureDuration(kind: FoxGesture): number {
    switch (kind) {
      case 'dance': return 3.2
      case 'charm': return 2.1
      case 'dizzy': return 1.85
      case 'berry': return 1.55
      case 'stroke': return 1.45
      case 'hug': return 1.5
      case 'spin': return 1.15
      case 'fetchToss': return 1.35
      case 'fetchCatch': return 1.35
      case 'wake': return 0.72
      case 'land': return 0.58
      default: return 0.82
    }
  }

  function update(input: FoxAnimInput, rawDt: number): void {
    const dt = clamp(rawDt, 0.001, 0.05)
    time += dt

    const speed = clamp(input.speed, 0, 1)
    const airborne = input.dragging || input.flinging
    const isRunning = !airborne && speed > 0.04
    runBlend = damp(runBlend, isRunning ? clamp(speed * 1.18, 0.25, 1) : 0, 11, dt)
    sleepBlend = damp(sleepBlend, input.sleeping && !airborne && !isRunning ? 1 : 0, 5, dt)

    // Gesture progress (0..1 over duration, -1 when inactive).
    let gKind: FoxGesture | null = null
    let gT = -1
    if (input.gesture) {
      const dur = gestureDuration(input.gesture.kind)
      const elapsed = (input.now - input.gesture.at) / 1000
      if (elapsed >= 0 && elapsed < dur) {
        gKind = input.gesture.kind
        gT = elapsed / dur
      }
    }

    // Advance stride clock proportional to ground speed.
    if (runBlend > 0.01) {
      runPhase += dt * (8.5 + speed * 8.5)
    }

    // Natural eye blinking & occasional cute ear twitch.
    if (!input.sleeping && time >= nextBlink && blinkProgress <= 0) {
      blinkProgress = 0.001
      nextBlink = time + 2.4 + Math.random() * 3.2
    }
    if (blinkProgress > 0) {
      blinkProgress += dt / 0.16
      if (blinkProgress >= 1) blinkProgress = 0
    }
    if (!input.sleeping && time >= nextEarTwitch && earTwitch <= 0) {
      earTwitch = 0.001
      twitchSide = Math.random() < 0.5 ? -1 : 1
      nextEarTwitch = time + 4.5 + Math.random() * 5
    }
    if (earTwitch > 0) {
      earTwitch += dt / 0.36
      if (earTwitch >= 1) earTwitch = 0
    }

    // Compute target 3D body facing, lean, roll and bounce.
    let targetYaw = input.inspectYaw
    let targetLeanX = 0
    let targetRollZ = 0
    let hopY = 0
    let squashY = 1
    let squashXZ = 1

    if (input.dragging || input.flinging) {
      // Plush dangle pendulum / airborne fling physics driven by real velocity!
      const swayTarget = clamp(-input.vx / (input.flinging ? 360 : 480), -0.52, 0.52)
      const pitchTarget = clamp(input.vy / (input.flinging ? 480 : 620), -0.32, 0.36)
      dragSwayZ = damp(dragSwayZ, swayTarget, 12, dt)
      dragPitchX = damp(dragPitchX, pitchTarget, 12, dt)
      targetRollZ = dragSwayZ + Math.sin(time * (input.flinging ? 14 : 9)) * 0.06
      targetLeanX = (input.flinging ? 0.14 : -0.14) + dragPitchX
      targetYaw = clamp(input.vx / 520, -0.55, 0.55)
      hopY = (input.flinging ? 0.22 : 0.16) + Math.sin(time * 8) * 0.025
      squashY = input.flinging ? 1.07 : 1.05
      squashXZ = 0.96
    } else {
      dragSwayZ = damp(dragSwayZ, 0, 10, dt)
      dragPitchX = damp(dragPitchX, 0, 10, dt)
      if (runBlend > 0.02) {
        // Turn in 3D toward travel vector (keep face charmingly visible at ~3/4 profile).
        const horiz = Math.abs(input.vx) > 6 ? input.vx : (bodyYaw >= 0 ? 40 : -40)
        const dirAngle = Math.atan2(horiz, Math.max(115, Math.abs(input.vy) * 0.7))
        targetYaw = clamp(dirAngle, -0.88, 0.88) * runBlend
        targetLeanX = 0.19 * runBlend
        targetRollZ = clamp(-input.vx / 900, -0.14, 0.14) * runBlend + Math.sin(runPhase) * 0.055 * runBlend
        const strideHop = Math.abs(Math.sin(runPhase))
        hopY = strideHop * 0.16 * runBlend
        const impact = 1 - strideHop
        squashY = 1 + (strideHop * 0.065 - impact * 0.055) * runBlend
        squashXZ = 1 / Math.sqrt(squashY)
      } else if (sleepBlend > 0.05) {
        // Cozy settled nap with slow deep breathing.
        const slowBreath = Math.sin(time * 1.35)
        hopY = -0.14 * sleepBlend + slowBreath * 0.015
        targetLeanX = 0.16 * sleepBlend
        targetRollZ = 0.1 * sleepBlend
        squashY = 1 - 0.07 * sleepBlend + slowBreath * 0.024
        squashXZ = 1 + 0.05 * sleepBlend - slowBreath * 0.012
      } else {
        // Idle gentle breathing + subtle mood body motion.
        const breath = Math.sin(time * 2.4)
        hopY = breath * 0.016
        squashY = 1 + breath * 0.016
        squashXZ = 1 - breath * 0.008
        if (input.mood === 'working') {
          targetLeanX = 0.08 + Math.sin(time * 5.2) * 0.025
          targetRollZ = Math.sin(time * 2.6) * 0.04
        } else if (input.mood === 'blocked') {
          hopY = Math.abs(Math.sin(time * 4.4)) * 0.075
          targetRollZ = Math.sin(time * 4.4) * 0.05
        } else if (input.mood === 'review' || input.mood === 'done') {
          hopY = Math.abs(Math.sin(time * 3.6)) * 0.055
          targetRollZ = Math.sin(time * 3.6) * 0.06
        } else if (input.mood === 'error') {
          targetLeanX = 0.1
          targetRollZ = Math.sin(time * 12) * 0.03
        }
      }
    }

    // Layer transient gesture bounce, spin, dance, hug, land, wake & fetch catch cleanly on top.
    let happy = false
    let spinExtraYaw = 0
    let targetBlush = sleepBlend > 0.3 ? 0.3 : 0.22
    if (gKind && gT >= 0) {
      const env = Math.sin(gT * Math.PI)
      if (gKind === 'stroke') {
        happy = true
        targetBlush = 0.62
        squashY *= 1 - env * 0.09 + Math.sin(gT * Math.PI * 6) * 0.025
        squashXZ = 1 / Math.sqrt(squashY)
        targetRollZ += Math.sin(gT * Math.PI * 4) * 0.14
      } else if (gKind === 'berry') {
        happy = gT > 0.42
        targetBlush = gT > 0.35 ? 0.56 : 0.3
        hopY += Math.sin(clamp(gT * 2.4, 0, 1) * Math.PI) * 0.18
        if (gT > 0.45) {
          const munch = Math.sin((gT - 0.45) * Math.PI * 10) * 0.05
          squashY *= 1 + munch
          squashXZ = 1 / Math.sqrt(squashY)
        }
      } else if (gKind === 'spin') {
        happy = true
        targetBlush = 0.58
        const ease = gT < 0.5 ? 2 * gT * gT : 1 - Math.pow(-2 * gT + 2, 2) / 2
        spinExtraYaw = ease * Math.PI * 2
        hopY += Math.sin(gT * Math.PI) * 0.24
        squashY *= 1 + Math.sin(gT * Math.PI) * 0.07
        squashXZ = 1 / Math.sqrt(squashY)
      } else if (gKind === 'dizzy') {
        targetBlush = 0.68
        targetRollZ += Math.sin(gT * Math.PI * 6) * 0.22 * env
        targetLeanX += Math.cos(gT * Math.PI * 4) * 0.1 * env
        squashY *= 1 - env * 0.06
        squashXZ = 1 / Math.sqrt(squashY)
      } else if (gKind === 'dance') {
        happy = true
        targetBlush = 0.55
        const beat = gT * Math.PI * 10
        hopY += Math.abs(Math.sin(beat)) * 0.14 * env
        targetRollZ += Math.sin(beat * 0.5) * 0.2 * env
        targetYaw += Math.sin(beat * 0.5) * 0.32 * env
        squashY *= 1 + (Math.abs(Math.sin(beat)) - 0.4) * 0.09 * env
        squashXZ = 1 / Math.sqrt(squashY)
      } else if (gKind === 'charm') {
        happy = true
        targetBlush = 0.66
        hopY += Math.sin(gT * Math.PI) * 0.08
        targetRollZ += 0.14 * env
        squashY *= 1 - env * 0.04
        squashXZ = 1 / Math.sqrt(squashY)
      } else if (gKind === 'hug') {
        happy = true
        targetBlush = 0.64
        hopY += 0.22 * env + Math.sin(gT * Math.PI * 5) * 0.03 * env
        targetRollZ += Math.sin(gT * Math.PI * 4) * 0.12 * env
        squashY *= 1 + 0.06 * env
        squashXZ = 1 / Math.sqrt(squashY)
      } else if (gKind === 'land') {
        // Crisp Q-elastic squishy landing rebound!
        const rebound = Math.exp(-gT * 5.2) * Math.sin(gT * Math.PI * 3.5)
        squashY *= 1 - 0.24 * Math.exp(-gT * 6) + rebound * 0.14
        squashXZ = 1 / Math.sqrt(clamp(squashY, 0.72, 1.28))
        hopY += Math.max(0, rebound) * 0.09
      } else if (gKind === 'wake') {
        targetBlush = 0.44
        hopY += Math.sin(clamp(gT * 1.5, 0, 1) * Math.PI) * 0.2
        targetRollZ += Math.sin(gT * Math.PI * 5) * 0.12 * env
      } else if (gKind === 'fetchCatch' || gKind === 'fetchToss') {
        happy = gKind === 'fetchCatch'
        targetBlush = 0.56
        hopY += Math.sin(gT * Math.PI) * 0.22
        if (gKind === 'fetchCatch') spinExtraYaw = Math.sin(gT * Math.PI) * 0.45
      } else if (gKind === 'pokeBelly') {
        happy = true
        targetBlush = 0.55
        hopY += env * 0.14
        targetRollZ += Math.sin(gT * Math.PI * 6) * 0.16 * env
        squashY *= 1 - env * 0.07
        squashXZ = 1 / Math.sqrt(squashY)
      } else if (gKind === 'pokeTail') {
        targetBlush = 0.45
        targetYaw += -0.58 * env
        hopY += env * 0.12
      } else if (gKind === 'pokeEar') {
        targetBlush = 0.48
        hopY += env * 0.11
        targetRollZ += 0.15 * env
      } else if (gKind === 'poke') {
        happy = gT < 0.65
        targetBlush = 0.48
        hopY += Math.sin(gT * Math.PI) * 0.18
        squashY *= 1 + Math.sin(gT * Math.PI * 2) * 0.08
        squashXZ = 1 / Math.sqrt(squashY)
      } else if (gKind === 'hover') {
        targetBlush = 0.38
        hopY += Math.sin(gT * Math.PI) * 0.12
      }
    }

    if (input.fetchPhase === 'catch') {
      happy = true
      targetBlush = 0.58
      hopY += Math.abs(Math.sin(time * 12)) * 0.16
    }

    bodyYaw = damp(bodyYaw, targetYaw, 10, dt)
    bodyLeanX = damp(bodyLeanX, targetLeanX, 11, dt)
    bodyRollZ = damp(bodyRollZ, targetRollZ, 11, dt)

    body.position.y = -0.26 + hopY
    body.rotation.set(bodyLeanX, bodyYaw + spinExtraYaw, bodyRollZ)
    body.scale.set(squashXZ, squashY, squashXZ)

    // Ground shadow responds softly to height.
    const shadowScale = clamp(1 - hopY * 0.9, 0.55, 1.12)
    shadow.scale.set(shadowScale, shadowScale, 1)
    ;(shadow.material as THREE.MeshBasicMaterial).opacity = airborne ? 0.28 : clamp(0.95 - hopY * 1.4, 0.35, 0.95)

    // Head 3D gaze & expression.
    let targetHeadYaw = 0
    let targetHeadPitch = 0
    let targetHeadRoll = Math.sin(time * 1.6) * 0.03
    if (sleepBlend > 0.3) {
      targetHeadPitch = 0.24 * sleepBlend + Math.sin(time * 1.35) * 0.04
      targetHeadRoll = 0.14 * sleepBlend
    } else if (input.gazeActive && !airborne && Math.abs(input.inspectYaw) < 0.25) {
      const gazeWeight = runBlend > 0.2 ? 0.45 : 1
      targetHeadYaw = clamp(input.gazeX * 0.38, -0.44, 0.44) * gazeWeight
      targetHeadPitch = clamp(input.gazeY * 0.26, -0.26, 0.3) * gazeWeight
    }
    if (runBlend > 0.05) {
      // Counter-pitch slightly so she looks eagerly forward toward the cursor while sprinting.
      targetHeadPitch += -0.1 * runBlend + Math.cos(runPhase * 2) * 0.045 * runBlend
      targetHeadRoll += -Math.sin(runPhase) * 0.05 * runBlend
    }
    if (gKind === 'stroke' && gT >= 0) {
      targetHeadPitch += 0.14 * Math.sin(gT * Math.PI)
      targetHeadRoll += 0.2 * Math.sin(gT * Math.PI * 2)
    } else if (gKind === 'dizzy' && gT >= 0) {
      targetHeadYaw += Math.sin(gT * Math.PI * 8) * 0.28
      targetHeadRoll += Math.cos(gT * Math.PI * 6) * 0.22
    } else if (gKind === 'charm' && gT >= 0) {
      targetHeadRoll += 0.22 * Math.sin(gT * Math.PI)
      targetHeadPitch += 0.08 * Math.sin(gT * Math.PI)
    } else if (gKind === 'dance' && gT >= 0) {
      targetHeadRoll += Math.sin(gT * Math.PI * 5) * 0.2
    } else if (gKind === 'pokeTail' && gT >= 0) {
      targetHeadYaw += -0.35 * Math.sin(gT * Math.PI)
    } else if (gKind === 'berry' && gT >= 0 && gT < 0.45) {
      targetHeadPitch += -0.26 * Math.sin((gT / 0.45) * Math.PI)
    } else if (input.mood === 'error') {
      targetHeadRoll = 0.16
      targetHeadPitch = 0.08
    }

    headYaw = damp(headYaw, targetHeadYaw, 10, dt)
    headPitch = damp(headPitch, targetHeadPitch, 10, dt)
    headRoll = damp(headRoll, targetHeadRoll, 10, dt)
    head.rotation.set(headPitch, headYaw, headRoll)

    // Eyeballs track pointer subtly, eyelids blink smoothly, happy ^ ^ eyes on love gestures, u u eyes when sleeping!
    const showSleep = sleepBlend > 0.45 && !happy
    const showHappy = !showSleep && (happy || (input.mood === 'review' && Math.sin(time * 2.5) > 0.35))
    eyePivotL.visible = !showHappy && !showSleep
    eyePivotR.visible = !showHappy && !showSleep
    happyEyes.visible = showHappy
    sleepEyes.visible = showSleep
    if (eyePivotL.visible) {
      const lookX = input.gazeActive ? clamp(input.gazeX * 0.14, -0.16, 0.16) : 0
      const lookY = input.gazeActive ? clamp(input.gazeY * 0.11, -0.12, 0.12) : 0
      eyePivotL.rotation.set(lookY, -0.16 + lookX, 0)
      eyePivotR.rotation.set(lookY, 0.16 + lookX, 0)
      const blinkWave = blinkProgress > 0 ? Math.sin(blinkProgress * Math.PI) : 0
      const lidAngle = -Math.PI * 0.58 + blinkWave * 1.65
      eyelidL.rotation.x = lidAngle
      eyelidR.rotation.x = lidAngle
    }
    blushAlpha = damp(blushAlpha, targetBlush, 8, dt)
    blushMat.opacity = blushAlpha

    // Ears bounce with stride/dance, relax during nap, perk up on wake, twitch playfully on idle/ear-poke.
    const earBounce = Math.cos(runPhase * 2) * 0.12 * runBlend
      + (gKind === 'dance' && gT >= 0 ? Math.sin(gT * Math.PI * 10) * 0.14 : 0)
    const earBack = -0.22 * runBlend + (input.mood === 'error' ? 0.25 : 0) + sleepBlend * 0.2
    const earRelaxZ = sleepBlend * 0.18 - (gKind === 'wake' && gT >= 0 ? Math.sin(gT * Math.PI) * 0.22 : 0)
    const twitchWave = earTwitch > 0 ? Math.sin(earTwitch * Math.PI * 2) * 0.18 : 0
    const pokeEarWave = gKind === 'pokeEar' && gT >= 0 ? Math.sin(gT * Math.PI * 5) * 0.24 : 0
    leftEar.rotation.set(
      0.08 + earBack,
      0.18,
      0.36 + earBounce + earRelaxZ + (twitchSide < 0 ? twitchWave : 0) + pokeEarWave,
    )
    rightEar.rotation.set(
      0.08 + earBack,
      -0.18,
      -0.36 - earBounce - earRelaxZ + (twitchSide > 0 ? twitchWave : 0) - pokeEarWave * 0.6,
    )

    // Arms & legs: running stride, airborne/hug kicking, dance waves, shy face-cover, charm heart, toy carry!
    const stride = Math.sin(runPhase)
    const carryingToy = input.fetchPhase === 'catch' || input.fetchPhase === 'return'
    if (airborne || (gKind === 'hug' && gT >= 0)) {
      const kick = Math.sin(time * (input.flinging ? 20 : 15))
      leftArm.rotation.set(-0.32, 0, -0.45 + kick * 0.16)
      rightArm.rotation.set(-0.32, 0, 0.45 - kick * 0.16)
      leftLeg.rotation.set(kick * 0.54, 0, -0.1)
      rightLeg.rotation.set(-kick * 0.54, 0, 0.1)
    } else if (runBlend > 0.03) {
      // Opposite-phase running stride (arms hold the plush toy out front while returning fetch!).
      leftLeg.rotation.set(stride * 0.84 * runBlend, 0, -0.05 * runBlend)
      rightLeg.rotation.set(-stride * 0.84 * runBlend, 0, 0.05 * runBlend)
      if (carryingToy) {
        leftArm.rotation.set(-0.78, 0, -0.3)
        rightArm.rotation.set(-0.78, 0, 0.3)
      } else {
        leftArm.rotation.set(-stride * 0.72 * runBlend, 0, 0.15 * runBlend)
        rightArm.rotation.set(stride * 0.72 * runBlend, 0, -0.15 * runBlend)
      }
    } else {
      let armLX = 0
      let armRX = 0
      let armLZ = Math.sin(time * 2.4) * 0.05
      let armRZ = -Math.sin(time * 2.4) * 0.05
      let legLX = 0
      let legRX = 0
      if (carryingToy) {
        armLX = -0.82
        armRX = -0.82
        armLZ = -0.32
        armRZ = 0.32
      } else if (sleepBlend > 0.3) {
        armLX = -0.25 * sleepBlend
        armRX = -0.25 * sleepBlend
        armLZ = 0.25 * sleepBlend
        armRZ = -0.25 * sleepBlend
        legLX = -0.22 * sleepBlend
        legRX = -0.22 * sleepBlend
      } else if (input.mood === 'working') {
        armLX = -0.5 + Math.sin(time * 11) * 0.18
        armRX = -0.5 - Math.sin(time * 11) * 0.18
      } else if (input.mood === 'blocked') {
        armLZ = -0.45 + Math.sin(time * 8) * 0.16
        armRZ = 0.45 - Math.sin(time * 8) * 0.16
      } else if (gKind === 'dance' && gT >= 0) {
        const beat = gT * Math.PI * 10
        const env = Math.sin(gT * Math.PI)
        armLX = -0.45 * env
        armRX = -0.45 * env
        armLZ = (-0.52 + Math.sin(beat) * 0.42) * env
        armRZ = (0.52 + Math.sin(beat) * 0.42) * env
        legLX = Math.sin(beat) * 0.36 * env
        legRX = -Math.sin(beat) * 0.36 * env
      } else if (gKind === 'charm' && gT >= 0) {
        const env = Math.sin(gT * Math.PI)
        armLX = -0.95 * env
        armRX = -0.95 * env
        armLZ = -0.38 * env
        armRZ = 0.38 * env
      } else if (gKind === 'dizzy' && gT >= 0) {
        // Shy paws covering cheeks!
        const env = Math.sin(gT * Math.PI)
        armLX = -1.25 * env
        armRX = -1.25 * env
        armLZ = -0.48 * env
        armRZ = 0.48 * env
      } else if (gKind === 'spin' && gT >= 0) {
        const env = Math.sin(gT * Math.PI)
        armLZ = -0.6 * env
        armRZ = 0.6 * env
      } else if (gKind === 'berry' && gT >= 0) {
        const hold = Math.sin(clamp(gT * 1.4, 0, 1) * Math.PI)
        armLX = -0.68 * hold
        armRX = -0.68 * hold
        armLZ = -0.25 * hold
        armRZ = 0.25 * hold
      } else if (gKind === 'pokeBelly' && gT >= 0) {
        const hug = Math.sin(gT * Math.PI)
        armLX = -0.55 * hug
        armRX = -0.55 * hug
        armLZ = 0.35 * hug
        armRZ = -0.35 * hug
      } else if ((gKind === 'hover' || gKind === 'poke' || gKind === 'wake') && gT >= 0) {
        armRZ = 0.48 * Math.sin(gT * Math.PI) + Math.sin(gT * Math.PI * 5) * 0.16
      }
      leftArm.rotation.set(
        damp(leftArm.rotation.x, armLX, 12, dt),
        0,
        damp(leftArm.rotation.z, armLZ, 12, dt),
      )
      rightArm.rotation.set(
        damp(rightArm.rotation.x, armRX, 12, dt),
        0,
        damp(rightArm.rotation.z, armRZ, 12, dt),
      )
      leftLeg.rotation.set(damp(leftLeg.rotation.x, legLX, 12, dt), 0, damp(leftLeg.rotation.z, 0, 12, dt))
      rightLeg.rotation.set(damp(rightLeg.rotation.x, legRX, 12, dt), 0, damp(rightLeg.rotation.z, 0, 12, dt))
    }

    // 3-segment overlapping wave tail: curled slow nap, happy fast wag on love/dance, dynamic stream when sprinting!
    const fastWag = (gKind === 'stroke' || gKind === 'berry' || gKind === 'pokeTail' || gKind === 'dance' || gKind === 'charm' || gKind === 'spin') && gT >= 0
    const wagFreq = sleepBlend > 0.4 ? 1.1 : fastWag ? 15 : runBlend > 0.1 ? 11 : 2.8
    const wagAmp = sleepBlend > 0.4 ? 0.05 : fastWag ? 0.32 : runBlend > 0.1 ? 0.24 : 0.1
    const tailStreamY = runBlend * (bodyYaw < 0 ? -0.9 : 0.32) + sleepBlend * 0.35
    tail1.rotation.set(
      -0.1 * runBlend,
      tailStreamY + Math.sin(time * wagFreq) * wagAmp,
      Math.cos(time * wagFreq * 0.7) * wagAmp * 0.5,
    )
    tail2.rotation.set(
      0,
      Math.sin(time * wagFreq - 0.7) * wagAmp * 0.9,
      Math.cos(time * wagFreq * 0.7 - 0.6) * wagAmp * 0.45,
    )
    tail3.rotation.set(
      0,
      Math.sin(time * wagFreq - 1.4) * wagAmp * 0.85,
      Math.cos(time * wagFreq * 0.7 - 1.2) * wagAmp * 0.4,
    )

    // 3D strawberry arc during feeding.
    if (gKind === 'berry' && gT >= 0 && gT < 0.78) {
      berry.visible = true
      const fall = clamp(gT / 0.45, 0, 1)
      const ease = 1 - Math.pow(1 - fall, 2)
      berry.position.set(0, 1.35 - ease * 1.46, 0.58)
      berry.rotation.set(time * 3, time * 5, 0.3)
      const shrink = gT > 0.48 ? clamp(1 - (gT - 0.48) / 0.3, 0, 1) : 1
      berry.scale.setScalar(shrink)
    } else {
      berry.visible = false
    }

    // 3D pulsing pink heart during charm / send-love trick.
    if (gKind === 'charm' && gT >= 0) {
      loveHeart.visible = true
      const pop = Math.sin(gT * Math.PI)
      const pulse = 1 + Math.sin(gT * Math.PI * 6) * 0.14
      loveHeart.position.set(0, -0.02 + pop * 0.36, 0.72)
      loveHeart.rotation.set(0, Math.sin(gT * Math.PI * 3) * 0.35, Math.sin(gT * Math.PI * 2) * 0.12)
      loveHeart.scale.setScalar(Math.max(0.01, pop * 1.15 * pulse))
    } else {
      loveHeart.visible = false
    }

    // 3D spinning golden stars overhead during dizzy combo.
    if (gKind === 'dizzy' && gT >= 0) {
      dizzyGroup.visible = true
      const env = Math.sin(gT * Math.PI)
      for (const [i, s] of dizzyStars.entries()) {
        const a = time * 6.5 + (i * Math.PI * 2) / 4
        s.position.set(Math.cos(a) * 0.5, 1.02 + Math.sin(a * 2) * 0.05, Math.sin(a) * 0.32)
        s.rotation.set(time * 4, time * 5, i)
        s.scale.setScalar(Math.max(0.01, env))
      }
    } else {
      dizzyGroup.visible = false
    }

    // 3D plush toy ball for toss-and-fetch quests (or local Wayland juggle)!
    if (carryingToy) {
      toyBall.visible = true
      const carryYaw = bodyYaw + spinExtraYaw
      toyBall.position.set(Math.sin(carryYaw) * 0.56, -0.22 + hopY, Math.cos(carryYaw) * 0.56)
      toyBall.rotation.set(time * 2, time * 3, 0)
      toyBall.scale.setScalar(1)
    } else if (input.fetchPhase === 'toss' || input.fetchPhase === 'chase') {
      const rx = clamp((input.toyX ?? 0) / 115, -1.35, 1.35)
      const ry = clamp(-(input.toyY ?? 0) / 115, -0.75, 0.75)
      const inView = Math.hypot(input.toyX ?? 0, input.toyY ?? 0) < 175
      toyBall.visible = inView
      if (inView) {
        const bounce = Math.abs(Math.sin(time * 9)) * 0.24
        toyBall.position.set(rx, -0.74 + ry * 0.35 + bounce, 0.42)
        toyBall.rotation.set(time * 6, time * 4, 0)
        toyBall.scale.setScalar(1)
      }
    } else if (gKind === 'fetchToss' && gT >= 0) {
      // Local toss-and-catch arc (used on Wayland where window cannot roam globally).
      toyBall.visible = true
      const arcY = Math.sin(gT * Math.PI) * 1.45
      toyBall.position.set(Math.sin(gT * Math.PI * 2) * 0.32, -0.25 + arcY, 0.62)
      toyBall.rotation.set(time * 7, time * 5, 0)
      toyBall.scale.setScalar(1)
    } else {
      toyBall.visible = false
    }

    // 3D AI status accents.
    workingGroup.visible = input.mood === 'working' || input.mood === 'review'
    if (workingGroup.visible) {
      const orbitSpeed = input.mood === 'working' ? 2.6 : 1.7
      for (const [i, spark] of sparks.entries()) {
        const angle = time * orbitSpeed + (i * Math.PI * 2) / 3
        spark.position.set(Math.cos(angle) * 0.52, 0.98 + Math.sin(time * 4 + i) * 0.08, Math.sin(angle) * 0.36)
        spark.rotation.y = time * 3 + i
        spark.rotation.x = time * 2
      }
    }
    blockedBadge.visible = input.mood === 'blocked'
    if (blockedBadge.visible) {
      blockedBadge.position.y = 0.9 + Math.sin(time * 6) * 0.07
      blockedBadge.rotation.y = Math.sin(time * 3) * 0.28
    }
    errorDrop.visible = input.mood === 'error'
    if (errorDrop.visible) {
      errorDrop.position.y = 0.62 - ((time * 0.45) % 0.22)
    }
  }

  function dispose(): void {
    for (const g of geometries) g.dispose()
    for (const m of materials) m.dispose()
    for (const t of textures) t.dispose()
  }

  return { root, hitTargets, update, dispose }
}
