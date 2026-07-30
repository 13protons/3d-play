import { DoubleSide, MeshStandardMaterial } from 'three'

/**
 * Tank skin. metalness stays well under 1: a fully metallic surface has no
 * diffuse term at all, so it shows only what it reflects — and in the mission
 * scene that made the tanks black wherever the sun grazed them. Half-metal keeps
 * a diffuse floor so the body still reads as a lit cylinder, and the parts'
 * envMap (src/render/partEnvMap.ts) supplies the specular side.
 */
export function brushedMetal(color = '#b8bcc4'): MeshStandardMaterial {
  return new MeshStandardMaterial({ color, metalness: 0.5, roughness: 0.42 })
}
export function paintedBand(color = '#d8dce4'): MeshStandardMaterial {
  return new MeshStandardMaterial({ color, metalness: 0.2, roughness: 0.6 })
}
export function heatShield(color = '#5a4632'): MeshStandardMaterial {
  return new MeshStandardMaterial({ color, metalness: 0.1, roughness: 0.9 })
}
export function nozzleMetal(color = '#3a3a3e'): MeshStandardMaterial {
  // DoubleSide: the bell is an open surface — cull nothing so it reads solid from
  // outside and you can see up into the nozzle mouth from below.
  // metalness well under 1 for the same reason as brushedMetal: the bell is dark
  // to begin with, so a pure-metal one had nothing left to show.
  return new MeshStandardMaterial({ color, metalness: 0.55, roughness: 0.35, side: DoubleSide })
}
