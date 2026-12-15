#include "pch.h"
#include <NativeModules.h>
#include "../../node_modules/react-native-turbo-lnd/cpp/liblnd_windows/liblnd.h"

namespace Blixt {
// Match Android's private LndNative/JNI bridge. This reads the same liblnd
// instance used by TurboLnd without adding an API to react-native-turbo-lnd.
REACT_TURBO_MODULE(LndMobileToolsTurbo, L"LndMobileToolsTurbo")
struct LndMobileToolsTurbo {
  REACT_SYNC_METHOD(getStatus)
  double getStatus() noexcept {
    return static_cast<double>(::getStatus());
  }
};
} // namespace Blixt
