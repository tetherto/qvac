/** Builds the surface of the entries that the collections declare. */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { compareValues } from '../contract/collections'
import { loadEntities } from '../contract/load'
import { ADAPTERS } from './adapters'
import { SurfaceError, target, type Entry } from './adapters/adapter'
import { Contract } from './contract'
import { withHashes } from './hash'
import { entryPrefix } from './ids'
import { FORMAT, surfaceSchema, type Surface } from './ir'
import { link } from './links'
import { packageOf } from './workspace'

export interface Package {
  /** The name of its file of values: `sdk`. */
  name: string
  package: string
  entries: Entry[]
}

/** The packages that declare entries, from a folder of values. */
export function readPackages(versions: string): Package[] {
  const { collection } = loadEntities()
  return readdirSync(versions)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .flatMap((file) => {
      let values: Record<string, unknown>
      try {
        values = JSON.parse(readFileSync(path.join(versions, file), 'utf-8')) as Record<string, unknown>
      } catch (error) {
        throw new SurfaceError(`${file}: ${(error as Error).message}`)
      }
      const problems = compareValues(collection, values).filter(({ field }) => field.split('.')[0] === 'surface')
      const entries = (values.surface ?? []) as Entry[]
      const ids = entries.map(({ id }) => id)
      for (const id of new Set(ids.filter((id, index) => ids.indexOf(id) !== index))) {
        problems.push({ field: 'surface', problem: `"${id}" is declared twice` })
      }
      if (problems.length > 0) {
        throw new SurfaceError(`${file} is not valid:\n${problems.map(({ field, problem }) => `  - ${field}: ${problem}`).join('\n')}`)
      }
      return entries.length > 0 ? [{ name: path.basename(file, '.json'), package: String(values.package), entries }] : []
    })
}

/** The folders whose change can change the surface. */
export const sourcesOf = (root: string, entry: Entry): string[] => entry.sources ?? [packageOf(root, target(entry.entry).file)]

/** Runs what an entry needs built, in order. */
export function prepare(root: string, entries: readonly Entry[]): void {
  for (const task of new Set(entries.flatMap((entry) => entry.prepare ?? []))) {
    const nx = path.join(root, 'node_modules', '.bin', 'nx')
    if (!existsSync(nx)) throw new SurfaceError(`"${task}" cannot run: the tools of the repository are not installed. Run \`pnpm install\``)
    const { status, stdout, stderr } = spawnSync(nx, ['run', task, '--outputStyle=static'], {
      cwd: root,
      encoding: 'utf-8',
      maxBuffer: 1 << 28,
      env: { ...process.env, NX_DAEMON: 'false', NX_NO_CLOUD: 'true' },
    })
    if (status !== 0) throw new SurfaceError(`"${task}" failed:\n${stdout}${stderr}`)
  }
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** The entry that describes what the clients send: it covers no interface of its own. */
const contractOf = (item: Package): Entry | undefined => item.entries.find((entry) => entry.adapter === 'json-schema' && !entry.interface)

/** Whether the functions of an entry are linked to the ones of the first. */
export const isLinked = (item: Package, entry: Entry): boolean => Boolean(entry.client) && entry !== item.entries[0]

/** An entry, and the others that it is built with. */
export function needs(item: Package, entry: Entry): Entry[] {
  const contract = entry.client ? contractOf(item) : undefined
  return [...new Set([...(isLinked(item, entry) ? [item.entries[0]] : []), ...(contract ? [contract] : []), entry])]
}

/** The surface of one entry, without the links to others. */
async function read(root: string, item: Package, entry: Entry): Promise<Surface> {
  const adapter = ADAPTERS[entry.adapter]
  if (!adapter) throw new SurfaceError(`there is no adapter "${entry.adapter}"`)
  const contract = contractOf(item)
  const { symbols, notes, files } = await adapter({
    root,
    entry,
    prefix: entryPrefix(entry.id, entry === item.entries[0]),
    ...(contract && entry.client && { contract: new Contract(root, contract) }),
  })
  const sources = sourcesOf(root, entry)
  const outside = new Set(files.filter((file) => !sources.some((source) => file === source || file.startsWith(`${source}/`))).map((file) => packageOf(root, file)))
  return {
    format: FORMAT,
    package: item.package,
    entry: entry.id,
    adapter: entry.adapter,
    ...(entry.interface && { interface: entry.interface }),
    ...(entry.client && { client: entry.client }),
    symbols: [...symbols],
    notes: [
      ...notes,
      ...[...outside].sort(compare).map((folder) => ({ kind: 'sources', message: `the entry reads files of ${folder}, which its \`sources\` do not have: CI does not build it when they change` })),
    ],
  }
}

/** Orders, hashes and validates. After this nothing changes. */
function finish(surface: Surface): Surface {
  const done: Surface = {
    ...surface,
    symbols: withHashes([...surface.symbols].sort((a, b) => compare(a.id, b.id))),
    notes: [...surface.notes].sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b))),
  }
  const { error } = surfaceSchema.safeParse(done)
  if (error) {
    throw new SurfaceError(`the surface of ${surface.package} (${surface.entry}) is not valid:\n${error.issues.slice(0, 10).map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`).join('\n')}`)
  }
  return done
}

/** The surfaces of some entries of a package. */
export async function build(root: string, item: Package, ids: readonly string[]): Promise<Surface[]> {
  const surfaces: Surface[] = []
  const first = item.entries[0]
  let main: Surface | undefined
  for (const entry of item.entries.filter(({ id }) => ids.includes(id))) {
    const surface = await read(root, item, entry)
    if (entry === first) main = surface
    if (isLinked(item, entry)) {
      main ??= await read(root, item, first)
      surface.notes.push(...link(surface.symbols, main.symbols, entry.links))
    }
    surfaces.push(finish(surface))
  }
  return surfaces
}

export const fileOf = (out: string, name: string, entry: string): string => path.join(out, name, `${entry}.json`)

/** One symbol in each line, so that a person can compare two files. */
export function serialize({ symbols, notes, ...head }: Surface): string {
  const list = (items: readonly unknown[]) => (items.length === 0 ? '[]' : `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`)
  return `${JSON.stringify(head).slice(0, -1)},"symbols":${list(symbols)},"notes":${list(notes)}}\n`
}

/** Writes at the end, in one step: a file that is there is complete. */
export function write(out: string, name: string, surface: Surface): string {
  const file = fileOf(out, name, surface.entry)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(`${file}.tmp`, serialize(surface))
  renameSync(`${file}.tmp`, file)
  return file
}

export const clear = (out: string, name: string, entry: string): void => rmSync(fileOf(out, name, entry), { force: true })
