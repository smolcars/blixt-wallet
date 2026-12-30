#pragma once
#include "quirc/quirc.h"
#include <cstdint>
#include <memory>
#include <stdexcept>
#include <string>

namespace Blixt {
// QR-only decoder, shared by capture and the native fixture test. No image or
// decoded payload is logged, persisted, or sent outside the process.
class CameraQrDecoder {
 public:
  std::string Decode(const uint8_t *bgra, int width, int height, int stride) {
    if (!bgra || width <= 0 || height <= 0 || width > 4096 || height > 4096 || stride < width * 4)
      throw std::invalid_argument("Invalid camera frame");
    if (!m_decoder) throw std::bad_alloc();
    if (quirc_resize(m_decoder.get(), width, height) < 0) throw std::bad_alloc();
    auto *gray = quirc_begin(m_decoder.get(), nullptr, nullptr);
    for (int y = 0; y < height; ++y) {
      for (int x = 0; x < width; ++x) {
        const auto *pixel = bgra + y * stride + x * 4;
        gray[y * width + x] = static_cast<uint8_t>((29 * pixel[0] + 150 * pixel[1] + 77 * pixel[2]) >> 8);
      }
    }
    quirc_end(m_decoder.get());
    for (int i = 0; i < quirc_count(m_decoder.get()); ++i) {
      // These structures are too large for the frame reader's callback stack.
      auto code = std::make_unique<quirc_code>();
      auto data = std::make_unique<quirc_data>();
      quirc_extract(m_decoder.get(), i, code.get());
      auto error = quirc_decode(code.get(), data.get());
      if (error) {
        quirc_flip(code.get());
        error = quirc_decode(code.get(), data.get());
      }
      if (!error && data->payload_len > 0) {
        return std::string(reinterpret_cast<char *>(data->payload), data->payload_len);
      }
    }
    return {};
  }
 private:
  std::unique_ptr<quirc, decltype(&quirc_destroy)> m_decoder{quirc_new(), quirc_destroy};
};
} // namespace Blixt
