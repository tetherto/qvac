// Store size after replacing every document a number of times, before and
// after compact({ storage: true }), with the time the compaction and the close
// that returns the space take.
//
//   npm run build
//   bare scripts/bench-compact.ts <dir> [--chunks 10400] [--dims 768] [--text 1000]
//                                       [--per-doc 100] [--replaces 5] [--encoding f16]
import fs from 'bare-fs'
import Corestore from 'corestore'

import { createRag } from '../dist/index.js'

const [dir, ...rest] = Bare.argv.slice(2)
if (!dir || dir === '--help') {
  console.log(
    'usage: bare scripts/bench-compact.ts <dir> [--chunks n] [--dims n] [--text bytes] [--per-doc n] [--replaces n] [--encoding f16]'
  )
  Bare.exit(dir ? 0 : 1)
}

function option(name: string, fallback: string): string {
  const at = rest.indexOf(`--${name}`)
  return at === -1 ? fallback : (rest[at + 1] ?? fallback)
}

const chunks = Number(option('chunks', '10400'))
const dims = Number(option('dims', '768'))
const textBytes = Number(option('text', '1000'))
const perDoc = Number(option('per-doc', '100'))
const replaces = Number(option('replaces', '5'))
const vectorEncoding = option('encoding', 'f16') as 'f32' | 'f16'
const documents = Math.ceil(chunks / perDoc)

const space = {
  model: 'bench',
  revision: '1',
  dimensions: dims,
  metric: 'cosine' as const,
  normalized: true,
  documentEncoding: '',
  queryEncoding: '',
  preprocessing: 'none'
}

let state = 42
function random(): number {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0
  return state / 0x100000000
}

function vector(): Float32Array {
  const out = new Float32Array(dims)
  let norm = 0
  for (let i = 0; i < dims; i++) {
    out[i] = random() - 0.5
    norm += out[i] * out[i]
  }
  norm = Math.sqrt(norm)
  for (let i = 0; i < dims; i++) out[i] /= norm
  return out
}

function size(path: string): number {
  let total = 0
  for (const entry of fs.readdirSync(path) as string[]) {
    const full = `${path}/${entry}`
    const stat = fs.statSync(full)
    total += stat.isDirectory() ? size(full) : stat.size
  }
  return total
}

// Reopening flushes RocksDB's write-ahead log, so sizes are read after one.
async function settled(): Promise<string> {
  const corestore = new Corestore(`${dir}/store`)
  await corestore.ready()
  await corestore.close()
  return `${(size(`${dir}/store`) / 1e6).toFixed(1)} MB`
}

interface Timing {
  runMs: number
  closeMs: number
}

async function session(run: (rag: ReturnType<typeof createRag>) => Promise<void>): Promise<Timing> {
  const corestore = new Corestore(`${dir}/store`)
  const rag = createRag({ corestore })
  await rag.ready()
  const start = Date.now()
  await run(rag)
  const ran = Date.now()
  await rag.close()
  const closed = Date.now()
  await corestore.close()
  return { runMs: ran - start, closeMs: closed - ran }
}

async function write(rag: ReturnType<typeof createRag>, round: number): Promise<void> {
  const { spaceId } = await rag.createNamespace({
    name: 'bench',
    space,
    index: { storage: 'f32' },
    vectorEncoding
  })
  for (let doc = 0, left = chunks; doc < documents; doc++, left -= perDoc) {
    const docChunks = []
    for (let c = 0; c < Math.min(perDoc, left); c++) {
      const content = `document ${doc} chunk ${c} round ${round} `.padEnd(textBytes, 'lorem ipsum ')
      docChunks.push({ content, embedding: vector(), spaceId })
    }
    await rag.ingest({ namespace: 'bench', documents: [{ id: `doc-${doc}`, chunks: docChunks }] })
  }
}

fs.rmSync(dir, { recursive: true, force: true })
fs.mkdirSync(dir, { recursive: true })

await session((rag) => write(rag, 0))
const live = await settled()
await session(async (rag) => {
  for (let round = 1; round <= replaces; round++) await write(rag, round)
})
const replaced = await settled()
const timing = await session((rag) => rag.compact({ storage: true }))
const compacted = await settled()

console.log(JSON.stringify({ chunks, dims, textBytes, perDoc, replaces, vectorEncoding }))
console.log(`live content only              ${live}`)
console.log(`every document replaced ${replaces}x     ${replaced}`)
console.log(`after compact and close        ${compacted}`)
console.log(`compact() ${timing.runMs} ms, close() ${timing.closeMs} ms`)
