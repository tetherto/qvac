// Generate original constant waveforms for contract tests. No voice weights or recordings.
import fs from 'node:fs/promises'
import path from 'node:path'
import proto from 'onnx-proto'

const { onnx } = proto
const dir = path.resolve(process.argv[2] ?? '.build/test-graphs')
await fs.mkdir(dir, { recursive: true })
const { FLOAT, INT64 } = onnx.TensorProto.DataType

function tensor(name, elemType, dimensions) {
  const dim = dimensions.map((value) =>
    typeof value === 'number' ? { dimValue: value } : { dimParam: value }
  )
  return { name, type: { tensorType: { elemType, shape: { dim } } } }
}

const fixtures = [
  { name: 'mono', dims: [1, 1, 4] },
  { name: 'mono4', dims: [1, 1, 1, 4] },
  { name: 'stereo', dims: [1, 2, 2] },
  { name: 'wrong-token-type', dims: [1, 1, 4], tokenType: FLOAT },
  { name: 'wrong-scales', dims: [1, 1, 4], scales: 2 },
  { name: 'non-finite', dims: [1, 1, 4], values: [0, 1, NaN, 0] }
]
for (const {
  name,
  dims,
  tokenType = INT64,
  scales = 3,
  values = [-1.25, -0.5, 0.5, 1.25]
} of fixtures) {
  const graph = {
    name,
    input: [
      tensor('input', tokenType, [1, 'tokens']),
      tensor('input_lengths', INT64, [1]),
      tensor('scales', FLOAT, [scales])
    ],
    output: [tensor('output', FLOAT, dims)],
    node: [
      {
        opType: 'Constant',
        output: ['output'],
        attribute: [
          {
            name: 'value',
            type: onnx.AttributeProto.AttributeType.TENSOR,
            t: { dataType: FLOAT, dims, floatData: values }
          }
        ]
      }
    ]
  }
  const model = onnx.ModelProto.create({
    irVersion: 8,
    opsetImport: [{ domain: '', version: 13 }],
    graph
  })
  const error = onnx.ModelProto.verify(model)
  if (error) throw new Error(error)
  await fs.writeFile(path.join(dir, name + '.onnx'), onnx.ModelProto.encode(model).finish())
}
