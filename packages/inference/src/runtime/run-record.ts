import fs from 'bare-fs'
import os from 'bare-os'
import { z } from 'zod'
import { getEngineLogger } from '@/logging/index'
import { COUNTS_UNKNOWN_EXITS, runRecordSaved, writeRunRecordFile } from '@/runtime/run-record-file'
import {
  runtimeExitModelSchema,
  type ProcessExit,
  type RuntimeExit,
  type RuntimeExitReason
} from '@/schemas/runtime-exit'

const logger = getEngineLogger()

// What this run is doing, on disk, so the next one can tell how it ended. The
// file is written when something changes and never by a handler that runs at
// the end: a killed process runs none.
const runRecordSchema = z.object({
  version: z.literal(1),
  pid: z.number(),
  startedAt: z.number(),
  state: z.enum(['active', 'suspended', 'closed', 'crashed']),
  /** Crashes in a row before this run. */
  crashesBefore: z.number().int().nonnegative(),
  models: z.array(runtimeExitModelSchema)
})

type RunRecord = z.infer<typeof runRecordSchema>

const NORMAL_ENDS: ReadonlySet<RuntimeExitReason> = new Set(['closed', 'suspended', 'user'])

let file: string | null = null
let record: RunRecord | null = null
let lastExit: RuntimeExit | undefined
let processExits: readonly ProcessExit[] = []
/** Running requests per model, counted for models the record does not list too. */
const running = new Map<string, number>()

/** Ends of earlier processes the host knows the cause of. Set before the run starts. */
export function setProcessExits(exits: readonly ProcessExit[]): void {
  processExits = exits
}

/** Whether `path` records a run of a process the host reported as ended. */
export function isEndedRun(path: string): boolean {
  if (processExits.length === 0) return false
  const previous = readRecord(path)
  return previous !== undefined && endOf(previous) !== undefined
}

/** Read how the last run recorded in `path` ended, then record this one there. */
export function startRunRecord(path: string): void {
  const previous = readRecord(path)
  lastExit = previous && exitOf(previous)
  file = path
  record = {
    version: 1,
    pid: os.pid(),
    startedAt: Date.now(),
    state: 'active',
    crashesBefore: lastExit?.consecutiveCrashes ?? 0,
    models: []
  }
  write()
}

/** The run ended in order: called last, once cleanup has finished. */
export function endRunRecord(): Promise<void> {
  if (record && record.state !== 'crashed') {
    record.state = 'closed'
    record.models = []
    write()
  }
  file = null
  record = null
  return runRecordSaved()
}

/** The run is ending because of an uncaught exception. */
export function recordRunCrashed(): void {
  if (!record) return
  record.state = 'crashed'
  write()
}

export function recordRunSuspended(suspended: boolean): void {
  if (!record || record.state === 'crashed') return
  record.state = suspended ? 'suspended' : 'active'
  write()
}

/** Resolves once the record is on disk: await it before the native load starts. */
export function recordModelLoading(
  modelId: string,
  modelType: string,
  name: string | undefined
): Promise<void> {
  if (!record) return Promise.resolve()
  record.models = [
    ...record.models.filter((model) => model.modelId !== modelId),
    { modelId, modelType, ...(name !== undefined && { name }), state: 'loading', busy: false }
  ]
  write()
  return runRecordSaved()
}

export function recordModelReady(modelId: string): void {
  changeModel(modelId, (model) => {
    model.state = 'ready'
  })
}

export function recordModelRemoved(modelId: string): void {
  if (!record?.models.some((model) => model.modelId === modelId)) return
  record.models = record.models.filter((model) => model.modelId !== modelId)
  write()
}

export function recordRequestStarted(modelId: string): void {
  const count = (running.get(modelId) ?? 0) + 1
  running.set(modelId, count)
  if (count === 1) {
    changeModel(modelId, (model) => {
      model.busy = true
    })
  }
}

export function recordRequestEnded(modelId: string): void {
  const count = (running.get(modelId) ?? 0) - 1
  if (count > 0) {
    running.set(modelId, count)
    return
  }
  running.delete(modelId)
  changeModel(modelId, (model) => {
    model.busy = false
  })
}

/** How the run before this one ended; `undefined` when none is recorded. */
export function getLastExit(): RuntimeExit | undefined {
  return lastExit
}

function changeModel(modelId: string, change: (model: RunRecord['models'][number]) => void): void {
  const model = record?.models.find((candidate) => candidate.modelId === modelId)
  if (!model) return
  change(model)
  write()
}

function exitOf(previous: RunRecord): RuntimeExit {
  const reason = reasonOf(previous)
  const counts = !NORMAL_ENDS.has(reason) && (reason !== 'unknown' || COUNTS_UNKNOWN_EXITS)
  return {
    reason,
    consecutiveCrashes: counts ? previous.crashesBefore + 1 : 0,
    models: previous.models
  }
}

function reasonOf(previous: RunRecord): RuntimeExitReason {
  if (previous.state !== 'active') return previous.state
  return endOf(previous)?.reason ?? 'unknown'
}

function endOf(previous: RunRecord): ProcessExit | undefined {
  // A pid is reused, so an end counts only for a process that had started by then.
  return processExits.find((exit) => exit.pid === previous.pid && exit.at >= previous.startedAt)
}

function readRecord(path: string): RunRecord | undefined {
  try {
    const parsed = runRecordSchema.safeParse(
      JSON.parse(fs.readFileSync(path, 'utf-8') as string) as unknown
    )
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

// A record that cannot be written must not fail the load or request it describes.
function write(): void {
  if (!file || !record) return
  try {
    writeRunRecordFile(file, JSON.stringify(record))
  } catch (error) {
    logger.debug(`Could not write ${file}`, { error })
  }
}
