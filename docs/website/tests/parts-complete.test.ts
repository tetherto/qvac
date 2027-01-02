/**
 * Each option and each item that a surface has is in the page, and no other. It
 * reads the package of the fixtures. To read the real ones, from surfaces that
 * were built:
 *
 *   REFERENCE_SURFACES=.surface npx vitest run tests/parts-complete.test.ts
 */
import { existsSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { parsePage } from '../scripts/contract/sections'
import { partOf } from '../scripts/parts/line'
import { code } from '../scripts/parts/text'
import { target } from '../scripts/surface/adapters/adapter'
import { readPackages } from '../scripts/surface/build'
import type { Surface } from '../scripts/surface/ir'
import { checkout, command, temporary } from './surface-helpers'

const WEBSITE = path.resolve(import.meta.dirname, '..')
const real = process.env.REFERENCE_SURFACES && path.resolve(process.env.REFERENCE_SURFACES)
const fixture = real ? undefined : checkout()
const surfaces = real || temporary()

const all = readPackages(path.join(fixture ?? WEBSITE, 'versions')).flatMap((item) =>
  item.entries.filter((entry) => entry.interface === 'configuration').map((entry) => ({ name: item.name, entry, file: path.join(surfaces, item.name, `${entry.id}.json`) })),
)
const parts = (real ? all.filter(({ file }) => existsSync(file)) : all).map((one) => ({ ...one, label: `${one.name}/${one.entry.id}` }))

beforeAll(async () => {
  if (!fixture) return
  for (const name of new Set(parts.map((one) => one.name))) expect((await command(fixture, surfaces, '--package', name)).code).toBe(0)
}, 60_000)

it('there is a part to read', () => expect(parts.length).toBeGreaterThan(0))

describe.each(parts)('the part $label', ({ entry, file }) => {
  const read = () => {
    const surface = JSON.parse(readFileSync(file, 'utf-8')) as Surface
    const { text } = partOf(entry, surface, { depth: 3, anchor: (heading) => ({ id: heading, written: false }), choices: [] })
    return { surface, text }
  }
  /** The first cell of each row of the first table. */
  const rows = (text: string) => (/^\|.*(?:\n\|.*)*/m.exec(text)?.[0].split('\n').slice(2) ?? []).map((row) => row.split(/(?<!\\)\|/)[1].trim())

  it('has what the surface has, once, and nothing else', () => {
    const { surface, text } = read()
    const root = surface.symbols.find(({ name, kind }) => kind === 'type' && name === target(entry.entry).name)
    if (!root) {
      expect(rows(text).sort()).toEqual(surface.symbols.map(({ name }) => code(name)).sort())
      return
    }
    const names = root.type?.kind === 'object' ? root.type.fields.map(({ name }) => name) : []
    expect(names.length).toBeGreaterThan(0)
    expect(parsePage(text).sections.filter(({ depth }) => depth === 3).map(({ heading }) => heading)).toEqual(names)
    expect(rows(text).map((cell) => /`([^`]+)`/.exec(cell)?.[1])).toEqual(names)
  })

  it('has every field of every type that an option takes', () => {
    const { surface, text } = read()
    const lost = surface.symbols.flatMap(({ name, type }) =>
      type?.kind === 'object' && text.includes(`#### \`${name}\``) ? type.fields.filter((field) => !text.includes(field.name)).map((field) => `${name}.${field.name}`) : [],
    )
    expect(lost).toEqual([])
  })
})
