import type { CleanupStorageResult } from '@/storage/index'

type App = CleanupStorageResult['apps'][number]
type Skip = CleanupStorageResult['skipped'][number]
type Model = App['models'][number]

/** The apps that keep storage in this home, each with the models it links, then the models none links. */
export function formatApps(apps: readonly App[], unlinked: readonly Model[] = []): string {
  const sections = apps.map(formatApp)
  if (unlinked.length > 0) {
    const total = unlinked.reduce((sum, model) => sum + model.bytes, 0)
    sections.push(
      [
        `Not linked by any app — ${countModels(unlinked.length)}, ${formatBytes(total)}`,
        ...unlinked.map(formatModel)
      ].join('\n')
    )
  }
  if (sections.length === 0) return 'No app keeps storage here yet.'
  return sections.join('\n\n')
}

function formatApp(app: App): string {
  const notes = [app.current && 'this command', app.running && 'running'].filter(Boolean)
  const total = app.models.reduce((sum, model) => sum + model.bytes, 0)
  const header = [
    app.appName,
    notes.length > 0 ? ` (${notes.join(', ')})` : '',
    app.lastRunAt ? ` — last ran ${app.lastRunAt}` : '',
    ` — ${countModels(app.models.length)}, ${formatBytes(total)}`
  ].join('')
  return [header, ...app.models.map(formatModel)].join('\n')
}

function formatModel(model: Model): string {
  const folder = model.modelsDir ? `  (--models-dir ${model.modelsDir})` : ''
  return `  ${formatBytes(model.bytes).padStart(9)}  ${model.model}${folder}`
}

function countModels(count: number): string {
  return `${count} model${count === 1 ? '' : 's'}`
}

/** What a removal did, and what it left and why. */
export function formatOutcome(result: CleanupStorageResult, action?: string): string {
  const lines: string[] = []
  for (const model of result.removed) lines.push(`Removed from disk: ${model}`)
  if (result.partials > 0) lines.push(`Removed ${result.partials} partial download(s)`)
  for (const skip of result.skipped) lines.push(formatSkip(skip))
  if (lines.length === 0) {
    lines.push(
      action === 'removePartials'
        ? 'No partial downloads to remove.'
        : 'Nothing left the disk: other apps still use these models, or there were none to remove.'
    )
  }
  return lines.join('\n')
}

function formatSkip(skip: Skip): string {
  const subject = [skip.appName, skip.model].filter(Boolean).join(': ')
  if (skip.reason === 'running') return `Skipped ${subject}: the app is running (pass --force)`
  if (skip.reason === 'in-use') return `Skipped ${subject}: the model is loaded`
  if (subject) return `Skipped ${subject}: a model is being downloaded; try again after it`
  return 'Skipped partial downloads: a download is running'
}

export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`
}
