// TEST HELPER (BL-137 rule 2): a figure part as a mesh, for the tests (and the pages of the browser tests) that read per-part geometry, bounds, tokens and the part's world
// matrix. A figure is one skinned body mesh plus the gun, so the seven body parts are no longer objects of their own; `partOf` cuts the part out of the merged body geometry by
// `userData.parts` (the vertex range) and brings it back into the part's own coordinates, the ones the 8-mesh figure had, on a stand-in mesh that sits where the old mesh sat
// (its bone's world matrix moved by the part's offset from the pivot). The gun is returned as it is. Imported by tests only, never by the game.
import * as THREE from 'three'
import type { PartInfo } from '../actors'

const BONE_OF: Record<string, string> = { body: 'upper', armL: 'shoulderL', armR: 'shoulderR', thighL: 'hipL', thighR: 'hipR', shinL: 'kneeL', shinR: 'kneeR' }
const slices = new WeakMap<THREE.BufferGeometry, Map<string, THREE.BufferGeometry>>()
const stands = new WeakMap<THREE.Object3D, Map<string, THREE.Mesh>>()

/** The geometry of one body part cut out of the merged body geometry; cached, so the same merged geometry gives the same object. */
export function partGeometry(merged: THREE.BufferGeometry, name: string, info: PartInfo): THREE.BufferGeometry {
  const byName = slices.get(merged) ?? slices.set(merged, new Map()).get(merged)!
  const hit = byName.get(name)
  if (hit) return hit
  const g = new THREE.BufferGeometry()
  for (const key of ['position', 'normal', 'color', 'mk', 'bao']) {
    const a = merged.getAttribute(key)!
    const out = new Float32Array(info.count * a.itemSize)
    for (let i = 0; i < info.count; i++) for (let k = 0; k < a.itemSize; k++) out[i * a.itemSize + k] = a.getComponent(info.first + i, k)
    if (key === 'position') for (let i = 0; i < info.count; i++) for (let k = 0; k < 3; k++) out[i * 3 + k]! -= info.offset.getComponent(k)
    g.setAttribute(key, new THREE.BufferAttribute(out, a.itemSize))
  }
  byName.set(name, g)
  return g
}

/** The skinned body mesh of a figure root. */
export const bodyOf = (root: THREE.Object3D): THREE.SkinnedMesh => root.getObjectByName('figureBody') as THREE.SkinnedMesh

/** A rig part as a mesh (see the file header); `root.updateMatrixWorld` is called here. */
export function partOf(root: THREE.Object3D, name: string): THREE.Mesh {
  if (name === 'gun') return root.getObjectByName('gun') as THREE.Mesh
  const info = (root.userData.parts as Record<string, PartInfo>)[name]!
  const byName = stands.get(root) ?? stands.set(root, new Map()).get(root)!
  const body = bodyOf(root)
  const m = byName.get(name) ?? new THREE.Mesh(undefined, body.material)
  byName.set(name, m)
  m.name = name
  m.geometry = partGeometry(body.geometry, name, info)
  m.userData.lod = info.lod
  root.updateMatrixWorld(true)
  const bone = root.getObjectByName(BONE_OF[name]!)!
  m.matrixWorld.multiplyMatrices(bone.matrixWorld, new THREE.Matrix4().makeTranslation(info.offset.x - info.pivot.x, info.offset.y - info.pivot.y, info.offset.z - info.pivot.z))
  m.matrixWorldAutoUpdate = false
  return m
}
