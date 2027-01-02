import { BUILTIN_PLUGIN_PACKAGING, ModelTypeAliases } from '@qvac/inference/surface'
import { BUILTIN_PLUGINS, DEFAULT_SDK_NAME } from '@/commands/bundle/constants'
import { buildBuiltinSpecifier } from '@/commands/bundle/plugins'
import { UnknownCapabilityError } from '@/utils/errors-client'

export interface BuiltinPluginCapability {
  /** The capability ID, such as `transcription`. */
  id: string
  /** The major version of the contract the plugin provides. */
  version: number
}

export interface BuiltinPluginInfo {
  /** The specifier that names the plugin in `plugins` of `qvac.config.*`. */
  specifier: string
  /** The model type a model is loaded with to use the plugin. */
  modelType: string
  /** Shorter names `loadModel` accepts for `modelType`. */
  aliases: string[]
  /** The native addon package the plugin loads, which a bundle with the plugin links. */
  addonPackage: string
  /** The capabilities the plugin provides, with the major version of each contract. */
  capabilities: BuiltinPluginCapability[]
}

/**
 * Every built-in plugin with the capabilities it provides and the native
 * addon it loads. `sdkName` is the package name the SDK is installed under.
 */
export function listBuiltinPlugins(sdkName: string = DEFAULT_SDK_NAME): BuiltinPluginInfo[] {
  return BUILTIN_PLUGIN_PACKAGING.filter((entry) => entry.modelType in BUILTIN_PLUGINS).map(
    (entry) => ({
      specifier: buildBuiltinSpecifier(sdkName, entry.modelType),
      modelType: entry.modelType,
      aliases: Object.entries(ModelTypeAliases)
        .filter(([, modelType]) => modelType === entry.modelType)
        .map(([alias]) => alias),
      addonPackage: entry.addonPackage,
      capabilities: entry.provides.map(({ id, version }) => ({ id, version }))
    })
  )
}

/**
 * The built-in plugins that provide `capabilityIds`, in catalog order. An ID
 * several plugins provide returns all of them; narrow the result by
 * `modelType`. Throws `UnknownCapabilityError` for an ID no built-in plugin
 * provides.
 */
export function findBuiltinPlugins(
  capabilityIds: string[],
  sdkName: string = DEFAULT_SDK_NAME
): BuiltinPluginInfo[] {
  const catalog = listBuiltinPlugins(sdkName)
  const known = new Set(catalog.flatMap((plugin) => plugin.capabilities.map(({ id }) => id)))
  const unknown = capabilityIds.filter((id) => !known.has(id))
  if (unknown.length > 0) throw new UnknownCapabilityError(unknown, [...known].sort())

  const wanted = new Set(capabilityIds)
  return catalog.filter((plugin) => plugin.capabilities.some(({ id }) => wanted.has(id)))
}
