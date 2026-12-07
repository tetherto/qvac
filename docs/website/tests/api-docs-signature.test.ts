import { describe, it, expect } from 'vitest'
import ts from 'typescript'
import {
  buildSyntacticSignature,
  isNamedReturnType,
} from '../scripts/api-docs/extract'

function returnTypeNode(annotation: string): ts.TypeNode {
  const source = ts.createSourceFile(
    'fixture.ts',
    `declare function f(): ${annotation};`,
    ts.ScriptTarget.Latest,
    true,
  )
  const declaration = source.statements[0] as ts.FunctionDeclaration
  return declaration.type!
}

describe('isNamedReturnType', () => {
  it.each([
    ['Promise<DecisionResult>'],
    ['Promise<DecisionResult> & { requestId: string }'],
    ['CompletionRun & Cancellable'],
  ])('prints %s as written', (annotation) => {
    expect(isNamedReturnType(returnTypeNode(annotation))).toBe(true)
  })

  it.each([
    ['{ requestId: string }'],
    ['{ a: string } & { b: number }'],
    ['Promise<Foo> | undefined'],
    ['Promise<Foo> & (() => void)'],
    ['ns.Foo'],
    ['string'],
  ])('leaves %s to the resolved type', (annotation) => {
    expect(isNamedReturnType(returnTypeNode(annotation))).toBe(false)
  })
})

describe('buildSyntacticSignature', () => {
  const parameters = [
    { name: 'params', type: 'LoadParams', required: true },
    { name: 'options', type: 'LoadOptions', required: false },
    { name: 'timeoutMs', type: 'number', required: false },
  ]

  it('marks optional and defaulted parameters with ?', () => {
    const sig = {
      parameters: [
        { flags: {} },
        { flags: { isOptional: true } },
        { flags: {}, defaultValue: '30000' },
      ],
    }

    expect(buildSyntacticSignature('load', parameters, 'Promise<void>', sig)).toBe(
      'function load(params: LoadParams, options?: LoadOptions, timeoutMs?: number): Promise<void>;',
    )
  })

  it('leaves parameters required when the signature has no flags for them', () => {
    expect(buildSyntacticSignature('load', parameters.slice(0, 1), 'void', {})).toBe(
      'function load(params: LoadParams): void;',
    )
  })
})
