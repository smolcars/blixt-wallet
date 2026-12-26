#pragma once

#include <NativeModules.h>

namespace Blixt {
REACT_TURBO_MODULE(BlixtKeystore, L"BlixtKeystore")
struct BlixtKeystore {
  REACT_METHOD(getItem)
  void getItem(std::string key, winrt::Microsoft::ReactNative::ReactPromise<winrt::Microsoft::ReactNative::JSValue> promise) noexcept;
  REACT_METHOD(setItem)
  void setItem(std::string key, std::string value, winrt::Microsoft::ReactNative::ReactPromise<void> promise) noexcept;
  REACT_METHOD(removeItem)
  void removeItem(std::string key, winrt::Microsoft::ReactNative::ReactPromise<void> promise) noexcept;
};
} // namespace Blixt
