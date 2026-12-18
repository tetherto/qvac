// The native binding has no published typings. The conversation plugin
// checks the verbs it needs at runtime.
declare module '@qvac/asr-ggml/binding.js' {
  const binding: unknown
  export default binding
}
