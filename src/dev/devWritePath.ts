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

export type RequestedWritePathResult =
  | { ok: true; value: string }
  | { ok: false; reason: string }

/**
 * The `path` query parameter of a write request, decoded EXACTLY ONCE.
 *
 * Once is not a shortcut, it is the requirement. `URLSearchParams` already
 * percent-decodes, so decoding its output again turns `%252e%252e` into a real
 * `..` — manufacturing the traversal the validator then has to catch. Left at
 * one decode it stays the literal filename `%2e%2e`: the filesystem does not
 * interpret percent-escapes, so it lands as an oddly-named file inside the
 * allowlisted prefix and no traversal ever exists. A second decode also breaks
 * legitimate names — a file with a `%` in it becomes a malformed escape and 400s.
 *
 * Takes the raw URL so the parse, the arity check and the decode are one pure
 * unit that can be tested without a server; the middleware holds no URL logic.
 */
export function requestedWritePath(url: string | undefined): RequestedWritePathResult {
  let search: URLSearchParams
  try {
    // Base only satisfies the parser — the request URL is always relative here.
    search = new URL(url ?? '', 'http://localhost').searchParams
  } catch {
    return { ok: false, reason: 'unparseable request url' }
  }
  const values = search.getAll('path')
  if (values.length === 0) return { ok: false, reason: 'path is required' }
  if (values.length > 1) return { ok: false, reason: 'path must be given exactly once' }
  const [value] = values
  if (value === undefined) return { ok: false, reason: 'path is required' }
  return { ok: true, value }
}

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
