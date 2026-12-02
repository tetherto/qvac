import type { Encoding } from 'compact-encoding'

// Types for the generated index.js beside this file. The struct names are the
// ones registered in scripts/build-endpoint-spec.ts.
declare const spec: {
  getEncoding(
    name: '@qvac/hello-request' | '@qvac/hello-response' | '@qvac/session-descriptor'
  ): Encoding<unknown>
}

export default spec
