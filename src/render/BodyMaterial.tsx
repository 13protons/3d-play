import { useEffect, useMemo, useRef } from 'react'
import type { RefObject } from 'react'
import { useFrame, useLoader } from '@react-three/fiber'
import { BackSide, NoColorSpace, RepeatWrapping, SRGBColorSpace, TextureLoader, Vector3 } from 'three'
import type { MeshStandardMaterial, Texture } from 'three'
import { MeshBasicNodeMaterial } from 'three/webgpu'
import type { Node } from 'three/webgpu'
import {
  attribute,
  cameraPosition,
  color,
  cross,
  float,
  Fn,
  If,
  int,
  ivec2,
  mix,
  modelWorldMatrix,
  normalWorldGeometry,
  positionGeometry,
  positionWorld,
  step,
  texture,
  textureLoad,
  uniform,
  uv,
  vec3,
  vec4,
  vertexIndex,
} from 'three/tsl'
import { useTrajectoriesStore } from '../state/trajectories'
import { evaluateCurve } from '../sim/curves'
import type { BodyMeta } from '../state/trajectories'
import { craftUniforms, followCraft, sunPastCraft } from './craftShadow'
import type { CraftUniforms } from './craftShadow'
import { canEclipse, LOW_SUN_LIFT, DAYLIGHT } from './lighting'
import { flameShine } from './flame'
import { lampLight } from './padLamps'
import { craftShadowMap, padShadowMap, SHADOW_REACH, whereShaded } from './sunShadows'
import type { Relief } from './terrain/drawnTiles'
import { SURFACE, TILE_VERTICES } from './terrain/tileMesh'
import { reflectOnWater, underWater } from './water'

/**
 * Atmosphere fresnel treatment for the surface material:
 *  - `'limb'` (default): the from-orbit limb glow — a fairly broad, bright rim that reads as
 *    the atmosphere ringing the planet disk. Right for the orbital view and the flying-high
 *    fallback sphere.
 *  - `'haze'`: a thin, gentle distance haze for the orbital map's terrain tiles. Avoids the
 *    broad blue-white wash `'limb'` produces on flat grazing ground.
 *  - `'none'`: the body the vehicle is at, whose air is drawn by sky/atmosphere.ts.
 */
type RimMode = 'limb' | 'haze' | 'none'

interface BodyMaterialProps {
  body: BodyMeta
  rim?: RimMode
  /** For terrain tiles, see `buildPlanetMaterial`. */
  relief?: Relief
  /** For things standing on the ground: the way up there, in the scene, kept up to date by its owner. */
  standing?: Vector3
  /** For a model: the material it came with, whose color, gaps and shade it keeps. */
  worn?: MeshStandardMaterial
}

// Twilight rim colour (warm) the day-side rim blends toward at the terminator.
const TWILIGHT_RIM: [number, number, number] = [0.74, 0.29, 0.04]

// HDR multiplier for emissive bodies (the Sun). It must sit far above everything else the bloom
// pass sees so the sun reads as overwhelmingly the brightest object — well past the brightest
// stars (which peak ~8× via their own HDR boost) so it doesn't look like just another star.
// Drives the lens flare too (a brighter source → a more dramatic flare). Lit surfaces stay ≤1,
// or ≤1.5 on airless ground seen edge on, and never reach the 2.0 bloom threshold (see RenderPipeline).
const SUN_HDR_GAIN = 40

/** How bright the sky alone lights ground under air, where full daylight is 1. */
const SKY_LIGHT = 0.35
/** Metres from the craft along the light, between which its shadow goes from its true outline to a rod, whose edge the sun's width blurs rightly. */
const [TRUE_OUTLINE, ROD] = [60, 160]

/**
 * Pictures of a whole body repeat eastward, as tiles at 180° run past their edge, but end at the poles. They are set up
 * before anything can draw them: changed later, the seam would stay smeared.
 */
class SurfaceLoader extends TextureLoader {
  load(...args: Parameters<TextureLoader['load']>) {
    const picture = super.load(...args)
    picture.wrapS = RepeatWrapping
    picture.colorSpace = SRGBColorSpace
    return picture
  }
}

/** A relief picture holds numbers, not colours. */
class ReliefLoader extends SurfaceLoader {
  load(...args: Parameters<TextureLoader['load']>) {
    const picture = super.load(...args)
    picture.colorSpace = NoColorSpace
    return picture
  }
}

/** Day-side atmosphere rim colour from a body's Rayleigh coefficients (blue-dominant
 * for Earth), normalised and lightened so it reads as sky on the limb. */
function dayRimColor(coefficients: [number, number, number]): [number, number, number] {
  const max = Math.max(coefficients[0], coefficients[1], coefficients[2])
  if (max <= 0) return [0.3, 0.5, 1]
  return coefficients.map((c) => {
    const n = c / max
    return n + (1 - n) * 0.4
  }) as [number, number, number]
}

// The sun's world position is identical for every body material in a given frame, but the lookup
// (Object.values + find emissive) and curve eval would otherwise run once per material per frame.
// Cache it for the frame, keyed by R3F's clock.elapsedTime (set once per frame, unlike getSimTime
// which interpolates off performance.now() per call). Module-level is fine — render is single-threaded.
let sunPosFrame: { key: number; pos: [number, number, number] | null } | undefined

function sunPositionForFrame(frameKey: number): [number, number, number] | null {
  if (sunPosFrame?.key === frameKey) return sunPosFrame.pos
  const store = useTrajectoriesStore.getState()
  const sun = Object.values(store.bodies).find((b) => b.emissive)
  const sunCurve = sun ? store.curves[sun.id] : undefined
  const pos = sunCurve ? (evaluateCurve(sunCurve, store.getSimTime()) as [number, number, number]) : null
  sunPosFrame = { key: frameKey, pos }
  return pos
}

/** Seconds between looks for an eclipse, for the player and in the simulation, which time warp speeds up. Bodies move slowly. */
const [LOOK_EVERY, LOOK_EVERY_SIMULATED] = [3, 60]

/**
 * Drive a material's `userData.sunDirection` uniform from the sim each frame: the
 * direction from this body to the (emissive) sun. Directions are translation-
 * invariant, so the floating-origin offset drops out. Materials without the uniform
 * (emissive bodies) are skipped. The sun position is resolved once per frame and shared.
 */
function useSunDirectionUniform(bodyId: string, materialRef: RefObject<MeshBasicNodeMaterial | null>): void {
  const looked = useRef<{ at: number; time: number; occluder: string | null }>({ at: -Infinity, time: 0, occluder: null })
  useFrame((frame) => {
    const material = materialRef.current
    if (!material) return
    const ud = material.userData as {
      sunDirection?: { value: Vector3 }
      sunAngularRadius?: { value: number }
      occluderOffset?: { value: Vector3 }
      occluderRadius?: { value: number }
    }
    const sunDirection = ud.sunDirection
    if (!sunDirection) return
    const sunPos = sunPositionForFrame(frame.clock.elapsedTime)
    const store = useTrajectoriesStore.getState()
    const bodyCurve = store.curves[bodyId]
    if (!sunPos || !bodyCurve) return
    const t = store.getSimTime()
    const bodyPos = evaluateCurve(bodyCurve, t) as [number, number, number]
    const sx = sunPos[0] - bodyPos[0]
    const sy = sunPos[1] - bodyPos[1]
    const sz = sunPos[2] - bodyPos[2]
    const sunDist = Math.hypot(sx, sy, sz) || 1
    sunDirection.value.set(sx / sunDist, sy / sunDist, sz / sunDist)

    // Cast-shadow uniforms: sun angular radius + the dominant sibling occluder
    // (largest angular radius among other non-emissive bodies).
    const sunAngularRadiusU = ud.sunAngularRadius
    const occluderOffsetU = ud.occluderOffset
    const occluderRadiusU = ud.occluderRadius
    if (sunAngularRadiusU && occluderOffsetU && occluderRadiusU) {
      const sun = Object.values(store.bodies).find((b) => b.emissive)
      sunAngularRadiusU.value = sun ? sun.radius / sunDist : 0.00465

      const offsetOf = (id: string): [number, number, number] | null => {
        const curve = store.curves[id]
        if (!curve) return null
        const p = evaluateCurve(curve, t)
        return [p[0] - bodyPos[0], p[1] - bodyPos[1], p[2] - bodyPos[2]]
      }
      const last = looked.current
      const now = frame.clock.elapsedTime
      if (now - last.at > LOOK_EVERY || Math.abs(t - last.time) > LOOK_EVERY_SIMULATED) {
        // The body that looks largest from here, if it can hide the sun from any place on this one.
        let largest = 0
        last.occluder = null
        for (const [id, b] of Object.entries(store.bodies)) {
          const offset = id === bodyId || b.emissive ? null : offsetOf(id)
          const angular = offset ? b.radius / Math.hypot(...offset) : 0
          if (!offset || angular <= largest || !Number.isFinite(angular)) continue
          largest = angular
          last.occluder = canEclipse(offset, b.radius, sunDirection.value, sunAngularRadiusU.value, store.bodies[bodyId].radius) ? id : null
        }
        last.at = now
        last.time = t
      }
      const offset = last.occluder && offsetOf(last.occluder)
      if (offset) occluderOffsetU.value.set(...offset)
      occluderRadiusU.value = offset ? store.bodies[last.occluder!].radius : 0
    }
  })
}

/**
 * Puts the vertices of each tile in its place, and moves them from their own ground to the parent tile's
 * as they near the distance where the parent takes over, so that nothing jumps when it does. Returns the
 * slope to light, and the way up, in the scene.
 */
function placeTiles(material: MeshBasicNodeMaterial, { places, turn, finestWithin }: Relief) {
  const slot = attribute<'float'>('slot', 'float').toInt()
  const place = textureLoad(places, ivec2(int(0), slot)).toVar()
  const factor = textureLoad(places, ivec2(int(1), slot)).toVar()
  const bodyToScene = uniform(turn)
  const turned = (vector: Node<'vec3'>) => bodyToScene.mul(vec4(vector, 0)).xyz

  const own = place.xyz.add(turned(positionGeometry))
  let blend = own.distance(cameraPosition).smoothstep(place.w.mul(0.7), place.w.mul(0.95)).mul(factor.x)
  // Gradual, or a ring would ripple through the ground around the craft. Tiles are held out to 1.125 ×.
  if (finestWithin) blend = blend.mul(own.length().smoothstep(finestWithin, finestWithin * 1.12))
  blend = blend.toVar()
  const up = attribute<'vec3'>('up', 'vec3')
  const drop = attribute<'float'>('parentDrop', 'float').mul(blend)
  // Neighbours of another level differ by up to about 2 km, and stretching widens the gaps that the skirt covers.
  const skirt = step(SURFACE, vertexIndex.toInt().mod(TILE_VERTICES).toFloat()).mul(2000)
  const height = attribute<'float'>('height', 'float').sub(drop).sub(skirt)
  // A slot that is not to be drawn shrinks to a point.
  material.positionNode = place.xyz.add(turned(positionGeometry.add(up.mul(height.mul(factor.w.sub(1)).sub(drop))).mul(factor.y)))
  const direction = (vector: Node<'vec3'>) => turned(vector).toVarying().normalize()
  return {
    slope: direction(mix(attribute<'vec3'>('normal', 'vec3'), attribute<'vec3'>('parentNormal', 'vec3'), blend)),
    up: direction(up),
    north: turned(vec3(0, 1, 0)),
    far: factor.z.toVarying(),
    stretch: factor.w.toVarying(),
  }
}

/**
 * The map's colour is land everywhere, and its alpha says where water is (0.5) and is not (1).
 * Near by, tiles know their height over the nearest water, under it too, which gives a far sharper shore than the map can.
 * From `far`, 0 to 1, all water comes from the map, pixel by pixel, or its shores would show the tiles' triangles.
 * Also returns how much of each point is water, 0 to 1, and its depth in metres.
 * shortcut: colours by height and slope alone, replace with a material per point when Earth gets biomes.
 */
function seaAndLand(map: Texture, shallow: Node<'float'> | null, slope: Node<'vec3'>, up: Node<'vec3'>, far: Node<'float'>, relief?: Relief) {
  const texel = texture(map)
  const land = texel.rgb
  const deep = vec3(0.012, 0.05, 0.11)
  const sea = shallow ? mix(deep, vec3(0.02, 0.095, 0.15), shallow.pow(2)) : deep
  // Not sharpened, as a lake smaller than the map's points only dims one.
  const dry = texel.a.sub(0.5).mul(2).clamp(0, 1).toVar()
  if (!relief) {
    return { albedo: mix(sea, land, dry), water: dry.oneMinus(), depth: float(1000) }
  }
  const height = attribute<'float'>('overWater', 'float').toVarying()
  // How much of a pixel's height range each band must cover, or thin beaches sparkle from afar.
  const blur = height.fwidth()
  const steep = slope.dot(up).oneMinus().smoothstep(0.04, 0.16)
  const ground = mix(land, vec3(0.16, 0.13, 0.1), steep)
  const sand = height.smoothstep(1, 3).oneMinus().mul(blur.smoothstep(0.5, 4).oneMinus())
  const beach = vec3(0.42, 0.35, 0.23)
  const shore = height.div(blur.max(0.05)).add(0.5).clamp(0, 1)
  // The map has land where there is sea ice, but the relief's blue keeps its sea. Where land and sea blend, blue is never the lower.
  const ice = shallow ? dry.sub(shallow).smoothstep(0.01, 0.03) : float(0)
  const depth = height.negate().max(0).toVar()
  return {
    albedo: mix(mix(mix(underWater(sea, beach, depth), land, ice), mix(ground, beach, sand), shore), mix(sea, ground, dry), far),
    water: mix(shore.oneMinus().mul(ice.oneMinus()), dry.oneMinus(), far),
    depth: mix(depth, 1000, far),
  }
}

/** The slope that a relief picture gives the ground, steepened there for the soft light of a planet seen whole. */
function picturedSlope(relief: Node<'vec4'>, up: Node<'vec3'>, axis: Node<'vec3'>) {
  const packed = relief.rg.mul(2).sub(1)
  const slopes = packed.mul(packed.abs()).mul(2)
  const east = cross(axis, up).normalize()
  return up.sub(east.mul(slopes.x)).sub(cross(up, east).mul(slopes.y)).normalize()
}

/**
 * Planet surface material — an unlit node material that shades analytically like the
 * TSL Earth example:
 *  - Emissive bodies (the Sun) render at full albedo, no shading.
 *  - Everyone else gets a day/night terminator: albedo × the sun's elevation over the
 *    surface (smoothstepped), dimming to `minimumLight` on the night side.
 *  - Atmosphere bodies add an on-surface fresnel rim (blue by day → twilight-orange),
 *    tinted from their own scattering coefficients. The off-surface halo is a separate
 *    shell (AtmosphereGlowMaterial).
 *  - Airless bodies with terrain get the light curve of dust instead, on the slope of the ground.
 *    With air, slopes only lean the day/night shade.
 *
 * `relief` is for terrain tiles, see terrain/drawnTiles.ts.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function buildPlanetMaterial(body: BodyMeta, map: Texture | null, rim: RimMode, relief?: Relief, standing?: Vector3, reliefMap: Texture | null = null, worn?: MeshStandardMaterial): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial()
  const { slope: own, up, north, far, stretch } = relief
    ? placeTiles(material, relief)
    : { slope: normalWorldGeometry, up: standing ? uniform(standing) : normalWorldGeometry, north: modelWorldMatrix.mul(vec4(0, 1, 0, 0)).xyz, far: float(1), stretch: float(1) }
  // Single hills are lit as if raised less than they are, or they would cover the ground in black wrinkles.
  const stretched = up.add(own.div(own.dot(up).max(0.05)).sub(up).mul(stretch.min(4))).normalize()
  const pictured = reliefMap && texture(reliefMap).toVar()
  const slope = pictured ? mix(stretched, picturedSlope(pictured, up, north), far).normalize() : stretched
  const wet = map && body.hasTerrain && body.atmosphereRender ? seaAndLand(map, pictured && pictured.b, own, up, far, relief) : null
  const paint = worn?.map && texture(worn.map).toVar()
  const albedo = wet ? wet.albedo : paint ? paint.rgb.mul(worn.aoMap ? texture(worn.aoMap, uv(worn.aoMap.channel)).r : 1) : map ? texture(map) : color(body.color)
  if (paint) {
    // By the samples of each pixel, so that lattice thins out with distance instead of breaking up.
    material.opacityNode = paint.a
    material.alphaToCoverage = true
  }

  if (body.emissive) {
    material.colorNode = albedo.mul(SUN_HDR_GAIN)
    return material
  }

  const sunDirection = uniform(new Vector3(1, 0, 0))
  material.userData.sunDirection = sunDirection
  const sunOrientation = up.dot(sunDirection)
  const day = sunOrientation.smoothstep(-0.25, 0.5)
  let dayStrength: Node<'float'> = day
  if (body.hasTerrain && body.atmosphereRender) {
    // Air spreads the light, so slopes only lean it: brighter toward the sun, dimmer away.
    dayStrength = dayStrength.mul(slope.dot(sunDirection).sub(sunOrientation).mul(1.2).add(1).clamp(0.25, 1.4))
  } else if (body.hasTerrain) {
    // As airlessBrightness, dark where the sun is below the horizon however the ground is tilted.
    const sun = slope.dot(sunDirection).saturate()
    const view = slope.dot(cameraPosition.sub(positionWorld).normalize()).saturate()
    const lifted = sun.mul(sunOrientation.saturate().oneMinus().pow(4).mul(LOW_SUN_LIFT).add(1))
    dayStrength = lifted.div(lifted.add(view).max(1e-4)).add(sun.mul(0.5)).mul(sunOrientation.smoothstep(-0.05, 0.02))
  }

  // Cast shadows: dim the lit surface where a sibling body eclipses the sun as
  // seen from each fragment — the per-pixel form of sunCoverageFraction, so no
  // ray march. The dominant sibling occluder (its offset from this body's
  // centre + radius) is fed per frame; a zero radius means no caster and the
  // term vanishes. Symmetric by construction: Earth's occluder is the Moon
  // (a solar-eclipse spot sweeps Earth's day side), the Moon's is Earth (the
  // whole Moon darkens in a lunar eclipse). Including the fragment's own offset
  // from centre is what gives the shadow its position and umbra size (the
  // occluder's ~1.7° parallax across the surface).
  const occluderOffset = uniform(new Vector3(0, 0, 0)) // occluder pos − body centre, sim space
  const occluderRadius = uniform(0)
  const sunAngularRadius = uniform(0.00465) // overwritten per frame
  material.userData.occluderOffset = occluderOffset
  material.userData.occluderRadius = occluderRadius
  material.userData.sunAngularRadius = sunAngularRadius

  // Fragment offset from body centre ≈ outward normal × radius (heights are
  // negligible vs the body radius). Scene space is a pure translation of sim
  // space, so this shares orientation with occluderOffset and sunDirection.
  // Most of the time there is no eclipse anywhere.
  const coverage = Fn(() => {
    const covered = float(0).toVar()
    If(occluderRadius.greaterThan(0), () => {
      const fragFromCenter = up.mul(float(body.radius))
      const toOcc = occluderOffset.sub(fragFromCenter)
      const occDist = toOcc.length()
      const occAngular = occluderRadius.div(occDist)
      const occDir = toOcc.div(occDist)
      // Angular separation of the two disc centres. cross-product magnitude is
      // sin(sep) ≈ sep at these tiny angles, and avoids acos's precision cliff near 1.
      // It is also ~0 for an occluder directly opposite the sun, hence sunSide below.
      const sep = cross(occDir, sunDirection).length()
      const sunSide = step(0, occDir.dot(sunDirection))
      const sumAng = occAngular.add(sunAngularRadius)
      const diffAng = occAngular.sub(sunAngularRadius).abs()
      // Covered fraction of the sun's disc: 0 when clear, ramping to a max of 1
      // (total, occluder ≥ sun) or the area ratio (annular). Matches sunCoverageFraction.
      const maxCoverage = occAngular.mul(occAngular).div(sunAngularRadius.mul(sunAngularRadius).max(float(1e-12))).min(float(1))
      // Ascending edges (smoothstep needs edge0 < edge1): 0 when the discs are
      // concentric (sep ≤ diffAng) → full cover; 1 when clear (sep ≥ sumAng).
      // Invert for coverage.
      covered.assign(sep.smoothstep(diffAng, sumAng).oneMinus().mul(maxCoverage).mul(sunSide))
    })
    return covered
  })().toVar() as unknown as Node<'float'>
  let sunlight: Node<'float'> = coverage.oneMinus()
  if (relief?.finestWithin || standing) {
    const craft = craftUniforms()
    material.userData.craft = craft
    // Fades as the sun sets, when the ground may still be lit by the sky.
    const pastCraft = whereShaded(craftShadowMap, sunDirection, sunAngularRadius, () =>
      mix(craftShadowMap.node, sunPastCraft(craft, sunDirection, sunAngularRadius), positionWorld.dot(sunDirection).negate().smoothstep(TRUE_OUTLINE, ROD)))
    let past = pastCraft.mul(whereShaded(padShadowMap, sunDirection, sunAngularRadius, () => padShadowMap.node, SHADOW_REACH))
    // What faces away from the sun shades itself, and would show the errors of a picture that it is in itself.
    // Level faces are lit as long as the sun is up.
    if (standing) past = past.mul(own.dot(sunDirection).smoothstep(0, sunOrientation.clamp(0.001, 0.15)))
    past = mix(1, past, sunOrientation.smoothstep(0, 0.02)).toVar()
    sunlight = sunlight.mul(past)
    // 1.4 as slopes toward the sun are that bright, and no less than slopes away from it get already.
    dayStrength = body.atmosphereRender ? dayStrength.min(day.mul(mix(SKY_LIGHT, DAYLIGHT, past))) : dayStrength.mul(past)
  }

  let lit = albedo.mul(mix(float(body.minimumLight), float(1), dayStrength.mul(coverage.oneMinus())))
  if (wet) {
    const sky = mix(float(body.minimumLight), 1, day.mul(coverage.oneMinus()))
    lit = reflectOnWater(vec3(lit), { ...wet, up, sunDirection, sunlight, sky, relief })
  }

  if (standing) lit = vec3(lit).add(vec3(albedo).mul(lampLight(positionWorld, vec3(own))))
  if (relief?.finestWithin || standing) lit = vec3(lit).add(vec3(albedo).mul(flameShine(positionWorld, vec3(own))))

  const atmosphere = body.atmosphereRender
  if (atmosphere && rim !== 'none') {
    // fresnel → 1 at grazing incidence (the horizon / the planet's limb); gate to the lit side.
    const fresnel = positionWorld.sub(cameraPosition).normalize().dot(up).abs().oneMinus()
    const dayGate = sunOrientation.smoothstep(-0.5, 1)
    if (rim === 'haze') {
      // Thin, gentle horizon haze: high fresnel power keeps it near the limb, low strength keeps
      // it subtle.
      // @types/three TSL gap: `color()` is typed Node<"color">, which mix() rejects (it wants
      // vec4-or-less). Coerce to vec3 — same runtime value (a colour is a vec3).
      const haze = atmosphere.hazeColor ? vec3(color(atmosphere.hazeColor)) : vec3(...dayRimColor(atmosphere.rayleigh.coefficients))
      const hazeMix = dayGate.mul(fresnel.pow(3)).mul(0.35).clamp(0, 1)
      lit = mix(lit, haze, hazeMix)
    } else {
      // 'limb': the broad, bright from-orbit limb glow.
      const [dr, dg, db] = dayRimColor(atmosphere.rayleigh.coefficients)
      const atmosphereColor = mix(vec3(...TWILIGHT_RIM), vec3(dr, dg, db), dayStrength)
      const atmosphereMix = dayGate.mul(fresnel.pow(2)).clamp(0, 1)
      lit = mix(lit, atmosphereColor, atmosphereMix)
    }
  }

  material.colorNode = lit
  return material
}

function PlanetMaterial({ body, map, reliefMap, rim, relief, standing, worn }: { body: BodyMeta; map: Texture | null; reliefMap?: Texture; rim: RimMode; relief?: Relief; standing?: Vector3; worn?: MeshStandardMaterial }) {
  const materialRef = useRef<MeshBasicNodeMaterial>(null)
  const material = useMemo(() => buildPlanetMaterial(body, map, rim, relief, standing, reliefMap, worn), [body, map, reliefMap, rim, relief, standing, worn])
  useEffect(() => () => material.dispose(), [material])
  useSunDirectionUniform(body.id, materialRef)
  // For its shadow on the ground of its own view.
  useFrame(() => {
    const craft = materialRef.current?.userData.craft as CraftUniforms | undefined
    if (craft) followCraft(craft)
  })
  return <primitive object={material} attach="material" ref={materialRef} />
}

export function BodyMaterial({ body, rim = 'limb', relief, standing, worn }: BodyMaterialProps) {
  if (body.texture) {
    return <TexturedBodyMaterial body={body} rim={rim} relief={relief} />
  }
  return <PlanetMaterial body={body} map={null} rim={rim} relief={relief} standing={standing} worn={worn} />
}

function RelievedBodyMaterial({ body, map, rim, relief }: { body: BodyMeta; map: Texture; rim: RimMode; relief?: Relief }) {
  const reliefMap = useLoader(ReliefLoader, body.reliefTexture!)
  return <PlanetMaterial body={body} map={map} reliefMap={reliefMap} rim={rim} relief={relief} />
}

function TexturedBodyMaterial({ body, rim, relief }: BodyMaterialProps & { rim: RimMode }) {
  // Not only once the other is here.
  if (body.reliefTexture) useLoader.preload(ReliefLoader, body.reliefTexture)
  const map = useLoader(SurfaceLoader, body.texture!)
  return body.reliefTexture
    ? <RelievedBodyMaterial body={body} map={map} rim={rim} relief={relief} />
    : <PlanetMaterial body={body} map={map} rim={rim} relief={relief} />
}

/**
 * Atmosphere halo — a back-side shell (sized to the body radius + atmosphere shell
 * height by the caller) whose alpha is the fresnel limb, gated to the lit side and
 * tinted blue-by-day → twilight-orange. This is the soft glow ringing the planet that
 * the on-surface rim can't produce (it extends past the disk).
 */
function buildAtmosphereGlowMaterial(body: BodyMeta): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial()
  material.side = BackSide
  material.transparent = true
  material.depthWrite = false

  const coefficients = body.atmosphereRender?.rayleigh.coefficients ?? [5.8e-6, 13.5e-6, 33.1e-6]
  const [dr, dg, db] = dayRimColor(coefficients)
  const sunDirection = uniform(new Vector3(1, 0, 0))
  material.userData.sunDirection = sunDirection
  const sunOrientation = normalWorldGeometry.dot(sunDirection)
  const dayStrength = sunOrientation.smoothstep(-0.25, 0.5)
  const atmosphereColor = mix(vec3(...TWILIGHT_RIM), vec3(dr, dg, db), dayStrength)
  const fresnel = positionWorld.sub(cameraPosition).normalize().dot(normalWorldGeometry).abs().oneMinus()
  // TSL remap does NOT clamp: below the limb band (fresnel < 0.73) it extrapolates
  // alpha past 1 — up to ~3.7 at the shell's centre, ~50 after pow(3). From orbit the
  // planet's disc hides that region, but from far away depth precision collapses and
  // the shell's interior wins the depth test in bands, blasting an HDR glare through
  // the bloom pass (the "blown-out white disc with banding" seen from the Moon).
  // Clamp the band, and fade the glow to zero on the interior side — it's a limb
  // phenomenon; nothing inward of the limb should glow.
  const limbBand = fresnel.remap(0.73, 1, 1, 0).clamp(0, 1)
  const interiorFade = fresnel.smoothstep(0.45, 0.7)
  const alpha = limbBand.pow(3).mul(interiorFade).mul(sunOrientation.smoothstep(-0.5, 1))
  material.outputNode = vec4(atmosphereColor, alpha)
  return material
}

export function AtmosphereGlowMaterial({ body }: BodyMaterialProps) {
  const materialRef = useRef<MeshBasicNodeMaterial>(null)
  const material = useMemo(() => buildAtmosphereGlowMaterial(body), [body])
  useEffect(() => () => material.dispose(), [material])
  useSunDirectionUniform(body.id, materialRef)
  return <primitive object={material} attach="material" ref={materialRef} />
}
