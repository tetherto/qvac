#include "handlers/FinetuneParamHandlers.hpp"

#include <cstdint>
#include <string>
#include <type_traits>
#include <utility>

#include "handlers/FinetuneParamFields.hpp"

namespace qvac_lib_inference_addon_llama {

template <typename JsT, typename ReadT, typename FieldT>
static void
readOpt(js_env_t* env, js::Object& obj, const char* key, FieldT& field) {
  auto value = obj.getOptionalPropertyAs<JsT, ReadT>(env, key);
  if (value.has_value()) {
    if constexpr (std::is_same_v<FieldT, std::string>) {
      field = std::move(*value);
    } else {
      field = static_cast<FieldT>(*value);
    }
  }
}

// Bare's typed reads, as each key has always been read.
struct JsObjectReader {
  js_env_t* env;
  js::Object& obj;

  template <typename FieldT> void int64(const char* key, FieldT& field) {
    readOpt<js::Number, int64_t>(env, obj, key, field);
  }
  template <typename FieldT> void int32(const char* key, FieldT& field) {
    readOpt<js::Number, int32_t>(env, obj, key, field);
  }
  template <typename FieldT> void number(const char* key, FieldT& field) {
    readOpt<js::Number, double>(env, obj, key, field);
  }
  void string(const char* key, std::string& field) {
    readOpt<js::String, std::string>(env, obj, key, field);
  }
  void boolean(const char* key, bool& field) {
    readOpt<js::Boolean, bool>(env, obj, key, field);
  }
};

void applyFinetuneParamHandlers(
    js_env_t* env, js::Object& obj, LlamaFinetuningParams& params) {
  readFinetuneParamFields(JsObjectReader{env, obj}, params);
}

} // namespace qvac_lib_inference_addon_llama
