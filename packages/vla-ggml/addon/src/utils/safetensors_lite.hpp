#pragma once

// Tiny header-only reader for the safetensors v1 format.
//
// Only the slice we need for the π₀.₅ parity tests:
//   - open() the file (mmap on POSIX, fallback to read on Windows)
//   - look up a named tensor's dtype, shape, and byte range
//   - copy the bytes out as a std::vector<float> when the dtype is F32
//
// Not a general-purpose safetensors lib — no bfloat16, no quantised types,
// no streaming. The PyTorch reference stores all breakpoints as F32.

#include <cctype>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <limits>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace qvac_vla_safetensors_lite {

struct TensorRecord {
  std::string dtype; // "F32", "F16", "I32", "BOOL", ...
  std::vector<int64_t> shape;
  uint64_t byte_offset = 0; // offset into the data blob (NOT the file)
  uint64_t byte_length = 0;
};

class Reader {
public:
  Reader() = default;

  // Same 8-byte little-endian length prefix as the on-disk format. Caps the
  // header so a huge length field cannot allocate before the JSON parser
  // runs — the same class of bug as the NMT `n_dims` / tensor-name lengths.
  static constexpr uint64_t MAX_HEADER_LENGTH = 16ull * 1024 * 1024;

  // Parses the header and reads the data blob into memory. The 8-byte
  // length is checked before any payload allocation, so a huge or zero
  // length on a large file is rejected without reading the rest. Throws
  // std::runtime_error on any parse failure. Sized for the ~137 MB
  // reference activations; not appropriate for multi-GB files.
  void open(const std::string& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) {
      throw std::runtime_error("safetensors: cannot open '" + path + "'");
    }
    in.seekg(0, std::ios::end);
    const std::streamoff total = in.tellg();
    if (total < 8) {
      throw std::runtime_error("safetensors: file too short");
    }
    in.seekg(0);

    uint64_t headerLen = 0;
    in.read(reinterpret_cast<char*>(&headerLen), 8);
    if (!in || headerLen == 0 || headerLen > MAX_HEADER_LENGTH ||
        headerLen > static_cast<uint64_t>(total) - 8) {
      throw std::runtime_error("safetensors: bad header length");
    }

    std::string header(static_cast<size_t>(headerLen), '\0');
    in.read(header.data(), static_cast<std::streamsize>(headerLen));
    if (!in) {
      throw std::runtime_error("safetensors: short header read");
    }
    parseHeader(header);

    const std::streamoff blobSize =
        total - 8 - static_cast<std::streamoff>(headerLen);
    blob_.resize(static_cast<size_t>(blobSize));
    if (blobSize > 0) {
      in.read(reinterpret_cast<char*>(blob_.data()), blobSize);
      if (!in) {
        throw std::runtime_error("safetensors: short blob read");
      }
    }
  }

  // In-memory counterpart of open() for fuzzing and tests. `size` is the
  // whole buffer, so a header length that runs past it is rejected before
  // any allocation.
  void openFromMemory(const uint8_t* data, size_t size) {
    if (data == nullptr || size < 8) {
      throw std::runtime_error("safetensors: file too short");
    }
    uint64_t headerLen = 0;
    std::memcpy(&headerLen, data, 8);
    if (headerLen == 0 || headerLen > MAX_HEADER_LENGTH ||
        headerLen > size - 8) {
      throw std::runtime_error("safetensors: bad header length");
    }
    const std::string header(
        reinterpret_cast<const char*>(data + 8),
        static_cast<size_t>(headerLen));
    parseHeader(header);
    blob_.assign(data + 8 + headerLen, data + size);
  }

  bool has(const std::string& name) const {
    return tensors_.find(name) != tensors_.end();
  }

  const TensorRecord& record(const std::string& name) const {
    auto it = tensors_.find(name);
    if (it == tensors_.end()) {
      throw std::runtime_error("safetensors: missing tensor '" + name + "'");
    }
    return it->second;
  }

  std::vector<std::string> names() const {
    std::vector<std::string> out;
    out.reserve(tensors_.size());
    for (const auto& entry : tensors_) {
      out.push_back(entry.first);
    }
    return out;
  }

  // Returns a copy of the tensor bytes as float32. Throws if the dtype is
  // not "F32" (a deliberate constraint — the C++ parity tests only ever
  // compare F32 activations to ggml's F32 graph outputs).
  std::vector<float> readF32(const std::string& name) const {
    const TensorRecord& r = record(name);
    if (r.dtype != "F32") {
      throw std::runtime_error(
          "safetensors: tensor '" + name + "' has dtype " + r.dtype +
          " (readF32 requires F32)");
    }
    if (r.byte_length % sizeof(float) != 0) {
      throw std::runtime_error(
          "safetensors: tensor '" + name + "' length not a float multiple");
    }
    // Checked before the allocation, so a crafted length cannot size it.
    if (!inBlob(r)) {
      throw std::runtime_error(
          "safetensors: tensor '" + name + "' byte range out of bounds");
    }
    std::vector<float> out(r.byte_length / sizeof(float));
    std::memcpy(out.data(), blob_.data() + r.byte_offset, r.byte_length);
    return out;
  }

  // Integer and boolean reference inputs (token ids, masks), widened to
  // int64. Accepts "I64", "I32", "BOOL" and "U8" (camera images).
  std::vector<int64_t> readInt(const std::string& name) const {
    const TensorRecord& r = record(name);
    size_t width = 0;
    if (r.dtype == "I64") {
      width = sizeof(int64_t);
    } else if (r.dtype == "I32") {
      width = sizeof(int32_t);
    } else if (r.dtype == "BOOL" || r.dtype == "U8") {
      width = sizeof(uint8_t);
    } else {
      throw std::runtime_error(
          "safetensors: tensor '" + name + "' has dtype " + r.dtype +
          " (readInt requires I64, I32, BOOL or U8)");
    }
    if (r.byte_length % width != 0 || !inBlob(r)) {
      throw std::runtime_error(
          "safetensors: tensor '" + name + "' byte range invalid");
    }
    const uint8_t* src = blob_.data() + r.byte_offset;
    std::vector<int64_t> out(r.byte_length / width);
    for (size_t i = 0; i < out.size(); ++i) {
      if (width == sizeof(int64_t)) {
        int64_t v = 0;
        std::memcpy(&v, src + i * width, width);
        out[i] = v;
      } else if (width == sizeof(int32_t)) {
        int32_t v = 0;
        std::memcpy(&v, src + i * width, width);
        out[i] = v;
      } else if (r.dtype == "U8") {
        out[i] = src[i];
      } else {
        out[i] = src[i] != 0 ? 1 : 0;
      }
    }
    return out;
  }

private:
  bool inBlob(const TensorRecord& r) const {
    return r.byte_length <= blob_.size() &&
           r.byte_offset <= blob_.size() - r.byte_length;
  }

  // Minimal JSON-ish parser tuned for the safetensors header shape:
  //   { "tensor_name":
  //   {"dtype":"F32","shape":[d0,d1,...],"data_offsets":[a,b]}, ... }
  // Plus an optional "__metadata__" key (ignored). Whitespace-tolerant. Not
  // a real JSON parser — strings cannot contain escapes other than \" and
  // \\, and numbers must be integers. This is enough for every safetensors
  // file the reference dump produces.
  void parseHeader(const std::string& h) {
    Pos p{h, 0};
    p.skipWs();
    p.expect('{');
    p.skipWs();
    while (!p.atEnd() && p.peek() != '}') {
      std::string key = p.readString();
      p.skipWs();
      p.expect(':');
      p.skipWs();
      if (key == "__metadata__") {
        p.skipValue();
      } else {
        tensors_.emplace(std::move(key), parseTensorObject(p));
      }
      p.skipWs();
      if (p.peek() == ',') {
        p.consume();
        p.skipWs();
      }
    }
    p.expect('}');
  }

  struct Pos {
    const std::string& s;
    size_t i;
    bool atEnd() const { return i >= s.size(); }
    char peek() const {
      if (atEnd()) {
        throw std::runtime_error("safetensors: unexpected end of header");
      }
      return s[i];
    }
    char consume() {
      char c = peek();
      ++i;
      return c;
    }
    void expect(char c) {
      if (consume() != c) {
        throw std::runtime_error(
            std::string("safetensors: expected '") + c + "' at offset " +
            std::to_string(i - 1));
      }
    }
    void skipWs() {
      while (!atEnd() &&
             (s[i] == ' ' || s[i] == '\t' || s[i] == '\n' || s[i] == '\r')) {
        ++i;
      }
    }
    std::string readString() {
      expect('"');
      std::string out;
      while (!atEnd() && s[i] != '"') {
        if (s[i] == '\\' && i + 1 < s.size()) {
          char nx = s[i + 1];
          if (nx == '"' || nx == '\\') {
            out.push_back(nx);
            i += 2;
            continue;
          }
        }
        out.push_back(s[i]);
        ++i;
      }
      expect('"');
      return out;
    }
    int64_t readInt() {
      skipWs();
      bool neg = false;
      if (peek() == '-') {
        neg = true;
        consume();
      }
      if (!std::isdigit(static_cast<unsigned char>(peek()))) {
        throw std::runtime_error(
            "safetensors: expected integer at offset " + std::to_string(i));
      }
      constexpr int64_t base = 10;
      int64_t v = 0;
      while (!atEnd() && std::isdigit(static_cast<unsigned char>(s[i]))) {
        const int64_t digit = s[i] - '0';
        if (v > (std::numeric_limits<int64_t>::max() - digit) / base) {
          throw std::runtime_error(
              "safetensors: integer too large at offset " + std::to_string(i));
        }
        v = v * base + digit;
        ++i;
      }
      return neg ? -v : v;
    }
    // Skip an arbitrary JSON value — supports objects, arrays, strings, and
    // bare tokens (numbers, true, false, null). Used to ignore the
    // __metadata__ block whose schema we don't care about.
    void skipValue() {
      skipWs();
      char c = peek();
      if (c == '{' || c == '[') {
        char open = consume();
        char close = (open == '{') ? '}' : ']';
        int depth = 1;
        while (!atEnd() && depth > 0) {
          char ch = consume();
          if (ch == '"') {
            // Skip a string literal (with simple \" \\ escapes).
            while (!atEnd() && s[i] != '"') {
              if (s[i] == '\\' && i + 1 < s.size()) {
                i += 2;
              } else {
                ++i;
              }
            }
            if (atEnd()) {
              throw std::runtime_error("safetensors: unterminated string");
            }
            ++i; // closing quote
          } else if (ch == '{' || ch == '[') {
            ++depth;
          } else if (ch == '}' || ch == ']') {
            if (ch != close && depth == 1) {
              throw std::runtime_error("safetensors: mismatched bracket");
            }
            --depth;
          }
        }
      } else if (c == '"') {
        readString();
      } else {
        // Bare token — number / true / false / null. Consume until a
        // structural character.
        while (!atEnd() && s[i] != ',' && s[i] != '}' && s[i] != ']' &&
               s[i] != ' ' && s[i] != '\t' && s[i] != '\n' && s[i] != '\r') {
          ++i;
        }
      }
    }
  };

  TensorRecord parseTensorObject(Pos& p) {
    TensorRecord r;
    p.expect('{');
    p.skipWs();
    while (!p.atEnd() && p.peek() != '}') {
      std::string field = p.readString();
      p.skipWs();
      p.expect(':');
      p.skipWs();
      if (field == "dtype") {
        r.dtype = p.readString();
      } else if (field == "shape") {
        p.expect('[');
        p.skipWs();
        while (!p.atEnd() && p.peek() != ']') {
          r.shape.push_back(p.readInt());
          p.skipWs();
          if (p.peek() == ',') {
            p.consume();
            p.skipWs();
          }
        }
        p.expect(']');
      } else if (field == "data_offsets") {
        p.expect('[');
        p.skipWs();
        int64_t a = p.readInt();
        p.skipWs();
        p.expect(',');
        p.skipWs();
        int64_t b = p.readInt();
        p.skipWs();
        p.expect(']');
        if (a < 0 || b < a) {
          throw std::runtime_error("safetensors: bad data_offsets");
        }
        r.byte_offset = static_cast<uint64_t>(a);
        r.byte_length = static_cast<uint64_t>(b - a);
      } else {
        p.skipValue();
      }
      p.skipWs();
      if (p.peek() == ',') {
        p.consume();
        p.skipWs();
      }
    }
    p.expect('}');
    return r;
  }

  std::unordered_map<std::string, TensorRecord> tensors_;
  std::vector<uint8_t> blob_;
};

} // namespace qvac_vla_safetensors_lite
