/**
 * How the commands and the endpoints of a package start, from its surfaces. An
 * agent that has one of them finds in the root index which package it is of.
 */
import type { Starts } from '../../src/lib/generated-reference'
import type { Surface } from '../surface/ir'
import type { Forward } from './commands'

const unique = (items: readonly string[]) => [...new Set(items)]

export function startsOf(surfaces: readonly Surface[], forwards: readonly Forward[]): Starts {
  const symbols = surfaces.flatMap((surface) => surface.symbols).filter(({ exported }) => exported)
  const programs = symbols.filter(({ kind }) => kind === 'command').map(({ call, name }) => (call ?? name).slice(0, -name.length).trim())
  // `GET /v1/models`: the address, until its second bar.
  const addresses = symbols.filter(({ kind }) => kind === 'endpoint').map(({ name }) => /\s(\/[^/{]+)(\/?)/.exec(name)?.slice(1).join('') ?? '')
  return {
    commands: unique([...forwards.map(({ command }) => command), ...programs]).filter(Boolean),
    endpoints: unique(addresses).filter(Boolean).sort(),
  }
}
