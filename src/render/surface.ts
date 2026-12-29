// The surface of the soldiers (BL-104, BL-107): ONE patched MeshStandardMaterial per figure, drawn in code like the world of look.ts. A
// four-tone camo per team from the object-space position of the vertex, fabric weave, webbing rows and grain as bump from noise (faded
// out where one pixel covers more than one period), dirt, scuffed and worn edges, roughness and metalness per material kind, baked vertex
// occlusion `bao`, and, on near and first-person figures, fine bumps from five CC0 normal maps (triplanar from the object position).
// Every vertex carries the kind in the attribute `mk` and the occlusion in `bao`. Nothing moves: no time uniform.
import * as THREE from 'three'
import type { Team } from '../sim/state'
import { skyEnvironmentMaterial } from './sky'
import { FIGURE_DETAIL, type FigureDetail, type FigurePack } from './world'

/** The material kinds (the value of the vertex attribute `mk`). 5 was the prototype's skin kind and is not used: a soldier has no skin. 8 is leather (gloves, boots), 9 is wood (the AK-47's furniture, BL-124). */
export const MK = { camo: 0, fabric: 1, web: 2, poly: 3, metal: 4, lens: 6, rail: 7, leather: 8, wood: 9 } as const
export type MkName = keyof typeof MK

/** The `uDetail` uniform of a figure material (made by `figureMaterial`, 0 or 1): the one place that reads it out of `userData`. */
export const detailUniform = (m: THREE.Material): { value: number } => m.userData.uDetail as { value: number }
/** The `uGun` uniform: 1 on the first-person gun material only (BL-197), 0 on every other figure material. */
export const gunUniform = (m: THREE.Material): { value: number } => m.userData.uGun as { value: number }

/** The four camo tones of each team (sRGB hex): Meridian grey-green, Ashfall arid tan (the first two moved to keep the carrier readable, BL-98). */
export const CAMO_TOKENS: Record<Team, [number, number, number, number]> = {
  A: [0x666d62, 0x50584e, 0x7d8276, 0x3e443d],
  B: [0x948662, 0x807a4f, 0xa89878, 0x5f5240],
}

/** Roughness and metalness of each kind. */
export const MK_LOOK: Record<MkName, { roughness: number; metalness: number }> = {
  camo: { roughness: 0.92, metalness: 0 },
  fabric: { roughness: 0.92, metalness: 0 },
  web: { roughness: 0.92, metalness: 0 },
  poly: { roughness: 0.62, metalness: 0 },
  metal: { roughness: 0.42, metalness: 0.55 },
  lens: { roughness: 0.08, metalness: 0 },
  rail: { roughness: 0.45, metalness: 0.55 },
  leather: { roughness: 0.78, metalness: 0 },
  wood: { roughness: 0.55, metalness: 0 }, // a satin lacquer (BL-124); no roughness map is used
}

/**
 * The first-person gun only (BL-196, BL-197), behind the uniform `uGun`: gun metal from the colour and roughness of the `blue_metal_plate` scan (brightness
 * only, so the gun keeps its token colour), worn bright edges, a glint that moves with the view, and oiled walnut. `strip` is the part of the scan's u axis
 * that has no plate joint; it runs along the gun and is mirrored, so it has no seam either.
 */
export const GUN_LOOK = {
  perMetre: 2.5,
  strip: { from: 0.32, width: 0.44 },
  /** How far the colour follows the scan's brightness, and the lift of a dark token (a light steel token is not lifted). */
  colour: 1,
  /** The brightness and roughness ratios are raised to this power, so the scan's wear reads at arm's length; `neutral` takes the blue out of the dark tokens. */
  contrast: 1.8,
  neutral: 0.6,
  lift: 1.6,
  polyLift: 1.55,
  roughness: 0.38,
  roughMin: 0.22,
  roughMax: 0.7,
  metalness: 0.7,
  envMapIntensity: 1.2,
  glint: 0.25,
  glintPower: 24,
  wornColour: 0x8a8a86,
  wornMix: 0.6,
  wornRoughness: 0.3,
  /** A token more saturated than this (linear rgb, 0 to 1) keeps its colour: brass gets no `neutral`, no worn grey and no grey edge. */
  keepColour: 0.75,
  /** `figure` is the strength of the broad dark and light bands drawn along the gun over the scan's fine grain; `glint` is the oil's shine. */
  wood: { grain: 1.8, darken: 0.8, figure: 0.9, glint: 0.07, roughness: 0.3, wornColour: 1.6, wornRoughness: 0.7 },
}

/** One row of molle webbing every 38 mm in y. (Rail teeth are geometry on the guns, BL-99: the shader draws none.) */
export const WEBBING_PERIOD = 0.038

const KINDS = Object.keys(MK) as MkName[]
/** A GLSL chain `k < 0.5 ? a : k < 1.5 ? b : ... : last` that picks one number per kind. */
const pick = (value: (name: MkName) => number): string =>
  KINDS.map((n, i) => (i === KINDS.length - 1 ? value(n).toFixed(2) : `blK < ${(MK[n] + 0.5).toFixed(1)} ? ${value(n).toFixed(2)} : `)).join('')
// (the kinds in `MK` are in ascending order of value, which both this chain and the `if` list of `detailKindGlsl` rely on)

const SHADER_COMMON = /* glsl */ `
varying vec3 vBlO;
varying float vBlK;
varying float vBao;
varying vec3 vBlN;
float bh(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float bn(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(bh(i), bh(i + vec3(1,0,0)), f.x), mix(bh(i + vec3(0,1,0)), bh(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(bh(i + vec3(0,0,1)), bh(i + vec3(1,0,1)), f.x), mix(bh(i + vec3(0,1,1)), bh(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float bfbm(vec3 p) { return 0.55 * bn(p) + 0.3 * bn(p * 2.03 + 7.1) + 0.15 * bn(p * 4.1 + 3.3); }
`

const FRAG_EXTRA = /* glsl */ `
uniform vec3 camo0; uniform vec3 camo1; uniform vec3 camo2; uniform vec3 camo3;
uniform vec3 gunWorn;
vec3 blPerturb(vec3 surf_pos, vec3 surf_norm, vec2 dHdxy, float fd) {
  vec3 vSigmaX = normalize(dFdx(surf_pos)); vec3 vSigmaY = normalize(dFdy(surf_pos));
  vec3 R1 = cross(vSigmaY, surf_norm); vec3 R2 = cross(surf_norm, vSigmaX);
  float fDet = dot(vSigmaX, R1) * fd;
  vec3 vGrad = sign(fDet) * (dHdxy.x * R1 + dHdxy.y * R2);
  return normalize(abs(fDet) * surf_norm - vGrad);
}
// height field of the surface detail per kind, faded out where a pixel covers more than one period
float blHeight(vec3 p, float k) {
  float fw = length(fwidth(p));
  float h = 0.0;
  if (k < 2.5) { // camo, fabric, web: weave and creases
    float weave = (sin(p.x * 1400.0 + p.y * 1400.0) + sin(p.y * 1400.0 - p.z * 1400.0)) * 0.5;
    h += 0.00012 * weave * (1.0 - smoothstep(0.0008, 0.003, fw));
    h += 0.0035 * bn(p * vec3(9.0, 28.0, 9.0)) * (1.0 - smoothstep(0.01, 0.04, fw));
  }
  if (abs(k - 2.0) < 0.5) { // webbing rows
    float r = fract(p.y / ${WEBBING_PERIOD.toFixed(3)});
    h -= 0.0016 * (1.0 - smoothstep(0.0, 0.18, r)) * (1.0 - smoothstep(0.006, 0.02, fw));
  }
  if (abs(k - 3.0) < 0.5 || abs(k - 4.0) < 0.5) h += 0.0004 * bn(p * 120.0) * (1.0 - smoothstep(0.003, 0.01, fw));
  return h;
}
`

/** A GLSL float literal ("2.0", "3.57"). */
const lit = (n: number): string => (Number.isInteger(n) ? n.toFixed(1) : String(n))
const PER = FIGURE_DETAIL.perMetre

/** The sampler uniform and the tile frequency (tiles per metre) of each pack of BL-107's table. */
const PACK_SAMPLER: Record<FigurePack, { sampler: string; perMetre: number }> = {
  stretch_poplin: { sampler: 'tFab', perMetre: PER.fab },
  bi_stretch: { sampler: 'tWeb', perMetre: PER.web },
  weathered_pvc_tank: { sampler: 'tPoly', perMetre: PER.poly },
  fabric_leather_02: { sampler: 'tLea', perMetre: PER.lea },
  blue_metal_plate: { sampler: 'tMet', perMetre: PER.met },
  black_walnut_veneer_01: { sampler: 'tWood', perMetre: PER.wood },
}

/**
 * The two GLSL functions that choose the tile frequency and the sampler of a kind, built from `packOfKind` (default `FIGURE_DETAIL.packOfKind`,
 * BL-107's table), so the table is the one place that says which kind takes its bump from which file. A kind with no pack (the lens) has no bump.
 */
export function detailKindGlsl(packOfKind: Record<MkName, FigurePack | null> = FIGURE_DETAIL.packOfKind): string {
  const pack = (n: MkName): { sampler: string; perMetre: number } | null => {
    const p = packOfKind[n]
    return p ? PACK_SAMPLER[p] : null
  }
  const scale = KINDS.map((n, i) => {
    const v = pack(n) ? lit(pack(n)!.perMetre) : '0.0'
    return i === KINDS.length - 1 ? v : `k < ${(MK[n] + 0.5).toFixed(1)} ? ${v} : `
  }).join('')
  const samples = KINDS.map((n) => `  if (k < ${(MK[n] + 0.5).toFixed(1)}) return ${pack(n) ? `textureGrad(${pack(n)!.sampler}, uv, dx, dy).xyz * 2.0 - 1.0` : 'vec3(0.0, 0.0, 1.0)'};`).join('\n')
  return `float blScale(float k) { return ${scale}; }\nvec3 blSampleK(float k, vec2 uv, vec2 dx, vec2 dy) {\n${samples}\n  return vec3(0.0, 0.0, 1.0);\n}`
}

// BL-107: fine bumps from five normal maps, sampled triplanar from the object-space position at the real tile size of each scan (tiles per metre in
// `FIGURE_DETAIL.perMetre`), with a derivative tangent frame (no tangent attribute) and textureGrad. `uDetail` guards the whole path: a far figure skips every fetch.
// BL-124: kind wood also takes its albedo from the scan's diffuse map (tWoodD), triplanar like the bump, divided by the mean colour of the map so that
// the mean colour of the wood stays the vertex token. The mean is the top mip level of the map (the GPU has averaged the 1024 x 1024 texels by then).
const WOOD_MEAN_LOD = 10
const W = FIGURE_DETAIL.woodAxes
/** The image axes of a wood projection in place of the plain ones: `wd` is true on kind wood. */
const axes = (v: string, plain: string, wood: string): string => `(ga ? ${v}.${wood} : ${v}.${plain})`
const DETAIL_FRAG = /* glsl */ `
uniform sampler2D tFab; uniform sampler2D tWeb; uniform sampler2D tLea; uniform sampler2D tPoly; uniform sampler2D tMet; uniform sampler2D tWood; uniform sampler2D tWoodD; uniform float uDetail;
uniform sampler2D tGunD; uniform sampler2D tGunR; uniform float uGun;
${detailKindGlsl()}
bool blIsMetal(float k) { return k > 3.5 && k < 4.5 || k > 6.5 && k < 7.5; }
float blLum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float blSat(vec3 c) { float hi = max(max(c.r, c.g), c.b); return (hi - min(min(c.r, c.g), c.b)) / max(hi, 0.0001); }
// the joint-free strip of the metal scan along u, mirrored: the derivatives flip with it, so the tangent frame stays right
void blStrip(inout vec2 u, inout vec2 ux, inout vec2 uy) {
  float t = fract(u.x * ${lit(0.5 / GUN_LOOK.strip.width)} + 0.27); // the offset keeps the mirror lines off the gun's centre line
  float sg = t < 0.5 ? -1.0 : 1.0;
  u.x = ${lit(GUN_LOOK.strip.from)} + ${lit(GUN_LOOK.strip.width)} * abs(t * 2.0 - 1.0);
  ux.x *= sg; uy.x *= sg;
}
// one isotropic fetch at the mip level of the pixel: an anisotropic textureGrad per map and projection cost twice the frame (BL-198)
vec2 blGunTexel(vec2 u, vec2 ux, vec2 uy) {
  blStrip(u, ux, uy);
  float lod = 0.5 * log2(max(sqrt(dot(ux, ux) * dot(uy, uy)) * ${lit(1 << (2 * WOOD_MEAN_LOD))}, 1.0));
  return vec2(blLum(textureLod(tGunD, u, lod).rgb), textureLod(tGunR, u, lod).g);
}
/** The brightness and the roughness of the metal scan at this point, each divided by the mean of its map (1.0 with the flat stand-ins). The face's own axis alone: no blend. */
vec2 blGunMaps() {
  vec3 q = vBlO * ${lit(GUN_LOOK.perMetre)}; vec3 qx = dFdx(q); vec3 qy = dFdy(q);
  vec3 w = abs(vBlN);
  vec2 s = w.x > w.y && w.x > w.z ? blGunTexel(q.${W.x}, qx.${W.x}, qy.${W.x}) : w.y > w.z ? blGunTexel(q.${W.y}, qx.${W.y}, qy.${W.y}) : blGunTexel(q.${W.z}, qx.${W.z}, qy.${W.z});
  vec2 mean = vec2(blLum(textureLod(tGunD, vec2(0.5), ${lit(WOOD_MEAN_LOD)}).rgb), textureLod(tGunR, vec2(0.5), ${lit(WOOD_MEAN_LOD)}).g);
  return clamp(s / max(mean, vec2(0.004)), vec2(0.45), vec2(1.6));
}
vec3 blWoodAlbedo(float k) {
  vec3 q = vBlO * ${lit(PER.wood)}; vec3 qx = dFdx(q); vec3 qy = dFdy(q);
  if (k < 8.5 || k > 9.5) return vec3(1.0);
  vec3 w = pow(abs(normalize(vBlN)), vec3(6.0)); w /= (w.x + w.y + w.z);
  vec3 c = vec3(0.0); float ws = 0.0;
  if (w.x > 0.02) { c += w.x * textureGrad(tWoodD, q.${W.x}, qx.${W.x}, qy.${W.x}).rgb; ws += w.x; }
  if (w.y > 0.02) { c += w.y * textureGrad(tWoodD, q.${W.y}, qx.${W.y}, qy.${W.y}).rgb; ws += w.y; }
  if (w.z > 0.02) { c += w.z * textureGrad(tWoodD, q.${W.z}, qx.${W.z}, qy.${W.z}).rgb; ws += w.z; }
  return c / ws / max(textureLod(tWoodD, vec2(0.5), ${lit(WOOD_MEAN_LOD)}).rgb, vec3(0.02));
}
vec3 blTbn(vec3 p0, vec3 p1, vec3 N, vec2 st0, vec2 st1, vec3 mapN) {
  vec3 q1p = cross(p1, N); vec3 q0p = cross(N, p0);
  vec3 T = q1p * st0.x + q0p * st1.x; vec3 B = q1p * st0.y + q0p * st1.y;
  float det = max(dot(T, T), dot(B, B)); float sc = det == 0.0 ? 0.0 : inversesqrt(det);
  return normalize(mat3(T * sc, B * sc, N) * mapN);
}
vec3 blDetailNormal(vec3 N, float k, vec3 viewPos) {
  bool gm = uGun > 0.0 && blIsMetal(k); // gun metal: the same plate at 4 tiles a metre, along the gun (BL-197)
  float s = gm ? ${lit(GUN_LOOK.perMetre)} : blScale(k);
  // every derivative first: s differs per pixel (the lens has no pack), and a derivative after a divergent return is undefined
  vec3 q = vBlO * s; vec3 qx = dFdx(q); vec3 qy = dFdy(q);
  vec3 p0 = dFdx(viewPos); vec3 p1 = dFdy(viewPos);
  if (s <= 0.0) return N;
  vec3 w = pow(abs(normalize(vBlN)), vec3(6.0)); w /= (w.x + w.y + w.z);
  bool wd = k > 8.5 && k < 9.5; // wood: its own image axes, grain along the gun (BL-124)
  float amp = uDetail * (k > 2.5 && k < 3.5 ? ${lit(FIGURE_DETAIL.strength.poly)} : wd ? ${lit(FIGURE_DETAIL.strength.wood)} : ${lit(FIGURE_DETAIL.strength.other)});
  bool ga = wd || gm;
  vec3 dn = vec3(0.0);
  if (w.x > 0.02) { vec2 u = ${axes('q', 'zy', W.x)}; vec2 ux = ${axes('qx', 'zy', W.x)}; vec2 uy = ${axes('qy', 'zy', W.x)}; if (gm) blStrip(u, ux, uy); vec3 m = blSampleK(k, u, ux, uy); m.xy *= amp; dn += w.x * (blTbn(p0, p1, N, ux, uy, m) - N); }
  if (w.y > 0.02) { vec2 u = ${axes('q', 'xz', W.y)}; vec2 ux = ${axes('qx', 'xz', W.y)}; vec2 uy = ${axes('qy', 'xz', W.y)}; if (gm) blStrip(u, ux, uy); vec3 m = blSampleK(k, u, ux, uy); m.xy *= amp; dn += w.y * (blTbn(p0, p1, N, ux, uy, m) - N); }
  if (w.z > 0.02) { vec2 u = ${axes('q', 'xy', W.z)}; vec2 ux = ${axes('qx', 'xy', W.z)}; vec2 uy = ${axes('qy', 'xy', W.z)}; if (gm) blStrip(u, ux, uy); vec3 m = blSampleK(k, u, ux, uy); m.xy *= amp; dn += w.z * (blTbn(p0, p1, N, ux, uy, m) - N); }
  return normalize(N + dn);
}
`

// Edge wear: on a crease (the screen-space change of the view normal) bare metal shows through on kinds metal and rail (40 % of the way) and polymer lightens (+45 %).
const EDGE_WEAR = /* glsl */ `
{
  float ew = smoothstep(0.035, 0.14, length(fwidth(vNormal)));
  if (!blKeep && (blK > 3.5 && blK < 4.5 || blK > 6.5 && blK < 7.5)) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.5, 0.5, 0.48), 0.4 * ew);
  else if (blK > 2.5 && blK < 3.5) diffuseColor.rgb *= 1.0 + 0.45 * ew;
}
`

// Baked occlusion: indirect light by `bao`, direct light by half of it.
const OCCLUSION = /* glsl */ `reflectedLight.indirectDiffuse *= vBao; reflectedLight.directDiffuse *= mix(1.0, vBao, 0.5); reflectedLight.indirectSpecular *= vBao;`

const COLOR_EXTRA = /* glsl */ `
float blK = floor(vBlK + 0.5);
if (blK < 0.5) {
  float n1 = bfbm(vBlO * 14.0);
  float n2 = bfbm(vBlO * 22.0 + 13.0);
  vec3 cc = camo0;
  cc = mix(cc, camo1, smoothstep(0.5, 0.53, n1));
  cc = mix(cc, camo2, smoothstep(0.6, 0.63, n2) * (1.0 - step(0.52, n1)));
  cc = mix(cc, camo3, smoothstep(0.66, 0.69, bfbm(vBlO * 30.0 + 5.0)));
  diffuseColor.rgb *= cc;
}
bool blGm = uGun > 0.0 && blIsMetal(blK);
vec2 blGunS = vec2(1.0);
bool blKeep = blGm && blSat(diffuseColor.rgb) > ${lit(GUN_LOOK.keepColour)}; // brass stays gold (read before the gun rules change the colour)
float blWorn = 0.0;
if (uGun > 0.0) {
  blGunS = blGunMaps();
  // worn edges: the rounded and chamfered faces (not facing one axis), broken up by noise
  blWorn = smoothstep(0.03, 0.25, 1.0 - max(max(abs(vBlN.x), abs(vBlN.y)), abs(vBlN.z))) * smoothstep(0.35, 0.75, bn(vBlO * 60.0));
}
if (uDetail > 0.0) {
  vec3 wa = blWoodAlbedo(blK); // kind wood only (BL-124); 1.0 on every other kind
  if (uGun > 0.0 && blK > 8.5 && blK < 9.5) wa = max(1.0 + ${lit(GUN_LOOK.wood.grain)} * (wa - 1.0), 0.15) * ${lit(GUN_LOOK.wood.darken)} * max(1.0 + ${lit(GUN_LOOK.wood.figure)} * (2.0 * bfbm(vBlO * vec3(55.0, 80.0, 9.0)) - 1.0), 0.45) * (1.0 + ${lit(GUN_LOOK.wood.wornColour - 1)} * blWorn);
  diffuseColor.rgb *= wa;
}
if (blGm) {
  float lift = mix(${lit(GUN_LOOK.lift)}, 1.0, smoothstep(0.1, 0.3, blLum(diffuseColor.rgb)));
  blGunS = pow(blGunS, vec2(${lit(GUN_LOOK.contrast)}));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(blLum(diffuseColor.rgb)), blKeep ? 0.0 : ${lit(GUN_LOOK.neutral)});
  diffuseColor.rgb *= mix(1.0, blGunS.x, ${lit(GUN_LOOK.colour)}) * lift;
  diffuseColor.rgb = mix(diffuseColor.rgb, gunWorn, blKeep ? 0.0 : ${lit(GUN_LOOK.wornMix)} * blWorn);
} else if (uGun > 0.0 && blK > 2.5 && blK < 3.5) diffuseColor.rgb *= ${lit(GUN_LOOK.polyLift)} * (1.0 + 0.6 * blWorn);
diffuseColor.rgb *= mix(0.86, 1.06, bn(vBlO * 9.0)); // dirt and fade
if (blK > 2.5 && blK < 4.5) diffuseColor.rgb *= 1.0 + 0.35 * smoothstep(0.82, 0.97, bn(vBlO * 70.0)); // scuffed edges
${EDGE_WEAR}`

const ROUGH = /* glsl */ `roughnessFactor = ${pick((n) => MK_LOOK[n].roughness)};
if (blGm) roughnessFactor = mix(clamp(${lit(GUN_LOOK.roughness)} * blGunS.y, ${lit(GUN_LOOK.roughMin)}, ${lit(GUN_LOOK.roughMax)}), ${lit(GUN_LOOK.wornRoughness)}, blWorn);
else if (uGun > 0.0 && blK > 8.5) roughnessFactor = mix(${lit(GUN_LOOK.wood.roughness)}, ${lit(GUN_LOOK.wood.wornRoughness)}, blWorn);`
const METAL = /* glsl */ `metalnessFactor = ${pick((n) => MK_LOOK[n].metalness)};
if (blGm) metalnessFactor = ${lit(GUN_LOOK.metalness)};`
// the glint: a highlight where the reflected view ray meets a fixed direction of the world, so it travels over the metal as the player turns
const GLINT = /* glsl */ `if (blGm || uGun > 0.0 && blK > 8.5) {
  vec3 rw = inverseTransformDirection(reflect(-normalize(vViewPosition), normal), viewMatrix);
  reflectedLight.indirectSpecular += vec3((blGm ? ${lit(GUN_LOOK.glint)} : ${lit(GUN_LOOK.wood.glint)}) * pow(max(dot(rw, normalize(vec3(0.4, 0.74, 0.54))), 0.0), ${lit(GUN_LOOK.glintPower)}) * vBao);
}`

/** Stands in for a missing detail map (a failed load, or the flag off): a 1 x 1 flat normal (0.5, 0.5, 1), so the five samplers are always bound and the program is the same. */
let flatNormal: THREE.DataTexture | null = null
const flat = (): THREE.DataTexture => {
  if (!flatNormal) {
    flatNormal = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1)
    flatNormal.needsUpdate = true
  }
  return flatNormal
}

/**
 * Patches the standard shader of `material`: it EXTENDS three's own chunks (their text is kept), adds the camo palette of `team` as uniforms and binds the five detail maps.
 * The object-space point of every pattern (`vBlO`) is `position + blShift`: the merged figure geometry bakes `blShift = -offset` per part, so a limb samples the pattern at
 * the point of its own pivot-centred coordinates as before the merge (fix-1, review 1 render SHOULD 1); every other geometry that shares the program (guns, animals, crates, the view gun, the far figures) carries an explicit zero `blShift` (`paintMk`, geo.ts), so the generic attribute default can never leak into it (fix-2, review 2 render NIT 5).
 */
function patch(material: THREE.MeshStandardMaterial, team: Team, detail: FigureDetail | null): void {
  const chunk = THREE.ShaderChunk
  material.onBeforeCompile = (shader) => {
    CAMO_TOKENS[team].forEach((hex, i) => (shader.uniforms[`camo${i}`] = { value: new THREE.Color(hex) }))
    shader.uniforms.tFab = { value: detail?.fab ?? flat() }
    shader.uniforms.tWeb = { value: detail?.web ?? flat() }
    shader.uniforms.tLea = { value: detail?.lea ?? flat() }
    shader.uniforms.tPoly = { value: detail?.poly ?? flat() }
    shader.uniforms.tMet = { value: detail?.met ?? flat() }
    shader.uniforms.tWood = { value: detail?.wood ?? flat() }
    shader.uniforms.tWoodD = { value: detail?.woodDiff ?? flat() }
    shader.uniforms.tGunD = { value: detail?.gunD ?? flat() }
    shader.uniforms.tGunR = { value: detail?.gunR ?? flat() }
    shader.uniforms.uDetail = detailUniform(material) // created with the material, so it can be set before the first compile
    shader.uniforms.uGun = gunUniform(material)
    shader.uniforms.gunWorn = { value: new THREE.Color(GUN_LOOK.wornColour) }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `${chunk.common}\nattribute float mk;\nattribute float bao;\nattribute vec3 blShift;\n${SHADER_COMMON}`)
      .replace('#include <begin_vertex>', `${chunk.begin_vertex}\nvBlO = position + blShift; vBlK = mk; vBao = bao; vBlN = normal;`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `${chunk.common}\n${SHADER_COMMON}\n${FRAG_EXTRA}\n${DETAIL_FRAG}`)
      .replace('#include <color_fragment>', `${chunk.color_fragment}\n${COLOR_EXTRA}`)
      .replace('#include <roughnessmap_fragment>', `${chunk.roughnessmap_fragment}\n${ROUGH}`)
      .replace('#include <metalnessmap_fragment>', `${chunk.metalnessmap_fragment}\n${METAL}`)
      .replace(
        '#include <normal_fragment_maps>',
        `${chunk.normal_fragment_maps}\n{ float hh = blHeight(vBlO, floor(vBlK + 0.5)); normal = blPerturb(-vViewPosition, normal, vec2(dFdx(hh), dFdy(hh)), faceDirection); }\nif (uDetail > 0.0) normal = blDetailNormal(normal, floor(vBlK + 0.5), -vViewPosition);`,
      )
      .replace('#include <aomap_fragment>', `${chunk.aomap_fragment}\n${OCCLUSION}\n${GLINT}`)
  }
  material.customProgramCacheKey = () => 'bl-figure' // one program for every figure of either team and every gun mesh
}

/**
 * The material of one figure (or the first-person gun): a new one on every call, so each figure can fade on its own. `envMap` may be null.
 * `detail` is the BL-107 normal-map set or null (flat stand-ins are bound, so the program is the same). `material.userData.uDetail` is 0 until
 * the owner of the material sets it (1 on a near or first-person figure that has a set): it exists before the first compile.
 */
export function figureMaterial(team: Team, envMap: THREE.Texture | null, detail: FigureDetail | null = null): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, envMap, envMapIntensity: 0.45 })
  m.userData.uDetail = { value: 0 }
  m.userData.uGun = { value: 0 }
  patch(m, team, detail)
  return m
}

const environments = new WeakMap<THREE.WebGLRenderer, THREE.Texture>()
const targets = new WeakMap<THREE.WebGLRenderer, THREE.WebGLRenderTarget>()

/**
 * A small sky (top, horizon, ground) turned into an environment map by `PMREMGenerator`, so metal and polymer catch a sheen. Built once per
 * renderer; `rebuild` makes a new one (the map lives in a render target that a lost WebGL context takes with it). It is set as `envMap` on
 * the figure and gun materials only: `scene.environment` stays null and the world is unchanged.
 */
export function figureEnvironment(renderer: THREE.WebGLRenderer, rebuild = false, sky: THREE.Texture | null = null): THREE.Texture {
  const old = environments.get(renderer)
  if (old && !rebuild) return old
  const scene = new THREE.Scene()
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(10, 32, 16),
    // BL-108: with the photographed sky the bake reads the same picture as the dome; the gradient below is the fallback
    sky
      ? skyEnvironmentMaterial(sky)
      : new THREE.ShaderMaterial({
          side: THREE.BackSide,
          vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
          fragmentShader:
            'varying vec3 d; void main(){ float u = normalize(d).y; vec3 top = vec3(0.18,0.45,0.85); vec3 hor = vec3(0.8,0.9,0.97); vec3 gr = vec3(0.55,0.5,0.4); vec3 c = u > 0.0 ? mix(hor, top, pow(u, 0.6)) : mix(hor, gr, smoothstep(0.0, 0.2, -u)); gl_FragColor = vec4(c, 1.0); }',
        }),
  )
  scene.add(dome)
  const pmrem = new THREE.PMREMGenerator(renderer)
  const target = pmrem.fromScene(scene, 0)
  pmrem.dispose()
  dome.geometry.dispose() // the dome only fed the bake
  ;(dome.material as THREE.Material).dispose()
  targets.get(renderer)?.dispose() // the replaced map's render target
  targets.set(renderer, target)
  environments.set(renderer, target.texture)
  return target.texture
}
