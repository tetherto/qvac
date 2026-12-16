import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import audioStream from '@/serve/extensions/default/routes/audio-stream'
import bci from '@/serve/extensions/default/routes/bci'
import chatBatch from '@/serve/extensions/default/routes/chat-batch'
import classifications from '@/serve/extensions/default/routes/classifications'
import kvCache from '@/serve/extensions/default/routes/kv-cache'
import modelFit from '@/serve/extensions/default/routes/model-fit'
import music from '@/serve/extensions/default/routes/music'
import ocr from '@/serve/extensions/default/routes/ocr'
import plugins from '@/serve/extensions/default/routes/plugins'
import registry from '@/serve/extensions/default/routes/registry'
import runtime from '@/serve/extensions/default/routes/runtime'
import system from '@/serve/extensions/default/routes/system'
import translate from '@/serve/extensions/default/routes/translate'
import upscale from '@/serve/extensions/default/routes/upscale'
import vla from '@/serve/extensions/default/routes/vla'
import world from '@/serve/extensions/default/routes/world'

// Mount order determines the order of paths in the OpenAPI document.
export const routes: readonly FastifyPluginAsyncZod[] = [
  chatBatch,
  kvCache,
  system,
  runtime,
  modelFit,
  translate,
  ocr,
  classifications,
  registry,
  upscale,
  music,
  world,
  vla,
  bci,
  audioStream,
  plugins
]
