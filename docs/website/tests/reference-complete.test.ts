/**
 * Nothing of a public surface is lost in its reference, and the same surface
 * always gives the same files. It reads the packages of the fixtures. To read
 * the real ones, from surfaces that were built:
 *
 *   REFERENCE_SURFACES=.surface npx vitest run tests/reference-complete.test.ts
 */
import * as path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { buildReference, type Input, type Reference } from '../scripts/reference/build'
import { LANGUAGES } from '../scripts/reference/languages'
import { referencePackages } from '../scripts/reference/interfaces'
import { entriesOf, missingSurfaces, readInput } from '../scripts/reference/load'
import type { SurfaceSymbol } from '../scripts/surface/ir'
import { checkout, command, temporary } from './surface-helpers'

const real = process.env.REFERENCE_SURFACES && path.resolve(process.env.REFERENCE_SURFACES)
const names = real ? referencePackages().filter((item) => entriesOf(item, 'api').length > 0 && missingSurfaces(item, real, 'api').length === 0).map(({ name }) => name) : ['kit', 'rpc']

it('there is a package to read', () => expect(names.length).toBeGreaterThan(0))

describe.each(names)('the reference of %s', (name) => {
  let input: () => Input
  let reference: Reference
  beforeAll(async () => {
    const root = real ? undefined : checkout()
    const surfaces = real || temporary()
    if (root) expect((await command(root, surfaces, '--package', name)).code).toBe(0)
    const item = referencePackages(root && path.join(root, 'versions')).find((one) => one.name === name)
    input = () => readInput(item as NonNullable<typeof item>, { surfaces, version: 'v1.0', base: `/${name}/api` })
    reference = buildReference(input())
  }, 60_000)

  /** Everything that an agent can read in one language. */
  const textOf = (client: string) => {
    const others = reference.clients.filter((one) => one !== client).map((one) => LANGUAGES[one].slug)
    return [...reference.cards].filter(([file]) => !others.includes(file.split('/').at(-1) as string)).map(([, text]) => text).join('\n')
  }
  const has = (text: string, word: string) => new RegExp(`(?<![\\w$])${word.replace(/[$.*+?^()[\]{}|\\]/g, '\\$&')}(?![\\w$])`).test(text)
  const shown = (symbols: SurfaceSymbol[]) => symbols.filter(({ exported }) => exported)

  // A type that is generated from the contract has no source. A card can say only that its function also takes it.
  it('has every public symbol in the files of its language', () => {
    const lost = input().entries.flatMap(({ surface }) => {
      const text = textOf(surface.client as string)
      return shown(surface.symbols).filter((symbol) => (symbol.source || symbol.kind !== 'type') && !has(text, symbol.name)).map(({ id }) => id)
    })
    expect(lost).toEqual([])
  })

  it('has every function in a page, and in its index', () => {
    const lost = input().entries.flatMap(({ surface }) => {
      const client = surface.client as string
      const calls = new Set(reference.pages.flatMap((page) => [...page.entries, ...(page.methods ?? []).map(({ entry }) => entry)]).filter((entry) => entry.client === client).flatMap((entry) => [...entry.callables, ...(entry.object?.methods ?? []), ...entry.types.flatMap(({ methods }) => methods ?? [])].map(({ call }) => call)))
      for (const { types } of [...reference.types, ...reference.errors].filter((list) => list.client === client)) for (const type of types) for (const method of type.methods ?? []) calls.add(method.call)
      return shown(surface.symbols).filter(({ kind, call, name: own }) => (kind === 'fn' || kind === 'method') && !calls.has(call ?? own)).map(({ id }) => id)
    })
    expect(lost).toEqual([])
  })

  it('has every parameter of every function', () => {
    const lost = input().entries.flatMap(({ surface }) => {
      const text = textOf(surface.client as string)
      return shown(surface.symbols).flatMap(({ id, signatures = [] }) => signatures.flatMap(({ params }) => params.filter((param) => !has(text, param.name)).map((param) => `${id}.${param.name}`)))
    })
    expect(lost).toEqual([])
  })

  it('is the same when it is built again', () => {
    const again = buildReference(input())
    expect([...again.cards]).toEqual([...reference.cards])
    expect(JSON.stringify(again.pages)).toBe(JSON.stringify(reference.pages))
  })
})
