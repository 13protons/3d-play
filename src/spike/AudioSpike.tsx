import { Suspense, useEffect, useRef, useState } from 'react'
import GUI from 'lil-gui'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { OrbitControls, TransformControls, useGLTF } from '@react-three/drei'
import * as THREE from 'three'
import type { OrbitControls as Orbit } from 'three-stdlib'
import { makeWebGPURenderer } from '../render/webgpuRenderer'
import { Mixer, PlacedSound } from '../audio/mixer'
import { Orchestra, VOICES, type Voice } from '../audio/orchestra'
import { airAt, airRush, engineMix } from '../audio/hearing'

const ENGINES = { 'Artemis II, at the pad': 'engine-near-artemis', 'Space Shuttle': 'engine-near-shuttle' }
const AIRS = { 'Steam vent, open': 'air-vent', 'Steam vents, small': 'air-fumaroles', 'Falcon 9 pad after launch': 'air-pad' }
const STAGINGS = ['staging-bolts', 'staging-clamp', 'staging-heavy']
const PLACEABLE = ['thruster', 'air-vent', 'air-fumaroles', 'air-pad', 'engine-near-artemis', 'engine-near-shuttle', 'engine-deep']
/** Beyond this distance the recording made 20 km from a launch takes over, in metres. */
const FAR = 6000
const ENGINE_Y = 2
const JOINT_Y = 14

interface Placed {
  id: number
  file: string
  at: Vec3
}
interface Credit {
  by: string
  what: string
  licence: string
  url: string
}
type Vec3 = [number, number, number]
type Motion = 'parked' | 'launch' | 'flyby'

/** Settings the panel edits and the frame loop reads. */
const DEFAULTS = {
  throttle: 0,
  height: 0,
  speed: 0,
  ride: false,
  engine: ENGINES['Artemis II, at the pad'],
  air: AIRS['Steam vent, open'],
  hull: 0.5,
  falloff: 0.8,
  follow: true,
  intensity: 0.3,
}
type Settings = typeof DEFAULTS

/** The pretend flight: a climb or a pass, and the settings that describe it. */
class Flight {
  readonly settings: Settings = { ...DEFAULTS }
  kind: Motion = 'parked'
  private seconds = 0

  begin(kind: Motion, ride: boolean) {
    this.kind = kind
    this.seconds = 0
    Object.assign(this.settings, { height: 0, speed: kind === 'flyby' ? 250 : 0, throttle: kind === 'parked' ? 0 : 1, ride })
  }

  step(dt: number): [number, number, number] {
    const s = this.settings
    this.seconds += dt
    if (this.kind === 'launch') {
      s.speed += (4 + this.seconds * 0.2) * dt
      s.height += s.speed * dt
      if (s.height > 120000) this.coast()
    }
    if (this.kind === 'flyby' && this.seconds > 16) this.begin('parked', false)
    if (s.follow) {
      // Calm while parked or coasting, full under thrust.
      const wanted = Math.max(0.1, s.throttle * 0.7 + airRush(s.height, s.speed) * 0.3)
      s.intensity += (wanted - s.intensity) * Math.min(1, dt * 0.4)
    }
    return this.kind === 'flyby' ? [-2000 + 250 * this.seconds, 120, -60] : [0, s.height, 0]
  }

  /** Engines off in space: the music thins out and only the hull is left to hear. */
  private coast() {
    this.kind = 'parked'
    this.settings.throttle = 0
  }

  stopFollowing() {
    this.settings.follow = false
  }
}

/** Everything that makes sound, built once the first click allows it. */
class Stage {
  readonly mixer: Mixer
  readonly orchestra: Orchestra
  readonly engine: PlacedSound
  readonly joint: PlacedSound
  readonly placed = new Map<number, PlacedSound>()
  private readonly loops: Record<string, ReturnType<Mixer['loop']>>
  private readonly hull: GainNode

  private constructor(mixer: Mixer, orchestra: Orchestra, buffers: Record<string, AudioBuffer>) {
    this.mixer = mixer
    this.orchestra = orchestra
    this.engine = new PlacedSound(mixer, 60)
    this.joint = new PlacedSound(mixer, 40)
    const { context } = mixer
    // What reaches the cabin through the metal: no direction, no delay, all rumble.
    this.hull = context.createGain()
    this.hull.gain.value = 0
    const metal = context.createBiquadFilter()
    metal.type = 'lowpass'
    metal.frequency.value = 160
    metal.connect(this.hull).connect(mixer.effects)
    // Air passes on both sides, so each ear gets its own part of the recording.
    const sides = [-0.8, 0.8].map((pan) => {
      const side = context.createStereoPanner()
      side.pan.value = pan
      side.connect(mixer.effects)
      return side
    })
    this.loops = {}
    for (const [name, buffer] of Object.entries(buffers)) {
      if (name.startsWith('air-')) sides.forEach((side, i) => (this.loops[`${name}/${i}`] = mixer.loop(buffer, side, i * 7)))
      else this.loops[name] = mixer.loop(buffer, this.engine.input)
    }
    this.loops['engine-deep'].gain.connect(metal)
    this.loops['engine-body'].gain.connect(metal)
  }

  static async open(mixer: Mixer): Promise<Stage> {
    const names = [...Object.values(ENGINES), 'engine-body', 'engine-deep', 'engine-far', ...Object.values(AIRS)]
    const [orchestra, ...buffers] = await Promise.all([Orchestra.load(mixer), ...names.map((n) => mixer.load(n))])
    return new Stage(mixer, orchestra, Object.fromEntries(names.map((n, i) => [n, buffers[i]])))
  }

  /** Call every frame with where everything is. */
  update(s: Settings, at: { engine: Vec3; joint: Vec3; ears: Vec3; placed: (id: number) => Vec3 | undefined }, dt: number) {
    this.engine.update(at.engine, at.ears, dt, s.ride)
    this.joint.update(at.joint, at.ears, dt, s.ride)
    this.engine.falloff = s.falloff
    this.joint.falloff = s.falloff
    for (const [id, spot] of this.placed) {
      const where = at.placed(id)
      if (where) spot.update(where, at.ears, dt)
      spot.falloff = s.falloff
    }
    this.orchestra.setIntensity(s.intensity)
    const away = Math.hypot(...at.engine.map((v, i) => v - at.ears[i]))
    const { deep, body, near } = engineMix(s.throttle)
    const far = THREE.MathUtils.smoothstep(away, FAR * 0.5, FAR * 1.5)
    const close = 1 - far
    const level = (name: string, value: number) => this.mixer.glide(this.loops[name].gain.gain, value, 0.08)
    for (const name of Object.values(ENGINES)) level(name, name === s.engine ? near * close : 0)
    level('engine-body', body * close)
    level('engine-deep', deep)
    level('engine-far', body * far)
    for (const name of ['engine-body', s.engine]) this.mixer.glide(this.loops[name].source.playbackRate, 0.85 + 0.15 * s.throttle, 0.2)
    this.mixer.glide(this.hull.gain, s.ride ? s.hull : 0, 0.1)
    const rush = s.ride ? airRush(s.height, s.speed) : 0
    for (const name of Object.values(AIRS)) for (const i of [0, 1]) level(`${name}/${i}`, name === s.air ? rush : 0)
  }

  place(id: number, file: string) {
    const spot = new PlacedSound(this.mixer, 20)
    this.placed.set(id, spot)
    void this.mixer.load(file).then((buffer) => {
      if (this.placed.get(id) === spot) this.mixer.loop(buffer, spot.input).gain.gain.value = 1
    })
  }

  remove(id: number) {
    this.placed.get(id)?.remove()
    this.placed.delete(id)
  }

  at(where: 'engine' | 'joint', file: string) {
    void this.mixer.load(file).then((buffer) => this.mixer.once(buffer, this[where].input))
  }
}

function Part({ id, y }: { id: string; y: number }) {
  const { scene } = useGLTF(`/models/parts/${id}.glb`)
  return <primitive object={scene} position={[0, y, 0]} rotation={[-Math.PI / 2, 0, 0]} />
}

interface SceneProps {
  stage: Stage | null
  flight: Flight
  onReadout: (text: string) => void
  placed: Placed[]
  chosen: number | null
  onChoose: (id: number | null) => void
  onMoved: (id: number, at: Placed['at']) => void
}

function Scene({ stage, flight, onReadout, placed, chosen, onChoose, onMoved }: SceneProps) {
  const rocket = useRef<THREE.Group>(null)
  const plume = useRef<THREE.Group>(null)
  const orbit = useRef<Orbit>(null)
  const last = useRef({ rocket: new THREE.Vector3(), ride: false, readout: 0 })
  const spots = useRef(new Map<number, THREE.Mesh>())
  const camera = useThree((state) => state.camera)

  useFrame((_, frame) => {
    const dt = Math.min(frame, 0.1)
    const s = flight.settings
    const body = rocket.current
    const view = orbit.current
    if (!body || !view) return

    body.position.set(...flight.step(dt))
    body.rotation.z = flight.kind === 'flyby' ? -Math.PI / 2 : 0

    // Riding along, the view keeps its place beside the craft; from the ground
    // it stays put and turns to watch.
    const moved = body.position.clone().sub(last.current.rocket)
    if (s.ride !== last.current.ride) {
      camera.position.copy(s.ride ? body.position : new THREE.Vector3()).add(s.ride ? new THREE.Vector3(30, 14, 40) : new THREE.Vector3(60, 3, 110))
      view.target.copy(body.position).add(new THREE.Vector3(0, 10, 0))
    } else if (s.ride) {
      camera.position.add(moved)
      view.target.add(moved)
    } else if (moved.lengthSq() > 0) {
      const toward = body.position.clone().add(new THREE.Vector3(0, 10, 0)).sub(camera.position)
      view.target.copy(camera.position).add(toward.clampLength(0, 120))
    }
    view.update()
    last.current.rocket.copy(body.position)
    last.current.ride = s.ride

    if (plume.current) {
      plume.current.visible = s.throttle > 0
      plume.current.scale.set(1, s.throttle + Math.random() * 0.08, 1)
    }

    const ears = camera.position.toArray()
    const nozzle = body.localToWorld(new THREE.Vector3(0, ENGINE_Y, 0))
    const away = nozzle.distanceTo(camera.position)
    if (now(last.current)) {
      const air = airAt(camera.position.y)
      onReadout(
        `${(away / 1000).toFixed(away < 1000 ? 2 : 1)} km from the engine, sound takes ${(away / 340).toFixed(1)} s · ` +
          `rocket at ${(body.position.y / 1000).toFixed(1)} km, ${s.speed.toFixed(0)} m/s · air around you ${(air * 100).toFixed(0)}%`,
      )
    }
    if (!stage) return
    const forward = camera.getWorldDirection(new THREE.Vector3())
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion)
    stage.mixer.listen(ears, forward.toArray(), up.toArray())
    const joint = body.localToWorld(new THREE.Vector3(0, JOINT_Y, 0))
    const placedAt = (id: number) => spots.current.get(id)?.position.toArray()
    stage.update(s, { engine: nozzle.toArray(), joint: joint.toArray(), ears, placed: placedAt }, dt)
  })

  return (
    <>
      <color attach="background" args={['#0d1016']} />
      <directionalLight position={[50, 80, 30]} intensity={3} />
      <ambientLight intensity={0.5} />
      <gridHelper args={[2000, 100, '#3a4252', '#1c212b']} />
      <group ref={rocket}>
        <Suspense fallback={null}>
          <Part id="booster" y={8} />
          <Part id="upper" y={18} />
          <Part id="capsule" y={24} />
        </Suspense>
        <group ref={plume} position={[0, ENGINE_Y, 0]} visible={false}>
          <mesh position={[0, -8, 0]} rotation={[Math.PI, 0, 0]}>
            <coneGeometry args={[1.6, 16, 24, 1, true]} />
            <meshBasicMaterial color="#ffb765" transparent opacity={0.6} side={THREE.DoubleSide} />
          </mesh>
        </group>
      </group>
      {placed.map((p) => (
        <mesh
          key={p.id}
          position={p.at}
          ref={(mesh) => {
            if (mesh) spots.current.set(p.id, mesh)
            else spots.current.delete(p.id)
          }}
          onClick={(event) => {
            event.stopPropagation()
            onChoose(p.id)
          }}
        >
          <sphereGeometry args={[1.5, 24, 16]} />
          <meshStandardMaterial color={p.id === chosen ? '#ffd479' : '#6fb7ff'} emissive={p.id === chosen ? '#805500' : '#123a66'} />
        </mesh>
      ))}
      <Handle id={chosen} spots={spots} onMoved={onMoved} />
      <OrbitControls ref={orbit} makeDefault target={[0, 10, 0]} maxDistance={4000} />
    </>
  )
}

function now(last: { readout: number }) {
  const t = performance.now()
  if (t - last.readout < 150) return false
  last.readout = t
  return true
}

/** Arrows for dragging the chosen sound around. */
function Handle({ id, spots, onMoved }: { id: number | null; spots: React.RefObject<Map<number, THREE.Mesh>>; onMoved: SceneProps['onMoved'] }) {
  const [mesh, setMesh] = useState<THREE.Mesh | null>(null)
  useEffect(() => {
    // The sphere mounts in the same pass, so it can only be looked up afterwards.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMesh(id === null ? null : (spots.current.get(id) ?? null))
  }, [id, spots])
  if (!mesh || id === null) return null
  return <TransformControls object={mesh} onMouseUp={() => onMoved(id, mesh.position.toArray())} />
}

const panel: React.CSSProperties = {
  position: 'absolute', top: 12, left: 12, width: 300, maxHeight: 'calc(100% - 24px)', overflowY: 'auto', boxSizing: 'border-box',
  padding: 14, background: 'rgba(13,16,22,0.85)', border: '1px solid #2c3444', color: '#dfe7f2', font: '13px/1.45 system-ui, sans-serif',
}
const row: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 6, margin: '6px 0 14px' }
const button: React.CSSProperties = { padding: '6px 10px', background: '#1d2430', color: '#dfe7f2', border: '1px solid #3b4659', cursor: 'pointer', font: 'inherit' }

export function AudioSpikePage() {
  const [flight] = useState(() => new Flight())
  const readout = useRef<HTMLDivElement>(null)
  const guiHost = useRef<HTMLDivElement>(null)
  const mixer = useRef<Mixer | null>(null)
  const [stage, setStage] = useState<Stage | null>(null)
  const [status, setStatus] = useState('')
  const [music, setMusic] = useState(false)
  const [scoreName, setScoreName] = useState('Ascent (written for this game)')
  const [placed, setPlaced] = useState<Placed[]>([])
  const [chosen, setChosen] = useState<number | null>(null)
  const [credits, setCredits] = useState<Credit[]>([])

  useEffect(() => {
    void fetch('/audio/credits.json').then((r) => r.json()).then(setCredits)
    return () => void mixer.current?.context.close()
  }, [])

  useEffect(() => {
    if (!stage || !guiHost.current) return
    const s = flight.settings
    const gui = new GUI({ container: guiHost.current, title: 'Mix' })
    const volume = { effects: 0.8, music: 0.5 }
    const setVolumes = () => {
      stage.mixer.glide(stage.mixer.effects.gain, volume.effects)
      stage.mixer.glide(stage.mixer.music.gain, volume.music)
    }
    setVolumes()
    gui.add(volume, 'effects', 0, 1).onChange(setVolumes)
    gui.add(volume, 'music', 0, 1).onChange(setVolumes)
    const controls = gui.addFolder('Flight')
    controls.add(s, 'throttle', 0, 1).listen()
    controls.add(s, 'height', 0, 120000, 10).name('height, m').listen()
    controls.add(s, 'speed', 0, 3000, 1).name('speed, m/s').listen()
    controls.add(s, 'ride').name('ride along').listen()
    const choice = gui.addFolder('Which recording')
    choice.add(s, 'engine', ENGINES).name('engine roar')
    choice.add(s, 'air', AIRS).name('rushing air')
    const space = gui.addFolder('Space')
    space.add(s, 'falloff', 0.2, 1.2).name('fades with distance')
    space.add(s, 'hull', 0, 1).name('heard through hull')
    const score = gui.addFolder('Music follows the flight')
    score.add(s, 'follow').name('follow')
    score.add(s, 'intensity', 0, 1).listen().onChange(() => flight.stopFollowing())
    for (const voice of Object.keys(VOICES) as Voice[]) {
      score.add({ [voice]: true }, voice).onChange((on: boolean) => stage.orchestra.setMuted(voice, !on))
    }
    return () => gui.destroy()
  }, [stage, flight])

  async function start() {
    setStatus('Loading sounds…')
    try {
      mixer.current ??= new Mixer()
      await mixer.current.context.resume()
      setStage(await Stage.open(mixer.current))
      setStatus('')
    } catch (error) {
      setStatus(`Could not load the sounds: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  function toggleMusic() {
    if (!stage) return
    if (music) stage.orchestra.stop()
    else stage.orchestra.play()
    setMusic(!music)
  }

  async function openScore(file: File | undefined) {
    if (!stage || !file) return
    try {
      stage.orchestra.setScore(await file.arrayBuffer())
      setScoreName(file.name)
      setStatus('')
    } catch {
      setStatus(`${file.name} could not be read as a MIDI file.`)
    }
  }

  function place(file: string) {
    const id = Date.now()
    const turn = placed.length * 0.9
    stage?.place(id, file)
    setPlaced([...placed, { id, file, at: [30 * Math.cos(turn), 4, 30 * Math.sin(turn) + 20] }])
    setChosen(id)
  }

  function remove(id: number) {
    stage?.remove(id)
    setPlaced(placed.filter((p) => p.id !== id))
    setChosen(null)
  }

  return (
    <div style={{ position: 'absolute', inset: 0, background: '#0d1016' }}>
      <Canvas camera={{ position: [60, 3, 110], near: 0.5, far: 300000, fov: 50 }} gl={makeWebGPURenderer({ logarithmicDepthBuffer: true })}>
        <Scene
          stage={stage}
          flight={flight}
          onReadout={(text) => {
            if (readout.current) readout.current.textContent = text
          }}
          placed={placed}
          chosen={chosen}
          onChoose={setChosen}
          onMoved={(id, at) => setPlaced((all) => all.map((p) => (p.id === id ? { ...p, at } : p)))}
        />
      </Canvas>
      <div style={panel}>
        {!stage && (
          <>
            <button style={{ ...button, width: '100%', padding: 12 }} onClick={() => void start()}>
              Start sound
            </button>
            <p>Headphones show the 3D placement best. Turn the volume down first: rockets are loud.</p>
          </>
        )}
        {status && <p role="status">{status}</p>}
        {stage && (
          <>
            <strong>Fly</strong>
            <div style={row}>
              <button style={button} onClick={() => flight.begin('launch', false)}>Launch, from the ground</button>
              <button style={button} onClick={() => flight.begin('launch', true)}>Launch, riding along</button>
              <button style={button} onClick={() => flight.begin('flyby', false)}>Fly past</button>
              <button style={button} onClick={() => flight.begin('parked', false)}>Back to the pad</button>
            </div>
            <strong>Moments</strong>
            <div style={row}>
              {[...STAGINGS, 'touchdown', 'crash', 'hull-creak'].map((file) => (
                <button key={file} style={button} onClick={() => stage.at(file === 'touchdown' || file === 'crash' ? 'engine' : 'joint', file)}>
                  {file.replace('-', ': ')}
                </button>
              ))}
              <button style={button} onClick={() => void stage.mixer.load('click').then((b) => stage.mixer.once(b, stage.mixer.effects))}>button click</button>
            </div>
            <strong>Place a sound in the world</strong>
            <div style={row}>
              <select style={button} value="" aria-label="Sound to place" onChange={(event) => place(event.target.value)}>
                <option value="" disabled>Choose a sound…</option>
                {PLACEABLE.map((file) => <option key={file}>{file}</option>)}
              </select>
            </div>
            {placed.map((p) => (
              <div key={p.id} style={{ display: 'flex', gap: 6, marginBottom: 4 }}>
                <button style={{ ...button, flex: 1, textAlign: 'left', borderColor: p.id === chosen ? '#ffd479' : '#3b4659' }} onClick={() => setChosen(p.id)}>
                  {p.file} at {p.at.map((v) => v.toFixed(0)).join(', ')}
                </button>
                <button style={button} aria-label={`Remove ${p.file}`} onClick={() => remove(p.id)}>×</button>
              </div>
            ))}
            {placed.length > 0 && <p>Drag the arrows to move the chosen sound.</p>}
            <strong>Music</strong>
            <div style={row}>
              <button style={button} onClick={toggleMusic}>{music ? 'Stop' : 'Play'}</button>
              <label style={button}>
                Open a MIDI file…
                <input type="file" accept=".mid,.midi" style={{ display: 'block', width: 180, marginTop: 4 }} onChange={(event) => void openScore(event.target.files?.[0])} />
              </label>
            </div>
            <p>{scoreName}</p>
          </>
        )}
        <details>
          <summary>Where the sounds come from</summary>
          <ul style={{ paddingLeft: 18 }}>
            {credits.map((c) => (
              <li key={c.url}>
                <a href={c.url} style={{ color: '#9cc9ff' }}>{c.by}</a>: {c.what}. {c.licence}.
              </li>
            ))}
          </ul>
        </details>
      </div>
      <div ref={guiHost} style={{ position: 'absolute', top: 12, right: 12 }} />
      <div ref={readout} style={{ position: 'absolute', bottom: 12, left: 330, color: '#9fb0c8', font: '13px system-ui, sans-serif' }} />
    </div>
  )
}
