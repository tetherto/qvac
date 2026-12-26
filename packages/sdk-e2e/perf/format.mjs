// Number formatting shared by the desktop and mobile reports.

const round = (x) => (Math.abs(x) >= 100 ? x.toFixed(0) : String(Number(x.toPrecision(3))))

export const pct = (ratio) => `${((ratio - 1) * 100).toFixed(1)}%`

// A metric's value in the unit its name ends with; under a millisecond in µs, where a large change can be tiny.
function value(name, x) {
  if (name.endsWith(' ms')) return x < 1 ? `${round(x * 1000)} µs` : `${round(x)} ms`
  if (name.endsWith(' us/token')) return `${round(x)} µs`
  if (name.endsWith(' MB')) return `${round(x)} MB`
  return round(x)
}
export const values = (x) => `${value(x.name, x.baseline)} → ${value(x.name, x.candidate)}`

function human(n) {
  const [unit, size] = [
    ['GB', 1e9],
    ['MB', 1e6],
    ['KB', 1e3]
  ].find(([, s]) => Math.abs(n) >= s) ?? ['bytes', 1]
  return `${round(n / size)} ${unit}`
}
export const bytes = (n) => `${human(n)} (${n})`
export const bytesDelta = (from, to) => {
  const sign = to >= from ? '+' : ''
  return `${sign}${human(to - from)} (${sign}${pct(to / from)})`
}
