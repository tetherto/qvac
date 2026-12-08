'use strict'

const test = require('brittle')
const TTSGgml = require('../../index.js')
const { TTSInterface } = require('../../tts.js')
const MockedBinding = require('../mock/MockedBinding.js')
const { QvacErrorAddonTTSGgml, ERR_CODES } = require('../../lib/error.js')
const process = require('bare-process')

global.process = process

function createStubbedModel() {
  const model = new TTSGgml({
    files: {
      t3Model: './models/chatterbox-t3-turbo.gguf',
      s3genModel: './models/chatterbox-s3gen.gguf'
    },
    config: { language: 'en' }
  })
  model._createAddon = (configurationParams, outputCb) => {
    return new TTSInterface(new MockedBinding(), configurationParams, outputCb)
  }
  return model
}

test('unload() clears load flags but not destroyed', async (t) => {
  const model = createStubbedModel()
  await model.load()
  let s = model.getState()
  t.ok(s.configLoaded)
  t.ok(s.weightsLoaded)
  t.not(s.destroyed)

  await model.unload()
  s = model.getState()
  t.not(s.configLoaded)
  t.not(s.weightsLoaded)
  t.not(s.destroyed)
})

test('destroy() clears load flags and sets destroyed', async (t) => {
  const model = createStubbedModel()
  await model.load()
  await model.destroy()
  const s = model.getState()
  t.not(s.configLoaded, 'config should be cleared')
  t.not(s.weightsLoaded, 'weights should be cleared')
  t.ok(s.destroyed, 'destroyed flag should be set')
})

test('destroy() without load still sets destroyed', async (t) => {
  const model = createStubbedModel()
  await model.destroy()
  const s = model.getState()
  t.not(s.configLoaded)
  t.not(s.weightsLoaded)
  t.ok(s.destroyed)
})

test('load() after destroy() rejects with FAILED_TO_LOAD', async (t) => {
  const model = createStubbedModel()
  await model.load()
  await model.destroy()
  try {
    await model.load()
    t.fail('load() should throw after destroy()')
  } catch (err) {
    t.ok(err instanceof QvacErrorAddonTTSGgml, 'should throw QvacErrorAddonTTSGgml')
    t.is(err.code, ERR_CODES.FAILED_TO_LOAD, 'code should be FAILED_TO_LOAD')
  }
})

// A model whose native instances are recorded, and whose next activation can
// be made to fail.
function createReloadableModel() {
  const model = createStubbedModel()
  const created = []
  let failNextActivation = false
  model._createAddon = (configurationParams, outputCb) => {
    const addon = new TTSInterface(new MockedBinding(), configurationParams, outputCb)
    created.push({ addon, params: configurationParams })
    if (failNextActivation) {
      failNextActivation = false
      addon.activate = async () => {
        throw new Error('activation failed')
      }
    }
    return addon
  }
  return {
    model,
    created,
    failNextActivation: () => {
      failNextActivation = true
    }
  }
}

test('reload() after destroy() rejects and creates no native instance', async (t) => {
  const { model, created } = createReloadableModel()
  await model.load()
  await model.destroy()
  await t.exception(model.reload({ outputSampleRate: 44100 }), /instance was destroyed/)
  t.is(created.length, 1, 'no instance was created after destroy')
  t.is(model.addon, null)
  t.alike(model.getState(), { configLoaded: false, weightsLoaded: false, destroyed: true })
})

test('reload() replaces the native instance and keeps the instance loaded', async (t) => {
  const { model, created } = createReloadableModel()
  await model.load()
  await model.reload({ outputSampleRate: 44100 })
  t.is(created.length, 2)
  t.is(model.addon, created[1].addon, 'the new instance is in use')
  t.is(created[1].params.outputSampleRate, 44100)
  t.alike(model.getState(), { configLoaded: true, weightsLoaded: true, destroyed: false })
  await model.destroy()
})

test('a reload whose activation fails leaves the last configuration, unloaded', async (t) => {
  const { model, created, failNextActivation } = createReloadableModel()
  await model.load()
  failNextActivation()
  await t.exception(model.reload({ outputSampleRate: 44100 }), /activation failed/)
  t.is(model.addon, null, 'no native instance is left behind')
  t.alike(
    model.getState(),
    { configLoaded: false, weightsLoaded: false, destroyed: false },
    'the load flags say the instance is unloaded'
  )
  t.is(model._setup.outputSampleRate, null, 'the rejected configuration is not kept')

  await model.load()
  t.is(created.length, 3)
  t.absent(created[2].params.outputSampleRate, 'load() brings back the last configuration')
  t.alike(model.getState(), { configLoaded: true, weightsLoaded: true, destroyed: false })
  await model.destroy()
})
