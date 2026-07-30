import { constants, existsSync, lstatSync, realpathSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Plugin } from 'vite'
import { DEV_WRITE_ALLOWED_PREFIXES, resolveWritePath } from '../src/dev/devWritePath'

/**
 * Extensions each allowlisted prefix will accept. Keyed by the prefix union so
 * tsc fails if the validator's allowlist grows without an extension policy for
 * the new prefix. `models/parts/` takes both because part authoring writes a
 * `<id>.glb` mesh next to a `<id>.params.json` record of how it was built.
 */
const ALLOWED_EXTENSIONS: Record<
  (typeof DEV_WRITE_ALLOWED_PREFIXES)[number],
  readonly string[]
> = {
  'models/parts/': ['.glb', '.json'],
  'data/scenarios/': ['.json'],
}

/**
 * O_NOFOLLOW makes the kernel refuse a final-component symlink, closing the
 * TOCTOU window between the containment check and the write: if the tree changes
 * underneath us, the open fails rather than following a link planted in between.
 * It only governs the last component — intermediate directory links are still
 * followed, so the realpath walk below is still doing necessary work.
 */
const WRITE_FLAGS =
  constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW

/** errno codes an O_NOFOLLOW open reports for a symlinked target. Linux and
 *  macOS both use ELOOP; some BSDs use EMLINK, so accept either as the same
 *  refusal rather than leaking it as a 500. */
const SYMLINK_REFUSED_CODES = new Set(['ELOOP', 'EMLINK'])

function sendText(res: ServerResponse, statusCode: number, body: string): void {
  res.statusCode = statusCode
  res.setHeader('content-type', 'text/plain; charset=utf-8')
  res.setHeader('x-content-type-options', 'nosniff')
  res.end(body)
}

/**
 * Refuses cross-site callers, or null when the request may proceed.
 *
 * Nothing else stops them: Vite's `rejectNoCorsRequestMiddleware` only fires for
 * `sec-fetch-dest: script`, CORS never *rejects* a simple request (it only
 * withholds the response from the reader, which a blind write does not need),
 * and `Host` is legitimately localhost. So without this, any page a developer
 * happens to visit while `npm run dev` runs could POST here — a form with
 * `enctype=text/plain`, or `fetch(..., { mode: 'no-cors' })` — and overwrite a
 * committed scenario JSON the app parses on load.
 *
 * The gate is `sec-fetch-site`, a forbidden header that page JavaScript cannot
 * set and every current browser sends: a cross-site form or fetch arrives as
 * `cross-site`, and only the sandbox page itself is `same-origin`. Non-browser
 * clients (curl, CI scripts) send neither `sec-fetch-site` nor `origin`, and
 * that combination stays allowed so the endpoint remains scriptable. An `origin`
 * without a `sec-fetch-site` is browser-shaped but unverifiable, so it is
 * refused rather than trusted.
 */
function checkSameOrigin(req: IncomingMessage): string | null {
  const site = req.headers['sec-fetch-site']
  if (site !== undefined) {
    // A duplicated header arrives as an array and fails this too, by design.
    if (site === 'same-origin') return null
    return `cross-site request refused (sec-fetch-site: ${String(site)})`
  }
  if (req.headers.origin !== undefined) {
    return `cross-origin request refused (origin: ${String(req.headers.origin)})`
  }
  return null
}

/**
 * The single `path` query value, or a reason to refuse it. Query parsers hand
 * back an array for a repeated key, so the shape is narrowed to a lone string
 * here — a wrong shape has to be a 400, not a TypeError that surfaces as a 500.
 */
function readPathParam(
  search: URLSearchParams,
): { ok: true; value: string } | { ok: false; reason: string } {
  const values: unknown = search.getAll('path')
  if (!Array.isArray(values) || values.length === 0) {
    return { ok: false, reason: 'path is required' }
  }
  if (values.length > 1) return { ok: false, reason: 'path must be given exactly once' }
  const value: unknown = values[0]
  if (typeof value !== 'string') return { ok: false, reason: 'path must be a string' }
  return { ok: true, value }
}

/** null when the extension is allowed for its prefix, otherwise the reason. */
function checkExtension(relativePath: string): string | null {
  const extension = extname(relativePath).toLowerCase()
  for (const prefix of DEV_WRITE_ALLOWED_PREFIXES) {
    if (!relativePath.startsWith(prefix)) continue
    const allowed = ALLOWED_EXTENSIONS[prefix]
    if (allowed.includes(extension)) return null
    return `${prefix} accepts only ${allowed.join(', ')} files`
  }
  return 'path is outside every allowlisted prefix'
}

/**
 * True when `entry` exists on disk, symlink or not. `existsSync` follows links
 * and so reports false for a dangling symlink — an entry we must still notice,
 * because `writeFile` would happily follow it to wherever it points.
 */
function entryExists(entry: string): boolean {
  try {
    lstatSync(entry)
    return true
  } catch {
    return false
  }
}

/**
 * null when `absolute` is provably inside the root, otherwise the reason.
 *
 * Containment is checked against real paths rather than strings, because a
 * symlink planted under public/models/parts/ escapes any amount of string
 * normalization. Resolve the deepest path that actually exists — the target
 * itself when present, else its nearest existing ancestor — and require that
 * real path to sit inside the real root. Anything below it cannot exist yet, so
 * it cannot be a link, and the validator has already ruled out ".." segments.
 *
 * Every branch fails closed. An unresolvable root is refused rather than
 * downgraded to a string comparison: the throw covers EACCES and a dangling
 * `public` symlink as well as a plain missing directory, and a security check
 * should not decide it has nothing to check because it could not look.
 */
function checkContainment(root: string, absolute: string): string | null {
  let realRoot: string
  try {
    realRoot = realpathSync(root)
  } catch {
    return `cannot resolve the public directory (${root})`
  }

  let deepest = absolute
  while (!entryExists(deepest)) {
    const parent = dirname(deepest)
    if (parent === deepest) return 'path escapes public/'
    deepest = parent
  }

  let real: string
  try {
    real = realpathSync(deepest)
  } catch {
    return 'path escapes public/'
  }

  const rel = relative(realRoot, real)
  const contained = rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
  return contained ? null : 'path escapes public/'
}

/**
 * Dev-only asset writing plus honest 404s for baked part meshes.
 *
 * Two middlewares, both registered in the configureServer body so they run
 * BEFORE Vite's internal middlewares (returning a function instead would place
 * them after, which is too late to beat the SPA fallback):
 *
 * 1. GET /models/parts/* -> a real 404 when the file is absent. Without this,
 *    Vite's SPA fallback answers 200 with index.html, useGLTF tries to parse
 *    HTML as JSON, and a missing mesh reads as "Unexpected token '<'".
 * 2. POST /__dev/write?path=... -> writes the raw request body under public/,
 *    gated by the allowlist validator, an extension check, and a realpath
 *    containment check.
 *
 * `apply: 'serve'` keeps all of this out of production builds.
 */
export function devWritePlugin(publicDir = 'public'): Plugin {
  const root = resolve(publicDir)

  return {
    name: 'dev-write',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        let pathname: string
        try {
          pathname = decodeURIComponent(new URL(req.url ?? '', 'http://localhost').pathname)
        } catch {
          return next()
        }
        if (!pathname.startsWith('/models/parts/')) return next()
        // Decoding can reveal ".." that URL normalization never saw; refuse to
        // probe outside public/ rather than reporting on what lives there.
        if (pathname.split('/').includes('..')) return next()
        if (existsSync(join(root, pathname.slice(1)))) return next()
        sendText(res, 404, `not found: ${pathname}`)
      })

      server.middlewares.use('/__dev/write', (req, res) => {
        if (req.method !== 'POST') return sendText(res, 405, 'POST only')

        const originReason = checkSameOrigin(req)
        if (originReason !== null) return sendText(res, 403, originReason)

        // Connect strips the mount path from req.url, leaving "/?path=...";
        // originalUrl keeps the whole thing. Only the query matters, and it
        // survives either form.
        let search: URLSearchParams
        try {
          search = new URL(req.originalUrl ?? req.url ?? '', 'http://localhost').searchParams
        } catch {
          return sendText(res, 400, 'unparseable request url')
        }

        const param = readPathParam(search)
        if (!param.ok) return sendText(res, 400, param.reason)

        // URLSearchParams decodes once; decode again so a double-encoded
        // traversal ("%252e%252e") becomes a ".." segment the validator can
        // see. A malformed escape throws here, and that must be a clean 400.
        // Nothing re-encodes or re-decodes after this point.
        let decoded: string
        try {
          decoded = decodeURIComponent(param.value)
        } catch {
          return sendText(res, 400, 'path is not valid percent-encoding')
        }

        const check = resolveWritePath(decoded)
        if (!check.ok) return sendText(res, 400, check.reason)

        const extensionReason = checkExtension(check.relative)
        if (extensionReason !== null) return sendText(res, 400, extensionReason)

        // Always join the validated relative path, never the raw request value.
        const absolute = join(root, check.relative)
        const containmentReason = checkContainment(root, absolute)
        if (containmentReason !== null) return sendText(res, 400, containmentReason)

        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer) => chunks.push(chunk))
        req.on('error', () => {
          sendText(res, 400, 'request stream error')
        })
        req.on('end', () => {
          void (async () => {
            try {
              const body = Buffer.concat(chunks)
              await mkdir(dirname(absolute), { recursive: true })
              await writeFile(absolute, body, { flag: WRITE_FLAGS })
              server.config.logger.info(
                `[dev-write] wrote ${check.relative} (${String(body.byteLength)} bytes)`,
              )
              res.statusCode = 200
              res.setHeader('content-type', 'application/json')
              res.end(JSON.stringify({ path: check.relative, bytes: body.byteLength }))
            } catch (error) {
              const code =
                error instanceof Error && 'code' in error ? String(error.code) : ''
              if (SYMLINK_REFUSED_CODES.has(code)) {
                sendText(res, 400, 'refusing to write through a symlink')
                return
              }
              sendText(res, 500, error instanceof Error ? error.message : String(error))
            }
          })()
        })
      })
    },
  }
}
