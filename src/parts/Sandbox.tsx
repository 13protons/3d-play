import { useMemo, useState } from 'react'
import { Canvas } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import { makeWebGPURenderer } from '../render/webgpuRenderer'
import { PART_SPECS, type PartId } from './builders/assemblies'
import { exportGroupToGlb, saveGroupToRepo } from './builders/exportGlb'

// Which part to sculpt. Change this + save — HMR shows it live.
const PART: PartId = 'booster'

export function PartsSandboxPage() {
  // PART_SPECS is a mapped type over a union of param shapes, so indexing it with
  // a PartId leaves `defaults` unpaired with the matching `build` signature. The
  // cast is confined to this one call; PartSpec's declaration site is what keeps
  // the pairing honest (see its `build` property), not this call and not the tests.
  const object = useMemo(() => {
    const spec = PART_SPECS[PART]
    return spec.build(spec.defaults as never)
  }, [])
  const [status, setStatus] = useState('')

  async function onExport() {
    setStatus('exporting…')
    await exportGroupToGlb(object, PART)
    setStatus(`downloaded ${PART}.glb`)
  }

  async function onSave() {
    setStatus('saving…')
    try {
      const { path, bytes } = await saveGroupToRepo(object, PART)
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
        <primitive object={object} />
        <OrbitControls />
      </Canvas>
      <div style={{ position: 'absolute', top: 12, left: 12, color: '#cfe', fontFamily: 'monospace' }}>
        <div>PART: {PART}</div>
        <button
          onClick={() => void onExport()}
          style={{ marginTop: 8, padding: '8px 14px', cursor: 'pointer' }}
        >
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
