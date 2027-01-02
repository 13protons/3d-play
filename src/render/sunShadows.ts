import { DirectionalLight, Matrix4, Mesh, Sphere, Vector3 } from 'three'
import type { DepthTexture, DirectionalLightShadow, Object3D } from 'three'
import type { Node } from 'three/webgpu'
import { float, Fn, If, positionWorld, shadow, texture, uniform, vec2 } from 'three/tsl'
import { RENDER_LAYERS } from './renderLayers'

/**
 * An edge about three texels wide, from four looks that each blend two by two texels. Of three's own filters,
 * the soft one took about half a millisecond more, and the other leaves grain.
 */
const softEdge = ({ depthTexture, shadowCoord, shadow: { mapSize } }: { depthTexture: DepthTexture; shadowCoord: Node<'vec3'>; shadow: DirectionalLightShadow }) =>
  [[-0.35, -0.95], [0.95, -0.35], [0.35, 0.95], [-0.95, 0.35]]
    // Past the far end, with reversed depth, it is below 0, which would be behind even what the empty picture holds.
    .map(([x, y]) => texture(depthTexture, shadowCoord.xy.add(vec2(x / mapSize.x, y / mapSize.y))).compare(shadowCoord.z.max(0)) as unknown as Node<'float'>)
    .reduce((sum, look) => sum.add(look))
    .div(4)

/**
 * Real shadows near the craft in the vehicle view: depth pictures seen from the sun, one of all craft and one of the
 * launch pad, as one picture of both would lose its detail when the craft climbs away. Parts receive them through the
 * sun's light, ground and pad in BodyMaterial. Casters are the meshes of each layer with `castShadow`.
 */
function sunShadow(layer: number, texels: number) {
  // It only says where to look from, and is in no scene, so it lights nothing.
  const light = new DirectionalLight()
  light.castShadow = true
  light.shadow.mapSize.set(texels, texels)
  light.shadow.camera.layers.set(layer)
  light.shadow.intensity = 0
  light.shadow.autoUpdate = false
  // The first picture replaces the texture, and parts that don't move would keep the old one and stop all drawing. So
  // take one in the first frame, before any part has it.
  light.shadow.needsUpdate = true
  Object.assign(light.shadow, { filterNode: softEdge })
  return { light, node: shadow(light) as unknown as Node<'float'>, middle: uniform(new Vector3()), radius: uniform(0) }
}
type SunShadow = ReturnType<typeof sunShadow>

export const craftShadowMap = sunShadow(RENDER_LAYERS.vehicle, 1024)
// shortcut: one launch pad, give each its own once two can be in sight
export const padShadowMap = sunShadow(RENDER_LAYERS.padShadow, 2048)

/** How much of the sun craft and pad leave to each fragment of a part: 0 in shadow, 1 beside it. */
export const sunPastShadowMaps = craftShadowMap.node.mul(padShadowMap.node)

/** Metres behind the craft or pad, along the light, where the pictures still give shadows. */
export const SHADOW_REACH = 500

/** `shade` for the ground where the shadow of what a picture shows can fall, blurred by the sun's width, and 1 elsewhere, which is nearly everywhere. */
export function whereShaded({ middle, radius }: SunShadow, sunDirection: Node<'vec3'>, sunAngularRadius: Node<'float'>, shade: () => Node<'float'>, farthest = Infinity): Node<'float'> {
  return Fn(() => {
    const sunlit = float(1).toVar()
    const from = positionWorld.sub(middle).toVar()
    const behind = from.dot(sunDirection).toVar()
    const aside = from.sub(sunDirection.mul(behind)).length()
    const inReach = aside.lessThan(behind.abs().mul(sunAngularRadius).add(radius).add(1))
    If(farthest === Infinity ? inReach : inReach.and(behind.negate().lessThan(radius.add(farthest))), () => {
      sunlit.assign(shade())
    })
    return sunlit
  })() as unknown as Node<'float'>
}

/** Kept up to date by the sun's light, in the scene of the vehicle view. */
export const towardSun = new Vector3(1, 0, 0)

/** Takes the picture of everything within `radius` of `center` in every frame from now on. Call it every frame. */
export function aimShadow(map: SunShadow, center: Vector3, radius: number): void {
  const { light } = map
  map.middle.value.copy(center)
  map.radius.value = radius
  const { camera } = light.shadow
  light.position.copy(center).addScaledVector(towardSun, radius)
  light.target.position.copy(center)
  light.updateMatrixWorld()
  light.target.updateMatrixWorld()
  camera.left = camera.bottom = -radius
  camera.right = camera.top = radius
  camera.near = 0
  camera.far = 2 * radius + SHADOW_REACH
  camera.updateProjectionMatrix()
  light.shadow.intensity = 1
  light.shadow.autoUpdate = true
}

/** Radians that the sun may move before the picture of something that stands still is taken anew: about a texel at the top of the launch tower. */
const SUN_MOVED = 7e-4

/**
 * `aimShadow` for what never moves in `frame`, the matrix of its group: takes the picture only when the sun has moved
 * there. In between, the picture goes along with the group.
 */
export function stillShadow() {
  const back = new Matrix4()
  const drawnFrame = new Matrix4()
  const drawnSun = new Vector3()
  const sun = new Vector3()
  /** From the group's own coordinates to the picture; null until it is taken. */
  let picture: Matrix4 | null = null
  let aimed = false
  return (map: SunShadow, center: Vector3, radius: number, frame: Matrix4) => {
    const { shadow } = map.light
    back.copy(frame).invert()
    sun.copy(towardSun).transformDirection(back)
    // The renderer clears `needsUpdate` once it has taken the picture, which it only does in a frame that shows it.
    if (!aimed || shadow.needsUpdate || shadow.intensity === 0 || sun.distanceTo(drawnSun) > SUN_MOVED) {
      aimShadow(map, center, radius)
      shadow.autoUpdate = false
      shadow.needsUpdate = aimed = true
      drawnFrame.copy(frame)
      drawnSun.copy(sun)
      picture = null
      return
    }
    map.middle.value.copy(center)
    picture ??= shadow.matrix.clone().multiply(drawnFrame)
    shadow.matrix.multiplyMatrices(picture, back)
  }
}

export function stopShadow({ light, radius }: SunShadow): void {
  radius.value = -1e9
  light.shadow.intensity = 0
  light.shadow.autoUpdate = false
}

/** Metres from the player's craft. shortcut: dropped stages beyond it lose their own shadows, give each craft its picture if that is seen */
const CASTERS_WITHIN = 60
/** Key in the `userData` of a group that holds another craft than the player's. */
export const BESIDE = 'beside'

const sphere = new Sphere()

/** How far the craft near the scene's origin reach from it. It doesn't change as they turn, so their shadows don't shimmer. */
export function castersRadius(object: Object3D, within = Infinity): number {
  if (object.userData[BESIDE]) within = CASTERS_WITHIN
  let radius = 1
  if (object instanceof Mesh && object.castShadow && object.layers.isEnabled(RENDER_LAYERS.vehicle)) {
    if (!object.geometry.boundingSphere) object.geometry.computeBoundingSphere()
    sphere.copy(object.geometry.boundingSphere!).applyMatrix4(object.matrixWorld)
    const reach = sphere.center.length() + sphere.radius
    if (reach < within) radius = reach
  }
  for (const child of object.children) radius = Math.max(radius, castersRadius(child, within))
  return radius
}
