// TEST ORACLE (BL-137 rule 2): the figure as it was built before the draw-call merge, eight meshes on plain pivot groups, kept so the tests can
// compare the vertex positions of the skinned figure with it (like `bruteforce.ts` for the grid, BL-135). Imported by tests only, never by the game.
// It has no pose code: a test copies the transforms of the pivots of the real figure onto the groups of the same names here and reads the vertices.
import * as THREE from 'three'
import type { Team } from '../../sim/state'
import { farArm, farBody, farShin, farThigh } from '../farfigure'
import { type GunClass, gunGeometry } from '../guns'
import { nearArm, nearBody, nearShin, nearThigh } from '../soldier'
import { GUN_MOUNT } from '../tokens'

export type Part8 = 'body' | 'armL' | 'armR' | 'thighL' | 'thighR' | 'shinL' | 'shinR' | 'gun'

const HIP = 0.9
const THIGH = 0.44
const SHOULDER_X = 0.165
const SHOULDER_Y = 1.47

export interface Figure8 {
  root: THREE.Group
  parts: Record<Part8, THREE.Mesh>
}

/** The old `create` and `setLod` of `actors.ts`: the pivots `upper`, `weaponPivot`, `shoulderL/R`, `hipL/R`, `kneeL/R` under `rig` and `tilt`, the eight meshes, the gun of `gunClass` on its mount. */
export function buildFigure8(team: Team, level: 'near' | 'far', gunClass: GunClass = 'rifle'): Figure8 {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true })
  const mesh = (name: Part8, geometry: THREE.BufferGeometry): THREE.Mesh => {
    const o = new THREE.Mesh(geometry, material)
    o.name = name
    return o
  }
  const pivot = (name: string, x: number, y: number, z = 0): THREE.Group => {
    const g = new THREE.Group()
    g.name = name
    g.position.set(x, y, z)
    return g
  }
  const near = level === 'near'
  const parts: Record<Part8, THREE.Mesh> = {
    body: mesh('body', near ? nearBody(team) : farBody(team)),
    armL: mesh('armL', near ? nearArm(team, -1) : farArm(team, -1)),
    armR: mesh('armR', near ? nearArm(team, 1) : farArm(team, 1)),
    thighL: mesh('thighL', near ? nearThigh(-1) : farThigh(-1)),
    thighR: mesh('thighR', near ? nearThigh(1) : farThigh(1)),
    shinL: mesh('shinL', near ? nearShin(-1) : farShin()),
    shinR: mesh('shinR', near ? nearShin(1) : farShin()),
    gun: mesh('gun', gunGeometry(gunClass, level)),
  }
  parts.body.position.y = -HIP
  parts.gun.rotation.order = 'YXZ'
  const mount = GUN_MOUNT[gunClass]
  parts.gun.position.set(...mount.pos)
  parts.gun.rotation.set(mount.pitch, mount.yaw, 0, 'YXZ')
  const shoulder = [pivot('shoulderL', -SHOULDER_X, SHOULDER_Y - HIP), pivot('shoulderR', SHOULDER_X, SHOULDER_Y - HIP)]
  shoulder[0]!.add(parts.armL)
  shoulder[1]!.add(parts.armR)
  const weapon = new THREE.Group()
  weapon.name = 'weaponPivot'
  weapon.matrixAutoUpdate = false
  weapon.add(...shoulder, parts.gun)
  const upper = pivot('upper', 0, HIP)
  upper.add(parts.body, weapon)
  const hip = [pivot('hipL', -0.09, HIP), pivot('hipR', 0.09, HIP)]
  for (const h of hip) h.rotation.order = 'YXZ'
  const knee = [pivot('kneeL', 0, -THIGH), pivot('kneeR', 0, -THIGH)]
  hip[0]!.add(parts.thighL, knee[0]!)
  hip[1]!.add(parts.thighR, knee[1]!)
  knee[0]!.add(parts.shinL)
  knee[1]!.add(parts.shinR)
  const rig = new THREE.Group()
  rig.name = 'rig'
  rig.add(upper, ...hip)
  const tilt = new THREE.Group()
  tilt.name = 'tilt'
  tilt.rotation.order = 'YXZ'
  tilt.add(rig)
  const root = new THREE.Group()
  root.add(tilt)
  return { root, parts }
}

/** Copies the transform of every pivot group of `from` (a real figure root) onto the group of the same name in `to`, so the oracle stands in the same pose. */
export function copyPose(from: THREE.Object3D, to: THREE.Object3D): void {
  to.position.copy(from.position)
  to.quaternion.copy(from.quaternion)
  for (const name of ['tilt', 'rig', 'upper', 'weaponPivot', 'shoulderL', 'shoulderR', 'hipL', 'hipR', 'kneeL', 'kneeR']) {
    const a = from.getObjectByName(name)!
    const b = to.getObjectByName(name)!
    b.position.copy(a.position)
    b.quaternion.copy(a.quaternion)
    b.scale.copy(a.scale)
    if (!b.matrixAutoUpdate) b.matrix.copy(a.matrix)
  }
}
