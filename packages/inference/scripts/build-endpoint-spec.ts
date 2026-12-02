// Declares the connection contract of the session endpoint and writes the
// generated codecs and command table to src/endpoint/spec. Run it after a
// change here and commit the output.
//
// Both builders are append-only against the files already on disk: a struct
// may only gain optional fields at its end, and a command keeps its id,
// request type and response type.
import path from 'bare-path'
import url from 'bare-url'
import HRPC from 'hrpc'
import Hyperschema from 'hyperschema'

const scriptDir = path.dirname(url.fileURLToPath(import.meta.url))
const specDir = path.join(scriptDir, '..', 'src', 'endpoint', 'spec')

const SCHEMA_DIR = path.join(specDir, 'hyperschema')
const HRPC_DIR = path.join(specDir, 'hrpc')

const schema = Hyperschema.from(SCHEMA_DIR)
const structs = schema.namespace('qvac')

structs.register({
  name: 'hello-request',
  fields: [
    { name: 'protocol', type: 'uint', required: true },
    { name: 'token', type: 'fixed32', required: true },
    // Label of the connecting client for runtime logs. May be empty.
    { name: 'client', type: 'string', required: true }
  ]
})

structs.register({
  name: 'hello-response',
  fields: [
    { name: 'protocol', type: 'uint', required: true },
    { name: 'sessionId', type: 'string', required: true },
    { name: 'grant', type: 'string', array: true, required: true },
    { name: 'runtimeId', type: 'string', required: true }
  ]
})

// The body of the text a runtime owner hands to a caller.
structs.register({
  name: 'session-descriptor',
  fields: [
    { name: 'address', type: 'string', required: true },
    { name: 'token', type: 'fixed32', required: true },
    { name: 'runtimeId', type: 'string', required: true }
  ]
})

Hyperschema.toDisk(schema, { esm: false })

const rpc = HRPC.from(SCHEMA_DIR, HRPC_DIR)
const commands = rpc.namespace('qvac')

commands.register({
  name: 'hello',
  request: { name: '@qvac/hello-request', stream: false },
  response: { name: '@qvac/hello-response', stream: false }
})

// The three commands below carry the requests of the wire contract as UTF-8
// JSON, which is why their types are `raw`. A streamed response is
// newline-delimited JSON, and a chunk may hold part of a line or several lines.
commands.register({
  name: 'call',
  request: { name: 'raw', stream: false },
  response: { name: 'raw', stream: false }
})

commands.register({
  name: 'call-stream',
  request: { name: 'raw', stream: false },
  response: { name: 'raw', stream: true }
})

// The first chunk of the request stream is the request JSON. The chunks after
// it are the input of the operation.
commands.register({
  name: 'call-duplex',
  request: { name: 'raw', stream: true },
  response: { name: 'raw', stream: true }
})

HRPC.toDisk(rpc, { esm: false })

console.log(`Session endpoint contract written to ${specDir}`)
