import { useMemo, useState } from 'react'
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
  const [status, setStatus] = useState('')

  // PART_SPECS is a mapped type over a union of param shapes, so indexing it with
  // a PartId leaves `defaults` unpaired with the matching `build` signature. The
  // cast is confined to this one call; PartSpec's declaration site is what keeps
  // the pairing honest (see its `build` property), not this call and not the tests.
  const object = useMemo(() => {
    const spec = PART_SPECS[part]
    return spec.build(spec.defaults as never)
  }, [part])

  async function onExport() {
    setStatus('exporting…')
    await exportGroupToGlb(object, part)
    setStatus(`downloaded ${part}.glb`)
  }

  async function onSave() {
    setStatus('saving…')
    try {
      const { path, bytes } = await saveGroupToRepo(object, part)
      setStatus(`wrote ${path} (${bytes.toLocaleString()} bytes)`)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <div style={{ position: 'absolute', inset: 0, background: '#15171c' }}>
      <Canvas camera={{ position: [6, 4, 8], near: 0.01, far: 100, fov: 45 }} gl={makeWebGPURenderer()}>
        <directionalLight position={[5, 8, 5]} intensity={3} />
        <ambientLight intensity={0.15} />
        <gridHelper args={[20, 20, '#444', '#222']} />
        {/*
          `key` is load-bearing: <primitive> wraps an object React did not create,
          so swapping the `object` prop alone leaves the previous Group mounted —
          the URL and the button highlight would change while the mesh did not.
          Keying on the part id remounts the primitive, detaching the old part.
        */}
        <primitive key={part} object={object} />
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
        <div style={{ marginTop: 6, opacity: 0.7 }}>{status}</div>
      </div>
    </div>
  )
}
