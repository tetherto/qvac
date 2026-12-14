import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = fileURLToPath(new URL('../../../', import.meta.url)).replaceAll(sep, '/')

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'diffusion-cmake-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function configure(dir, source) {
  writeFileSync(join(dir, 'CMakeLists.txt'), source)
  return execFileSync('cmake', ['-S', dir, '-B', join(dir, 'build')], { encoding: 'utf8' })
}

test('tensor layout probe leaves engine thread detection in executable mode', (t) => {
  const dir = fixture(t)
  mkdirSync(join(dir, 'engines', 'diffusion'), { recursive: true })
  writeFileSync(join(dir, 'ggml.h'), '#define GGML_MAX_NAME 160\n')
  writeFileSync(
    join(dir, 'engines', 'diffusion', 'CMakeLists.txt'),
    `
if(DEFINED CMAKE_TRY_COMPILE_TARGET_TYPE)
  message(FATAL_ERROR "Tensor probe leaked its target type into the engine")
endif()
include(CheckCXXSourceCompiles)
check_cxx_source_compiles("extern void missing_symbol(); int main() { missing_symbol(); }" MISSING_LINKS)
if(MISSING_LINKS)
  message(FATAL_ERROR "Link checks must reject unresolved symbols")
endif()
find_package(Threads REQUIRED)
get_target_property(thread_libs Threads::Threads INTERFACE_LINK_LIBRARIES)
if(thread_libs MATCHES "pthreads")
  message(FATAL_ERROR "Thread probe accepted nonexistent pthreads library")
endif()
add_library(stable-diffusion INTERFACE)
`
  )
  const sourceDir = dir.replaceAll(sep, '/')
  const output = configure(
    dir,
    `
cmake_minimum_required(VERSION 3.25)
project(diffusion_probe CXX)
add_library(qvac-fabric::headers INTERFACE IMPORTED)
set_target_properties(qvac-fabric::headers PROPERTIES INTERFACE_INCLUDE_DIRECTORIES "${sourceDir}")
set(FETCHCONTENT_SOURCE_DIR_QVAC_DIFFUSION "${sourceDir}")
include("${root}packages/diffusion-cpp/cmake/FabricDiffusion.cmake")
qvac_addon_diffusion_engine()
`
  )
  assert.match(output, /QVAC_DIFFUSION_TENSOR_LAYOUT_COMPATIBLE - Success/)
  assert.match(output, /MISSING_LINKS - Failed/)
})

test(
  'Fabric finalization limits Linux addon exports to Bare entry points',
  {
    skip: process.platform !== 'linux'
  },
  (t) => {
    const dir = fixture(t)
    writeFileSync(
      join(dir, 'addon.cpp'),
      `
#include <string>
std::string addon_implementation() { return "diffusion"; }
extern "C" int bare_register_module_v0() { return addon_implementation().size(); }
`
    )
    configure(
      dir,
      `
cmake_minimum_required(VERSION 3.25)
project(diffusion_exports CXX)
include("${root}cmake/qvac-addon/qvac-addon.cmake")
add_library(addon OBJECT addon.cpp)
set_target_properties(addon PROPERTIES POSITION_INDEPENDENT_CODE ON)
add_library(addon_module SHARED $<TARGET_OBJECTS:addon>)
qvac_addon_finalize(addon)
`
    )
    execFileSync('cmake', ['--build', join(dir, 'build')])
    const symbols = execFileSync(
      'nm',
      ['-D', '--defined-only', join(dir, 'build/libaddon_module.so')],
      {
        encoding: 'utf8'
      }
    )
      .trim()
      .split('\n')
    assert.equal(symbols.length, 1)
    assert.match(symbols[0], / bare_register_module_v0$/)
  }
)
