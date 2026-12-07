import test from 'brittle'
import Ajv2020 from 'ajv/dist/2020'
import { readFile } from 'node:fs/promises'
import {
  buildContract,
  callShapeByHandlerType,
  renderContractFiles,
  registryEngineManifestFile,
  renderRegistryEngineManifest
} from '../scripts/contract/build-contract'
import { QWEN3_600M_INST_Q4, models as registryModels } from '@qvac/inference/models'
import { buildModelsRegistry } from '../scripts/contract/build-models-registry'
import { buildLegacyKeys } from '../scripts/contract/build-legacy-keys'
import { constantsRegistry } from '../scripts/contract/constants-registry'
import { PLUGIN_MOSS_TRANSCRIBE } from '../src/plugin-ids'
import { methodShapes } from '../scripts/contract/method-shapes'
import { contractValidate } from './utils/contract-validator'

type JsonSchema = Record<string, unknown>

function isSchemaObject(node: unknown): node is JsonSchema {
  return node !== null && typeof node === 'object' && !Array.isArray(node)
}

/** Every object/enum schema node reachable from `node`, excluding pure `{}`
 * ("any") placeholders and const-only literals. Mirrors build-contract.ts's
 * own notion of "a node that should carry a title". */
function collectTitleableNodes(node: unknown, out: JsonSchema[]): void {
  if (!isSchemaObject(node)) return

  const arms = (node['oneOf'] ?? node['anyOf']) as unknown
  if (Array.isArray(arms)) {
    for (const arm of arms) collectTitleableNodes(arm, out)
    return
  }

  const isEnum = Array.isArray(node['enum'])
  const isObject = node['type'] === 'object' || isSchemaObject(node['properties'])
  const hasConst = node['const'] !== undefined
  if ((isEnum || isObject) && !hasConst) out.push(node)

  const properties = node['properties']
  if (isSchemaObject(properties)) {
    for (const propSchema of Object.values(properties)) collectTitleableNodes(propSchema, out)
  }
  if (node['items'] !== undefined) collectTitleableNodes(node['items'], out)
  if (isSchemaObject(node['additionalProperties'])) {
    collectTitleableNodes(node['additionalProperties'], out)
  }
}

function collectTypeArrays(node: unknown, out: unknown[][]): void {
  if (Array.isArray(node)) {
    for (const child of node) collectTypeArrays(child, out)
    return
  }
  if (!isSchemaObject(node)) return
  if (Array.isArray(node['type'])) out.push(node['type'] as unknown[])
  for (const child of Object.values(node)) collectTypeArrays(child, out)
}

test('manifest lists every method with its call shape', (t) => {
  const { manifest } = buildContract()
  const names = manifest.methods.map((method) => method.name)

  t.alike(names, Object.keys(methodShapes).sort(), 'one manifest entry per method, sorted')
  t.alike(
    names.filter((name) => name.startsWith('embed')),
    ['embed', 'embedBatch']
  )

  for (const method of manifest.methods) {
    t.is(
      method.callShape,
      callShapeByHandlerType[methodShapes[method.name]],
      `${method.name} call shape`
    )
  }
})

test('progress block is present only on the 3 progress-capable methods', (t) => {
  const { schemaDocument, manifest } = buildContract()
  const defs = schemaDocument.$defs as Record<string, unknown>

  const expected = new Set(['loadModel', 'downloadAsset', 'finetune'])
  const actual = new Set(
    manifest.methods.filter((method) => 'progress' in method).map((method) => method.name)
  )
  t.alike(actual, expected, 'exactly loadModel/downloadAsset/finetune carry a progress block')

  for (const method of manifest.methods) {
    const progress = (method as { progress?: { condition: string; responseSchema: string } })
      .progress
    if (!expected.has(method.name)) {
      t.absent(progress, `${method.name} has no progress block`)
      continue
    }
    t.ok(
      typeof progress?.condition === 'string' && progress.condition.length > 0,
      `${method.name} progress condition`
    )
    t.ok(
      progress?.condition.includes('withProgress'),
      `${method.name} condition checks withProgress`
    )

    const match = /^schema\.json#\/\$defs\/(.+)$/.exec(progress?.responseSchema ?? '')
    t.ok(match, `${method.name} progress responseSchema points into schema.json#/$defs`)
    if (match) {
      t.ok(
        defs[match[1] as string],
        `${method.name} progress responseSchema def "${match[1]}" exists`
      )
    }
  }
})

test('schema document has request and response defs for every method', (t) => {
  const { schemaDocument, manifest } = buildContract()
  const defs = schemaDocument.$defs

  for (const method of manifest.methods) {
    t.ok(defs[`${method.name}.request`], `${method.name}.request def`)
    t.ok(defs[`${method.name}.response`], `${method.name}.response def`)
  }

  const requestUnion = defs['request'] as { anyOf: Array<{ $ref: string }> }
  t.alike(
    requestUnion.anyOf.map((entry) => entry.$ref),
    manifest.methods.map((method) => `#/$defs/${method.name}.request`),
    'request union references every method request'
  )
})

test('schema document uses codegen-compatible primitive unions', (t) => {
  const { schemaDocument } = buildContract()
  const typeArrays: unknown[][] = []
  collectTypeArrays(schemaDocument, typeArrays)
  t.alike(typeArrays, [], 'primitive unions use anyOf instead of type arrays')
})

test('videoStream contract exports LTX IC-LoRA field constraints and one scheduler enum', (t) => {
  const { schemaDocument } = buildContract()
  const def = (schemaDocument.$defs as Record<string, JsonSchema>)[
    'videoStream.request'
  ] as JsonSchema
  const properties = def['properties'] as Record<string, JsonSchema>

  t.ok(properties['lora']?.['pattern'], 'lora retains the absolute-path pattern')
  t.is(properties.loraStrength?.['minimum'], 0)
  t.is(properties.loraStrength?.['maximum'], 10)
  t.is(properties.stgScale?.['minimum'], 0)
  t.is(properties.stgScale?.['maximum'], 10)
  t.is(properties.stgBlock?.['type'], 'integer')
  t.is(properties.stgBlock?.['minimum'], 0)
  t.is(properties.referenceImages?.['minItems'], 1)
  t.is(properties.referenceImages?.['maxItems'], 1)
  t.is(properties.referenceAttentionStrength?.['minimum'], 0)
  t.is(properties.referenceAttentionStrength?.['maximum'], 1)
  t.is(properties.referenceDownscaleFactor?.['const'], 1)

  const scheduler = properties['scheduler'] as JsonSchema
  t.absent(scheduler['anyOf'], 'video scheduler is one enum, not an anyOf union')
  t.ok((scheduler['enum'] as unknown[]).includes('ltx2'))

  const diffusionDef = (schemaDocument.$defs as Record<string, JsonSchema>)[
    'diffusionStream.request'
  ] as JsonSchema
  const diffusionProperties = diffusionDef['properties'] as Record<string, JsonSchema>
  const imageScheduler = diffusionProperties['scheduler'] as JsonSchema
  t.is(
    (imageScheduler['enum'] as unknown[]).includes('ltx2'),
    false,
    "image diffusion scheduler does not include 'ltx2'"
  )
})

test('schema defs carry unique titles for codegen class names', (t) => {
  // Without a `title`, JSON Schema -> codegen (e.g. datamodel-code-generator)
  // falls back to positional names like `Request1Model11` for nested unions
  // instead of `LoadModelRequest` — verified against the actual generator,
  // not assumed.
  const { schemaDocument, manifest } = buildContract()
  const defs = schemaDocument.$defs as Record<string, { title?: string }>

  const titles = new Set<string>()
  for (const [defName, def] of Object.entries(defs)) {
    t.ok(def.title, `${defName} has a title`)
    if (def.title) {
      t.ok(!titles.has(def.title), `${def.title} is unique (from ${defName})`)
      titles.add(def.title)
    }
  }

  for (const method of manifest.methods) {
    const pascalName = method.name.charAt(0).toUpperCase() + method.name.slice(1)
    t.is(defs[`${method.name}.request`]?.title, `${pascalName}Request`)
    t.is(defs[`${method.name}.response`]?.title, `${pascalName}Response`)
  }
})

test('every nested object/enum schema carries a title, not a positional name', (t) => {
  // Regression guard: without per-node titling, codegen produces unlabeled
  // positional class names for every untitled nested schema (`Stats13`,
  // `Events7`, `NeuralData1`) with no indication of what they represent.
  // Every def must be fully titled down to its leaves, and each title
  // (top-level + nested) must name one shape in one flat check. A schema
  // reused under its own explicit title, such as `VectorIndexIvfState` in
  // several vector index responses, repeats that title on identical copies,
  // which codegen emits as one class. Two different shapes under one title
  // would collide, so they fail.
  const { schemaDocument } = buildContract()
  const defs = schemaDocument.$defs as Record<string, JsonSchema>

  const shapeByTitle = new Map<string, string>()
  for (const [defName, def] of Object.entries(defs)) {
    const nodes: JsonSchema[] = []
    collectTitleableNodes(def, nodes)
    for (const node of nodes) {
      const title = node['title']
      t.ok(typeof title === 'string' && title.length > 0, `untitled node under ${defName}`)
      if (typeof title === 'string') {
        const shape = JSON.stringify(node)
        const seen = shapeByTitle.get(title)
        t.ok(
          seen === undefined || seen === shape,
          `title "${title}" (under ${defName}) names one shape`
        )
        shapeByTitle.set(title, seen ?? shape)
      }
    }
  }
})

test('no generated title falls back to a bare positional number', (t) => {
  // Strict guard for the exact defect the naming algorithm exists to
  // eliminate: a nested/union schema with no discriminator or meaningful
  // property path falling back to `${prefix}${index}` (`Request1Model11`,
  // `ReloadConfigRequest2`) instead of a name derived from a discriminator
  // value, a property key, or an explicit `.meta({ title })`. A title ending
  // in digits is only legitimate when those digits are part of a real
  // technical term baked into a property name (`imageBase64` -> `...Base64`),
  // never a positional ordinal — so any trailing-digit title must end in one
  // of a short, closed list of known real terms, not just any digit run.
  // Cosyvoice3/Audio8 are TTS engine names whose digits are part of the brand.
  const KNOWN_NUMERIC_TERMS = ['Base64', 'Cosyvoice3', 'Audio8']

  const { schemaDocument } = buildContract()
  const defs = schemaDocument.$defs as Record<string, JsonSchema>

  const allTitles: Array<{ title: string; defName: string }> = []
  for (const [defName, def] of Object.entries(defs)) {
    if (typeof def['title'] === 'string') allTitles.push({ title: def['title'], defName })
    const nodes: JsonSchema[] = []
    collectTitleableNodes(def, nodes)
    for (const node of nodes) {
      if (typeof node['title'] === 'string') allTitles.push({ title: node['title'], defName })
    }
  }

  t.ok(allTitles.length > 0, 'sanity: contract actually has titles to check')

  for (const { title, defName } of allTitles) {
    if (!/[0-9]$/.test(title)) continue
    const isKnownTerm = KNOWN_NUMERIC_TERMS.some((term) => title.endsWith(term))
    t.ok(
      isKnownTerm,
      `"${title}" (under ${defName}) ends in a digit but isn't a known numeric term — looks positionally suffixed`
    )
  }
})

test('cancel.request flattens allOf-of-union so both operations keep their fields', (t) => {
  // Regression test for a real bug found via datamodel-code-generator: Zod's
  // `.and()` of a plain object with a discriminated union exports as
  // `allOf: [commonFields, { oneOf: [...] }]`, which that generator does not
  // merge — it silently produced a `CancelRequest` class with only `type`,
  // dropping `operation`/`requestId`/`modelId` entirely. build-contract.ts
  // flattens this into a plain `oneOf` with the common fields merged in.
  const { schemaDocument } = buildContract()
  const def = (schemaDocument.$defs as Record<string, JsonSchema>)['cancel.request'] as JsonSchema

  t.absent(def['allOf'], 'allOf is flattened away')
  t.ok(Array.isArray(def['oneOf']), 'flattened into a oneOf')

  const targeted = { type: 'cancel', operation: 'request', requestId: 'req-1' }
  const broad = { type: 'cancel', operation: 'broad', modelId: 'model-1', kind: 'completion' }
  const missingOperationFields = { type: 'cancel', operation: 'request' } // requestId dropped

  t.ok(contractValidate('cancel.request', targeted).valid, 'targeted cancel keeps requestId')
  t.ok(contractValidate('cancel.request', broad).valid, 'broad cancel keeps modelId/kind')
  t.is(
    contractValidate('cancel.request', missingOperationFields).valid,
    false,
    'requestId is still required for a targeted cancel'
  )
})

test('models registry catalog exports every named model constant', (t) => {
  // Regression guard for the Python (and future non-JS) client parity gap:
  // JS consumers import named constants directly from @qvac/inference/models
  // (`QWEN3_600M_INST_Q4`, ...) and pass them straight as `modelSrc`. This
  // catalog is the language-neutral mirror of those same constants.
  const catalog = buildModelsRegistry()
  const names = Object.keys(catalog)

  t.ok(names.length > 0, 'catalog is non-empty')
  t.ok(names.includes('QWEN3_600M_INST_Q4'), 'includes a known model constant')
  t.ok(names.includes('BCI_EMBEDDER'), 'includes the hand-derived BCI_EMBEDDER constant')
  t.ok(
    names.includes('PARAKEET_NEMOTRON_3_DIARIZATION_Q8_0'),
    'Nemotron diarization fixture resolves to a named model constant'
  )
  t.ok(
    names.includes('PARAKEET_TRANSCRIBEPSY_250M_Q8_0') &&
      names.includes('PARAKEET_TRANSCRIBEPSY_250M_COREML_Q8_0'),
    'the Hugging Face TranscribePsy GGUFs are named model constants'
  )
  t.ok(
    names.includes('PARAKEET_TRANSCRIBEPSY_250M_EU_Q8_0'),
    'the full TranscribePsy-250M-EU GGUF is named apart from the EU-sub constants'
  )

  for (const [legacyName, canonicalName] of [
    ['PARAKEET_0_6B_F16', 'PARAKEET_NEMOTRON_0_6B_F16'],
    ['PARAKEET_0_6B_Q4_0', 'PARAKEET_NEMOTRON_0_6B_Q4_0'],
    ['PARAKEET_0_6B_Q8_0', 'PARAKEET_NEMOTRON_0_6B_Q8_0']
  ] as const) {
    const legacy = catalog[legacyName]
    const canonical = catalog[canonicalName]
    t.ok(legacy, `${legacyName}: compatibility alias is exported`)
    t.is(legacy?.name, legacyName, `${legacyName}: catalog key matches its published name`)
    t.is(legacy?.src, canonical?.src, `${legacyName}: resolves to the Nemotron model`)
    t.is(legacy?.deprecated, true, `${legacyName}: marked deprecated`)
    t.is(legacy?.replacedBy, canonicalName, `${legacyName}: replaced by ${canonicalName}`)
  }

  const modelNames = new Set<string>(registryModels.map((model) => model.name))
  for (const name of names) {
    const entry = catalog[name] as Record<string, unknown>
    t.is(entry['name'], name, `${name}: name field matches its catalog key`)
    t.is(
      entry['src'],
      `registry://${entry['registrySource']}/${entry['registryPath']}`,
      `${name}: src is derived from registrySource/registryPath`
    )
    for (const field of ['registryPath', 'registrySource', 'modelId', 'engine', 'addon']) {
      t.ok(typeof entry[field] === 'string' && entry[field] !== '', `${name}: ${field} is set`)
    }
    t.ok(
      typeof entry['expectedSize'] === 'number' && entry['expectedSize'] > 0,
      `${name}: expectedSize is set`
    )

    // Deprecated exactly when the name is not a catalog model name, and then
    // replaced by a canonical entry that loads the same file.
    if (modelNames.has(entry['name'] as string)) {
      t.ok(
        !('deprecated' in entry) && !('replacedBy' in entry),
        `${name}: canonical entry carries no deprecation mark`
      )
      continue
    }
    const replacement = catalog[entry['replacedBy'] as string] as
      Record<string, unknown> | undefined
    t.is(entry['deprecated'], true, `${name}: alias is marked deprecated`)
    t.ok(
      replacement !== undefined && modelNames.has(replacement['name'] as string),
      `${name}: replaced by a canonical entry`
    )
    t.is(entry['src'], replacement?.['src'], `${name}: replacement loads the same file`)
  }
})

test('models registry catalog fails on an alias without exactly one replacement', (t) => {
  const canonical = QWEN3_600M_INST_Q4
  const alias = { ...canonical, name: 'OLD_QWEN3' }

  t.exception(
    () =>
      buildModelsRegistry({
        models: registryModels,
        OLD_QWEN3: { ...alias, registryPath: 'missing.gguf', src: 'registry://s3/missing.gguf' }
      }),
    /OLD_QWEN3 is a compatibility alias.*found none/,
    'an alias whose file no canonical constant loads'
  )
  t.exception(
    () =>
      buildModelsRegistry({
        models: registryModels,
        QWEN3_A: canonical,
        QWEN3_B: canonical,
        OLD_QWEN3: alias
      }),
    /OLD_QWEN3 is a compatibility alias.*found QWEN3_A, QWEN3_B/,
    'an alias whose file two canonical constants load'
  )
  t.is(
    buildModelsRegistry({ models: registryModels, QWEN3_A: canonical, OLD_QWEN3: alias })[
      'OLD_QWEN3'
    ]?.replacedBy,
    'QWEN3_A',
    'replacedBy is the canonical export name'
  )
})

test('every registered public constant is merged into schema.json as its own $def', (t) => {
  // Regression guard for the same client-parity gap as models.json, but for
  // plain constants (ModelType, PLUGIN_*, ...) that never appear in a wire
  // schema at all — see .cursor/rules/sdk/public-constants-contract.mdc.
  // Merged into the same schema.json $defs (not a separate artifact) so the
  // same datamodel-code-generator run that produces every Request/Response
  // class also produces these, with x-enum-varnames preserving each entry's
  // key names (plain JSON Schema `enum:` only carries values).
  const { schemaDocument } = buildContract()
  const defs = schemaDocument.$defs as Record<
    string,
    { title?: string; enum?: unknown[]; 'x-enum-varnames'?: string[] }
  >

  const expectedNames = new Set(Object.keys(constantsRegistry))
  t.alike(
    new Set(
      Object.keys(defs)
        .filter((name) => name.startsWith('constants.'))
        .map((name) => name.slice('constants.'.length))
    ),
    expectedNames,
    'every registered constant has a constants.* def, nothing extra'
  )

  for (const [name, schema] of Object.entries(constantsRegistry)) {
    const def = defs[`constants.${name}`]
    t.is(def?.title, name, `${name} def is titled after the registry key`)
    t.alike(
      def?.enum,
      Object.values(schema.enum),
      `${name} enum values match the registered schema`
    )
    t.alike(
      def?.['x-enum-varnames'],
      Object.keys(schema.enum),
      `${name} x-enum-varnames preserve the original key names`
    )
  }

  const modelType = defs['constants.ModelType']
  t.ok(modelType?.enum?.includes('llamacpp-completion'), 'ModelType carries its canonical values')

  const verbosity = defs['constants.Verbosity']
  t.alike(verbosity?.['x-enum-varnames'], ['ERROR', 'WARN', 'INFO', 'DEBUG'])
})

test('world fit length survives the generated load contract', function (t) {
  const { schemaDocument } = buildContract()
  const nodes: JsonSchema[] = []
  collectTitleableNodes(schemaDocument.$defs['loadModel.request'], nodes)
  const schema = nodes.find(function (node) {
    return node['title'] === 'LoadModelSrcRequestSdcppGeneration'
  })
  t.ok(schema, 'diffusion load schema is exported')
  if (schema === undefined) return
  const validate = new Ajv2020({ strict: false }).compile(schema)
  const request = {
    type: 'loadModel',
    modelType: 'sdcpp-generation',
    modelSrc: '/models/abot.gguf',
    modelConfig: { mode: 'world', world: {} }
  }
  t.ok(validate(request), 'length stays optional')
  for (const fitSteps of [1, 100, 1000000]) {
    request.modelConfig.world = { fitSteps }
    t.ok(validate(request), `accepts ${fitSteps} steps`)
  }
  for (const fitSteps of [0, -1, 1.5, 1000001]) {
    request.modelConfig.world = { fitSteps }
    t.absent(validate(request), `rejects ${fitSteps} steps`)
  }
})

test('diffusion performance options survive the generated load contract', function (t) {
  const { schemaDocument } = buildContract()
  const nodes: JsonSchema[] = []
  collectTitleableNodes(schemaDocument.$defs['loadModel.request'], nodes)
  const schema = nodes.find(function (node) {
    return node['title'] === 'LoadModelSrcRequestSdcppGeneration'
  })
  t.ok(schema, 'diffusion load schema is exported')
  if (schema === undefined) return
  const validate = new Ajv2020({ strict: false }).compile(schema)
  const modelConfig = {
    mode: 'video',
    performanceProfile: 'auto',
    performanceMaxWidth: 512,
    performanceMaxHeight: 320,
    performanceMaxFrames: 97,
    vaeConvDirect: false,
    tensorTypeRules: ''
  }
  const request = {
    type: 'loadModel',
    modelType: 'sdcpp-generation',
    modelSrc: '/models/ltx.gguf',
    modelConfig
  }
  for (const performanceProfile of ['auto', 'off']) {
    t.ok(validate({ ...request, modelConfig: { ...modelConfig, performanceProfile } }))
  }
  for (const override of [
    { performanceProfile: 'fast' },
    { performanceMaxWidth: 0 },
    { performanceMaxHeight: -1 },
    { performanceMaxFrames: 1.5 },
    { vaeConvDirect: 'false' }
  ]) {
    t.absent(validate({ ...request, modelConfig: { ...modelConfig, ...override } }))
  }
})

test('legacy keys name titled request objects and their camelCase properties', (t) => {
  const { schemaDocument } = buildContract()
  const legacyKeys = buildLegacyKeys(schemaDocument.$defs)
  const nodes: JsonSchema[] = []
  for (const def of Object.values(schemaDocument.$defs)) collectTitleableNodes(def, nodes)
  const byTitle = new Map(
    nodes.map(function (node) {
      return [node['title'], node] as const
    })
  )

  t.is(legacyKeys['CompletionStreamRequestGenerationParams']?.['temp'], 'temperature')
  t.alike(legacyKeys['CompletionStreamRequestResponseFormatJsonSchema'], {
    json_schema: 'jsonSchema'
  })
  t.is(legacyKeys['LoadModelSrcRequestLlamacppCompletionModelConfig']?.['ctx_size'], 'ctxSize')
  t.is(
    legacyKeys['LoadModelSrcRequestWhispercppTranscriptionModelConfigVadParams']?.[
      'min_speech_duration_ms'
    ],
    'minSpeechDurationMs'
  )
  t.is(
    legacyKeys['ReloadConfigRequestModelConfig']?.['n_threads'],
    'threads',
    'a reload, whose modelType is an enum of whisper and its alias, gets the whisper keys'
  )
  t.is(legacyKeys['ReloadConfigRequestModelConfigContextParams']?.['flash_attn'], 'flashAttention')
  t.is(legacyKeys['ReloadConfigRequestModelConfigVadParams']?.['speech_pad_ms'], 'speechPadMs')
  t.is(
    legacyKeys['ReloadConfigRequestModelConfigMiscConfig']?.['caption_enabled'],
    'captionEnabled'
  )

  for (const [title, renames] of Object.entries(legacyKeys)) {
    const properties = byTitle.get(title)?.['properties'] as JsonSchema | undefined
    t.ok(properties, `${title} is an object schema in schema.json`)
    for (const [legacyKey, key] of Object.entries(renames)) {
      t.ok(properties !== undefined && key in properties, `${title}.${key} exists`)
      t.absent(properties !== undefined && legacyKey in properties, `${title}.${legacyKey} is gone`)
    }
  }
})

test('export is deterministic across runs', async (t) => {
  const first = await renderContractFiles()
  const second = await renderContractFiles()

  t.is(first['schema.json'], second['schema.json'])
  t.is(first['manifest.json'], second['manifest.json'])
  t.is(first['models.json'], second['models.json'])
})

test('MOSS plugin ID is exported with its name for generated clients', (t) => {
  const { schemaDocument } = buildContract()
  const defs = schemaDocument.$defs as Record<
    string,
    { enum?: unknown[]; 'x-enum-varnames'?: string[] }
  >
  const pluginIds = defs['constants.PluginId']
  const index = pluginIds?.['x-enum-varnames']?.indexOf('MOSS_TRANSCRIBE') ?? -1
  t.ok(index >= 0, 'MOSS_TRANSCRIBE is a named contract constant')
  t.is(pluginIds?.enum?.[index], PLUGIN_MOSS_TRANSCRIBE, 'contract value matches the SDK export')
})

test('registry package engine manifest is deterministic and fresh', async (t) => {
  const content = await renderRegistryEngineManifest()
  t.is(content, await renderRegistryEngineManifest())
  const committed = await readFile(registryEngineManifestFile, 'utf8')
  t.is(committed, content, 'registry engine manifest matches the canonical definitions')
})
