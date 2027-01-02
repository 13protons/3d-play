import { Suspense, useEffect, useRef, useState } from 'react'
import GUI from 'lil-gui'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { OrbitControls, TransformControls, useGLTF } from '@react-three/drei'
import * as THREE from 'three'
import type { OrbitControls as Orbit } from 'three-stdlib'
import { makeWebGPURenderer } from '../render/webgpuRenderer'
import { Mixer, PlacedSound } from '../audio/mixer'
import { Orchestra, VOICES, type Voice } from '../audio/orchestra'
import { Recording } from '../audio/player'
import { crash, separate, type SoundPart } from '../audio/breakup'
import { CraftSound } from '../audio/craftSound'
import { creditsPath } from '../appRoutes'
import { WARP_RATES } from '../sim/warp'
import { playInterface, playTimeSpeed, type InterfaceSound } from '../ui/interfaceSounds'
import { airAt, airRush, SOUND_SPEED } from '../audio/hearing'

const ENGINES = { 'Artemis II, at the pad': 'engine-near-artemis', 'Space Shuttle': 'engine-near-shuttle' }
const AIRS = { 'Steam vent, open': 'air-vent', 'Steam vents, small': 'air-fumaroles', 'Falcon 9 pad after launch': 'air-pad' }
/** Joint radii to compare, in metres. */
const STAGINGS = { 'staging: small, 0.5 m': 0.5, 'staging: lifter, 1.6 m': 1.6, 'staging: heavy, 5 m': 5 }
const BUTTONS: Record<string, InterfaceSound> = { 'button (4 kinds)': 'press', 'switch on': 'on', 'switch off': 'off', confirm: 'confirm', "can't": 'denied' }
/** Seconds a servo turns for when tried. */
const SERVO_TURN = 0.6
const PLACEABLE = ['thruster', 'air-vent', 'air-fumaroles', 'air-pad', 'engine-near-artemis', 'engine-near-shuttle', 'engine-deep']
const ENGINE_Y = 2
/** How far out a cluster's engines sit, in metres: wide, to make them easy to tell apart. */
const ENGINE_SPREAD = 6

interface Placed {
  id: number
  file: string
  at: Vec3
}
type Vec3 = [number, number, number]
type Motion = 'parked' | 'launch' | 'flyby'

/** Settings the panel edits and the frame loop reads. */
const DEFAULTS = {
  throttle: 0,
  engines: 3,
  height: 0,
  speed: 0,
  strain: 0,
  ride: false,
  engine: ENGINES['Artemis II, at the pad'],
  air: AIRS['Steam vent, open'],
  hull: 0.5,
  falloff: 0.8,
  follow: true,
  intensity: 0.3,
}
type Settings = typeof DEFAULTS

const pressureOf = ({ height, speed }: Settings) => 0.5 * 1.225 * airAt(height) * speed ** 2

/** The pretend flight: a climb or a pass, and the settings that describe it. */
class Flight {
  readonly settings: Settings = { ...DEFAULTS }
  kind: Motion = 'parked'
  private seconds = 0
  private passSpeed = 250

  begin(kind: Motion, ride: boolean, passSpeed = 250) {
    this.passSpeed = passSpeed
    this.kind = kind
    this.seconds = 0
    Object.assign(this.settings, { height: 0, speed: kind === 'flyby' ? passSpeed : 0, throttle: kind === 'parked' ? 0 : 1, ride })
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
      const wanted = Math.max(0.1, s.throttle * 0.7 + airRush(pressureOf(s)) * 0.3)
      s.intensity += (wanted - s.intensity) * Math.min(1, dt * 0.4)
    }
    return this.kind === 'flyby' ? [-2000 + this.passSpeed * this.seconds, 120, -60] : [0, s.height, 0]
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

/** The pretend rocket's parts, its engines spread in a ring. */
function partsWith(engines: number): SoundPart[] {
  const body = (id: string, y: number, mass: number, drag: number): SoundPart => ({ id, at: [0, y, 0], mass, thrust: 0, drag, radius: 1.6 })
  return [
    body('booster', 8, 6000, 1),
    { ...body('upper', 18, 2000, 1), servo: 'servo-fin' },
    body('capsule', 24, 1200, 3),
    ...Array.from({ length: engines }, (_, i): SoundPart => {
      const angle = (2 * Math.PI * i) / engines
      const out = engines > 1 ? ENGINE_SPREAD : 0
      return { id: `engine-${i}`, at: [out * Math.cos(angle), ENGINE_Y, out * Math.sin(angle)], mass: 800, thrust: 1, drag: 0, radius: 0.6, servo: 'servo-engine' }
    }),
  ]
}

/** Everything that makes sound, built once the first click allows it. */
class Stage {
  readonly mixer: Mixer
  readonly orchestra: Orchestra
  readonly recording: Recording
  /** Whichever of the two plays the chosen piece. */
  tune: Orchestra | Recording
  /** Asked to play, even while a piece is still loading. */
  private playing = false
  private readonly craft: CraftSound
  private readonly placed = new Map<number, PlacedSound>()
  private readonly stops = new Map<number, () => void>()
  private engineCount = 0
  /** Seconds left to turn, by kind of servo. */
  private readonly turning = { 'servo-fin': 0, 'servo-engine': 0 }

  private constructor(mixer: Mixer, orchestra: Orchestra, craft: CraftSound) {
    this.mixer = mixer
    this.orchestra = orchestra
    this.recording = new Recording(mixer)
    this.tune = orchestra
    this.craft = craft
  }

  static async open(mixer: Mixer): Promise<Stage> {
    const [orchestra, craft] = await Promise.all([
      Orchestra.load(mixer),
      CraftSound.load(mixer, { engines: Object.values(ENGINES), airs: Object.values(AIRS), longestDelay: 60 }),
    ])
    orchestra.setScore(await fetch('/audio/ascent.mid').then((r) => r.arrayBuffer()))
    return new Stage(mixer, orchestra, craft)
  }

  /** Call every frame with where everything is; y is the height above the ground. */
  update(s: Settings, music: boolean, at: { centre: Vec3; turn: THREE.Quaternion; ears: Vec3; placed: (id: number) => Vec3 | undefined }, dt: number) {
    const around = airAt(at.ears[1])
    if (s.engines !== this.engineCount) {
      this.engineCount = s.engines
      this.craft.setParts(partsWith(s.engines))
    }
    for (const kind of Object.keys(this.turning) as (keyof typeof this.turning)[]) this.turning[kind] -= dt
    this.craft.update(
      {
        power: s.throttle,
        air: Math.min(around, airAt(at.centre[1])),
        rush: s.ride ? airRush(pressureOf(s)) : 0,
        mach: s.speed / SOUND_SPEED,
        heading: new THREE.Vector3(0, 1, 0).applyQuaternion(at.turn).toArray(),
        strain: s.ride ? s.strain : 0,
        turning: new Map(partsWith(s.engines).map(({ id, servo }) => [id, servo && this.turning[servo] > 0 ? 1 : 0])),
        carried: s.ride,
        hull: s.hull,
        engine: s.engine,
        airSound: s.air,
      },
      at,
      dt,
    )
    this.craft.falloff = s.falloff
    for (const [id, spot] of this.placed) {
      const where = at.placed(id)
      if (where) spot.update(where, at.ears, around, dt)
      spot.falloff = s.falloff
    }
    this.orchestra.setIntensity(s.intensity)
    this.mixer.blend(s.throttle, music)
  }

  play(on: boolean) {
    this.playing = on
    if (on) this.tune.play()
    else this.tune.stop()
  }

  setTune(tune: Orchestra | Recording, score?: ArrayBuffer) {
    this.tune.stop()
    this.tune = tune
    if (score) this.orchestra.setScore(score)
    if (this.playing) tune.play()
  }

  place(id: number, file: string) {
    const spot = new PlacedSound(this.mixer, 20)
    this.placed.set(id, spot)
    void this.mixer.load(file).then((buffer) => {
      if (this.placed.get(id) !== spot) return
      const { gain, stop } = this.mixer.loop(buffer, spot.input)
      gain.gain.value = 1
      this.stops.set(id, stop)
    })
  }

  remove(id: number) {
    this.stops.get(id)?.()
    this.stops.delete(id)
    this.placed.get(id)?.remove()
    this.placed.delete(id)
  }

  turn(servo: keyof typeof this.turning) {
    this.turning[servo] = SERVO_TURN
  }

  /** The booster drops off at a joint this wide. */
  separate(radius: number) {
    this.craft.strike(separate({ at: [0, 14, 0], axis: [0, 1, 0], radius }))
  }

  moment(file: string) {
    const parts = partsWith(this.engineCount)
    if (file === 'crash') this.craft.strike(crash(parts, [0, 1, 0]))
    else this.craft.strike([{ file, at: [0, ENGINE_Y, 0], after: 0, rate: 1, volume: 1 }])
  }
}

function Part({ id, y }: { id: string; y: number }) {
  const { scene } = useGLTF(`/models/parts/${id}.glb`)
  return <primitive object={scene} position={[0, y, 0]} rotation={[-Math.PI / 2, 0, 0]} />
}

interface SceneProps {
  stage: Stage | null
  music: boolean
  flight: Flight
  onReadout: (text: string) => void
  placed: Placed[]
  chosen: number | null
  onChoose: (id: number | null) => void
  onMoved: (id: number, at: Placed['at']) => void
}

function Scene({ stage, music, flight, onReadout, placed, chosen, onChoose, onMoved }: SceneProps) {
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
    const placedAt = (id: number) => spots.current.get(id)?.position.toArray()
    stage.update(s, music, { centre: body.position.toArray(), turn: body.quaternion, ears, placed: placedAt }, dt)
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

/** All but Ascent bring players in and out themselves, so every voice is let in. */
const PIECES = [
  { name: 'Ascent', file: 'ascent.mid', follows: true },
  { name: 'Affirmations', file: 'affirmations.mp3', follows: false },
  { name: 'Beethoven, Allegretto', file: 'allegretto.mid', follows: false },
  { name: 'Drift', file: 'drift.mid', follows: false },
  { name: 'Clair de lune', file: 'clair-de-lune.mid', follows: false },
  { name: 'Gymnopédie No. 1', file: 'gymnopedie-1.mid', follows: false },
  { name: 'Landed: Bach, Prelude in C', file: 'bach-prelude-1.mid', follows: false },
  { name: 'Crashed: Chopin, Prelude in E minor', file: 'chopin-prelude-4.mid', follows: false },
]

export function AudioSpikePage() {
  const timeSpeed = useRef(1)
  /** Counts choices, so a score that loads late can't replace a newer one. */
  const choices = useRef(0)
  const [flight] = useState(() => new Flight())
  const readout = useRef<HTMLDivElement>(null)
  const guiHost = useRef<HTMLDivElement>(null)
  const mixer = useRef<Mixer | null>(null)
  const [stage, setStage] = useState<Stage | null>(null)
  const [status, setStatus] = useState('')
  const [music, setMusic] = useState(false)
  const [scoreName, setScoreName] = useState('Ascent')
  const [placed, setPlaced] = useState<Placed[]>([])
  const [chosen, setChosen] = useState<number | null>(null)

  useEffect(() => {
    return () => {
      void mixer.current?.context.close()
      // A live code update runs this too, and closed audio can't be reopened: start afresh.
      mixer.current = null
      setStage(null)
      setMusic(false)
      setPlaced([])
      setScoreName('Ascent')
    }
  }, [])

  useEffect(() => () => stage?.tune.stop(), [stage])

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
    controls.add(s, 'engines', 1, 9, 1)
    controls.add(s, 'height', 0, 120000, 10).name('height, m').listen()
    controls.add(s, 'speed', 0, 3000, 1).name('speed, m/s').listen()
    controls.add(s, 'strain', 0, 1).name('air from the side')
    controls.add(s, 'ride').name('ride along').listen()
    const choice = gui.addFolder('Which recording')
    choice.add(s, 'engine', ENGINES).name('engine roar')
    choice.add(s, 'air', AIRS).name('rushing air')
    const space = gui.addFolder('Space')
    space.add(s, 'falloff', 0.2, 1.2).name('fades with distance')
    space.add(s, 'hull', 0, 1).name('heard through hull')
    const score = gui.addFolder('Music follows the flight')
    score.add(s, 'follow').name('follow').listen()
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
    stage.play(!music)
    setMusic(!music)
  }

  /** Music already playing starts over, so it always meets the launch at the same place. */
  function launch(ride: boolean) {
    flight.begin('launch', ride)
    if (!stage || !music) return
    stage.tune.stop()
    stage.tune.play()
  }

  async function choosePiece({ name, file, follows }: (typeof PIECES)[number]) {
    if (!stage) return
    const choice = ++choices.current
    try {
      if (file.endsWith('.mid')) {
        const response = await fetch(`/audio/${file}`)
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const score = await response.arrayBuffer()
        if (choice !== choices.current) return
        stage.setTune(stage.orchestra, score)
      } else {
        stage.recording.open(file)
        stage.setTune(stage.recording)
      }
      flight.settings.follow = follows
      if (!follows) flight.settings.intensity = 1
      setScoreName(name)
      setStatus('')
    } catch {
      setStatus(`${name} could not be loaded.`)
    }
  }

  async function openScore(file: File | undefined) {
    if (!stage || !file) return
    choices.current++
    try {
      stage.setTune(stage.orchestra, await file.arrayBuffer())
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
          music={music}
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
      <div style={panel} data-sound="none">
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
              <button style={button} onClick={() => launch(false)}>Launch, from the ground</button>
              <button style={button} onClick={() => launch(true)}>Launch, riding along</button>
              <button style={button} onClick={() => flight.begin('flyby', false)}>Fly past</button>
              <button style={button} onClick={() => flight.begin('flyby', false, 680)}>Fly past at Mach 2</button>
              <button style={button} onClick={() => flight.begin('parked', false)}>Back to the pad</button>
            </div>
            <strong>Moments</strong>
            <div style={row}>
              {Object.entries(STAGINGS).map(([name, radius]) => (
                <button key={name} style={button} onClick={() => stage.separate(radius)}>{name}</button>
              ))}
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                any size
                <input type="range" min={0.2} max={8} step={0.1} defaultValue={3} onPointerUp={(event) => stage.separate(Number(event.currentTarget.value))} onKeyUp={(event) => stage.separate(Number(event.currentTarget.value))} />
              </label>
              {['touchdown', 'crash', 'hull-creak'].map((file) => (
                <button key={file} style={button} onClick={() => stage.moment(file)}>
                  {file.replace('-', ': ')}
                </button>
              ))}
            </div>
            <strong>Servos</strong>
            <div style={row}>
              <button style={button} onClick={() => stage.turn('servo-fin')}>fin turns</button>
              <button style={button} onClick={() => stage.turn('servo-engine')}>engines swing</button>
            </div>
            <strong>Buttons</strong>
            <div style={row}>
              {Object.entries(BUTTONS).map(([name, sound]) => (
                <button key={name} style={button} onClick={() => playInterface(sound)}>{name}</button>
              ))}
            </div>
            <strong>Time speed, up or down from the last one</strong>
            <div style={row}>
              {WARP_RATES.map((rate) => (
                <button key={rate} style={button} onClick={() => { playTimeSpeed(rate, timeSpeed.current); timeSpeed.current = rate }}>{rate}x</button>
              ))}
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
              {PIECES.map((piece) => (
                <button key={piece.file} style={button} aria-pressed={scoreName === piece.name} onClick={() => void choosePiece(piece)}>{piece.name}</button>
              ))}
            </div>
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
        <a href={creditsPath} style={{ color: '#9cc9ff' }}>Where the sounds come from</a>
      </div>
      <div ref={guiHost} style={{ position: 'absolute', top: 12, right: 12 }} />
      <div ref={readout} style={{ position: 'absolute', bottom: 12, left: 330, color: '#9fb0c8', font: '13px system-ui, sans-serif' }} />
    </div>
  )
}
