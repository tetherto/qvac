declare function send(request: { type: string }): Promise<unknown>

/** Opens an engine. */
export async function open(options: { engine: 'text'; config: { maxSize?: number } }): Promise<string> {
  return String(await send({ ...options, type: 'open' }))
}

/** Reads some data. */
export async function read(data: string): Promise<string[]> {
  return request(data)
}

async function request(data: string): Promise<string[]> {
  const message = { type: 'readStream' as const, data }
  return [String(await send(message))]
}

/** Gives access to everything. */
export function connect(): { open: () => Promise<unknown>; read: () => Promise<unknown>; describe: () => Promise<unknown> } {
  return { open: () => send({ type: 'open' }), read: () => send({ type: 'readStream' }), describe: () => send({ type: 'describe' }) }
}

/** Has the name of a method of the contract, and sends another one. */
export async function describe(part: string): Promise<unknown> {
  return send({ type: 'open', ...{ part } })
}

/** Describes what the contract describes. */
export async function inspect(name: string): Promise<unknown> {
  return send({ type: 'describe', ...{ name } })
}
