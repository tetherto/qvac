import RPC from 'bare-rpc'

export default function start({ ipc }) {
  new RPC(ipc, (req) => req.reply(JSON.stringify({ success: true }), 'utf8'))
  return async () => {
    await new Promise((resolve) => setTimeout(resolve, 200))
    console.log('stopped')
  }
}
