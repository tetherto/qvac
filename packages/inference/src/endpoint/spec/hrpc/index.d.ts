// Types for the generated index.js beside this file: the client and server
// class the hrpc builder writes for the commands registered in
// scripts/build-endpoint-spec.ts. It runs on the `hrpc` runtime, which a
// program that uses it installs itself.

interface ByteStream {
  write(chunk: Uint8Array): boolean
  end(): void
  destroy(error?: Error): void
  on(event: 'data', listener: (chunk: Uint8Array) => void): this
  on(event: 'end' | 'close', listener: () => void): this
  on(event: 'error', listener: (error: Error) => void): this
  [Symbol.asyncIterator](): AsyncIterator<Uint8Array>
}

declare class EndpointRpc {
  constructor(stream: unknown)

  hello(request: { protocol: number; token: Uint8Array; client: string }): Promise<{
    protocol: number
    sessionId: string
    grant: string[]
    runtimeId: string
  }>

  /** `request` and the result are the UTF-8 JSON of a request and a response of the wire contract. */
  call(request: Uint8Array): Promise<Uint8Array>

  /** The stream yields newline-delimited response JSON. A chunk may hold part of a line or several lines. */
  callStream(request: Uint8Array): ByteStream

  /** The first chunk written is the request JSON. The chunks after it are the input of the operation. */
  callDuplex(): ByteStream
}

export default EndpointRpc
