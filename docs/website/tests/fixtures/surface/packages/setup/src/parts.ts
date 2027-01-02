export interface Part {
  /** The text to write. */
  name: string
  /** Other names. */
  aliases: string[]
  uses: {
    /** What it needs. */
    id: string
    version: number
  }[]
}

export function listParts(from = 'setup'): Part[] {
  return ['wheel', 'axle'].map((name) => ({ name: `${from}/${name}`, aliases: name === 'axle' ? ['bar', 'rod'] : [], uses: [{ id: name, version: 1 }] }))
}

export function failing(): Part[] {
  throw new Error('the parts are lost')
}

export const text = (): string => 'wheel'
