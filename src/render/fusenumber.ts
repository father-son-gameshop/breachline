// The countdown over the player's own flying grenade (BL-55 rule 11 (e)). Reads state only; never writes the sim.
import * as THREE from 'three'
import { fuseCountdown } from '../sim/selectors'
import type { SimState } from '../sim/state'

/** BL-55 rule 11 (e): the number floats 0.4 m above the ball; `height` is the sprite's size in the unit of a sprite without size attenuation, so its screen fraction is `height * P11 / 2` (P11 = 1 / tan(vfov / 2)), about 0.032 at a vertical fov of 70 degrees (about 35 px at 1080p); `update` rescales it with the camera's P11, so the ADS zoom does not grow it; the two colours of the text. */
export const FUSE_NUMBER = { lift: 0.4, height: 0.045, white: '#f2f2f2', red: '#ff4a3a' } as const

/** The 27 pictures: the 16 texts 1.0 to 2.5 in white, then the 11 texts 0.0 to 1.0 in red, one cell each of one sheet. */
const CELLS: { text: string; red: boolean }[] = [
  ...Array.from({ length: 16 }, (_, i) => ({ text: ((10 + i) / 10).toFixed(1), red: false })),
  ...Array.from({ length: 11 }, (_, i) => ({ text: (i / 10).toFixed(1), red: true })),
]
const COLS = 9
const ROWS = 3
const CELL = { w: 128, h: 64 }
const HIP_P11 = 1 / Math.tan((35 * Math.PI) / 180) // P11 of the hip view (vertical fov 70): the size `height` is for

export interface FuseNumber {
  group: THREE.Group
  /** The one sheet texture (empty without a 2D canvas): the renderer uploads it with the rest before the precompile. */
  uploads: THREE.Texture[]
  update(state: SimState, camera: THREE.Camera): void
}

/** Draws the 27 texts on one canvas, or returns null where there is no 2D canvas (a test in Node). */
function drawSheet(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null
  const c = document.createElement('canvas')
  const g = c.getContext('2d')
  if (!g) return null
  c.width = COLS * CELL.w
  c.height = ROWS * CELL.h
  g.font = 'bold 52px sans-serif'
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.lineJoin = 'round'
  g.lineWidth = 8
  g.strokeStyle = '#000000'
  CELLS.forEach((cell, i) => {
    const x = (i % COLS) * CELL.w + CELL.w / 2
    const y = Math.floor(i / COLS) * CELL.h + CELL.h / 2
    g.strokeText(cell.text, x, y)
    g.fillStyle = cell.red ? FUSE_NUMBER.red : FUSE_NUMBER.white
    g.fillText(cell.text, x, y)
  })
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.generateMipmaps = true // WebGL2 (three.js r163+) mipmaps a non-power-of-two sheet; without them the number shimmers at small sizes
  t.minFilter = THREE.LinearMipmapLinearFilter
  return t
}

export function createFuseNumber(): FuseNumber {
  const group = new THREE.Group()
  group.name = 'fuse-numbers'
  const sheet = drawSheet()
  const material = new THREE.SpriteMaterial({ map: sheet, transparent: true, sizeAttenuation: false, depthTest: false, depthWrite: false, fog: false })
  if (sheet) sheet.repeat.set(1 / COLS, 1 / ROWS)
  const sprite = new THREE.Sprite(material)
  sprite.name = 'fuse-number'
  sprite.scale.set(FUSE_NUMBER.height * (CELL.w / CELL.h), FUSE_NUMBER.height, 1)
  sprite.center.set(0.5, 0) // the glyph's bottom sits on the anchor: the number floats above the ball at any range
  sprite.renderOrder = 70
  sprite.frustumCulled = false
  group.add(sprite) // visible from the start so the precompile builds its program; the renderer hides it afterwards
  return {
    group,
    uploads: sheet ? [sheet] : [],
    update(state, camera) {
      const fuse = fuseCountdown(state)
      const frag = state.projectiles.find((p) => p.kind === 'frag' && p.ownerId === state.player.id)
      sprite.visible = !!fuse && !!frag
      if (!fuse || !frag) return
      sprite.position.set(frag.pos[0], frag.pos[1] + FUSE_NUMBER.lift, frag.pos[2])
      const k = HIP_P11 / camera.projectionMatrix.elements[5]! // 1 at the hip, 1 / zoom when zoomed: the same height on the screen
      sprite.scale.set(FUSE_NUMBER.height * (CELL.w / CELL.h) * k, FUSE_NUMBER.height * k, 1)
      sprite.userData.text = fuse.text
      sprite.userData.red = fuse.red
      if (sheet) {
        const i = CELLS.findIndex((c) => c.text === fuse.text && c.red === fuse.red)
        sheet.offset.set((i % COLS) / COLS, (ROWS - 1 - Math.floor(i / COLS)) / ROWS)
      }
    },
  }
}
