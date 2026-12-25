// A second Bare worker of the app, started beside the SDK worker. It loads the
// Fabric runtime that the SDK's addons also load, and answers each message
// with the names of the runtime's exports.
import fabric from '@qvac/fabric'

export default function start({ ipc }) {
  ipc.on('data', () => {
    ipc.write(Buffer.from(JSON.stringify({ fabric: Object.keys(fabric).sort() })))
  })
}
