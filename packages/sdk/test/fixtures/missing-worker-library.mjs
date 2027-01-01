// Bare attaches the native loader diagnostic to CANNOT_LOAD as its cause.
const cause = new Error(
  'dlopen(addon.bare, 0x0005): Library not loaded: @rpath/libexample.1.dylib\n' +
    '  Referenced from: /private/app/addon.bare\n  Reason: tried: /private/libexample.1.dylib'
)
throw Object.assign(new Error('CANNOT_LOAD: Cannot load addon', { cause }), {
  code: 'CANNOT_LOAD'
})
