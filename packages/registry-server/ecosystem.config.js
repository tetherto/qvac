'use strict'

module.exports = {
  apps: [
    {
      name: 'registry',
      script: 'scripts/bin.js',
      args: 'run --storage ./corestore --metrics-port 9210',
      env: {
        NODE_ENV: 'production'
      }
    }
  ]
}
