import { HalfFloatType, RenderTarget, Vector3 } from 'three'
import type { Camera, PerspectiveCamera } from 'three'
import { NodeMaterial, QuadMesh } from 'three/webgpu'
import type { Node, TextureNode, WebGPURenderer } from 'three/webgpu'
import { float, sampler, screenCoordinate, texture, uniform, uv, wgsl, wgslFn } from 'three/tsl'
import { useTrajectoriesStore } from '../../state/trajectories'
import type { BodyMeta } from '../../state/trajectories'
import { evaluateCurve } from '../../sim/curves'
import { DISTANT_BODY_APPARENT_SCALE, distantBodyApparentScale } from '../lighting'
import { EXPOSURE, SKY_H, SKY_W } from '../surroundings'

/**
 * The vehicle view's atmosphere, after Hillaire 2020: sky, horizon and ground haze from one model.
 *
 *  1. transmittance (256x64) and multiple scattering (32x32): baked once per body.
 *  2. sky view (192x128): marched every frame, for rays that miss AND rays that hit the ground.
 *  3. view transmittance (1x256): marched every frame.
 *  4. composite: scene * transmittance + inscatter, a few texture reads per pixel.
 *
 * shortcut: because (2) includes ground rays, haze needs no per-pixel march, but it assumes the
 * ground is a smooth sphere. Use the real distance once terrain has relief.
 * All shader lengths are km. Heights are carried as h, not r, or float32 loses the horizon.
 */
const VIEW_T_H = 256

function commonWgsl(body: BodyMeta): string {
  const a = body.atmosphereRender!
  const R = body.radius / 1000
  const f = (x: number) => x.toExponential(8)
  const v3 = (v: number[]) => `vec3<f32>(${v.map(f).join(',')})`
  const perKm = (v: number[]) => v3(v.map((c) => c * 1000))
  const layer = a.absorption ?? { coefficients: [0, 0, 0], centerHeight: 0, halfWidth: 1000 }
  return /* wgsl */ `
const A_R: f32 = ${f(R)};
const A_H: f32 = ${f(a.shellHeight / 1000)};
const A_RT: f32 = ${f(R + a.shellHeight / 1000)};
const A_PI: f32 = 3.14159265;
const A_RAY = ${perKm(a.rayleigh.coefficients)};
const A_MIE = ${perKm(a.mie.scattering)};
const A_MIE_EXT = ${perKm(a.mie.scattering.map((c, i) => c + a.mie.absorption[i]))};
const A_G = ${v3(a.mie.anisotropy)};

struct AMedium { ray: vec3<f32>, mie: vec3<f32>, ext: vec3<f32> }

fn aMedium(h: f32) -> AMedium {
  var m: AMedium;
  let hh = max(h, 0.0);
  m.ray = A_RAY * exp(-hh / ${f(a.rayleigh.scaleHeight / 1000)});
  let dust = exp(-hh / ${f(a.mie.scaleHeight / 1000)});
  m.mie = A_MIE * dust;
  m.ext = m.ray + A_MIE_EXT * dust
    + ${perKm(layer.coefficients)} * max(0.0, 1.0 - abs(hh - ${f(layer.centerHeight / 1000)}) / ${f(layer.halfWidth / 1000)});
  return m;
}
fn aRho(h: f32) -> f32 { return sqrt(max(h * (2.0 * A_R + h), 0.0)); }
fn aToTop(h: f32, mu: f32) -> f32 {
  let r = A_R + h;
  return max(0.0, -r * mu + sqrt(max(0.0, r * r * mu * mu + (A_H - h) * (A_RT + r))));
}
fn aToGround(h: f32, mu: f32) -> f32 {
  let r = A_R + h;
  return max(0.0, -r * mu - sqrt(max(0.0, r * r * mu * mu - h * (2.0 * A_R + h))));
}
fn aHeightAt(h: f32, mu: f32, t: f32) -> f32 {
  let q = h * (2.0 * A_R + h) + t * t + 2.0 * (A_R + h) * t * mu;
  return q / (sqrt(A_R * A_R + q) + A_R);
}
fn aSunT(h0: f32, mu: f32, tex: texture_2d<f32>, smp: sampler) -> vec3<f32> {
  let h = clamp(h0, 0.0, A_H);
  let H = sqrt(A_H * (2.0 * A_R + A_H));
  let rho = aRho(h);
  let d = aToTop(h, mu);
  let dMin = A_H - h;
  let x = (d - dMin) / max(rho + H - dMin, 1e-4);
  let c = vec2<f32>((clamp(x, 0.0, 1.0) * 255.0 + 0.5) / 256.0, (rho / H * 63.0 + 0.5) / 64.0);
  let muH = -aRho(max(h0, 0.0)) / (A_R + max(h0, 0.0));
  return textureSampleLevel(tex, smp, c, 0.0).rgb * smoothstep(-0.006, 0.006, mu - muH);
}
fn aPhaseR(c: f32) -> f32 { return 3.0 / (16.0 * A_PI) * (1.0 + c * c); }
fn aPhaseM(c: f32) -> vec3<f32> {
  let g2 = A_G * A_G;
  return 3.0 / (8.0 * A_PI) * (1.0 - g2) * (1.0 + c * c) / ((2.0 + g2) * pow(1.0 + g2 - 2.0 * A_G * c, vec3<f32>(1.5)));
}
fn aHorizon(h: f32) -> f32 { return A_PI * 0.5 + atan(aRho(h) / A_R); }
fn aThetaTop(h: f32) -> f32 {
  if (h <= A_H) { return 0.0; }
  return A_PI * 0.5 + atan(sqrt((h - A_H) * (A_R + h + A_RT)) / A_RT);
}
// Row coordinate <-> zenith angle. The upper half is sky, the lower half ground, both denser at the
// horizon. The halves never share a bilinear footprint, so the horizon stays sharp.
fn aThetaToV(theta: f32, h: f32, rows: f32) -> f32 {
  let n = rows * 0.5; let hz = aHorizon(h);
  if (theta <= hz) {
    let s = sqrt(clamp((hz - theta) / (hz - aThetaTop(h)), 0.0, 1.0));
    return ((1.0 - s) * (n - 1.0) + 0.5) / rows;
  }
  let s = sqrt(clamp((theta - hz) / (A_PI - hz), 0.0, 1.0));
  return (n + s * (n - 1.0) + 0.5) / rows;
}
fn aRowToTheta(row: f32, h: f32, rows: f32) -> f32 {
  let n = rows * 0.5; let hz = aHorizon(h);
  if (row < n) { let s = 1.0 - row / (n - 1.0); return hz - s * s * (hz - aThetaTop(h)); }
  let s = (row - n) / (n - 1.0); return hz + s * s * (A_PI - hz);
}
fn aSpan(h: f32, mu: f32, ground: bool) -> vec2<f32> {
  var t0 = 0.0;
  if (h > A_H) {
    let r = A_R + h;
    t0 = max(0.0, -r * mu - sqrt(max(0.0, r * r * mu * mu - (h - A_H) * (r + A_RT))));
  }
  if (ground) { return vec2<f32>(t0, aToGround(h, mu)); }
  return vec2<f32>(t0, aToTop(h, mu));
}
fn aStep(x: f32, h: f32) -> f32 { return pow(x, 1.0 + exp(-h / 8.0)); }
`
}

const transmittanceWgsl = /* wgsl */ `
fn aTransmittance(px: vec2<f32>) -> vec4<f32> {
  let x = floor(px) / vec2<f32>(255.0, 63.0);
  let H = sqrt(A_H * (2.0 * A_R + A_H));
  let rho = x.y * H;
  let h = rho * rho / (sqrt(rho * rho + A_R * A_R) + A_R);
  let dMin = A_H - h;
  let d = dMin + x.x * (rho + H - dMin);
  var mu = 1.0;
  if (d > 1e-4) { mu = clamp((H * H - rho * rho - d * d) / (2.0 * (A_R + h) * d), -1.0, 1.0); }
  var tau = vec3<f32>(0.0);
  for (var i = 0; i < 64; i++) { tau += aMedium(aHeightAt(h, mu, d * (f32(i) + 0.5) / 64.0)).ext * d / 64.0; }
  return vec4<f32>(exp(-tau), 1.0);
}`

const multiScatterWgsl = /* wgsl */ `
fn aMultiScatter(px: vec2<f32>, tex: texture_2d<f32>, smp: sampler) -> vec4<f32> {
  let x = floor(px) / 31.0;
  let sunMu = x.x * 2.0 - 1.0;
  let sun = vec3<f32>(sqrt(max(0.0, 1.0 - sunMu * sunMu)), sunMu, 0.0);
  let h = max(0.001, x.y * A_H * 0.999);
  var L2 = vec3<f32>(0.0); var fms = vec3<f32>(0.0);
  for (var i = 0; i < 64; i++) {
    let mu = 1.0 - 2.0 * (f32(i) + 0.5) / 64.0;
    let ph = f32(i) * 2.39996323;
    let s = sqrt(1.0 - mu * mu);
    let dir = vec3<f32>(s * cos(ph), mu, s * sin(ph));
    let ground = mu < -aRho(h) / (A_R + h);
    let span = aSpan(h, mu, ground);
    let dt = (span.y - span.x) / 20.0;
    var T = vec3<f32>(1.0);
    for (var j = 0; j < 20; j++) {
      let t = span.x + (f32(j) + 0.5) * dt;
      let hp = aHeightAt(h, mu, t);
      let m = aMedium(hp);
      let ms = ((A_R + h) * sun.y + t * dot(dir, sun)) / (A_R + hp);
      let a = (1.0 - exp(-m.ext * dt)) / max(m.ext, vec3<f32>(1e-9));
      let sc = m.ray + m.mie;
      L2 += T * a * sc * aSunT(hp, ms, tex, smp) / (4.0 * A_PI);
      fms += T * a * sc;
      T *= exp(-m.ext * dt);
    }
    if (ground) {
      let ms = ((A_R + h) * sun.y + span.y * dot(dir, sun)) / A_R;
      L2 += T * aSunT(0.0, ms, tex, smp) * max(ms, 0.0) * 0.3 / A_PI;
    }
  }
  return vec4<f32>(L2 / 64.0 / (1.0 - fms / 64.0), 1.0);
}`

const skyViewWgsl = /* wgsl */ `
fn aSkyView(px: vec2<f32>, h: f32, sunMu: f32, tT: texture_2d<f32>, sT: sampler, tM: texture_2d<f32>, sM: sampler) -> vec4<f32> {
  let p = floor(px);
  let q = p.x / ${SKY_W - 1}.0;
  let cphi = 1.0 - 2.0 * q * q;
  let theta = aRowToTheta(p.y, h, ${SKY_H}.0);
  let mu = cos(theta); let s = sin(theta);
  let sun = vec3<f32>(sqrt(max(0.0, 1.0 - sunMu * sunMu)), sunMu, 0.0);
  let c = s * cphi * sun.x + mu * sun.y;
  let span = aSpan(h, mu, p.y >= ${SKY_H / 2}.0);
  let len = span.y - span.x;
  let pr = aPhaseR(c); let pm = aPhaseM(c);
  var L = vec3<f32>(0.0); var T = vec3<f32>(1.0); var prev = 0.0;
  for (var i = 0; i < 40; i++) {
    let next = aStep((f32(i) + 1.0) / 40.0, h) * len;
    let dt = next - prev;
    let t = span.x + prev + dt * 0.5; prev = next;
    let hp = aHeightAt(h, mu, t);
    let m = aMedium(hp);
    let ms = clamp(((A_R + h) * sun.y + t * c) / (A_R + hp), -1.0, 1.0);
    let a = (1.0 - exp(-m.ext * dt)) / max(m.ext, vec3<f32>(1e-9));
    let psi = textureSampleLevel(tM, sM, (vec2<f32>(ms * 0.5 + 0.5, clamp(hp / A_H, 0.0, 1.0)) * 31.0 + 0.5) / 32.0, 0.0).rgb;
    L += T * a * ((m.ray * pr + m.mie * pm) * aSunT(hp, ms, tT, sT) + (m.ray + m.mie) * psi);
    T *= exp(-m.ext * dt);
  }
  return vec4<f32>(L * A_PI, 1.0);
}`

const viewTransmittanceWgsl = /* wgsl */ `
fn aViewT(px: vec2<f32>, h: f32) -> vec4<f32> {
  let row = floor(px.y);
  let mu = cos(aRowToTheta(row, h, ${VIEW_T_H}.0));
  let span = aSpan(h, mu, row >= ${VIEW_T_H / 2}.0);
  let len = span.y - span.x;
  var tau = vec3<f32>(0.0); var prev = 0.0;
  for (var i = 0; i < 48; i++) {
    let next = aStep((f32(i) + 1.0) / 48.0, h) * len;
    tau += aMedium(aHeightAt(h, mu, span.x + (prev + next) * 0.5)).ext * (next - prev);
    prev = next;
  }
  return vec4<f32>(exp(-tau), 1.0);
}`

const compositeWgsl = /* wgsl */ `
fn aComposite(scene: vec4<f32>, depth: f32, suv: vec2<f32>, right: vec3<f32>, camUp: vec3<f32>, fwd: vec3<f32>,
  up: vec3<f32>, sun: vec3<f32>, h: f32, near: f32, far: f32, exposure: f32,
  tS: texture_2d<f32>, sS: sampler, tV: texture_2d<f32>, sV: sampler, tT: texture_2d<f32>, sT: sampler) -> vec4<f32> {
  let ray = fwd + right * (suv.x * 2.0 - 1.0) + camUp * (1.0 - suv.y * 2.0);
  let rayLen = length(ray);
  let dir = ray / rayLen;
  let mu = clamp(dot(dir, up), -1.0, 1.0);
  let sunMu = dot(sun, up);
  let theta = acos(mu);
  let ground = theta > aHorizon(h);
  let flatDir = dir - up * mu; let flatSun = sun - up * sunMu;
  let cphi = clamp(dot(flatDir, flatSun) / max(length(flatDir) * length(flatSun), 1e-6), -1.0, 1.0);
  let q = sqrt(max(0.0, 0.5 - 0.5 * cphi));
  var L = textureSampleLevel(tS, sS, vec2<f32>((q * ${SKY_W - 1}.0 + 0.5) / ${SKY_W}.0, aThetaToV(theta, h, ${SKY_H}.0)), 0.0).rgb;
  var T = textureSampleLevel(tV, sV, vec2<f32>(0.5, aThetaToV(theta, h, ${VIEW_T_H}.0)), 0.0).rgb;
  if (theta < aThetaTop(h)) { L = vec3<f32>(0.0); T = vec3<f32>(1.0); }
  L *= exposure;
  let lum = vec3<f32>(0.2126, 0.7152, 0.0722);
  // Flames and lamps, whose brightness is what alpha has over 1 (see overHaze.ts). The haze leaves them alone.
  var glow = scene.rgb * clamp((scene.a - 1.0) / max(dot(scene.rgb, lum), 1e-5), 0.0, 1.0);
  // Under 1 it is how much still shows of what is behind smoke, which the haze leaves alone too, and of the air there.
  let clear = min(scene.a, 1.0);
  // Before the sky there are only smoke, flames and stars, and those see to the air themselves (see MagnitudeStars.tsx).
  if (depth <= 0.0) { return vec4<f32>(scene.rgb + L * clear, 1.0); }
  // shortcut: a flame just as bright as the smoke behind it is dense cancels out, and is dimmed like the ground there;
  // keep smoke in a picture of its own if that is seen
  glow = max(glow, scene.rgb * (1.0 - clear));
  var color = scene.rgb - glow;
  let d = near * far / (near + depth * (far - near)) * rayLen * 0.001;
  let span = aSpan(h, mu, ground);
  if (d < span.y * 1.05 || ground) {
    let k = smoothstep(0.5, 0.95, d / max(span.y, 1e-4));
    let tau = aMedium(aHeightAt(h, mu, d * 0.5)).ext * d;
    let nearT = exp(-tau);
    let part = clamp((1.0 - dot(nearT, lum)) / max(1.0 - dot(T, lum), 1e-4), 0.0, 1.0);
    L *= mix(part, 1.0, k);
    T = mix(nearT, T, k);
    // Sunlight reaching the surface reddens. Hue only: the material already dims by sun angle.
    let hp = mix(max(aHeightAt(h, mu, d), 0.0), 0.0, k);
    let ms = clamp(((A_R + h) * sunMu + d * dot(dir, sun)) / (A_R + hp), -1.0, 1.0);
    let st = aSunT(hp, ms, tT, sT);
    let peak = max(st.r, max(st.g, st.b));
    // Blend over the whole low-sun range: a quicker switch draws a line along the terminator.
    let tint = mix(vec3<f32>(0.55, 0.7, 1.0), st / max(peak, 1e-4), smoothstep(0.0, 0.5, peak));
    // Only inside the air. Rays that miss it are never tinted, so tinting a craft in space
    // would draw the planet's horizon across it.
    color *= mix(tint, vec3<f32>(1.0), smoothstep(0.5 * A_H, A_H, hp));
  }
  return vec4<f32>(color * T + L * clear + glow, 1.0);
}`

/** Texels of the sky view to one of its blurred copy, which the craft's dull surfaces reflect. */
const BLUR = 16
const dullSkyWgsl = /* wgsl */ `
fn aDullSky(px: vec2<f32>, tS: texture_2d<f32>, sS: sampler) -> vec4<f32> {
  var sum = vec4<f32>(0.0);
  for (var i = 0; i < 64; i++) {
    let at = floor(px) * ${BLUR}.0 + vec2<f32>(f32(i % 8), f32(i / 8)) * 2.0 + 1.0;
    sum += textureSampleLevel(tS, sS, at / vec2<f32>(${SKY_W}.0, ${SKY_H}.0), 0.0);
  }
  return sum / 64.0;
}`

const towardSunWgsl = /* wgsl */ `
fn aTowardSun(h: f32, sunMu: f32, tV: texture_2d<f32>, sV: sampler) -> vec3<f32> {
  // A half-set sun still shines past the limb, not through the shorter path to the ground.
  let theta = min(acos(clamp(sunMu, -1.0, 1.0)), aHorizon(h));
  if (theta < aThetaTop(h)) { return vec3<f32>(1.0); }
  return textureSampleLevel(tV, sV, vec2<f32>(0.5, aThetaToV(theta, h, ${VIEW_T_H}.0)), 0.0).rgb;
}`

function lut(width: number, height: number): RenderTarget {
  return new RenderTarget(width, height, { type: HalfFloatType, depthBuffer: false })
}

function quad(node: unknown): QuadMesh {
  const material = new NodeMaterial()
  material.fragmentNode = node as Node<'vec4'>
  return new QuadMesh(material)
}

/**
 * Whether the sky from height `h` can be read from tables drawn for `drawn`, all in km: whether the horizon, and the top
 * of the air seen from above it, are within a quarter of a pixel. Across that top the tables are laid out differently.
 */
export function looksTheSame(drawn: number, h: number, radius: number, top: number): boolean {
  if (drawn > top !== h > top) return false
  return Math.abs(h - drawn) < 0.0002 * Math.sqrt(2 * radius * Math.min(h, Math.abs(h - top)))
}

export function buildAtmosphere(body: BodyMeta, sceneColor: TextureNode, depth: TextureNode) {
  const common = wgsl(commonWgsl(body))
  const px = screenCoordinate.xy
  const transmittance = lut(256, 64)
  const multi = lut(32, 32)
  const skyView = lut(SKY_W, SKY_H)
  const dullSky = lut(SKY_W / BLUR, SKY_H / BLUR)
  const viewT = lut(1, VIEW_T_H)
  const h = uniform(0)
  const sunMu = uniform(0)
  const right = uniform(new Vector3())
  const camUp = uniform(new Vector3())
  const fwd = uniform(new Vector3())
  const up = uniform(new Vector3(0, 1, 0))
  const sun = uniform(new Vector3(1, 0, 0))
  const near = uniform(0.1)
  const far = uniform(1e9)
  const tT = texture(transmittance.texture)
  const tM = texture(multi.texture)
  const tS = texture(skyView.texture)
  const tV = texture(viewT.texture)

  const bakes: Array<[RenderTarget, QuadMesh]> = [
    [transmittance, quad(wgslFn(transmittanceWgsl, [common])({ px }))],
    [multi, quad(wgslFn(multiScatterWgsl, [common])({ px, tex: tT, smp: sampler(tT) }))],
  ]
  const perFrame: Array<[RenderTarget, QuadMesh]> = [
    [skyView, quad(wgslFn(skyViewWgsl, [common])({ px, h, sunMu, tT, sT: sampler(tT), tM, sM: sampler(tM) }))],
    [viewT, quad(wgslFn(viewTransmittanceWgsl, [common])({ px, h }))],
  ]
  perFrame.push([dullSky, quad(wgslFn(dullSkyWgsl)({ px, tS, sS: sampler(tS) }))])
  const composite = wgslFn(compositeWgsl, [common])
  /** What is left of a colour at a depth, with the air in front of it. */
  const haze = (scene: Node, at: Node) => composite({
    scene, depth: at, suv: uv(), right, camUp, fwd, up, sun, h, near, far, exposure: float(EXPOSURE),
    tS, sS: sampler(tS), tV, sV: sampler(tV), tT, sT: sampler(tT),
  })

  /** RGB fraction of sunlight reaching the camera, for effects drawn over the haze. */
  const sunlight = wgslFn(towardSunWgsl, [common])({ h, sunMu, tV, sV: sampler(tV) })

  let baked = false
  /** Height and sun of the sky in the tables. */
  const drawnFor = { h: 0, sunMu: 0 }
  const run = (renderer: WebGPURenderer, passes: Array<[RenderTarget, QuadMesh]>) => {
    const previous = renderer.getRenderTarget()
    for (const [target, mesh] of passes) {
      renderer.setRenderTarget(target)
      mesh.render(renderer)
    }
    renderer.setRenderTarget(previous)
  }

  const update = (renderer: WebGPURenderer, camera: Camera) => {
    const store = useTrajectoriesStore.getState()
    const vehicleId = store.playerVehicleId
    const star = Object.values(store.bodies).find((b) => b.emissive)
    if (!vehicleId || !star) return
    const curves = [vehicleId, body.id, star.id].map((id) => store.curves[id])
    if (curves.some((c) => !c)) return
    const t = store.getSimTime()
    const [vp, bp, sp] = curves.map((c) => evaluateCurve(c, t))
    const cam = camera as PerspectiveCamera
    // World = vehicle-relative metres. Height is taken in float64 before it reaches the GPU.
    // Far bodies are drawn enlarged in place, which looks the same as being that much closer.
    const distance = Math.hypot(vp[0] - bp[0], vp[1] - bp[1], vp[2] - bp[2])
    const scale = distantBodyApparentScale(distance, body.radius, DISTANT_BODY_APPARENT_SCALE)
    const e = [0, 1, 2].map((i) => (vp[i] - bp[i] + cam.position.getComponent(i)) / scale)
    const r = Math.hypot(...e)
    up.value.set(e[0] / r, e[1] / r, e[2] / r)
    h.value = Math.max(1, r - body.radius) / 1000
    sun.value.set(sp[0] - bp[0], sp[1] - bp[1], sp[2] - bp[2]).normalize()
    sunMu.value = sun.value.dot(up.value)
    const tan = Math.tan((cam.fov * Math.PI) / 360)
    cam.updateMatrixWorld()
    cam.matrixWorld.extractBasis(right.value, camUp.value, fwd.value)
    right.value.multiplyScalar(tan * cam.aspect)
    camUp.value.multiplyScalar(tan)
    fwd.value.negate()
    near.value = cam.near / scale
    far.value = cam.far / scale
    if (!baked) run(renderer, bakes)
    baked = true
    if (looksTheSame(drawnFor.h, h.value, body.radius / 1000, body.atmosphereRender!.shellHeight / 1000) && Math.abs(sunMu.value - drawnFor.sunMu) < 0.0002) return
    drawnFor.h = h.value
    drawnFor.sunMu = sunMu.value
    run(renderer, perFrame)
  }

  const dispose = () => {
    for (const [target, mesh] of [...bakes, ...perFrame]) {
      target.dispose()
      ;(mesh.material as NodeMaterial).dispose()
    }
  }
  return { node: haze(sceneColor, depth.r), haze, sunlight, sky: skyView.texture, dullSky: dullSky.texture, clearness: viewT.texture, update, dispose }
}
