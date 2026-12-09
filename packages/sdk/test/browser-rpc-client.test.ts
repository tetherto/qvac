import test from 'brittle'
import RPC from 'bare-rpc'
import { decodeUtf8 } from '@/utils/encoding'
import {
  createErrorResponse,
  RequestValidationFailedError as EngineRequestValidationFailedError
} from '@qvac/inference/surface'
import { createWorkerPortStream, type WorkerPort } from '@/utils/worker-port-stream'
import {
  RequestValidationFailedError,
  WorkerShutdownError,
  WorkerStartupError
} from '@/utils/errors-client'

class FakeWorker extends EventTarget {
  static instances: FakeWorker[] = []
  static nextInitDelayMs = 0
  static nextCloseDelayMs = 0
  static nextCloseFailures = 0
  // While set, the worker answers a mount only once this settles.
  static mountGate: Promise<void> | null = null
  // While set, workers refuse 'later.gguf', which mounted before.
  static refuseLater = false

  readonly mounted = new Map<string, File>()
  readonly server: RPC
  terminated = false
  closed = false
  private workerMessageListener: ((event: MessageEvent) => void) | undefined
  private readonly initDelayMs: number
  private readonly closeDelayMs: number
  private closeFailures: number

  constructor() {
    super()
    this.initDelayMs = FakeWorker.nextInitDelayMs
    FakeWorker.nextInitDelayMs = 0
    this.closeDelayMs = FakeWorker.nextCloseDelayMs
    FakeWorker.nextCloseDelayMs = 0
    this.closeFailures = FakeWorker.nextCloseFailures
    FakeWorker.nextCloseFailures = 0
    FakeWorker.instances.push(this)

    const workerPort: WorkerPort = {
      postMessage: (message) => {
        queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: message })))
      },
      addEventListener: (_type, listener) => {
        this.workerMessageListener = listener
      }
    }
    this.server = new RPC(createWorkerPortStream(workerPort), (req: RPC.IncomingRequest) => {
      const message = JSON.parse(decodeUtf8(req.data!)) as { type?: string }
      const reply = () => req.reply(JSON.stringify({ success: true }), 'utf8')
      if (message.type === '__init_config' && this.initDelayMs > 0) {
        setTimeout(reply, this.initDelayMs)
      } else {
        reply()
      }
    })
  }

  postMessage(message: unknown): void {
    if (message instanceof Uint8Array) {
      queueMicrotask(() =>
        this.workerMessageListener?.(new MessageEvent('message', { data: message }))
      )
      return
    }

    const control = message as {
      type?: string
      id?: number
      files?: Array<{ path: string; file: File }>
    }
    if (control.type === 'qvac:mount-files' && control.files) {
      if (
        control.files.some(
          ({ file }) =>
            file.name === 'refused.gguf' || (FakeWorker.refuseLater && file.name === 'later.gguf')
        )
      ) {
        // The worker's own preflight refuses it, as for a malformed group.
        queueMicrotask(() =>
          this.dispatchEvent(
            new MessageEvent('message', {
              data: {
                type: 'qvac:control-result',
                id: control.id,
                error: createErrorResponse(
                  new EngineRequestValidationFailedError('Invalid browser file mount request')
                )
              }
            })
          )
        )
        return
      }
      if (control.files.some(({ file }) => file.name === 'fail.gguf')) {
        queueMicrotask(() =>
          this.dispatchEvent(
            new MessageEvent('message', {
              data: {
                type: 'qvac:control-result',
                id: control.id,
                error: createErrorResponse(new Error('mount failed'))
              }
            })
          )
        )
        return
      }
      for (const { path, file } of control.files) this.mounted.set(path, file)
    }
    if (control.type === 'qvac:mount-files') {
      const answer = () =>
        this.dispatchEvent(
          new MessageEvent('message', {
            data: { type: 'qvac:control-result', id: control.id }
          })
        )
      if (FakeWorker.mountGate) void FakeWorker.mountGate.then(answer)
      else queueMicrotask(answer)
    }
    if (control.type === 'qvac:close') {
      if (this.closeFailures > 0) {
        this.closeFailures--
        queueMicrotask(() =>
          this.dispatchEvent(
            new MessageEvent('message', {
              data: {
                type: 'qvac:control-result',
                id: control.id,
                error: createErrorResponse(new Error('persistence failed'))
              }
            })
          )
        )
        return
      }
      const acknowledge = () => {
        this.closed = true
        this.dispatchEvent(
          new MessageEvent('message', {
            data: { type: 'qvac:control-result', id: control.id }
          })
        )
      }
      if (this.closeDelayMs > 0) setTimeout(acknowledge, this.closeDelayMs)
      else queueMicrotask(acknowledge)
    }
  }

  terminate(): void {
    this.terminated = true
  }

  crash(): Event {
    const event = new Event('error', { cancelable: true }) as ErrorEvent
    Object.defineProperties(event, {
      error: { value: new Error('worker crashed') },
      message: { value: 'worker crashed' }
    })
    this.dispatchEvent(event)
    return event
  }
}

Object.defineProperty(globalThis, 'Worker', {
  value: FakeWorker,
  configurable: true,
  writable: true
})

const { close, getRPC, getWorkerLifeSignal, mountBrowserFile, mountBrowserFiles } =
  await import('@/client/rpc/browser-rpc-client')

test('browser RPC serializes initialization, mounts files, and restarts cleanly', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const before = FakeWorker.instances.length
    const [first, second, third] = await Promise.all([getRPC(), getRPC(), getRPC()])
    t.is(first, second)
    t.is(second, third)
    t.is(FakeWorker.instances.length, before + 1, 'concurrent callers share one worker')

    const file = new File([`model-${iteration}`], `model-${iteration}.gguf`)
    const path = await mountBrowserFile(file)
    const worker = FakeWorker.instances.at(-1)!
    t.is(worker.mounted.get(path), file, 'mount is acknowledged before returning')

    const shards = [
      new File([`first-${iteration}`], 'model-00001-of-00002.gguf'),
      new File([`second-${iteration}`], 'model-00002-of-00002.gguf')
    ]
    const shardPaths = await mountBrowserFiles(shards)
    t.is(shardPaths.length, 2)
    t.is(
      shardPaths[0]!.slice(0, shardPaths[0]!.lastIndexOf('/')),
      shardPaths[1]!.slice(0, shardPaths[1]!.lastIndexOf('/'))
    )
    t.is(worker.mounted.get(shardPaths[0]!), shards[0])
    t.is(worker.mounted.get(shardPaths[1]!), shards[1])

    const life = getWorkerLifeSignal()
    await Promise.all([close(), close(), close()])
    t.ok(life?.aborted)
    t.ok(life?.reason instanceof WorkerShutdownError)
    t.ok(worker.closed, 'the worker acknowledges engine cleanup')
    t.ok(worker.terminated)
    t.is(getWorkerLifeSignal(), null)
  }
})

test('browser RPC mounts the FileList a file input gives, as well as an array', async (t) => {
  const files = [
    new File(['first'], 'a-00001-of-00002.gguf'),
    new File(['second'], 'a-00002-of-00002.gguf')
  ]
  // A FileList is array-like and iterable, not an array.
  const fileList: ArrayLike<File> = { length: 2, 0: files[0]!, 1: files[1]! }
  const paths = await mountBrowserFiles(fileList)
  const worker = FakeWorker.instances.at(-1)!
  t.is(paths.length, 2)
  t.is(worker.mounted.get(paths[0]!), files[0])
  t.is(worker.mounted.get(paths[1]!), files[1])
  await close()
})

test('browser RPC waits for a busy worker to answer a mount, however long it takes', async (t) => {
  await getRPC()
  let release = () => {}
  FakeWorker.mountGate = new Promise<void>((resolve) => {
    release = resolve
  })
  // Any long timer fires at once, as if the worker had been busy for minutes.
  const realSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = ((callback: () => void, delay?: number) =>
    realSetTimeout(callback, (delay ?? 0) >= 1000 ? 0 : delay)) as typeof setTimeout
  t.teardown(() => {
    globalThis.setTimeout = realSetTimeout
    FakeWorker.mountGate = null
  })

  const file = new File(['slow'], 'slow.gguf')
  let settled = false
  const mounting = mountBrowserFile(file).finally(() => {
    settled = true
  })
  for (let tick = 0; tick < 5; tick++) await new Promise((resolve) => realSetTimeout(resolve, 0))
  t.absent(settled, 'the mount is still waiting for the busy worker')

  release()
  const path = await mounting
  t.is(FakeWorker.instances.at(-1)!.mounted.get(path), file)
  globalThis.setTimeout = realSetTimeout
  await close()
})

test('browser RPC refuses an object that is not a File before the worker sees it', async (t) => {
  const before = FakeWorker.instances.length
  const named = { name: 'model.gguf', size: 1 } as unknown as File
  let error: unknown = null
  try {
    await mountBrowserFiles([named])
  } catch (caught) {
    error = caught
  }
  t.ok(error instanceof RequestValidationFailedError, 'a validation error on the page')
  t.is(FakeWorker.instances.length, before, 'no worker was started for it')
})

test('browser RPC reports a mount the worker refuses as a validation error', async (t) => {
  let error: unknown = null
  try {
    await mountBrowserFiles([new File(['x'], 'refused.gguf')])
  } catch (caught) {
    error = caught
  }
  t.ok(error instanceof RequestValidationFailedError, "the SDK's validation error")
  t.is((error as Error).message, 'Invalid request:\nInvalid browser file mount request')
  await close()
})

test('browser RPC mounts a File from another realm, such as an iframe', async (t) => {
  // Another realm's File carries the File brand without being this realm's instance.
  const real = new File(['other realm'], 'iframe.gguf')
  const foreign = Object.create(Object.getPrototypeOf(real), {
    [Symbol.toStringTag]: { value: 'File' },
    name: { value: 'iframe.gguf' },
    size: { value: real.size }
  }) as File
  Object.setPrototypeOf(foreign, Object.prototype)
  Object.defineProperty(foreign, Symbol.toStringTag, { value: 'File' })
  t.absent(foreign instanceof File, 'not an instance of this realm')
  const [path] = await mountBrowserFiles([foreign])
  t.is(FakeWorker.instances.at(-1)!.mounted.get(path!), foreign)
  await close()
})

test('browser RPC close during initialization cannot resurrect a worker', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    FakeWorker.nextInitDelayMs = 25
    const starting = getRPC()
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    const worker = FakeWorker.instances.at(-1)!
    await close()
    await t.exception(starting, WorkerShutdownError)
    t.ok(worker.terminated)
    t.is(getWorkerLifeSignal(), null)
  }
})

test('browser RPC waits for persistence beyond the former shutdown grace period', async (t) => {
  const realSetTimeout = globalThis.setTimeout

  for (let iteration = 0; iteration < 20; iteration++) {
    FakeWorker.nextCloseDelayMs = 10_001
    await getRPC()
    const worker = FakeWorker.instances.at(-1)!
    const scheduled: number[] = []
    globalThis.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      scheduled.push(timeout ?? 0)
      if ((timeout ?? 0) >= 10_000) {
        queueMicrotask(() => {
          if (typeof handler === 'function') handler(...args)
        })
        return 1
      }
      return realSetTimeout(handler, timeout, ...args)
    }) as typeof setTimeout

    try {
      await close()
    } finally {
      globalThis.setTimeout = realSetTimeout
    }

    t.alike(scheduled, [10_001], 'close adds no competing persistence timeout')
    t.ok(worker.closed)
    t.ok(worker.terminated)
  }
})

test('browser RPC preserves a worker after persistence failure so close can retry', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    FakeWorker.nextCloseFailures = 1
    await getRPC()
    const worker = FakeWorker.instances.at(-1)!
    const life = getWorkerLifeSignal()!

    await t.exception(close(), /persistence failed/)
    t.is(getWorkerLifeSignal(), life)
    t.absent(life.aborted)
    t.absent(worker.terminated)
    t.absent(worker.closed)

    await close()
    t.ok(life.aborted)
    t.ok(worker.closed)
    t.ok(worker.terminated)
    t.is(getWorkerLifeSignal(), null)
  }
})

test('browser RPC worker failure aborts callers and allows a fresh start', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    await getRPC()
    const failed = FakeWorker.instances.at(-1)!
    const life = getWorkerLifeSignal()!
    failed.crash()
    t.ok(life.aborted)
    t.ok(failed.terminated)

    await getRPC()
    const replacement = FakeWorker.instances.at(-1)!
    t.not(replacement, failed)
    await close()
  }
})

test('browser RPC mounts files again, under the same paths, in a worker started after a crash or close', async (t) => {
  const file = new File(['kept'], 'kept.gguf')
  const [path] = await mountBrowserFiles([file])
  for (const end of ['crash', 'close'] as const) {
    const before = FakeWorker.instances.at(-1)!
    if (end === 'crash') {
      const event = before.crash()
      t.ok(event.defaultPrevented, 'a handled crash does not also reach the page error handler')
    } else {
      await close()
    }
    await getRPC()
    const after = FakeWorker.instances.at(-1)!
    t.not(after, before)
    t.is(after.mounted.get(path!), file, `after a ${end}, the path still names the file`)
  }
  await close()
})

test('browser RPC starts a worker when a file can no longer be mounted again, and drops it', async (t) => {
  const later = new File(['later'], 'later.gguf')
  const kept = new File(['kept'], 'stays.gguf')
  const [laterPath] = await mountBrowserFiles([later])
  const [keptPath] = await mountBrowserFiles([kept])
  await close()
  FakeWorker.refuseLater = true
  try {
    await getRPC()
    const worker = FakeWorker.instances.at(-1)!
    t.absent(worker.mounted.has(laterPath!), 'the file the worker refused is not mounted')
    t.is(worker.mounted.get(keptPath!), kept, 'the others are')
    await close()
    FakeWorker.refuseLater = false
    await getRPC()
    t.absent(FakeWorker.instances.at(-1)!.mounted.has(laterPath!), 'and it is not tried again')
  } finally {
    FakeWorker.refuseLater = false
  }
  await close()
})

test('browser RPC reports a file-mount failure without poisoning the worker', async (t) => {
  await getRPC()
  const failedGroup = [new File(['good'], 'first.gguf'), new File(['bad'], 'fail.gguf')]
  await t.exception(mountBrowserFiles(failedGroup), /mount failed/)
  const worker = FakeWorker.instances.at(-1)!
  t.absent(
    [...worker.mounted.values()].some((file) => failedGroup.includes(file)),
    'a rejected group mounts no files'
  )
  const path = await mountBrowserFile(new File(['good'], 'good.gguf'))
  t.ok(worker.mounted.has(path))
  await close()
})

test('browser RPC snapshots a group before worker initialization', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const original = new File(['model'], `model-${iteration}.gguf`)
    const files = [original]
    const mounting = mountBrowserFiles(files)
    files.splice(0, 1, new File(['other'], `other-${iteration}.gguf`))
    const paths = await mounting
    const worker = FakeWorker.instances.at(-1)!
    t.is(paths.length, 1)
    t.ok(paths[0]!.endsWith(`/model-${iteration}.gguf`))
    t.is(worker.mounted.get(paths[0]!), original)
    await close()
  }
})

test('browser RPC keeps mounted file names inside their generated directory', async (t) => {
  const before = FakeWorker.instances.length
  await t.exception(mountBrowserFile(new File(['model'], '..')), /must not be empty/)
  await t.exception(mountBrowserFile(new File(['model'], '.')), /must not be empty/)
  await t.exception(mountBrowserFile(new File(['model'], 'bad\0.gguf')), /null byte/)
  await t.exception(mountBrowserFiles([]), /At least one browser file/)
  await t.exception(
    mountBrowserFiles([new File(['a'], 'same.gguf'), new File(['b'], 'same.gguf')]),
    /unique names/
  )
  t.is(FakeWorker.instances.length, before, 'invalid groups do not start the worker')

  const path = await mountBrowserFile(new File(['model'], '../nested/model.gguf'))
  t.ok(path.startsWith('/.qvac/mounted/'))
  t.absent(path.includes('/../'))
  t.ok(path.endsWith('/model.gguf'))
  await close()
})

test('browser RPC reports a worker that fails before it is ready as a startup failure, 20x', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    FakeWorker.nextInitDelayMs = 25
    const starting = getRPC()
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    const worker = FakeWorker.instances.at(-1)!
    worker.crash()
    const error = await starting.then(
      () => null,
      (caught: unknown) => caught
    )
    t.ok(error instanceof WorkerStartupError, `iteration ${iteration}: a startup failure`)
    t.ok(/worker crashed/.test((error as Error).message), 'with the reason the worker gave')
    t.ok(worker.terminated)
    t.is(getWorkerLifeSignal(), null)
  }
})

test('browser RPC refuses a mount that races a close, 20x', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    await getRPC()
    const worker = FakeWorker.instances.at(-1)!
    const raced = new File(['m'], 'race.gguf')
    const mounting = mountBrowserFile(raced)
    const closing = close()
    await t.exception(mounting, WorkerShutdownError, `iteration ${iteration}: refused`)
    await closing
    t.absent(
      [...worker.mounted.values()].includes(raced),
      'nothing was mounted into the closing worker'
    )
    t.ok(worker.terminated)
  }
})

test('browser RPC rejects invalid mounts with a validation error', async (t) => {
  await t.exception(mountBrowserFiles([]), RequestValidationFailedError)
  await t.exception(
    mountBrowserFiles([new File(['a'], 'same.gguf'), new File(['b'], 'same.gguf')]),
    RequestValidationFailedError
  )
})

test('browser RPC gives every caller sharing a failed start the same startup error, 20x', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    FakeWorker.nextInitDelayMs = 25
    const callers = [
      getRPC(),
      getRPC(),
      mountBrowserFile(new File(['m'], 'shared-start.gguf'))
    ].map((call) =>
      call.then(
        () => null,
        (error: unknown) => error
      )
    )
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    FakeWorker.instances.at(-1)!.crash()
    const errors = await Promise.all(callers)
    t.ok(
      errors.every((error) => error instanceof WorkerStartupError),
      `iteration ${iteration}: every caller`
    )
  }
})

test('browser RPC names a worker script that failed to load', async (t) => {
  FakeWorker.nextInitDelayMs = 25
  const starting = getRPC()
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  FakeWorker.instances.at(-1)!.dispatchEvent(new Event('error'))
  const error = await starting.then(
    () => null,
    (caught: unknown) => caught
  )
  t.ok(error instanceof WorkerStartupError)
  t.ok(/script failed to load/.test((error as Error).message), (error as Error).message)
})

test('browser RPC rejects a file name the worker cannot hold with a validation error', async (t) => {
  await t.exception(
    mountBrowserFile(new File(['a'], 'bad\0name.gguf')),
    RequestValidationFailedError
  )
})
