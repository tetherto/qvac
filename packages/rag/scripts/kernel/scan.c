// The memory index's inner loops, built by scripts/kernel/build.sh into src/vector-index/kernel.ts.
#include <stddef.h>
#include <stdint.h>
#include <wasm_simd128.h>

// scores[r] = step * scales[r] * sum(codes[r][i] * query[i]). `query` is padded with zeros to a multiple of 16, and 16
// readable bytes follow the last row.
__attribute__((export_name("scan"))) void scan(
    const int8_t *codes, int32_t rows, int32_t dim, const int16_t *query, const float *scales, float step, float *scores) {
  for (int32_t r = 0; r < rows; ++r, codes += dim) {
    v128_t low = wasm_i32x4_splat(0);
    v128_t high = low;
    for (int32_t i = 0; i < dim; i += 16) {
      const v128_t c = wasm_v128_load(codes + i);
      low = wasm_i32x4_add(low, wasm_i32x4_dot_i16x8(wasm_i16x8_extend_low_i8x16(c), wasm_v128_load(query + i)));
      high = wasm_i32x4_add(high, wasm_i32x4_dot_i16x8(wasm_i16x8_extend_high_i8x16(c), wasm_v128_load(query + i + 8)));
    }
    const v128_t sum = wasm_f32x4_add(wasm_f32x4_convert_i32x4(low), wasm_f32x4_convert_i32x4(high));
    scores[r] = (wasm_f32x4_extract_lane(sum, 0) + wasm_f32x4_extract_lane(sum, 1) + wasm_f32x4_extract_lane(sum, 2) +
                 wasm_f32x4_extract_lane(sum, 3)) * step * scales[r];
  }
}

static uint32_t table[8][256];

// CRC-32C, eight bytes a step; callers apply the initial value and the final inversion.
__attribute__((export_name("crc32c"))) uint32_t crc32c(uint32_t crc, const uint8_t *bytes, uint32_t size) {
  if (table[0][1] == 0) {
    for (uint32_t i = 0; i < 256; ++i) {
      uint32_t c = i;
      for (int bit = 0; bit < 8; ++bit) c = (c >> 1) ^ (0x82f63b78u & (0u - (c & 1u)));
      table[0][i] = c;
    }
    for (int t = 1; t < 8; ++t)
      for (uint32_t i = 0; i < 256; ++i) table[t][i] = (table[t - 1][i] >> 8) ^ table[0][table[t - 1][i] & 255];
  }
  for (; size >= 8; size -= 8, bytes += 8) {
    uint32_t a, b;
    __builtin_memcpy(&a, bytes, 4);
    __builtin_memcpy(&b, bytes + 4, 4);
    a ^= crc;
    crc = table[7][a & 255] ^ table[6][(a >> 8) & 255] ^ table[5][(a >> 16) & 255] ^ table[4][a >> 24] ^
          table[3][b & 255] ^ table[2][(b >> 8) & 255] ^ table[1][(b >> 16) & 255] ^ table[0][b >> 24];
  }
  while (size--) crc = (crc >> 8) ^ table[0][(crc ^ *bytes++) & 255];
  return crc;
}
