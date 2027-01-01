import test from 'brittle'
import path from 'bare-path'

import { ocrFitRequest } from '@/plugins/builtin/ggml-ocr/fit'
import { nmtFitRequest } from '@/plugins/builtin/nmtcpp-translation/fit'
import type { FitLoad, FitRequestPlan } from '@/schemas/plugin'

const GIB = 1024 ** 3
const BERGAMOT = path.resolve('/models/bergamot/model.enit.intgemm.alphas.bin')
const RECOGNIZER = path.resolve('/models/ocr/recognizer.gguf')
const DETECTOR = path.resolve('/models/ocr/detector.gguf')

function translationLoad(reserveBytes?: number): FitLoad {
  return {
    modelPath: BERGAMOT,
    modelConfig: { engine: 'Bergamot', from: 'en', to: 'it' },
    isShardedModel: false,
    ...(reserveBytes !== undefined && { reserveBytes })
  }
}

function ocrLoad(reserveBytes?: number): FitLoad {
  return {
    modelPath: RECOGNIZER,
    modelConfig: {},
    artifacts: { detectorModelPath: DETECTOR },
    isShardedModel: false,
    ...(reserveBytes !== undefined && { reserveBytes })
  }
}

function marginOf(plan: FitRequestPlan): unknown {
  return 'request' in plan ? (plan.request as Record<string, unknown>)['marginBytes'] : undefined
}

test('translation: the margin is the reserve that is set', (t) => {
  t.is(marginOf(nmtFitRequest(translationLoad(2 * GIB))), 2 * GIB)
  t.is(marginOf(nmtFitRequest(translationLoad(0))), 0)
})

test('translation: an unset reserve asks for the 1 GiB any pool keeps at most', (t) => {
  t.is(marginOf(nmtFitRequest(translationLoad())), GIB)
})

test('ocr: the margin is the reserve that is set', (t) => {
  t.is(marginOf(ocrFitRequest(ocrLoad(2 * GIB))), 2 * GIB)
  t.is(marginOf(ocrFitRequest(ocrLoad(0))), 0)
})

test('ocr: an unset reserve asks for the 1 GiB any pool keeps at most', (t) => {
  t.is(marginOf(ocrFitRequest(ocrLoad())), GIB)
})
