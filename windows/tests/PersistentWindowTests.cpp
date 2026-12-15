#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include "../BlixtWallet/PersistentWindow.h"
#include <iostream>
#include <stdexcept>

using Blixt::PersistentWindow;
std::shared_ptr<PersistentWindow> tray;
int shutdownRequests{};

void Require(bool condition, const char *message) {
  if (!condition) throw std::runtime_error(message);
}

LRESULT CALLBACK TestWindowProc(HWND window, UINT message, WPARAM wParam, LPARAM lParam) {
  if (message == WM_CLOSE) {
    if (!tray->TryHideOnClose()) ++shutdownRequests;
    return 0; // Stand in for asynchronous LND shutdown; don't destroy yet.
  }
  return DefWindowProcW(window, message, wParam, lParam);
}

bool HasTrayIcon(HWND window) {
  NOTIFYICONIDENTIFIER id{sizeof(id)};
  id.hWnd = window;
  id.uID = 1;
  RECT rect{};
  return SUCCEEDED(Shell_NotifyIconGetRect(&id, &rect));
}

void Pump() {
  MSG message{};
  while (PeekMessageW(&message, nullptr, 0, 0, PM_REMOVE)) {
    TranslateMessage(&message);
    DispatchMessageW(&message);
  }
}

int wmain(int argc, wchar_t *argv[]) {
  Require(argc == 2, "Pass the production tray ICO path");
  const auto trayIcon = static_cast<HICON>(LoadImageW(nullptr, argv[1], IMAGE_ICON,
      GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), LR_LOADFROMFILE));
  Require(trayIcon != nullptr, "Load production Blixt tray artwork");
  WNDCLASSW cls{};
  cls.lpfnWndProc = TestWindowProc;
  cls.hInstance = GetModuleHandleW(nullptr);
  cls.lpszClassName = L"BlixtPersistentWindowTest";
  Require(RegisterClassW(&cls) != 0, "Register test window");
  const auto window = CreateWindowW(cls.lpszClassName, L"Blixt tray lifecycle test",
      WS_OVERLAPPEDWINDOW, 0, 0, 320, 200, nullptr, nullptr, cls.hInstance, nullptr);
  Require(window != nullptr, "Create test window");
  tray = PersistentWindow::Attach(window, trayIcon);
  Require(tray != nullptr, "Attach tray controller");
  ShowWindow(window, SW_SHOWNOACTIVATE);
  Require(!HasTrayIcon(window), "Tray must default off");
  SendMessageW(window, WM_CLOSE, 0, 0);
  Require(shutdownRequests == 1, "Disabled close must reach shutdown");

  tray->SetEnabled(true);
  Require(HasTrayIcon(window), "Enabled mode must register a shell icon");
  SendMessageW(window, WM_CLOSE, 0, 0);
  Require(!IsWindowVisible(window) && shutdownRequests == 1, "Enabled close must hide without shutdown");
  SendMessageW(window, RegisterWindowMessageW(L"BlixtWallet.TrayCallback"), 0, MAKELPARAM(NIN_KEYSELECT, 1));
  Require(IsWindowVisible(window), "Keyboard tray activation must restore the wallet");
  SendMessageW(window, WM_CLOSE, 0, 0);
  SendMessageW(window, WM_COMMAND, PersistentWindow::OpenCommand, 0);
  Require(IsWindowVisible(window), "Open menu action must restore the wallet");
  SendMessageW(window, WM_CLOSE, 0, 0);
  tray->SetEnabled(false);
  Require(IsWindowVisible(window) && !HasTrayIcon(window), "Disabling hidden mode must restore before removing icon");

  tray->SetEnabled(true);
  NOTIFYICONDATAW icon{sizeof(icon)};
  icon.hWnd = window; icon.uID = 1;
  Shell_NotifyIconW(NIM_DELETE, &icon);
  SendMessageW(window, RegisterWindowMessageW(L"TaskbarCreated"), 0, 0);
  Require(HasTrayIcon(window), "Tray icon must recover after Explorer recreation");
  SendMessageW(window, WM_CLOSE, 0, 0);
  SendMessageW(window, WM_COMMAND, PersistentWindow::QuitCommand, 0);
  Pump();
  Require(shutdownRequests == 2 && IsWindowVisible(window), "Quit must reach shutdown even while persistent mode is enabled");
  SendMessageW(window, WM_CLOSE, 0, 0);
  Require(shutdownRequests == 3, "Shutdown retry must never hide again");
  DestroyWindow(window);
  Require(!HasTrayIcon(window), "Destroy must remove tray icon");
  tray.reset();

  const auto noIconWindow = CreateWindowW(cls.lpszClassName, L"Blixt tray failure test",
      WS_OVERLAPPEDWINDOW, 0, 0, 320, 200, nullptr, nullptr, cls.hInstance, nullptr);
  tray = PersistentWindow::Attach(noIconWindow, nullptr);
  tray->SetEnabled(true);
  SendMessageW(noIconWindow, WM_CLOSE, 0, 0);
  Require(IsWindowVisible(noIconWindow), "Failed icon registration must not hide the wallet");
  DestroyWindow(noIconWindow);
  tray.reset();
  UnregisterClassW(cls.lpszClassName, cls.hInstance);
  std::cout << "Windows tray lifecycle tests passed\n";
}
