// Fails unless the graphics card measures a craft as the processor does; run it after changing measure.ts or measureGpu.ts.
// Usage, with `npm run dev` running: node scripts/aero/gpu-agrees.mjs [url, default http://localhost:5173]
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const url = process.argv[2] ?? 'http://localhost:5173'
const chromePath = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

/** Runs in the page, on the game's own modules. Returns the largest difference for each kind of load, as a share of its largest value. */
async function compare() {
  const [{ measure }, { measureGpu }, { craftShapes }, { COLUMNS }] = await Promise.all(
    ['measure', 'measureGpu', 'shapes', 'table'].map((name) => import(`/src/sim/aero/${name}.ts`)))
  const { partDefsFor } = await import('/src/data/partCatalog.ts')
  const { assembleShip } = await import('/src/data/ship.ts')
  const { parts } = assembleShip(await (await fetch('/data/ships/two-stage-lifter.json')).json())
  // The stage with the capsule alone, which is small enough for finer pixels, and the whole craft.
  const shapes = await craftShapes(parts, partDefsFor(parts))
  const device = await (await navigator.gpu.requestAdapter()).requestDevice()
  // Axes together, as the twist about the length of a round craft is next to nothing.
  const kindOf = (column) => `${column < 6 ? 'windward' : column < 12 ? 'sheltered' : column < 30 ? 'spin' : 'lengthwise'} ${column < 30 && column % 6 < 3 ? 'push' : 'twist'}`
  const kinds = {}
  for (const { stage, triangles } of [shapes[0], shapes.at(-1)]) {
    const [card, processor] = [await measureGpu(device, triangles), measure(triangles)]
    card.forEach((value, i) => {
      const kind = kinds[`Stage ${stage}, ${kindOf(i % COLUMNS)}`] ??= { off: 0, most: 0 }
      kind.off = Math.max(kind.off, Math.abs(value - processor[i]))
      kind.most = Math.max(kind.most, Math.abs(processor[i]))
    })
  }
  return Object.entries(kinds).map(([kind, { off, most }]) => [kind, off / most])
}

const folder = mkdtempSync(join(tmpdir(), 'gpu-agrees-'))
const chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${folder}`, '--enable-unsafe-webgpu', '--no-first-run', url])
const cap = setTimeout(() => { console.error('No answer within a minute'); process.exitCode = 1; chrome.kill() }, 60_000)
chrome.once('exit', () => { clearTimeout(cap); rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) })
try {
  const port = await new Promise((resolve) => chrome.stderr.on('data', (text) => { const found = /127\.0\.0\.1:(\d+)/.exec(text); if (found) resolve(found[1]) }))
  let page
  while (!page?.url.startsWith(url)) {
    await new Promise((resolve) => setTimeout(resolve, 200))
    page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(({ type }) => type === 'page')
  }
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve) => { socket.onopen = resolve })
  const evaluate = async (expression) => {
    const reply = new Promise((resolve) => { socket.onmessage = ({ data }) => resolve(JSON.parse(data)) })
    socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
    return (await reply).result
  }
  let answer
  // Vite reloads the page when it first prepares a library, which loses the question.
  while (!answer) {
    await new Promise((resolve) => setTimeout(resolve, 500))
    const loaded = await evaluate(`document.readyState === 'complete' && location.origin === '${new URL(url).origin}'`)
    if (loaded?.result.value) answer = await evaluate(`(${compare})()`)
  }
  const { result, exceptionDetails } = answer
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
  for (const [kind, off] of result.value) console.log(`${kind}: ${(off * 100).toFixed(2)}% apart at most`)
  if (!result.value.every(([, off]) => off < 0.02)) process.exitCode = 1
} catch (error) {
  console.error(error)
  process.exitCode = 1
}
chrome.kill()
