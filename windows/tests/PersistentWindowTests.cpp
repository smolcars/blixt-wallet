#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include "../BlixtWallet/PersistentWindow.h"
#include "../BlixtWallet/WindowIcons.h"
#include "../BlixtWallet/WindowBackground.h"
#include <iostream>
#include <stdexcept>

using Blixt::PersistentWindow;
std::shared_ptr<PersistentWindow> tray;
int shutdownRequests{};

void Require(bool condition, const char *message) {
  if (!condition) throw std::runtime_error(message);
}

LRESULT CALLBACK TestWindowProc(HWND window, UINT message, WPARAM wParam, LPARAM lParam) {
  if (message == WM_DPICHANGED) return 0; // Simulate monitor changes without resizing the test window.
  if (message == WM_CLOSE) {
    if (!tray->TryHideOnClose()) ++shutdownRequests;
    return 0; // Stand in for asynchronous LND shutdown; don't destroy yet.
  }
  return DefWindowProcW(window, message, wParam, lParam);
}

HICON WindowIcon(HWND window, WPARAM slot) {
  return reinterpret_cast<HICON>(SendMessageW(window, WM_GETICON, slot, 0));
}

void RequireSize(HICON icon, int expected) {
  ICONINFO info{};
  Require(GetIconInfo(icon, &info) != FALSE, "Read window icon");
  BITMAP bitmap{};
  const auto bytes = GetObjectW(info.hbmColor, sizeof(bitmap), &bitmap);
  DeleteObject(info.hbmColor);
  DeleteObject(info.hbmMask);
  Require(bytes && bitmap.bmWidth == expected && bitmap.bmHeight == expected, "Unexpected window icon size");
}

void CheckWindowIcons(HWND window) {
  const auto large = WindowIcon(window, ICON_BIG);
  RequireSize(large, 256);
  const auto initialDpi = GetDpiForWindow(window);
  RequireSize(WindowIcon(window, ICON_SMALL), GetSystemMetricsForDpi(SM_CXSMICON, initialDpi));
  for (const auto dpi : {96u, 106u, 120u, 144u, 192u, 288u, initialDpi}) {
    SendMessageW(window, WM_DPICHANGED, MAKEWPARAM(dpi, dpi), 0);
    RequireSize(WindowIcon(window, ICON_SMALL), GetSystemMetricsForDpi(SM_CXSMICON, dpi));
    Require(WindowIcon(window, ICON_BIG) == large, "Caption DPI changes must preserve the shell icon");
  }
}

bool HasTrayIcon(HWND window) {
  NOTIFYICONIDENTIFIER id{sizeof(id)};
  id.hWnd = window;
  id.uID = 1;
  RECT rect{};
  return SUCCEEDED(Shell_NotifyIconGetRect(&id, &rect));
}

void CheckResizeBackground(HWND window) {
  const auto dc = CreateCompatibleDC(nullptr);
  BITMAPINFO info{};
  info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
  info.bmiHeader.biWidth = 800;
  info.bmiHeader.biHeight = -600;
  info.bmiHeader.biPlanes = 1;
  info.bmiHeader.biBitCount = 32;
  void *pixels{};
  const auto bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &pixels, nullptr, 0);
  Require(dc && bitmap, "Create resize paint surface");
  const auto oldBitmap = SelectObject(dc, bitmap);
  {
    Blixt::WindowBackground background{window};
    for (const int width : {320, 640, 400}) {
      SetWindowPos(window, nullptr, 0, 0, width, 480, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
      RECT full{0, 0, 800, 600};
      FillRect(dc, &full, static_cast<HBRUSH>(GetStockObject(WHITE_BRUSH)));
      SetDCBrushColor(dc, RGB(1, 2, 3));
      Require(SendMessageW(window, WM_ERASEBKGND, reinterpret_cast<WPARAM>(dc), 0) == 1,
          "Background erase must be handled");
      RECT client{};
      GetClientRect(window, &client);
      Require(GetPixel(dc, client.right - 1, client.bottom - 1) == RGB(21, 19, 20),
          "Newly exposed resize area must be dark");
      Require(GetPixel(dc, client.right + 1, client.bottom + 1) == RGB(255, 255, 255),
          "Background must paint only the client area");
      Require(GetDCBrushColor(dc) == RGB(1, 2, 3), "Restore caller DC state");
    }
  }
  SendMessageW(window, WM_ERASEBKGND, reinterpret_cast<WPARAM>(dc), 0);
  Require(GetPixel(dc, 0, 0) == RGB(255, 255, 255), "Detach must restore default background painting");
  SelectObject(dc, oldBitmap);
  DeleteObject(bitmap);
  DeleteDC(dc);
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
  cls.hbrBackground = static_cast<HBRUSH>(GetStockObject(WHITE_BRUSH));
  Require(RegisterClassW(&cls) != 0, "Register test window");
  const auto window = CreateWindowW(cls.lpszClassName, L"Blixt tray lifecycle test",
      WS_OVERLAPPEDWINDOW, 0, 0, 320, 200, nullptr, nullptr, cls.hInstance, nullptr);
  Require(window != nullptr, "Create test window");
  CheckResizeBackground(window);
  Blixt::WindowBackground background{window};
  Blixt::WindowIcons icons{window};
  tray = PersistentWindow::Attach(window, trayIcon);
  Require(tray != nullptr, "Attach tray controller");
  CheckWindowIcons(window);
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
  std::cout << "Windows background, icon and tray lifecycle tests passed\n";
}
