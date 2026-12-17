import { LLAMA_3_2_1B_INST_Q4_0, getSeedingStatus, seedModel, stopSeeding } from '@qvac/sdk'

// Seeding keeps a second copy of the model on disk, and peers learn this
// device's IP address and that it holds the model. It runs only while the app runs.

// Before seeding: stopping must not download or serve the model first.
if (process.argv.includes('--stop')) {
  try {
    const { stopped } = await stopSeeding({ all: true })
    console.log(`▸ Stopped seeding ${stopped} model(s); the model files stay`)
    process.exit(0)
  } catch (error) {
    console.error('✖', error)
    process.exit(1)
  }
}

try {
  // Downloads the model when it is not cached, then serves it at its registry
  // address: any device downloading this model can get it from this one.
  const seeded = await seedModel({ modelSrc: LLAMA_3_2_1B_INST_Q4_0 })
  console.log(`▸ Seeding at the ${seeded.address.type} address (${seeded.state})`)

  // A model that is not from the registry gets an address this app owns. Give the
  // returned source to the devices that should load it:
  //
  //   const { modelSrc } = await seedModel({
  //     modelSrc: '/models/my-finetune.gguf',
  //     address: { name: 'my-finetune' }
  //   })
  //   await loadModel({ modelSrc, modelType: 'llm' }) // on the other device

  const { seeds } = await getSeedingStatus()
  for (const seed of seeds) console.log(`▸ ${seed.source.src} [${seed.state}]`)
  console.log('▸ Seeding resumes on every start of this app. Press Ctrl+C to exit')
  console.log('▸ Run with --stop to stop seeding and free the kept blocks')
} catch (error) {
  console.error('✖', error)
  process.exit(1)
}

process.on('SIGINT', () => {
  console.log('\n▸ Exiting; seeding resumes on the next start')
  process.exit(0)
})

process.stdin.resume()
