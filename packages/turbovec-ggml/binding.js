// Load Fabric first so its vector-index runtime is available when this addon
// loads, including the shared vector-index DLL on Windows.
require('@qvac/fabric')

module.exports = require.addon()
