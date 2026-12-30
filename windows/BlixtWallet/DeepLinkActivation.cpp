#include "pch.h"
#include "DeepLinkActivation.h"
#include "BlixtBuildConfig.g.h"
#include <NativeModules.h>
#include <winrt/Microsoft.Windows.AppLifecycle.h>
#include <winrt/Windows.ApplicationModel.Activation.h>
#include <commctrl.h>
#include <mutex>
#include <vector>
#include <algorithm>
#include <thread>

namespace Blixt {
namespace {
namespace Lifecycle = winrt::Microsoft::Windows::AppLifecycle;
namespace React = winrt::Microsoft::ReactNative;
std::mutex mutex;
std::vector<std::string> pending;
HWND window{};
React::ReactContext context{nullptr};
const UINT wakeMessage = RegisterWindowMessageW(L"BlixtWallet.Activation");

void Receive(Lifecycle::AppActivationArguments const &args) noexcept {
  try {
    std::string url;
    if (args.Kind() == Lifecycle::ExtendedActivationKind::Protocol) {
      auto uri = args.Data().as<winrt::Windows::ApplicationModel::Activation::IProtocolActivatedEventArgs>().Uri();
      const auto scheme = uri.SchemeName();
      if (scheme == L"lightning" || scheme == L"blixtwallet" || scheme == L"lnurlp" ||
          scheme == L"lnurlw" || scheme == L"lnurlc" || scheme == L"keyauth") {
        url = winrt::to_string(uri.RawUri());
        if (url.size() > 8192) url.clear();
      }
    }
    std::scoped_lock lock(mutex);
    if (!url.empty() && pending.size() < 32) pending.push_back(std::move(url));
    if (window) PostMessageW(window, wakeMessage, 0, 0);
  } catch (...) {
    OutputDebugStringW(L"Blixt: ignored invalid protocol activation.\n");
  }
}

LRESULT CALLBACK ActivationProc(HWND hwnd, UINT message, WPARAM wParam, LPARAM lParam,
    UINT_PTR, DWORD_PTR) noexcept {
  if (message == wakeMessage) {
    ShowWindow(hwnd, IsIconic(hwnd) ? SW_RESTORE : SW_SHOW);
    SetForegroundWindow(hwnd);
    std::scoped_lock lock(mutex);
    if (context) context.EmitJSEvent(L"RCTDeviceEventEmitter", L"BlixtURLAvailable");
    return 0;
  }
  if (message == WM_NCDESTROY) {
    std::scoped_lock lock(mutex);
    window = nullptr;
    RemoveWindowSubclass(hwnd, ActivationProc, 0);
  }
  return DefSubclassProc(hwnd, message, wParam, lParam);
}
}

bool RedirectActivation() {
  auto current = Lifecycle::AppInstance::GetCurrent();
  auto args = current.GetActivatedEventArgs();
  auto instance = Lifecycle::AppInstance::FindOrRegisterForKey(winrt::to_hstring(BuildConfig::appId));
  if (!instance.IsCurrent()) {
    AllowSetForegroundWindow(instance.ProcessId());
    winrt::handle done{CreateEventW(nullptr, TRUE, FALSE, nullptr)};
    winrt::check_bool(static_cast<bool>(done));
    std::exception_ptr error;
    std::thread redirect([&] {
      bool initialized = false;
      try {
        winrt::init_apartment(winrt::apartment_type::multi_threaded);
        initialized = true;
        instance.RedirectActivationToAsync(args).get();
      } catch (...) { error = std::current_exception(); }
      if (initialized) winrt::uninit_apartment();
      SetEvent(done.get());
    });
    // Keep the STA responsive to COM while the MTA completes redirection.
    HANDLE event = done.get();
    DWORD index{};
    const auto result = CoWaitForMultipleHandles(COWAIT_DISPATCH_CALLS | COWAIT_DISPATCH_WINDOW_MESSAGES,
        INFINITE, 1, &event, &index);
    redirect.join();
    winrt::check_hresult(result);
    if (error) std::rethrow_exception(error);
    return true;
  }
  current.Activated([](auto const &, auto const &activation) { Receive(activation); });
  Receive(args);
  return false;
}

void AttachActivationWindow(HWND hwnd) {
  winrt::check_bool(SetWindowSubclass(hwnd, ActivationProc, 0, 0));
  std::scoped_lock lock(mutex);
  window = hwnd;
}

REACT_MODULE(BlixtLinking, L"BlixtLinking")
struct BlixtLinking {
  REACT_INIT(Initialize)
  void Initialize(React::ReactContext const &value) noexcept {
    std::scoped_lock lock(mutex);
    context = value;
  }
  REACT_METHOD(getPendingURLs)
  void getPendingURLs(React::ReactPromise<std::vector<std::string>> promise) noexcept {
    std::vector<std::string> urls;
    {
      std::scoped_lock lock(mutex);
      urls.swap(pending);
    }
    promise.Resolve(std::move(urls));
  }
};
}
