// An owner process that loads the runtime lifecycle module before the package
// root, then mints a token. The lifecycle module's imports reach request
// dispatch, so a module on that path that used the lifecycle while it loads
// would fail here.
//
// argv: <homeDir> <resultFile>
//   Writes { ok, minted } to <resultFile>, or { ok: false, error }, and exits.
import fs from 'bare-fs'
import { makeEndpointPlugin } from './endpoint-plugin'

const [homeDir, resultFile] = Bare.argv.slice(2)

async function run(): Promise<void> {
  const { initialize } = await import('@/runtime/lifecycle')
  const { close, mintSessionToken, registerPlugins } = await import('@/index')
  initialize({ homeDir })
  registerPlugins([makeEndpointPlugin(() => {})])
  const access = await mintSessionToken({ grant: [] })
  await close()
  fs.writeFileSync(resultFile!, JSON.stringify({ ok: true, minted: access.descriptor.length > 0 }))
}

run()
  .catch((error: unknown) => {
    fs.writeFileSync(
      resultFile!,
      JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) })
    )
  })
  .finally(() => Bare.exit(0))
