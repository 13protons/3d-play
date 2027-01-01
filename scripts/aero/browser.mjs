// Opens headless Chrome on bench-page.js: const b = await open(9500); await b.run({ test: 'time', name: 'rocket', px: 0.05 }); b.close(). Used by bench-gpu.mjs.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { craftNamed } from './craft.mjs'
import { normals } from './cpu.mjs'

const made = {}
const forGpu = (name) => made[name] ??= (() => { const c = craftNamed(name), n = normals(c.tri), out = new Float32Array(c.part.length * 4); c.part.forEach((p, i) => out.set([n[i * 3], n[i * 3 + 1], n[i * 3 + 2], p], i * 4)); return { ...c, normals: out } })()

/** Uses `port` for files and `port + 1` for DevTools. */
export async function open(port) {
  const server = createServer((q, s) => {
    const [, kind, name, field] = q.url.split('/')
    if (kind === 'craft') { const c = forGpu(name); return field ? s.end(Buffer.from(c[field].buffer)) : s.end(JSON.stringify({ com: c.com })) }
    const file = ['gpu.js', 'views.js', 'bench-page.js'].find((f) => f === kind)
    s.setHeader('content-type', file ? 'text/javascript' : 'text/html'); s.end(file ? readFileSync(new URL(file, import.meta.url)) : '<!doctype html><body><script type=module src=/bench-page.js></script>')
  }).listen(port, '127.0.0.1')
  const dir = mkdtempSync((process.env.AERO_TMP ?? tmpdir()) + '/chrome-')
  const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${port + 1}`, `--user-data-dir=${dir}`, '--enable-unsafe-webgpu', '--enable-dawn-features=disable_timestamp_query_quantization', '--window-size=1920,1080', '--no-first-run', `http://localhost:${port}/`], { stdio: 'ignore' })
  const close = () => { clearTimeout(cap); server.close(); server.closeAllConnections(); chrome.once('exit', () => setTimeout(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }), 300)); chrome.kill() }
  const cap = setTimeout(() => { console.log('time cap'); close(); process.exitCode = 1 }, 170000)
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  let page; for (let i = 0; i < 60 && !page; i++) { await sleep(200); page = await fetch(`http://127.0.0.1:${port + 1}/json`).then((r) => r.json()).then((l) => l.find((p) => p.type === 'page')).catch(() => null) }
  const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r })
  let n = 0; const waiting = new Map(); ws.onmessage = ({ data }) => { const m = JSON.parse(data); waiting.get(m.id)?.(m.result ?? m) }
  const js = (expression) => new Promise((r) => { waiting.set(++n, r); ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } })) })
  while (!(await js('typeof window.bench')).result?.value?.includes('function')) await sleep(100)
  return { close, async run(job) { const r = await js(`bench(${JSON.stringify(job)})`); if (r.exceptionDetails || r.error) { close(); throw new Error(JSON.stringify(r.exceptionDetails?.exception?.description ?? r)) } return r.result.value } }
}
