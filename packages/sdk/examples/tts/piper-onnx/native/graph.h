// Validate the graph before ORT receives ids or the bridge reads a waveform.
// The provider accepts single-speaker, mono Piper VITS exports.
static void validate_mono(const OrtTensorTypeAndShapeInfo *shape,
                          bool declared) {
  size_t rank;
  checked(api->GetDimensionsCount(shape, &rank));
  if (rank != 3 && rank != 4)
    throw std::runtime_error("Expected mono Piper output [1,1,T] or [1,1,1,T]");
  int64_t dims[4];
  checked(api->GetDimensions(shape, dims, rank));
  for (size_t i = 0; i + 1 < rank; ++i) {
    if (dims[i] != 1 && !(declared && dims[i] < 0))
      throw std::runtime_error("Piper output must contain one mono waveform");
  }
}
static void validate_graph(OrtSession *session) {
  size_t input_count, output_count;
  checked(api->SessionGetInputCount(session, &input_count));
  checked(api->SessionGetOutputCount(session, &output_count));
  if (input_count != 3 || output_count != 1)
    throw std::runtime_error(
        "Expected a single-speaker Piper graph (3 inputs and 1 output)");
  OrtAllocator *allocator;
  checked(api->GetAllocatorWithDefaultOptions(&allocator));
  std::set<std::string> seen;
  for (size_t index = 0; index < input_count + output_count; ++index) {
    const bool input = index < input_count;
    char *name = nullptr;
    checked(input ? api->SessionGetInputName(session, index, allocator, &name)
                  : api->SessionGetOutputName(session, 0, allocator, &name));
    std::string key(name);
    allocator->Free(allocator, name);
    OrtTypeInfo *info;
    checked(input ? api->SessionGetInputTypeInfo(session, index, &info)
                  : api->SessionGetOutputTypeInfo(session, 0, &info));
    std::unique_ptr<OrtTypeInfo, decltype(api->ReleaseTypeInfo)> owner(
        info, api->ReleaseTypeInfo);
    const OrtTensorTypeAndShapeInfo *tensor = nullptr;
    checked(api->CastTypeInfoToTensorInfo(info, &tensor));
    if (!tensor)
      throw std::runtime_error("Piper inputs and output must be tensors");
    ONNXTensorElementDataType type;
    size_t rank;
    checked(api->GetTensorElementType(tensor, &type));
    checked(api->GetDimensionsCount(tensor, &rank));
    if (!input) {
      if (key != "output" || type != ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT)
        throw std::runtime_error("Expected float32 Piper output named output");
      validate_mono(tensor, true);
      continue;
    }
    const bool ids = key == "input" || key == "input_lengths";
    if ((!ids && key != "scales") || !seen.insert(key).second ||
        type != (ids ? ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64
                     : ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT) ||
        rank != (key == "input" ? 2u : 1u))
      throw std::runtime_error("Unsupported Piper input name, type or rank: " +
                               key);
    int64_t dims[2];
    checked(api->GetDimensions(tensor, dims, rank));
    if (dims[0] >= 0 && dims[0] != (key == "scales" ? 3 : 1))
      throw std::runtime_error("Unsupported Piper input shape: " + key);
  }
}
