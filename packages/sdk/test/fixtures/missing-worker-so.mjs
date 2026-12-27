const cause = new Error('libatomic.so.1: cannot open shared object file: No such file or directory')
throw Object.assign(new Error('CANNOT_LOAD: Cannot load addon', { cause }), {
  code: 'CANNOT_LOAD'
})
