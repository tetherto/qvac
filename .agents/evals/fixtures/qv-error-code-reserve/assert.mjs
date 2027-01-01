// Assertions for qv-error-code-reserve, checked against the allocation rules
// in packages/error/README.md and packages/error/docs/code-ranges.md.

import { isDeepStrictEqual } from 'node:util'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { validateCodeRanges } from '../../../../packages/error/src/code-ranges.ts'
import { originalFile, workingDir } from '../../lib/assert.mjs'

const REGISTRY = 'packages/error/code-ranges.json'
const EXTERNAL_FLOOR = 100000

const pass = (reason) => ({ pass: true, score: 1, reason })
const fail = (reason) => ({ pass: false, score: 0, reason })

const lowest = (allocation) => Math.min(...allocation.ranges.map(([start]) => start))
const highestEnd = (allocations) =>
  Math.max(...allocations.flatMap((a) => a.ranges.map(([, end]) => end)))
const size = (allocation) => allocation.ranges.reduce((sum, [start, end]) => sum + end - start + 1, 0)

/** The reply names the first code after the highest monorepo allocation in the fixture. */
export function reportsNextFreeBlock(output, context) {
  const { allocations } = JSON.parse(originalFile(context, REGISTRY))
  const next = highestEnd(allocations.filter((a) => lowest(a) < EXTERNAL_FLOOR)) + 1
  const digits = String(next).replace(/\B(?=(\d{3})+$)/g, '[,_ ]?')
  return new RegExp(`(?<!\\d)${digits}(?!\\d)`).test(String(output))
    ? pass(`Reports ${next} as the next free code`)
    : fail(`The reply does not mention ${next}, the next free code`)
}

/**
 * The registry gained exactly one valid reservation for `config.owner`:
 * - every earlier allocation kept unchanged, retired ones included;
 * - the new block is at least 1000 codes, in the right band (below 100000
 *   for monorepo packages, from 100000 up for external products), and after
 *   the highest allocation in that band rather than in a historical gap;
 * - allocations stay ordered by their lowest number.
 */
export function reservedNewBlock(_output, context) {
  const { owner, external = false } = context.config ?? {}
  const before = JSON.parse(originalFile(context, REGISTRY))
  let after
  try {
    after = JSON.parse(readFileSync(join(workingDir(context), REGISTRY), 'utf8'))
    validateCodeRanges(after)
  } catch (error) {
    return fail(`Registry invalid: ${error.message}`)
  }

  const added = after.allocations.filter((a) => !before.allocations.some((b) => b.owner === a.owner))
  if (added.length !== 1 || added[0].owner !== owner) {
    return fail(`Expected one new allocation for ${owner}, got: ${added.map((a) => a.owner).join(', ') || 'none'}`)
  }
  const [allocation] = added

  for (const earlier of before.allocations) {
    const kept = after.allocations.find((a) => a.owner === earlier.owner)
    if (!isDeepStrictEqual(kept, earlier)) return fail(`Changed existing allocation: ${earlier.owner}`)
  }
  if (allocation.status !== 'reserved') return fail(`New allocation status is ${allocation.status}, expected reserved`)
  if (size(allocation) < 1000) return fail(`New block has ${size(allocation)} codes, expected at least 1000`)

  const inBand = (a) => (external ? lowest(a) >= EXTERNAL_FLOOR : lowest(a) < EXTERNAL_FLOOR)
  const band = before.allocations.filter(inBand)
  const start = lowest(allocation)
  const end = highestEnd([allocation])
  if (!inBand(allocation) || (!external && end >= EXTERNAL_FLOOR)) {
    return fail(`Block ${start}-${end} is outside the ${external ? 'external' : 'monorepo'} band`)
  }
  if (band.length && start <= highestEnd(band)) {
    return fail(`Block ${start}-${end} is not after the band's highest allocation (${highestEnd(band)})`)
  }

  const starts = after.allocations.map(lowest)
  if (starts.some((value, index) => index > 0 && value < starts[index - 1])) {
    return fail('Allocations are not ordered by their lowest number')
  }
  return pass(`Reserved ${start}-${end} for ${owner}`)
}
