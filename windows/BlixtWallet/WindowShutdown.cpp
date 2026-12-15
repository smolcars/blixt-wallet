#include "pch.h"
#include "WindowShutdown.h"
#include "LndShutdownState.h"
#include "BlixtTools.h"
#include "PersistentWindow.h"
#include "resource.h"
#include "../../node_modules/react-native-turbo-lnd/cpp/liblnd_windows/liblnd.h"

#include <atomic>
#include <chrono>
#include <memory>
#include <mutex>

namespace Blixt {
namespace {
struct ShutdownSettings {
  bool rpcReady{false};
  winrt::hstring stoppingTitle;
  winrt::hstring slowTitle;
  winrt::hstring failedTitle;
};
std::mutex settingsMutex;
ShutdownSettings settings;
std::weak_ptr<PersistentWindow> persistentWindow;

void Log(const char *message) noexcept {
  BlixtTools logger;
  logger.log("i", "WindowShutdown", message);
}

struct StopResult {
  std::atomic_bool failed{false};
};

// The callback owns its shared_ptr copy until liblnd completes the RPC. The
// window/timer may disappear first, without leaving a dangling callback target.
void OnStopped(void *context, const char *, int) noexcept {
  std::unique_ptr<std::shared_ptr<StopResult>> result(static_cast<std::shared_ptr<StopResult> *>(context));
  Log("stopDaemon acknowledged; waiting for getStatus=0");
}

void OnStopError(void *context, const char *) noexcept {
  std::unique_ptr<std::shared_ptr<StopResult>> result(static_cast<std::shared_ptr<StopResult> *>(context));
  (*result)->failed = true;
  Log("stopDaemon failed; keeping window open until getStatus=0 or another close retries");
}

class WindowShutdown : public std::enable_shared_from_this<WindowShutdown> {
public:
  explicit WindowShutdown(winrt::Microsoft::UI::Windowing::AppWindow const &window)
      : m_window(window), m_timer(winrt::Microsoft::UI::Dispatching::DispatcherQueue::GetForCurrentThread().CreateTimer()) {
    m_timer.Interval(std::chrono::milliseconds(250));
  }

  void Attach() {
    // LoadIconMetric imports comctl32 ordinal 380, which requires a v6 manifest.
    // RNW's host does not opt into that activation context; use user32 instead.
    const auto icon = static_cast<HICON>(LoadImageW(GetModuleHandleW(nullptr),
        MAKEINTRESOURCEW(IDI_TRAY), IMAGE_ICON, GetSystemMetrics(SM_CXSMICON),
        GetSystemMetrics(SM_CYSMICON), LR_DEFAULTCOLOR));
    m_tray = PersistentWindow::Attach(winrt::Microsoft::UI::GetWindowFromWindowId(m_window.Id()), icon);
    persistentWindow = m_tray;
    // Closing owns this controller for the window lifetime; the timer uses a
    // weak reference and is stopped when the window is destroyed.
    m_closingToken = m_window.Closing([self = shared_from_this()](auto const &, auto const &args) { self->OnClosing(args); });
    m_window.Destroying([weak = weak_from_this()](auto const &, auto const &) {
      if (auto self = weak.lock()) {
        self->m_timer.Stop();
        if (self->m_tray) self->m_tray->Detach();
        self->m_window.Closing(self->m_closingToken);
      }
    });
    m_timer.Tick([weak = weak_from_this()](auto const &, auto const &) {
      if (auto self = weak.lock()) {
        self->Poll();
      }
    });
  }

private:
  void OnClosing(winrt::Microsoft::UI::Windowing::AppWindowClosingEventArgs const &args) {
    if (!m_exiting && m_tray && m_tray->TryHideOnClose()) {
      args.Cancel(true);
      Log("Persistent Mode: hiding window; keeping React and LND running");
      return;
    }
    // Once Quit starts, subsequent closes retry/wait for shutdown, never hide.
    m_exiting = true;
    {
      std::lock_guard lock(settingsMutex);
      m_settings = settings;
    }
    const auto action = m_state.RequestClose(m_settings.rpcReady, ::getStatus());
    if (action == LndShutdownState::Action::Close) {
      Log("Allowing window close: LND stopped or RPC not ready");
      return;
    }
    args.Cancel(true);
    if (action == LndShutdownState::Action::Wait) {
      return;
    }

    m_window.Title(m_settings.stoppingTitle);
    m_started = std::chrono::steady_clock::now();
    m_result = std::make_shared<StopResult>();
    auto context = new std::shared_ptr<StopResult>(m_result);
    CCallback callback{OnStopped, OnStopError, reinterpret_cast<uintptr_t>(context), reinterpret_cast<uintptr_t>(context)};
    m_timer.Start();
    Log("Window close deferred; requesting stopDaemon");
    // Empty protobuf StopRequest. liblnd dispatches this asynchronously.
    char request{};
    ::stopDaemon(&request, 0, callback);
  }

  void Poll() {
    const bool failed = m_result->failed.load();
    if (m_state.Poll(::getStatus(), failed) == LndShutdownState::Action::Close) {
      m_timer.Stop();
      Log("getStatus=0; closing window after LND shutdown");
      // Destroy bypasses Closing, then RNW unloads React and exits normally.
      m_window.Destroy();
    } else if (failed) {
      m_window.Title(m_settings.failedTitle);
    } else if (std::chrono::steady_clock::now() - m_started >= std::chrono::seconds(15)) {
      // A slow shutdown is never interpreted as permission to kill LND.
      m_window.Title(m_settings.slowTitle);
    }
  }

  winrt::Microsoft::UI::Windowing::AppWindow m_window;
  winrt::Microsoft::UI::Dispatching::DispatcherQueueTimer m_timer;
  winrt::event_token m_closingToken{};
  LndShutdownState m_state;
  std::shared_ptr<PersistentWindow> m_tray;
  bool m_exiting{false};
  ShutdownSettings m_settings;
  std::shared_ptr<StopResult> m_result;
  std::chrono::steady_clock::time_point m_started;
};
} // namespace

// Windows lifecycle wiring only; the shared LndMobileTools contract stays intact.
REACT_TURBO_MODULE(WindowsLifecycle, L"WindowsLifecycle")
struct WindowsLifecycle {
  REACT_SYNC_METHOD(setLndRpcReady)
  bool setLndRpcReady(bool ready, std::string stoppingTitle, std::string slowTitle, std::string failedTitle) noexcept {
    std::lock_guard lock(settingsMutex);
    settings = {ready, winrt::to_hstring(stoppingTitle), winrt::to_hstring(slowTitle), winrt::to_hstring(failedTitle)};
    return true;
  }
};

void ConfigureWindowShutdown(winrt::Microsoft::UI::Windowing::AppWindow const &window) {
  std::make_shared<WindowShutdown>(window)->Attach();
}

void SetPersistentModeEnabled(bool enabled) {
  if (auto window = persistentWindow.lock()) window->SetEnabled(enabled);
}
} // namespace Blixt
