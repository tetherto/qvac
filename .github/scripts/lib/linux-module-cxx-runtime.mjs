/**
 * Decide whether a Linux prebuild depends on a C++ runtime the loading process
 * may not have.
 *
 * Standalone prebuilds link libc++ statically and are dlopen'd by hosts that need not map
 * any C++ runtime (bare-sidecar maps none). A NEEDED shared C++ runtime, or a
 * C++ runtime symbol left undefined, makes a module load only in some
 * processes, and a GPU backend that fails to load falls back to CPU silently.
 *
 * Fabric consumers instead require versioned imports exported by their shared ggml-base.
 *
 * The standalone rule runs in qvac-registry-vcpkg's qvac-fabric port
 * (qvac-check-cxx-runtime.cmake); keep the two in step.
 */

'use strict'

export const FORBIDDEN_NEEDED = /^lib(stdc\+\+|c\+\+|c\+\+abi)\.so/

// glibc provides these, and libgcc_s the _Unwind_* symbols, which no pattern
// below matches.
export const ALLOWED_SYMBOLS = /^__cxa_(atexit|finalize|thread_atexit_impl)$/

export const FORBIDDEN_SYMBOLS = [
  // std:: names, both libstdc++'s and libc++'s inline std::__1, and the std
  // abbreviations (std::allocator, basic_string, string, istream, ostream,
  // iostream)
  /^_ZN?K?St/,
  /^_ZNK?S[abiosd]/,
  // typeinfo, vtables and typeinfo names of std and cxxabi types
  /^_ZT[IVS]N?K?S[tabiosd]/,
  /^_ZT[IVS]N10__cxxabiv1/,
  // operator new and delete
  /^_Zn[wa]/,
  /^_Zd[la]/,
  /^__cxa_/,
  /^__gxx_personality_/,
  /^__dynamic_cast$/
]

/** NEEDED entries from `readelf -d` (GNU or LLVM). */
export function parseNeeded(readelfOutput) {
  return [...readelfOutput.matchAll(/\(NEEDED\)[^\n[]*\[([^\]\n]+)\]/g)].map((match) => match[1])
}

/** Symbol names, without version suffixes, from `nm -D --undefined-only -P`. */
export function parseUndefined(nmOutput) {
  return nmOutput
    .split('\n')
    .map((line) => line.trim().split(/[@ ]/)[0])
    .filter(Boolean)
}

export function isForbiddenSymbol(symbol) {
  if (ALLOWED_SYMBOLS.test(symbol)) return false
  return FORBIDDEN_SYMBOLS.some((pattern) => pattern.test(symbol))
}

export function cxxRuntimeViolations({ needed, undefinedSymbols }) {
  return {
    needed: needed.filter((lib) => FORBIDDEN_NEEDED.test(lib)),
    symbols: undefinedSymbols.filter(isForbiddenSymbol)
  }
}

/** XRT exchanges libstdc++ types with XDNA; this module must use its system ABI. */
export function xdnaRuntimeViolations({ needed, undefinedSymbols }) {
  return {
    needed: [
      ...['libstdc++.so.6', 'libxrt_coreutil.so.2', 'libqvac-ggml-base-1.so']
        .filter((lib) => !needed.includes(lib))
        .map((lib) => `missing ${lib}`),
      ...needed.filter((lib) => /^libc\+\+(abi)?\.so/.test(lib))
    ],
    // XDNA uses the shared core's C API while retaining XRT's GNU C++ ABI.
    symbols: undefinedSymbols.filter(
      (symbol) =>
        /_ZNK?St3__1/.test(symbol) ||
        (isForbiddenSymbol(symbol.split('@')[0]) && /@QVAC_GGML_BASE_ABI_/.test(symbol))
    )
  }
}

export function formatViolations(file, { needed, symbols }, shown = 10) {
  const lines = [file]
  if (needed.length > 0) lines.push(`  NEEDED: ${needed.join(', ')}`)
  if (symbols.length > 0) {
    lines.push(`  ${symbols.length} undefined C++ runtime symbols, first:`)
    for (const symbol of symbols.slice(0, shown)) lines.push(`    ${symbol}`)
  }
  return lines.join('\n')
}

export function parseVersionedSymbols(output) {
  return output
    .split('\n')
    .map((line) => line.trim().split(/\s+/)[0])
    .filter(Boolean)
}

export function fabricRuntimeViolations({ needed, undefinedSymbols, definedSymbols, fabric }) {
  const exports = new Set(fabric.symbols.map((symbol) => symbol.replace('@@', '@')))
  const imports = undefinedSymbols.filter((symbol) => isForbiddenSymbol(symbol.split('@')[0]))
  const embedded = definedSymbols.filter((symbol) => isForbiddenSymbol(symbol.split('@')[0]))
  return {
    needed: [
      ...needed.filter((lib) => FORBIDDEN_NEEDED.test(lib)),
      ...(!fabric.soname || !needed.includes(fabric.soname) ? ['missing ggml-base DT_NEEDED'] : [])
    ],
    symbols: [
      ...imports.filter((symbol) => !symbol.includes('@') || !exports.has(symbol)),
      ...embedded.map((symbol) => `embedded C++ runtime: ${symbol}`),
      ...(!imports.length ? ['no shared C++ runtime imports'] : []),
      ...(!fabric.symbols.some((symbol) => /^__cxa_throw@@[^@]+$/.test(symbol))
        ? ['ggml-base has no versioned C++ runtime']
        : [])
    ]
  }
}
