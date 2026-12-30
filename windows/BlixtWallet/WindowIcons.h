#pragma once

#include <windows.h>
#include <commctrl.h>
#include "resource.h"

namespace Blixt {
// The native caption and shell need different HICONs. AppWindow::SetIcon
// gives both slots the same bitmap, which loses the bolt at caption size.
class WindowIcons {
public:
  explicit WindowIcons(HWND window) : m_window(window) {
    m_large = Load(IDI_ICON1, 256, 256);
    if (m_large) SendMessageW(window, WM_SETICON, ICON_BIG, reinterpret_cast<LPARAM>(m_large));
    SetCaptionIcon(GetDpiForWindow(window));
    SetWindowSubclass(window, WindowProc, 0, reinterpret_cast<DWORD_PTR>(this));
  }

  WindowIcons(const WindowIcons &) = delete;
  WindowIcons &operator=(const WindowIcons &) = delete;

  ~WindowIcons() {
    if (m_window) {
      RemoveWindowSubclass(m_window, WindowProc, 0);
      if (m_caption) SendMessageW(m_window, WM_SETICON, ICON_SMALL, 0);
      if (m_large) SendMessageW(m_window, WM_SETICON, ICON_BIG, 0);
    }
    if (m_caption) DestroyIcon(m_caption);
    if (m_large) DestroyIcon(m_large);
  }

private:
  static HICON Load(WORD resource, int width, int height) noexcept {
    return static_cast<HICON>(LoadImageW(GetModuleHandleW(nullptr), MAKEINTRESOURCEW(resource),
        IMAGE_ICON, width, height, LR_DEFAULTCOLOR));
  }

  void SetCaptionIcon(UINT dpi) noexcept {
    const auto icon = Load(IDI_TITLEBAR, GetSystemMetricsForDpi(SM_CXSMICON, dpi),
        GetSystemMetricsForDpi(SM_CYSMICON, dpi));
    if (!icon) return;
    SendMessageW(m_window, WM_SETICON, ICON_SMALL, reinterpret_cast<LPARAM>(icon));
    if (m_caption) DestroyIcon(m_caption);
    m_caption = icon;
  }

  static LRESULT CALLBACK WindowProc(HWND window, UINT message, WPARAM wParam,
      LPARAM lParam, UINT_PTR, DWORD_PTR data) noexcept {
    auto &self = *reinterpret_cast<WindowIcons *>(data);
    if (message == WM_NCDESTROY) {
      RemoveWindowSubclass(window, WindowProc, 0);
      self.m_window = nullptr;
    }
    const auto result = DefSubclassProc(window, message, wParam, lParam);
    if (message == WM_DPICHANGED && self.m_window) self.SetCaptionIcon(HIWORD(wParam));
    return result;
  }

  HWND m_window{};
  HICON m_large{};
  HICON m_caption{};
};
} // namespace Blixt
