import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import type { Object3D } from 'three'
import type { PartId } from './assemblies'

/** Export a THREE object to a binary .glb and trigger a browser download. */
export async function exportGroupToGlb(object: Object3D, id: PartId): Promise<void> {
  const exporter = new GLTFExporter()
  const result = await exporter.parseAsync(object, { binary: true })
  const blob = new Blob([result as ArrayBuffer], { type: 'model/gltf-binary' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${id}.glb`
  a.click()
  URL.revokeObjectURL(url)
}

/**
 * POST bytes to the dev-only write endpoint. The single place that knows the
 * endpoint's URL shape and its error contract, so a second writer (params
 * sidecars) does not duplicate the status-check-and-parse dance.
 */
export async function writeToRepo(
  relativePath: string,
  body: BodyInit,
  contentType: string,
): Promise<{ path: string; bytes: number }> {
  const response = await fetch(`/__dev/write?path=${encodeURIComponent(relativePath)}`, {
    method: 'POST',
    headers: { 'content-type': contentType },
    body,
  })
  if (!response.ok) {
    throw new Error(`write failed (${response.status}): ${await response.text()}`)
  }
  return (await response.json()) as { path: string; bytes: number }
}

/**
 * Export a THREE object to .glb and write it straight into the repo through the
 * dev-only write endpoint. Beats the download-and-move-it-yourself loop that
 * left public/models/parts/ empty while the scenario already referenced meshIds.
 */
export async function saveGroupToRepo(
  object: Object3D,
  id: PartId,
): Promise<{ path: string; bytes: number }> {
  const exporter = new GLTFExporter()
  const glb = (await exporter.parseAsync(object, { binary: true })) as ArrayBuffer
  return writeToRepo(`models/parts/${id}.glb`, glb, 'application/octet-stream')
}

/**
 * Write the params that produced a baked mesh beside it. Without this, dragging
 * sliders and baking leaves no way back to the values that made the shipped
 * asset — the code defaults would be all that survives.
 */
export async function saveParamsToRepo(
  params: object,
  id: PartId,
): Promise<{ path: string; bytes: number }> {
  return writeToRepo(
    `models/parts/${id}.params.json`,
    JSON.stringify(params, null, 2),
    'application/json',
  )
}

/**
 * Read a part's saved params, falling back to the spec defaults when no sidecar
 * has been written yet. Only keys present in `fallback` are taken, so a stale
 * sidecar can't inject unknown params into a builder.
 */
export async function loadParamsFromRepo<P extends object>(id: PartId, fallback: P): Promise<P> {
  try {
    const response = await fetch(`/models/parts/${id}.params.json`)
    if (!response.ok) return fallback
    const saved = (await response.json()) as Record<string, unknown>
    const merged = { ...fallback } as Record<string, unknown>
    for (const key of Object.keys(fallback)) {
      if (key in saved && typeof saved[key] === typeof merged[key]) merged[key] = saved[key]
    }
    return merged as P
  } catch {
    return fallback
  }
}
