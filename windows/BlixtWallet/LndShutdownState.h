#pragma once

namespace Blixt {
// All decisions run on the window's UI thread. A successful StopDaemon RPC
// merely acknowledges the request; only getStatus() == 0 completes shutdown.
class LndShutdownState {
public:
  enum class Action { Close, Stop, Wait };

  Action RequestClose(bool rpcReady, int status) noexcept {
    if (status == 0) {
      return Action::Close;
    }
    if (m_waiting && !m_failed) {
      return Action::Wait;
    }
    if (!m_waiting && !rpcReady) {
      return Action::Close;
    }
    m_waiting = true;
    m_failed = false;
    return Action::Stop;
  }

  Action Poll(int status, bool stopFailed) noexcept {
    m_failed = stopFailed;
    return status == 0 ? Action::Close : Action::Wait;
  }

private:
  bool m_waiting{false};
  bool m_failed{false};
};
} // namespace Blixt
