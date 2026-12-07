import fs from 'bare-fs'

// The real plugins() result has no close method. Inference exports close separately.
export default {}

function record (operation) {
  fs.appendFileSync(Bare.argv[4] + '.events', operation + '\n')
}

export function plugins () {
  return {
    async loadModel ({ modelSrc }) {
      record('load')
      if (modelSrc === 'load-failure') throw new Error('could not load voice')
      return modelSrc
    },
    async invokePlugin () { return { sampleRate: 22050 } },
    textToSpeech () { return { buffer: Promise.resolve([0, 4096, -4096]) } },
    async unloadModel ({ modelId }) {
      record('unload')
      if (modelId === 'unload-failure') throw new Error('could not unload voice')
    }
  }
}

export async function close () {
  await new Promise(resolve => setTimeout(resolve, 5))
  record('close')
}
