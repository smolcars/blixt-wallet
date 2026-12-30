#pragma once

#include <windows.h>
#include <windowsx.h>
#include <commctrl.h>
#include <shellapi.h>
#include <memory>

namespace Blixt {
// UI-thread-only tray behavior, with no storage or LND calls. Quit posts
// WM_CLOSE so the existing shutdown controller remains in charge.
class PersistentWindow : public std::enable_shared_from_this<PersistentWindow> {
public:
  enum Command : UINT { OpenCommand = 0xB110, QuitCommand = 0xB111 };
  static std::shared_ptr<PersistentWindow> Attach(HWND window, HICON ownedIcon) {
    auto self = std::shared_ptr<PersistentWindow>(new PersistentWindow(window, ownedIcon));
    if (!SetWindowSubclass(window, WindowProc, SubclassId, reinterpret_cast<DWORD_PTR>(self.get())))
      return nullptr;
    return self;
  }
  ~PersistentWindow() { Detach(); }

  void SetEnabled(bool enabled) {
    if (!m_window || m_enabled == enabled) return;
    m_enabled = enabled;
    if (enabled) {
      if (!AddIcon()) Show();
    } else {
      // Restore the wallet before removing its only way back from the tray.
      Show();
      RemoveIcon();
    }
  }

  bool TryHideOnClose() {
    if (!m_enabled || m_quitting || !m_window) return false;
    if (m_added || AddIcon()) {
      ShowWindow(m_window, SW_HIDE);
    } else {
      // An unavailable notification area must never strand a hidden wallet.
      OutputDebugStringW(L"Blixt: cannot add tray icon; keeping wallet visible.\n");
      Show();
    }
    return true;
  }

  void Show() {
    if (!m_window) return;
    ShowWindow(m_window, IsIconic(m_window) ? SW_RESTORE : SW_SHOW);
    SetForegroundWindow(m_window);
  }

  void Detach() noexcept {
    RemoveIcon();
    if (m_window) RemoveWindowSubclass(m_window, WindowProc, SubclassId);
    m_window = nullptr;
    if (m_icon) DestroyIcon(m_icon);
    m_icon = nullptr;
  }

private:
  static constexpr UINT_PTR SubclassId = 0x424c4958;
  static constexpr UINT IconId = 1;
  PersistentWindow(HWND window, HICON icon) : m_window(window), m_icon(icon) {}

  static UINT CallbackMessage() {
    static const auto message = RegisterWindowMessageW(L"BlixtWallet.TrayCallback");
    return message;
  }
  static UINT TaskbarCreatedMessage() {
    static const auto message = RegisterWindowMessageW(L"TaskbarCreated");
    return message;
  }

  NOTIFYICONDATAW IconData() const noexcept {
    NOTIFYICONDATAW data{};
    data.cbSize = sizeof(data);
    data.hWnd = m_window;
    data.uID = IconId;
    return data;
  }

  bool AddIcon() {
    if (!m_window || !m_icon) return false;
    auto data = IconData();
    data.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP;
    data.uCallbackMessage = CallbackMessage();
    data.hIcon = m_icon;
    wcscpy_s(data.szTip, L"Blixt Wallet");
    m_added = Shell_NotifyIconW(NIM_ADD, &data) != FALSE;
    if (m_added) {
      data.uVersion = NOTIFYICON_VERSION_4;
      m_version4 = Shell_NotifyIconW(NIM_SETVERSION, &data) != FALSE;
    }
    return m_added;
  }

  void RemoveIcon() noexcept {
    if (m_added) {
      auto data = IconData();
      Shell_NotifyIconW(NIM_DELETE, &data);
    }
    m_added = false;
  }

  void ContextMenu(POINT point) {
    const auto menu = CreatePopupMenu();
    if (!menu) return;
    AppendMenuW(menu, MF_STRING, OpenCommand, L"Open Blixt Wallet");
    AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
    AppendMenuW(menu, MF_STRING, QuitCommand, L"Quit Blixt Wallet");
    SetMenuDefaultItem(menu, OpenCommand, FALSE);
    SetForegroundWindow(m_window);
    const auto command = TrackPopupMenuEx(menu, TPM_RETURNCMD | TPM_RIGHTBUTTON,
        point.x, point.y, m_window, nullptr);
    DestroyMenu(menu);
    if (!m_window) return; // Shutdown can run inside the menu's message loop.
    PostMessageW(m_window, WM_NULL, 0, 0);
    if (command) PostMessageW(m_window, WM_COMMAND, command, 0);
  }

  static LRESULT CALLBACK WindowProc(HWND window, UINT message, WPARAM wParam,
      LPARAM lParam, UINT_PTR, DWORD_PTR data) noexcept {
    // A popup menu pumps messages; retain the object if its owner is destroyed.
    auto self = reinterpret_cast<PersistentWindow *>(data)->shared_from_this();
    try {
      if (message == TaskbarCreatedMessage()) {
        self->m_added = false;
        if (self->m_enabled && !self->AddIcon()) self->Show();
      } else if (message == CallbackMessage()) {
        const auto event = self->m_version4 ? LOWORD(lParam) : static_cast<UINT>(lParam);
        if (event == NIN_SELECT || event == NIN_KEYSELECT ||
            (!self->m_version4 && event == WM_LBUTTONUP)) {
          self->Show();
        } else if (event == WM_CONTEXTMENU || (!self->m_version4 && event == WM_RBUTTONUP)) {
          POINT point{GET_X_LPARAM(wParam), GET_Y_LPARAM(wParam)};
          if (!self->m_version4 || (point.x == -1 && point.y == -1)) GetCursorPos(&point);
          self->ContextMenu(point);
        }
        return 0;
      } else if (message == WM_COMMAND && lParam == 0 &&
          (LOWORD(wParam) == OpenCommand || LOWORD(wParam) == QuitCommand)) {
        self->Show();
        if (LOWORD(wParam) == QuitCommand) {
          self->m_quitting = true;
          PostMessageW(window, WM_CLOSE, 0, 0);
        }
        return 0;
      } else if (message == WM_NCDESTROY) {
        self->Detach();
      }
    } catch (...) {
      OutputDebugStringW(L"Blixt: tray operation failed.\n");
      self->Show();
    }
    return DefSubclassProc(window, message, wParam, lParam);
  }

  HWND m_window{};
  HICON m_icon{};
  bool m_enabled{}, m_added{}, m_version4{}, m_quitting{};
};
} // namespace Blixt
