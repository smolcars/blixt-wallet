#pragma once

#include <winrt/Microsoft.UI.Windowing.h>

namespace Blixt {
void ConfigureWindowShutdown(winrt::Microsoft::UI::Windowing::AppWindow const &window);
// Called on the UI thread; the shared JS setting is the only persisted state.
void SetPersistentModeEnabled(bool enabled);
}
