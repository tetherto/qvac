const file = { type: 'object', properties: { file: { type: 'string', format: 'binary' }, size: { type: 'integer', default: 2 } }, required: ['file'] }

/** The document of a server, as its framework writes it. */
export async function renderSpec(): Promise<string> {
  return JSON.stringify({
    openapi: '3.1.0',
    components: { schemas: { Item: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } } },
    paths: {
      '/items/{id}': {
        get: {
          summary: 'Read an item',
          tags: ['Items'],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: 'The item.' }, { name: 'full', in: 'query', schema: { type: 'boolean' } }],
          responses: { 200: { description: 'The item', content: { 'application/json': { schema: { $ref: '#/components/schemas/Item' } } } }, 404: { description: 'No such item' } },
        },
        delete: { responses: { 204: { description: 'Default Response' } } },
      },
      '/items': {
        post: {
          description: 'Adds an item.',
          requestBody: { required: true, content: { 'application/json': { schema: file }, 'multipart/form-data': { schema: file } } },
          responses: { 200: { description: 'Default Response' } },
        },
      },
      '/stream': { get: { responses: { 426: { description: 'Open it with a WebSocket' } } } },
    },
  })
}
