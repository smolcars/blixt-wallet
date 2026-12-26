#include "../BlixtWallet/LndShutdownState.h"
#include <iostream>
#include <stdexcept>

using State = Blixt::LndShutdownState;
using Action = State::Action;

void Require(bool condition, const char *message) {
  if (!condition) {
    throw std::runtime_error(message);
  }
}

int main() {
  State stopped;
  Require(stopped.RequestClose(true, 0) == Action::Close, "Already stopped must close immediately");
  State locked;
  Require(locked.RequestClose(false, 1) == Action::Close, "Locked/startup must close without StopDaemon");

  State running;
  Require(running.RequestClose(true, 1) == Action::Stop, "Unlocked close must request StopDaemon");
  Require(running.RequestClose(true, 1) == Action::Wait, "Repeated close must not issue duplicate RPCs");
  // Simulate an acknowledged RPC followed by a long cleanup. Neither elapsed
  // polling nor loss of RPC readiness permits killing the daemon.
  for (int i = 0; i < 1000; ++i) {
    Require(running.Poll(1, false) == Action::Wait, "RPC acknowledgement must not complete shutdown");
  }
  Require(running.RequestClose(false, 1) == Action::Wait, "Readiness changes must not bypass an in-flight shutdown");
  Require(running.Poll(0, false) == Action::Close, "Status zero must complete shutdown");

  State failed;
  Require(failed.RequestClose(true, 1) == Action::Stop, "Start first attempt");
  Require(failed.Poll(1, true) == Action::Wait, "RPC error must keep the window open");
  Require(failed.RequestClose(true, 1) == Action::Stop, "Closing again after error must retry");
  Require(failed.RequestClose(true, 1) == Action::Wait, "Retry must also reject duplicate close requests");
  Require(failed.Poll(0, true) == Action::Close, "Status zero wins even if RPC failed while LND stopped");

  std::cout << "LND shutdown state tests passed\n";
}
