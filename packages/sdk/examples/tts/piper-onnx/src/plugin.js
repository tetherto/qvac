import { z } from 'zod'
import fs from 'bare-fs'
import crypto from 'bare-crypto'
import { definePlugin, defineHandler } from '@qvac/sdk/plugin-utils'
import { createPiperPlugin } from './plugin-factory.js'
import { nativeBackend } from './backend-native.js'

export const piperPlugin = createPiperPlugin({
  backend: nativeBackend,
  fs,
  crypto,
  z,
  definePlugin,
  defineHandler
})
export default piperPlugin
