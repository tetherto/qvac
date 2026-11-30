import semver from 'semver'
import { findIncompatibility, type Definitions } from './schema-compat'

/**
 * Compares the capability contracts of a published SDK with the working tree.
 * A contract whose major is unchanged must stay compatible for its callers:
 * every published operation is still there, a required operation stays
 * required, no operation becomes newly required, the call shape is the same,
 * requests the old schema accepted are still accepted, and responses still fit
 * the old schema. A higher major for the same ID is a deliberate break and is
 * not compared.
 */

interface ManifestMethod {
  name: string
  callShape: string
  requestSchema: string
  responseSchema: string
  progress?: { responseSchema: string } | undefined
  /** The frames a client sends up a duplex call after the request. */
  inputSchema?: string | undefined
}

export interface CapabilityContractEntry {
  id: string
  version: number
  operations: string[]
  optionalOperations: string[]
  /** Operations the runtime implements on top of the contract; no plugin declares them. */
  runtimeOperations: string[]
}

/** The shape of `capability-baseline.json`, and of the working tree's contracts. */
export interface ContractSnapshot {
  capabilities: { contracts: CapabilityContractEntry[] }
  manifest: { methods: ManifestMethod[] }
  schema: { $defs: Definitions }
}

/**
 * The published version to compare a package against: the highest stable
 * release at or below its own version. A patch on an older release line is
 * compared with that line, not with a newer minor that added things the patch
 * does not have.
 */
export function baselineVersion(published: string[], own: string): string | undefined {
  return semver.maxSatisfying(published, `<=${own}`) ?? undefined
}

/** Keys a request still accepts under a previous name, which the SDK renames before validation. */
export interface RequestRenames {
  readonly renames?: Readonly<Record<string, string>>
  readonly nested?: Readonly<Record<string, RequestRenames>>
}

function defName(ref: string): string {
  return ref.slice(ref.indexOf('#/$defs/') + '#/$defs/'.length)
}

function schemaAt(snapshot: ContractSnapshot, ref: string): unknown {
  return snapshot.schema.$defs[defName(ref)]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function dereference(node: unknown, defs: Definitions): unknown {
  let current = node
  const seen = new Set<string>()
  while (isRecord(current) && typeof current['$ref'] === 'string') {
    const ref = current['$ref']
    if (seen.has(ref)) break
    seen.add(ref)
    current = defs[defName(ref)]
  }
  return current
}

/**
 * The published request schema as the SDK sees it after renaming previous
 * spellings, so a request that is still accepted under an old key is not
 * reported as removed.
 */
function withRenamedRequestKeys(node: unknown, defs: Definitions, spec: RequestRenames): unknown {
  const resolved = dereference(node, defs)
  if (!isRecord(resolved)) return node
  const result: Record<string, unknown> = { ...resolved }
  for (const keyword of ['anyOf', 'oneOf', 'allOf']) {
    const branches = resolved[keyword]
    if (Array.isArray(branches)) {
      result[keyword] = branches.map((branch) => withRenamedRequestKeys(branch, defs, spec))
    }
  }
  if (resolved['items'] !== undefined) {
    result['items'] = withRenamedRequestKeys(resolved['items'], defs, spec)
  }
  const properties = resolved['properties']
  if (isRecord(properties)) {
    result['properties'] = Object.fromEntries(
      Object.entries(properties).map(([key, value]) => {
        const renamed = spec.renames?.[key] ?? key
        const childSpec = spec.nested?.[renamed]
        return [renamed, childSpec ? withRenamedRequestKeys(value, defs, childSpec) : value]
      })
    )
  }
  const required = resolved['required']
  if (Array.isArray(required)) {
    result['required'] = required.map((key: string) => spec.renames?.[key] ?? key)
  }
  return result
}

export function findMajorProblems(
  published: ContractSnapshot,
  current: ContractSnapshot,
  requestRenames: Readonly<Record<string, RequestRenames>> = {}
): string[] {
  const problems: string[] = []
  const currentMethods = new Map(current.manifest.methods.map((method) => [method.name, method]))
  const publishedMethods = new Map(
    published.manifest.methods.map((method) => [method.name, method])
  )

  for (const before of published.capabilities.contracts) {
    const key = `${before.id}@${before.version}`
    const after = current.capabilities.contracts.find(
      (contract) => contract.id === before.id && contract.version === before.version
    )
    if (!after) {
      const bumped = current.capabilities.contracts.some(
        (contract) => contract.id === before.id && contract.version > before.version
      )
      if (!bumped) problems.push(`${key} was published and is no longer defined`)
      continue
    }

    for (const operation of before.operations) {
      if (after.operations.includes(operation)) continue
      problems.push(
        after.optionalOperations.includes(operation)
          ? `${key}: required operation ${operation} became optional`
          : `${key}: operation ${operation} was removed`
      )
    }
    for (const operation of before.optionalOperations) {
      if (!after.operations.includes(operation) && !after.optionalOperations.includes(operation)) {
        problems.push(`${key}: optional operation ${operation} was removed`)
      }
    }
    for (const operation of after.operations) {
      if (before.operations.includes(operation)) continue
      problems.push(
        before.optionalOperations.includes(operation)
          ? `${key}: optional operation ${operation} became required`
          : `${key}: new required operation ${operation}`
      )
    }

    for (const operation of before.runtimeOperations) {
      if (!after.runtimeOperations.includes(operation)) {
        problems.push(`${key}: runtime operation ${operation} was removed`)
      }
    }

    const kept = [
      ...before.operations,
      ...before.optionalOperations,
      ...before.runtimeOperations
    ].filter(
      (operation) =>
        after.operations.includes(operation) ||
        after.optionalOperations.includes(operation) ||
        after.runtimeOperations.includes(operation)
    )
    for (const operation of kept) {
      const old = publishedMethods.get(operation)
      const now = currentMethods.get(operation)
      if (!old || !now) {
        const side = old ? 'the working tree' : 'the published baseline'
        problems.push(`${key}: ${operation} has no recorded schemas in ${side}`)
        continue
      }
      if (old.callShape !== now.callShape) {
        problems.push(`${key}: ${operation} changed from ${old.callShape} to ${now.callShape}`)
        continue
      }
      const requests: Array<[string, string | undefined, string | undefined]> = [
        ['request', old.requestSchema, now.requestSchema],
        ['input', old.inputSchema, now.inputSchema]
      ]
      for (const [label, oldRef, nowRef] of requests) {
        if (oldRef === undefined && nowRef === undefined) continue
        if (oldRef === undefined || nowRef === undefined) {
          problems.push(`${key}: ${operation} ${label} was ${oldRef ? 'removed' : 'added'}`)
          continue
        }
        const renames = label === 'request' ? requestRenames[operation] : undefined
        const oldSchema = schemaAt(published, oldRef)
        const request = findIncompatibility(
          renames ? withRenamedRequestKeys(oldSchema, published.schema.$defs, renames) : oldSchema,
          published.schema.$defs,
          schemaAt(current, nowRef),
          current.schema.$defs,
          { direction: 'request' }
        )
        if (request) problems.push(`${key}: ${operation} ${label}: ${request}`)
      }
      const responses: Array<[string, string | undefined, string | undefined]> = [
        ['response', old.responseSchema, now.responseSchema],
        ['progress response', old.progress?.responseSchema, now.progress?.responseSchema]
      ]
      for (const [label, oldRef, nowRef] of responses) {
        if (oldRef === undefined && nowRef === undefined) continue
        if (oldRef === undefined || nowRef === undefined) {
          problems.push(`${key}: ${operation} ${label} was ${oldRef ? 'removed' : 'added'}`)
          continue
        }
        const response = findIncompatibility(
          schemaAt(current, nowRef),
          current.schema.$defs,
          schemaAt(published, oldRef),
          published.schema.$defs,
          { direction: 'response' }
        )
        if (response) problems.push(`${key}: ${operation} ${label}: ${response}`)
      }
    }
  }
  return problems
}
