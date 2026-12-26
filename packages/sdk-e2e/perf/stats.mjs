// Ratio statistics for the SDK perf check: a ratio above 1 always means the candidate is worse.

// Seeded so a re-analysis of the same records gives the same interval.
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function median(xs) {
  const a = [...xs].sort((x, y) => x - y)
  const m = a.length >> 1
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2
}

const quantile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]

// A metric value is a number or an array of per-request samples, summarised by its median.
const summarise = (v, draw) =>
  Array.isArray(v) ? median(draw ? v.map(() => v[Math.floor(draw() * v.length)]) : v) : v

/**
 * Ratio and 95% confidence interval by hierarchical bootstrap: resample rounds (process pairs), then each process's
 * requests. The ratio is the median over pairs, so it can differ from that of the two medians returned beside it.
 * @param {Array<[unknown, unknown]>} pairs baseline and candidate values of one metric, one pair per round
 * @param {boolean} higherIsBetter throughput metrics invert the ratio
 */
export function compare(pairs, higherIsBetter = false, resamples = 2000) {
  const ratio = (a, b) => (higherIsBetter ? a / b : b / a)
  const point = median(pairs.map(([a, b]) => ratio(summarise(a), summarise(b))))
  const draw = rng(pairs.length * 7919 + 17)
  const boot = Array.from({ length: resamples }, () =>
    median(
      pairs.map(() => {
        const [a, b] = pairs[Math.floor(draw() * pairs.length)]
        return ratio(summarise(a, draw), summarise(b, draw))
      })
    )
  ).sort((x, y) => x - y)
  return {
    baseline: median(pairs.map(([a]) => summarise(a))),
    candidate: median(pairs.map(([, b]) => summarise(b))),
    ratio: point,
    lo: quantile(boot, 0.025),
    hi: quantile(boot, 0.975),
    n: pairs.length
  }
}

/**
 * Ratio of medians and its 95% confidence interval for two measurements not taken in pairs, such as the mobile candidate and the stored
 * release: bootstrap over each one's rounds, then each round's requests.
 * @param {unknown[]} baseline values of one metric, one per round
 * @param {unknown[]} candidate values of one metric, one per round
 */
export function compareSamples(baseline, candidate, higherIsBetter = false, resamples = 2000) {
  const ratio = (a, b) => (higherIsBetter ? a / b : b / a)
  const center = (xs, draw) =>
    median(xs.map((x) => summarise(draw ? xs[Math.floor(draw() * xs.length)] : x, draw)))
  const [a, b] = [center(baseline), center(candidate)]
  const draw = rng((baseline.length + candidate.length) * 7919 + 17)
  const boot = Array.from({ length: resamples }, () =>
    ratio(center(baseline, draw), center(candidate, draw))
  ).sort((x, y) => x - y)
  return {
    baseline: a,
    candidate: b,
    ratio: ratio(a, b),
    lo: quantile(boot, 0.025),
    hi: quantile(boot, 0.975),
    n: Math.min(baseline.length, candidate.length)
  }
}

export function state({ lo, hi }, floor) {
  if (lo > 1 + floor) return 'regression'
  if (hi < 1 - floor) return 'improvement'
  if (lo >= 1 - floor && hi <= 1 + floor) return 'no change'
  return 'inconclusive'
}
