#!/usr/bin/env node
// Run converter tests in a throwaway venv with pinned wheels.

import { mkdtempSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG = fileURLToPath(new URL('..', import.meta.url))
const NUMPY =
  'numpy==2.4.4 --hash=sha256:81f4a14bee47aec54f883e0cad2d73986640c1590eb9bfaaba7ad17394481e6e'
const GGUF =
  'gguf==0.19.0 --hash=sha256:70bcd10edfe697fb2dad6e40af2234b9d8ece9a41a99761405121ebda1c3c1cd'
const YAML =
  'PyYAML==6.0.3 --hash=sha256:ba1cc08a7ccde2d2ec775841541641e4548226580ab850948cbfda66a1befcdc'
// The WorldGround3D converter imports gguf_new_metadata, which imports tqdm.
const TQDM =
  'tqdm==4.67.1 --hash=sha256:26445eca388f82e72884e0d580d5464cd801a3ea01e63e5601bdff9ba6a48de2'

// The WorldGround3D bundle stamper imports gguf_new_metadata, which uses tqdm.
const TQDM =
  'tqdm==4.67.1 --hash=sha256:26445eca388f82e72884e0d580d5464cd801a3ea01e63e5601bdff9ba6a48de2'

const dir = mkdtempSync(join(tmpdir(), 'converter-'))
const python = join(dir, 'venv/bin/python')
const sh = (cmd, args) => execFileSync(cmd, args, { cwd: PKG, stdio: 'inherit' })
writeFileSync(join(dir, 'requirements.txt'), `${NUMPY}\n${GGUF}\n${YAML}\n${TQDM}\n`)
sh('python3', ['-m', 'venv', join(dir, 'venv')])
sh(python, [
  '-m',
  'pip',
  'install',
  '--no-deps',
  '--no-cache-dir',
  '--only-binary=:all:',
  '--require-hashes',
  '-r',
  join(dir, 'requirements.txt')
])
sh(python, ['-B', 'scripts/test_convert_megaloc.py', '-v'])
sh(python, ['-B', 'scripts/test_convert_cleanpose.py', '-v'])
sh(python, ['-B', 'scripts/test_convert_rtmdet_ins.py', '-v'])
sh(python, ['-B', 'scripts/test_convert_worldground3d.py', '-v'])
