// The sun shadow that follows the player on Ridgeline (BL-137 rule 6): a window of 200 m on the ground around the player, on a 16 m grid, drawn with the 2048 map so that a
// texel is about 0.097 m. The sun's light camera is a square, sun-aligned box, so a ground square needs a half extent of 140 m unrolled (a texel of 0.137 m); the camera is rolled
// DIAGONALLY instead, so that the long diagonal of the projected square runs at 45 degrees to the camera axes, which needs about 99.5 m. Drawing only: nothing here touches the sim.
import * as THREE from 'three'
import type { Vec3 } from '../map/map'

export const SHADOW_WINDOW = {
  /** Side of the square of ground the shadow covers, metres. */
  side: 200,
  /** The window is centred on a multiple of this, and is redrawn when the player is this far from the centre of the last draw. */
  grid: 16,
  /** The shortest time between two redraws, seconds (a respawn teleport ignores it). */
  minGapSec: 1,
  /** Added to the derived near and far planes, metres. */
  margin: 2,
} as const

/** The light camera of the window, derived from the sun's direction and the map height. */
export interface ShadowFrame {
  /** Half the side of the orthographic box, metres. */
  half: number
  /** The camera's up vector before `lookAt`: the roll. */
  up: THREE.Vector3
  /** Distance of the light from the centre of the window, along the sun direction. */
  distance: number
  near: number
  far: number
}

/**
 * The frame for `towardsSun` (unit vector towards the sun): the roll that puts the long diagonal of the projected ground square at 45 degrees to the camera axes, the half
 * extent that holds the square, and the distance, near and far that hold every box that can cast into the window: a point of height `mapHeight` casts onto the ground at
 * the distance `mapHeight / sun.y` further along the sun direction than the ground point it shades.
 */
export function shadowFrame(towardsSun: THREE.Vector3, mapHeight: number): ShadowFrame {
  const z = towardsSun.clone().normalize()
  const x0 = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), z).normalize()
  const y0 = new THREE.Vector3().crossVectors(z, x0)
  const h = SHADOW_WINDOW.side / 2
  const ground = [[-h, -h], [h, -h], [h, h], [-h, h]].map(([a, b]) => new THREE.Vector3(a, 0, b)) // corners of the ground square about its centre
  const flat = ground.map((p) => [p.dot(x0), p.dot(y0)] as const)
  const diagonal = (i: number, j: number): [number, number] => [flat[j]![0] - flat[i]![0], flat[j]![1] - flat[i]![1]]
  const [d1, d2] = [diagonal(0, 2), diagonal(1, 3)]
  const d = Math.hypot(...d1) >= Math.hypot(...d2) ? d1 : d2
  const delta = Math.atan2(d[1], d[0]) - Math.PI / 4 // rotating the axes by this puts the long diagonal at 45 degrees
  const [c, s] = [Math.cos(delta), Math.sin(delta)]
  const half = Math.max(...flat.flatMap(([x, y]) => [Math.abs(x * c + y * s), Math.abs(-x * s + y * c)]))
  const up = x0.clone().multiplyScalar(-s).add(y0.clone().multiplyScalar(c)) // the rotated y axis
  // depth along the sun direction: ground points span [min, max] of (p . sun); a caster sits up to `mapHeight / sun.y` further towards the sun
  const along = ground.map((p) => p.dot(z))
  const lift = mapHeight / z.y
  const top = Math.max(...along) + lift + SHADOW_WINDOW.margin
  const bottom = Math.min(...along) - SHADOW_WINDOW.margin
  const distance = top + 10
  return { half, up, distance, near: distance - top, far: distance - bottom }
}

export interface ShadowWindow {
  frame: ShadowFrame
  /** The ground point at the centre of the window, x and z. */
  centre: [number, number]
  /**
   * Called every frame with the player's feet and the time in seconds. Moves the window and asks for one redraw (`shadowMap.needsUpdate = true`) at the first call, when the player is
   * 16 m or more from the centre of the last draw and a second has passed since it, and at once (ignoring the second) when the player jumped 16 m or more since the last call (a
   * respawn teleport). Returns whether it asked.
   */
  update(player: Vec3, nowSec: number, shadowMap: { needsUpdate: boolean }): boolean
}

/** Puts the sun and its shadow camera on the window; `groundY` is the ground height. The window starts centred on `start` (x, z) and moves on its first update. */
export function createShadowWindow(sun: THREE.DirectionalLight, towardsSun: THREE.Vector3, mapHeight: number, groundY: number, start: [number, number]): ShadowWindow {
  const frame = shadowFrame(towardsSun, mapHeight)
  const cam = sun.shadow.camera as THREE.OrthographicCamera
  Object.assign(cam, { left: -frame.half, right: frame.half, top: frame.half, bottom: -frame.half, near: frame.near, far: frame.far })
  cam.up.copy(frame.up)
  cam.updateProjectionMatrix()
  const dir = towardsSun.clone().normalize()
  let last: [number, number] | null = null // the player's x and z at the previous call
  let drawn: number | null = null // the time of the last redraw
  const w: ShadowWindow = {
    frame,
    centre: [start[0], start[1]],
    update(player, nowSec, shadowMap) {
      const jumped = last !== null && Math.hypot(player[0] - last[0], player[2] - last[1]) >= SHADOW_WINDOW.grid
      if (last) [last[0], last[1]] = [player[0], player[2]] // in place: no allocation per frame
      else last = [player[0], player[2]]
      const away = Math.hypot(player[0] - w.centre[0], player[2] - w.centre[1]) >= SHADOW_WINDOW.grid
      if (!(drawn === null || jumped || (away && nowSec - drawn >= SHADOW_WINDOW.minGapSec))) return false
      w.centre = [Math.round(player[0] / SHADOW_WINDOW.grid) * SHADOW_WINDOW.grid, Math.round(player[2] / SHADOW_WINDOW.grid) * SHADOW_WINDOW.grid]
      sun.target.position.set(w.centre[0], groundY, w.centre[1])
      sun.position.copy(dir).multiplyScalar(frame.distance).add(sun.target.position)
      drawn = nowSec
      shadowMap.needsUpdate = true
      return true
    },
  }
  w.centre = [Math.round(start[0] / SHADOW_WINDOW.grid) * SHADOW_WINDOW.grid, Math.round(start[1] / SHADOW_WINDOW.grid) * SHADOW_WINDOW.grid]
  sun.target.position.set(w.centre[0], groundY, w.centre[1])
  sun.position.copy(dir).multiplyScalar(frame.distance).add(sun.target.position)
  return w
}
