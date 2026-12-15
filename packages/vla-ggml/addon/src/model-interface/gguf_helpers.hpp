#pragma once

// Shared GGUF metadata accessors — thin wrappers around gguf.h that handle
// missing keys, wrong types, and null pointers without UB.

#include <cstdint>
#include <stdexcept>
#include <string>
#include <vector>

#include <gguf.h>

namespace qvac_lib_infer_vla_ggml {

inline uint32_t
ggufGetU32Or(struct gguf_context* g, const char* key, uint32_t dflt) {
  const int64_t idx = gguf_find_key(g, key);
  if (idx < 0) {
    return dflt;
  }
  if (gguf_get_kv_type(g, idx) != GGUF_TYPE_UINT32) {
    return dflt;
  }
  return gguf_get_val_u32(g, idx);
}

inline std::string
ggufGetStrOr(struct gguf_context* g, const char* key, const std::string& dflt) {
  const int64_t idx = gguf_find_key(g, key);
  if (idx < 0) {
    return dflt;
  }
  if (gguf_get_kv_type(g, idx) != GGUF_TYPE_STRING) {
    return dflt;
  }
  const char* val = gguf_get_val_str(g, idx);
  return val != nullptr ? std::string(val) : dflt;
}

// Strict accessors for loaders that must not guess a default: each throws
// std::runtime_error naming the key when it is missing or has another type.
// `who` prefixes the message so the caller's loader shows in the error.
inline int64_t ggufRequireKey(
    struct gguf_context* g, const std::string& key, enum gguf_type type,
    const char* who) {
  const int64_t idx = gguf_find_key(g, key.c_str());
  if (idx < 0) {
    throw std::runtime_error(
        std::string(who) + ": required GGUF key missing: " + key);
  }
  if (gguf_get_kv_type(g, idx) != type) {
    throw std::runtime_error(
        std::string(who) + ": GGUF key " + key + " has type " +
        gguf_type_name(gguf_get_kv_type(g, idx)) + ", expected " +
        gguf_type_name(type));
  }
  return idx;
}

inline uint32_t ggufRequireU32(
    struct gguf_context* g, const std::string& key, const char* who) {
  return gguf_get_val_u32(g, ggufRequireKey(g, key, GGUF_TYPE_UINT32, who));
}

inline float ggufRequireF32(
    struct gguf_context* g, const std::string& key, const char* who) {
  return gguf_get_val_f32(g, ggufRequireKey(g, key, GGUF_TYPE_FLOAT32, who));
}

inline bool ggufRequireBool(
    struct gguf_context* g, const std::string& key, const char* who) {
  return gguf_get_val_bool(g, ggufRequireKey(g, key, GGUF_TYPE_BOOL, who));
}

inline std::string ggufRequireStr(
    struct gguf_context* g, const std::string& key, const char* who) {
  const char* val =
      gguf_get_val_str(g, ggufRequireKey(g, key, GGUF_TYPE_STRING, who));
  return val != nullptr ? std::string(val) : std::string();
}

// Array of a fixed-size element type. T must match `elemType` in width.
template <typename T>
std::vector<T> ggufRequireArray(
    struct gguf_context* g, const std::string& key, enum gguf_type elemType,
    const char* who) {
  const int64_t idx = ggufRequireKey(g, key, GGUF_TYPE_ARRAY, who);
  if (gguf_get_arr_type(g, idx) != elemType) {
    throw std::runtime_error(
        std::string(who) + ": GGUF array " + key + " holds " +
        gguf_type_name(gguf_get_arr_type(g, idx)) + ", expected " +
        gguf_type_name(elemType));
  }
  const size_t n = gguf_get_arr_n(g, idx);
  const auto* data = static_cast<const T*>(gguf_get_arr_data(g, idx));
  return std::vector<T>(data, data + n);
}

inline std::vector<std::string> ggufRequireStrArray(
    struct gguf_context* g, const std::string& key, const char* who) {
  const int64_t idx = ggufRequireKey(g, key, GGUF_TYPE_ARRAY, who);
  if (gguf_get_arr_type(g, idx) != GGUF_TYPE_STRING) {
    throw std::runtime_error(
        std::string(who) + ": GGUF array " + key + " is not a string array");
  }
  const size_t n = gguf_get_arr_n(g, idx);
  std::vector<std::string> out;
  out.reserve(n);
  for (size_t i = 0; i < n; ++i) {
    const char* v = gguf_get_arr_str(g, idx, i);
    out.emplace_back(v != nullptr ? v : "");
  }
  return out;
}

} // namespace qvac_lib_infer_vla_ggml
