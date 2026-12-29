// The picture of the smoke clouds (BL-201 rule 7): soft white, grey and black billows round an opaque middle. Reads state only.
import * as THREE from 'three'
import type { SimState } from '../sim/state'
import { SMOKE, ticks } from '../sim/tuning'

const PUFFS = 90
/** Bottom to top: the smoke is black low down and white on top, mottled. */
const COLOURS = [0x1e1e1e, 0x3c3c3c, 0x7a7a7a, 0xbdbdbd, 0xeeeeee]
const GROW = ticks(1)
const FADE = ticks(1.5)

const rnd = (n: number): number => {
  const x = Math.sin(n * 127.1) * 43758.5453
  return x - Math.floor(x)
}

/** A ragged soft disc: thick in the middle, broken at the rim. Built from numbers, so it needs no file and no canvas. */
function puffTexture(): THREE.DataTexture {
  const n = 64
  const data = new Uint8Array(n * n * 4)
  const noise = (x: number, y: number): number => {
    const xi = Math.floor(x)
    const yi = Math.floor(y)
    const u = (x - xi) * (x - xi) * (3 - 2 * (x - xi))
    const v = (y - yi) * (y - yi) * (3 - 2 * (y - yi))
    const at = (a: number, b: number) => rnd(a + b * 57)
    return (at(xi, yi) * (1 - u) + at(xi + 1, yi) * u) * (1 - v) + (at(xi, yi + 1) * (1 - u) + at(xi + 1, yi + 1) * u) * v
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const d = Math.hypot(x - 31.5, y - 31.5) / 31.5
      const f = noise(x / 8, y / 8) * 0.65 + noise(x / 3, y / 3) * 0.35
      const alpha = Math.min(1, Math.max(0, (1 - d) * 2.2 + (f - 0.5) * 1.4)) * Math.min(1, (1 - d) * 6)
      const shade = 190 + f * 65
      data.set([shade, shade, shade, Math.max(0, alpha) * 255], (y * n + x) * 4)
    }
  }
  const tex = new THREE.DataTexture(data, n, n)
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearFilter
  tex.needsUpdate = true
  return tex
}

export function createSmoke(): { group: THREE.Group; update(state: SimState): void } {
  const group = new THREE.Group()
  const map = puffTexture()
  const materials = COLOURS.flatMap((color) =>
    [0, 1, 2].map((k) => new THREE.SpriteMaterial({ map, color, rotation: k * 2.1 + color, transparent: true, depthWrite: false })),
  )
  // the middle: seen from outside it is the far wall behind the billows, from inside it covers the whole view; so nothing shows through
  const coreGeo = new THREE.SphereGeometry(SMOKE.radius, 24, 16)
  const coreMat = new THREE.MeshBasicMaterial({ color: 0x8c8c8c, side: THREE.BackSide })

  const makeCloud = (): THREE.Group => {
    const cloud = new THREE.Group()
    cloud.name = 'smoke-cloud'
    cloud.add(new THREE.Mesh(coreGeo, coreMat))
    for (let i = 0; i < PUFFS; i++) {
      // a golden-angle spiral over the ball: even cover with no randomness
      const y = 1 - (2 * (i + 0.5)) / PUFFS
      const ring = Math.sqrt(1 - y * y)
      const a = i * 2.399963
      const out = SMOKE.radius * (i % 3 === 0 ? 0.55 : 0.9)
      const shade = Math.min(COLOURS.length - 1, Math.max(0, Math.floor((y + 1) * 2 + rnd(i) * 2.4 - 0.7)))
      const sprite = new THREE.Sprite(materials[shade * 3 + (i % 3)]!)
      sprite.position.set(Math.cos(a) * ring * out, y * out, Math.sin(a) * ring * out)
      sprite.userData = { home: sprite.position.clone(), size: 2.8 + rnd(i + 7) * 1.6, phase: rnd(i + 13) * 6.28 }
      cloud.add(sprite)
    }
    return cloud
  }

  const clouds = new Map<number, THREE.Group>()
  const spare = [makeCloud()] // in the group from the start so the precompile builds its programs
  group.add(spare[0]!)
  return {
    group,
    update(state) {
      const live = new Set<number>()
      for (const c of state.clouds) {
        live.add(c.id)
        let cloud = clouds.get(c.id)
        if (!cloud) {
          cloud = spare.pop() ?? makeCloud()
          clouds.set(c.id, cloud)
          group.add(cloud)
          cloud.visible = true
          cloud.position.set(c.pos[0], c.pos[1], c.pos[2])
        }
        // all motion comes from ticksLeft, so a pause freezes it
        const age = ticks(SMOKE.duration) - c.ticksLeft
        const swell = 1 - (1 - Math.min(1, age / GROW)) ** 3
        const size = (0.15 + 0.85 * swell) * (0.3 + 0.7 * Math.min(1, c.ticksLeft / FADE))
        cloud.scale.setScalar(size)
        cloud.position.y = c.pos[1] - (1 - swell) * SMOKE.lift // it rises out of the canister
        cloud.rotation.y = age * 0.0015
        for (const s of cloud.children) {
          if (!(s instanceof THREE.Sprite)) continue
          const { home, size: w, phase } = s.userData as { home: THREE.Vector3; size: number; phase: number }
          const t = age * 0.012 + phase
          s.position.set(home.x + Math.sin(t) * 0.25, home.y + Math.sin(t * 0.7) * 0.2, home.z + Math.cos(t * 0.9) * 0.25)
          s.scale.setScalar(w * (1 + Math.sin(t * 0.8) * 0.08)) // the cloud's own scale comes on top (the sprite shader reads the world matrix)
        }
      }
      for (const [id, cloud] of clouds) {
        if (live.has(id)) continue
        group.remove(cloud)
        clouds.delete(id)
        spare.push(cloud)
      }
    },
  }
}
