#!/usr/bin/env bash
# main's reusable-prebuilds "Verify Linux x64 XDNA module": the XDNA module links XRT's C++ API, so it is the one backend
# built against the system libstdc++ instead of libc++, and it loads its NPU kernels from its own directory.
set -euo pipefail
shopt -s nullglob globstar
xdna_modules=(prebuilds/linux-x64/**/*ggml-xdna.so)
if [ "${#xdna_modules[@]}" -ne 1 ]; then
  echo "::error::expected one Linux x64 XDNA module, found ${#xdna_modules[@]}"
  exit 1
fi
module="${xdna_modules[0]}"
dir="$(dirname "$module")"
ls -l "$module"
dyn="$(readelf -d "$module")"
echo "$dyn" | grep -E 'NEEDED|RUNPATH|RPATH'
# Here-strings, not pipes: under pipefail, grep -q exiting early fails the echo with SIGPIPE.
for lib in libstdc++.so.6 libxrt_coreutil.so.2; do
  grep -q "Shared library: \[$lib\]" <<<"$dyn" || { echo "::error::$module does not need $lib"; exit 1; }
done
if grep -q -E 'Shared library: \[libc\+\+(abi)?\.so' <<<"$dyn"; then
  echo "::error::$module needs libc++; it must use libstdc++ only"
  exit 1
fi
# Validate versioned imports against the sibling core and retain GNU/XRT isolation.
node "$(dirname "${BASH_SOURCE[0]}")/verify-shared-core.mjs" linux-x64 --xdna
for design in fused_layer gemv_n32_r4_c8; do
  kernels=("$dir"/${design}_*.xclbin)
  if [ "${#kernels[@]}" -eq 0 ]; then
    echo "::error::no ${design}_*.xclbin next to $module"
    exit 1
  fi
done
instructions=("$dir"/*.insts.bin)
if [ "${#instructions[@]}" -eq 0 ]; then
  echo "::error::no *.insts.bin next to $module"
  exit 1
fi
ls -l "$dir"/*.xclbin "${instructions[@]}"
