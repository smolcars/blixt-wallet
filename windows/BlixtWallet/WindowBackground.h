#pragma once

#include <windows.h>
#include <commctrl.h>

namespace Blixt {
// Paint newly exposed client pixels while Fabric catches up during live resize.
// Use a per-window subclass, not a shared window-class brush or caption styling.
class WindowBackground {
public:
  explicit WindowBackground(HWND window) : m_window(window) {
    SetWindowSubclass(window, WindowProc, 0, reinterpret_cast<DWORD_PTR>(this));
  }
  WindowBackground(const WindowBackground &) = delete;
  WindowBackground &operator=(const WindowBackground &) = delete;
  ~WindowBackground() {
    if (m_window) RemoveWindowSubclass(m_window, WindowProc, 0);
  }

private:
  static LRESULT CALLBACK WindowProc(HWND window, UINT message, WPARAM wParam,
      LPARAM lParam, UINT_PTR, DWORD_PTR data) noexcept {
    auto &self = *reinterpret_cast<WindowBackground *>(data);
    if (message == WM_ERASEBKGND && wParam) {
      RECT client{};
      if (GetClientRect(window, &client)) {
        const auto dc = reinterpret_cast<HDC>(wParam);
        const auto previous = SetDCBrushColor(dc, RGB(21, 19, 20)); // blixtTheme.dark
        const auto filled = FillRect(dc, &client, static_cast<HBRUSH>(GetStockObject(DC_BRUSH)));
        SetDCBrushColor(dc, previous);
        if (filled) return 1;
      }
    }
    if (message == WM_NCDESTROY) {
      RemoveWindowSubclass(window, WindowProc, 0);
      self.m_window = nullptr;
    }
    return DefSubclassProc(window, message, wParam, lParam);
  }
  HWND m_window{};
};
} // namespace Blixt
