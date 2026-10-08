import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Canvas } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import { makeWebGPURenderer } from '../render/webgpuRenderer'
import { PART_IDS, PART_SPECS, type PartId } from './builders/assemblies'
import { exportGroupToGlb, saveGroupToRepo } from './builders/exportGlb'

function isPartId(value: string | null): value is PartId {
  return value !== null && (PART_IDS as readonly string[]).includes(value)
}

export function PartsSandboxPage() {
  const [search, setSearch] = useSearchParams()
  const raw = search.get('part')
  // Unknown or absent → booster, so a stale link can't render nothing.
  const part: PartId = isPartId(raw) ? raw : 'booster'
  // Tagged with the part it describes: a bare string would keep reading
  // "wrote models/parts/capsule.glb" after switching to the booster, which
  // claims a bake that never happened.
  const [status, setStatus] = useState<{ part: PartId; text: string } | null>(null)
  const statusText = status?.part === part ? status.text : ''

  // PART_SPECS is a mapped type over a union of param shapes, so indexing it with
  // a PartId leaves `defaults` unpaired with the matching `build` signature. The
  // cast is confined to this one call; PartSpec's declaration site is what keeps
  // the pairing honest (see its `build` property), not this call and not the tests.
  const object = useMemo(() => {
    const spec = PART_SPECS[part]
    return spec.build(spec.defaults as never)
  }, [part])

  // R3F never disposes a <primitive>'s object — it did not create it — so the
  // outgoing part's GPU resources have to be freed here or every switch leaks
  // them. Materials count too: materials.ts hands back a fresh
  // MeshStandardMaterial per call rather than sharing singletons, so nothing
  // else is still pointing at these.
  useEffect(() => {
    return () => {
      object.traverse((child) => {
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
    setStatus({ part, text: 'exporting…' })
    await exportGroupToGlb(object, part)
    setStatus({ part, text: `downloaded ${part}.glb` })
  }

  async function onSave() {
    setStatus({ part, text: 'saving…' })
    try {
      const { path, bytes } = await saveGroupToRepo(object, part)
      setStatus({ part, text: `wrote ${path} (${bytes.toLocaleString()} bytes)` })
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
          its parent — <OrbitControls /> below makes that false, so the swap is
          computed and never applied, leaving the previous Group in the scene
          while the URL and button highlight both update. Keying on the object's
          own uuid forces the remount and does not depend on sibling order.
        */}
        <primitive key={object.uuid} object={object} />
        <OrbitControls />
      </Canvas>
      <div style={{ position: 'absolute', top: 12, left: 12, color: '#cfe', fontFamily: 'monospace' }}>
        <div style={{ display: 'flex', gap: 6 }}>
          {PART_IDS.map((id) => (
            <button
              key={id}
              onClick={() => setSearch({ part: id }, { replace: true })}
              style={{
                padding: '6px 12px',
                cursor: 'pointer',
                fontFamily: 'monospace',
                background: id === part ? '#cfe' : 'transparent',
                color: id === part ? '#15171c' : '#cfe',
                border: '1px solid #cfe',
              }}
            >
              {id}
            </button>
          ))}
        </div>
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
    </div>
  )
}
