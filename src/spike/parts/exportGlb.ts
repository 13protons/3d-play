import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import type { Object3D } from 'three'

/** Export a THREE object to a binary .glb and trigger a browser download. */
export async function exportGroupToGlb(object: Object3D, filename: string): Promise<void> {
  const exporter = new GLTFExporter()
  const result = await exporter.parseAsync(object, { binary: true })
  const blob = new Blob([result as ArrayBuffer], { type: 'model/gltf-binary' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename.endsWith('.glb') ? filename : `${filename}.glb`
  a.click()
  URL.revokeObjectURL(url)
}

/**
 * Export a THREE object to .glb and write it straight into the repo through the
 * dev-only write endpoint. Beats the download-and-move-it-yourself loop that
 * left public/models/parts/ empty while the scenario already referenced meshIds.
 */
export async function saveGroupToRepo(
  object: Object3D,
  id: string,
): Promise<{ path: string; bytes: number }> {
  const exporter = new GLTFExporter()
  const glb = (await exporter.parseAsync(object, { binary: true })) as ArrayBuffer
  const response = await fetch(`/__dev/write?path=models/parts/${id}.glb`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: glb,
  })
  if (!response.ok) {
    throw new Error(`save failed (${response.status}): ${await response.text()}`)
  }
  return (await response.json()) as { path: string; bytes: number }
}
