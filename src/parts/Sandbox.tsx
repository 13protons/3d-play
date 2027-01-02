import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import GUI from 'lil-gui'
import { useSearchParams } from 'react-router-dom'
import { Box3, Group } from 'three'
import { Canvas } from '@react-three/fiber'
import { Bounds, OrbitControls, useGLTF } from '@react-three/drei'
import { makeWebGPURenderer } from '../render/webgpuRenderer'
import { PART_ENV_MAP_INTENSITY, applyPartEnvMap, createPartEnvMap } from '../render/partEnvMap'
import { partMeshUrl } from '../render/partMesh'
import { PART_IDS, PART_SPECS, type PartId } from './builders/assemblies'
import { Workshop } from './Workshop'
import { exportGroupToGlb, loadParamsFromRepo, saveGroupToRepo, saveParamsToRepo } from './builders/exportGlb'

function isPartId(value: string | null): value is PartId {
  return value !== null && (PART_IDS as readonly string[]).includes(value)
}

/** Models made by scripts/parts in Blender. Nothing to adjust here, only to look at. */
// Each view stacks its parts from the top down, so their joints can be checked.
const KIT_VIEWS: Record<string, string[]> = {
  'booster-engine': ['booster-engine'],
  'booster-engine-far': ['booster-engine-far'],
  'large-tank': ['large-tank'],
  'large-tank-far': ['large-tank-far'],
  ...Object.fromEntries(['interstage', 'upper-engine', 'short-tank', 'decoupler-ring', 'crew-pod'].flatMap((id) => [[id, [id]], [`${id}-far`, [`${id}-far`]]])),
  'first-stage': ['large-tank', 'booster-engine'],
  'first-stage-far': ['large-tank-far', 'booster-engine-far'],
}
const KIT_IDS = Object.keys(KIT_VIEWS)
/** Joins parts by their attach points. */
const WORKSHOP = 'workshop'

export function PartsSandboxPage() {
  const [search] = useSearchParams()
  if (search.get('part') === WORKSHOP) return <Workshop><PartButtons active={WORKSHOP} /></Workshop>
  const kitId = KIT_IDS.find((id) => id === search.get('part'))
  return kitId ? <KitPage id={kitId} /> : <BuilderPage />
}

function PartButtons({ active }: { active: string }) {
  const [, setSearch] = useSearchParams()
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      {[...PART_IDS, ...KIT_IDS, WORKSHOP].map((id) => (
        <button
          key={id}
          onClick={() => setSearch({ part: id }, { replace: true })}
          style={{
            padding: '6px 12px',
            cursor: 'pointer',
            fontFamily: 'monospace',
            background: id === active ? '#cfe' : 'transparent',
            color: id === active ? '#15171c' : '#cfe',
            border: '1px solid #cfe',
          }}
        >
          {id}
        </button>
      ))}
    </div>
  )
}

/** A model as the game draws it, standing on its engine end. */
function KitPage({ id }: { id: string }) {
  return (
    <div style={{ position: 'absolute', inset: 0, background: '#15171c' }}>
      <Canvas camera={{ position: [3.9, -0.9, 5.6], near: 0.01, far: 100, fov: 45 }} gl={makeWebGPURenderer()}>
        <directionalLight position={[5, 4, 5]} intensity={3} />
        <ambientLight intensity={0.15} />
        <Suspense fallback={null}>
          <KitModel key={id} ids={KIT_VIEWS[id]} />
        </Suspense>
        <OrbitControls makeDefault />
      </Canvas>
      <div style={{ position: 'absolute', top: 12, left: 12 }}>
        <PartButtons active={id} />
      </div>
    </div>
  )
}

function KitModel({ ids }: { ids: string[] }) {
  const models = useGLTF(ids.map(partMeshUrl))
  const stack = useMemo(() => {
    const group = new Group()
    let top = 0
    for (const { scene } of models) {
      const part = scene.clone(true)
      const { min, max } = new Box3().setFromObject(part)
      part.position.z = top - max.z
      top -= max.z - min.z
      group.add(part)
    }
    for (const part of group.children) part.position.z -= top / 2
    applyPartEnvMap(group, createPartEnvMap(), PART_ENV_MAP_INTENSITY)
    return group
  }, [models])
  return (
    <Bounds fit margin={1.1}>
      <group rotation={[-Math.PI / 2, 0, 0]}><primitive object={stack} /></group>
    </Bounds>
  )
}

function BuilderPage() {
  const [search] = useSearchParams()
  const raw = search.get('part')
  // Unknown or absent → booster, so a stale link can't render nothing.
  const part: PartId = isPartId(raw) ? raw : 'booster'
  // Tagged with the part it describes: a bare string would keep reading
  // "wrote models/parts/capsule.glb" after switching to the booster, which
  // claims a bake that never happened.
  const [status, setStatus] = useState<{ part: PartId; text: string } | null>(null)
  const statusText = status?.part === part ? status.text : ''

  // Both tagged with the part they belong to, so a switch can't build one
  // part's builder from another part's params while the new sidecar loads.
  // `seed` is what was loaded and rebuilds the GUI; `params` follows every edit
  // and rebuilds the mesh. Keeping them apart means a slider drag never re-runs
  // the GUI effect and tears the panel down under the cursor.
  type Tagged = { part: PartId; values: Record<string, unknown> }
  const [seed, setSeed] = useState<Tagged | null>(null)
  const [params, setParams] = useState<Tagged | null>(null)
  const guiHostRef = useRef<HTMLDivElement>(null)

  // Seed params from the sidecar (or defaults) whenever the active part changes.
  useEffect(() => {
    let cancelled = false
    const defaults = { ...PART_SPECS[part].defaults } as Record<string, unknown>
    void loadParamsFromRepo(part, defaults).then((values) => {
      if (cancelled) return
      setSeed({ part, values })
      setParams({ part, values })
    })
    return () => {
      cancelled = true
    }
  }, [part])

  // One GUI per seed. lil-gui mutates its own copy; each change publishes a
  // snapshot so React sees a new value rather than an in-place mutation.
  useEffect(() => {
    const host = guiHostRef.current
    if (!seed || !host) return
    const live = { ...seed.values }
    const gui = new GUI({ container: host, title: seed.part })
    for (const key of Object.keys(live)) {
      const value = live[key]
      const controller =
        typeof value === 'string' && value.startsWith('#') ? gui.addColor(live, key) : gui.add(live, key)
      // `ribs` is a count; a fractional value would bake uneven spacing. Keyed by
      // name, not inferred from the default — radius 2 and length 12 are whole
      // numbers too, and must stay fractional.
      if (key === 'ribs') controller.step(1)
      controller.onChange(() => setParams({ part: seed.part, values: { ...live } }))
    }
    return () => gui.destroy()
  }, [seed])

  const activeParams = params?.part === part ? params.values : null

  // PART_SPECS is a mapped type over a union of param shapes, so indexing it with
  // a PartId leaves the params unpaired with the matching `build` signature. The
  // cast is confined to this one call; PartSpec's declaration site is what keeps
  // the pairing honest (see its `build` property), not this call and not the tests.
  const object = useMemo(
    () => (activeParams ? PART_SPECS[part].build(activeParams as never) : null),
    [part, activeParams],
  )

  // R3F never disposes a <primitive>'s object — it did not create it — so the
  // outgoing part's GPU resources have to be freed here or every switch leaks
  // them. Materials count too: materials.ts hands back a fresh
  // MeshStandardMaterial per call rather than sharing singletons, so nothing
  // else is still pointing at these.
  useEffect(() => {
    return () => {
      object?.traverse((child) => {
        const node = child as {
          geometry?: { dispose(): void }
          material?: { dispose(): void } | { dispose(): void }[]
        }
        node.geometry?.dispose()
        const material = node.material
        if (Array.isArray(material)) for (const m of material) m.dispose()
        else material?.dispose()
      })
    }
  }, [object])

  async function onExport() {
    if (!object) return
    setStatus({ part, text: 'exporting…' })
    await exportGroupToGlb(object, part)
    setStatus({ part, text: `downloaded ${part}.glb` })
  }

  async function onSave() {
    if (!object || !activeParams) return
    setStatus({ part, text: 'saving…' })
    try {
      const mesh = await saveGroupToRepo(object, part)
      const sidecar = await saveParamsToRepo(activeParams, part)
      setStatus({
        part,
        text: `wrote ${mesh.path} (${mesh.bytes.toLocaleString()} bytes) + ${sidecar.path}`,
      })
    } catch (error) {
      setStatus({ part, text: error instanceof Error ? error.message : String(error) })
    }
  }

  return (
    <div style={{ position: 'absolute', inset: 0, background: '#15171c' }}>
      <Canvas camera={{ position: [6, 4, 8], near: 0.01, far: 100, fov: 45 }} gl={makeWebGPURenderer()}>
        <directionalLight position={[5, 8, 5]} intensity={3} />
        <ambientLight intensity={0.15} />
        <gridHelper args={[20, 20, '#444', '#222']} />
        {/*
          `key` is load-bearing. R3F does reconcile a new `object` prop, but it
          only flushes the reconstruct when the primitive is the last child of
          its parent — <OrbitControls makeDefault /> below makes that false, so the swap is
          computed and never applied, leaving the previous Group in the scene
          while the URL and button highlight both update. Keying on the object's
          own uuid forces the remount and does not depend on sibling order.
        */}
        {object && <primitive key={object.uuid} object={object} />}
        <OrbitControls makeDefault />
      </Canvas>
      <div style={{ position: 'absolute', top: 12, left: 12, color: '#cfe', fontFamily: 'monospace' }}>
        <PartButtons active={part} />
        <button onClick={() => void onExport()} style={{ marginTop: 8, padding: '8px 14px', cursor: 'pointer' }}>
          Export GLB
        </button>
        <button
          onClick={() => void onSave()}
          style={{ marginTop: 8, marginLeft: 8, padding: '8px 14px', cursor: 'pointer' }}
        >
          Save to repo
        </button>
        <div style={{ marginTop: 6, opacity: 0.7 }}>{statusText}</div>
      </div>
      <div ref={guiHostRef} style={{ position: 'absolute', top: 12, right: 12 }} />
    </div>
  )
}
