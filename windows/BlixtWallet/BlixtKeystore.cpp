#include "pch.h"
#include "BlixtKeystore.h"
#include "BlixtAppPaths.h"
#include "BlixtKeystorePlatform.h"

namespace Blixt {
namespace React = winrt::Microsoft::ReactNative;
namespace {
template <class T, class F>
void Run(React::ReactPromise<T> const &promise, F &&operation) noexcept {
  try {
    Platform::ProtectedKeystore store(Platform::GetAppDirectories().files);
    if constexpr (std::is_void_v<T>) {
      operation(store);
      promise.Resolve();
    } else {
      promise.Resolve(operation(store));
    }
  } catch (...) {
    // JSON/OS exceptions must never echo a secret into JS logs.
    promise.Reject(React::ReactError{"E_BLIXT_KEYSTORE", "Windows protected storage failed; existing data has been preserved"});
  }
}
} // namespace

void BlixtKeystore::getItem(std::string key, React::ReactPromise<React::JSValue> promise) noexcept {
  Run(promise, [&](auto &store) {
    const auto value = store.Get(key);
    return value ? React::JSValue(*value) : React::JSValue(nullptr);
  });
}

void BlixtKeystore::setItem(std::string key, std::string value, React::ReactPromise<void> promise) noexcept {
  Platform::KeystoreDetail::WipeString wipe{value};
  Run(promise, [&](auto &store) { store.Set(key, value); });
}

void BlixtKeystore::removeItem(std::string key, React::ReactPromise<void> promise) noexcept {
  Run(promise, [&](auto &store) { store.Remove(key); });
}

} // namespace Blixt
