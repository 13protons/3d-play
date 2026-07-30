/**
 * Validates a repo-relative asset path for the dev-only write endpoint.
 *
 * Pure string logic with no node imports, so it compiles under the app
 * tsconfig (which has no node types) and is unit-testable without a server.
 * The plugin performs a second containment check after joining to public/ —
 * these rules should make that unreachable, but writing to disk earns a belt
 * and braces.
 */

export const DEV_WRITE_ALLOWED_PREFIXES = ['models/parts/', 'data/scenarios/'] as const

export type DevWritePathResult =
  | { ok: true; relative: string }
  | { ok: false; reason: string }

export function resolveWritePath(requested: string | null | undefined): DevWritePathResult {
  if (!requested) return { ok: false, reason: 'path is required' }

  // Normalize separators first so backslash traversal can't slip past the
  // segment check below.
  const normalized = requested.replace(/\\/g, '/')

  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    return { ok: false, reason: 'path must be relative' }
  }
  if (normalized.split('/').includes('..')) {
    return { ok: false, reason: 'path must not contain ".." segments' }
  }
  if (normalized.endsWith('/')) {
    return { ok: false, reason: 'path must name a file, not a directory' }
  }
  if (!DEV_WRITE_ALLOWED_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return {
      ok: false,
      reason: `path must start with one of: ${DEV_WRITE_ALLOWED_PREFIXES.join(', ')}`,
    }
  }
  return { ok: true, relative: normalized }
}
