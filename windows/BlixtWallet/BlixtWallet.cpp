// BlixtWallet.cpp : Defines the entry point for the application.
//
// When upgrading RNW, compare the Blixt sections with templates/cpp-app/windows/MyApp/MyApp.cpp.

#include "pch.h"
// Blixt build variant
#include "BlixtBuildConfig.g.h"
#include "BlixtWallet.h"
// BEGIN Blixt window integration
#include "WindowIcons.h"
#include "WindowBackground.h"
#include "DeepLinkActivation.h"
#include "WindowShutdown.h"
// END Blixt

#include "AutolinkedNativeModules.g.h"

#include "NativeModules.h"
// BEGIN Blixt native modules, DWM title bar and packaged fonts
#include "NativeSpeedloader.h"
#include "BlixtCamera.h"
#include <TurboModuleProvider.h>
#include <dwmapi.h>

#include <string>

namespace {
void StyleTitleBar(HWND window) noexcept {
  HIGHCONTRASTW contrast{sizeof(contrast)};
  if (SystemParametersInfoW(SPI_GETHIGHCONTRAST, sizeof(contrast), &contrast, 0) &&
      (contrast.dwFlags & HCF_HIGHCONTRASTON)) {
    return;
  }

  // AppWindowTitleBar color setters replace the native DPI-scaled caption buttons.
  const BOOL dark = TRUE;
  const COLORREF background = RGB(21, 19, 20);
  const COLORREF foreground = RGB(230, 230, 230);
  DwmSetWindowAttribute(window, DWMWA_USE_IMMERSIVE_DARK_MODE, &dark, sizeof(dark));
  if (SUCCEEDED(DwmSetWindowAttribute(window, DWMWA_CAPTION_COLOR, &background, sizeof(background)))) {
    DwmSetWindowAttribute(window, DWMWA_TEXT_COLOR, &foreground, sizeof(foreground));
  }
}

void RegisterPackagedFonts(const wchar_t *appDirectory) {
  std::wstring fontDirectory{appDirectory};
  fontDirectory.append(L"\\Assets\\");

  WIN32_FIND_DATAW findData{};
  const auto searchPattern{fontDirectory + L"*.ttf"};
  const auto findHandle{FindFirstFileW(searchPattern.c_str(), &findData)};
  if (findHandle == INVALID_HANDLE_VALUE) {
    return;
  }

  do {
    if ((findData.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) == 0) {
      const auto fontPath{fontDirectory + findData.cFileName};
      AddFontResourceW(fontPath.c_str());
    }
  } while (FindNextFileW(findHandle, &findData));

  FindClose(findHandle);
}
} // namespace
// END Blixt

// A PackageProvider containing any turbo modules you define within this app project
struct CompReactPackageProvider
    : winrt::implements<CompReactPackageProvider, winrt::Microsoft::ReactNative::IReactPackageProvider> {
 public: // IReactPackageProvider
  void CreatePackage(winrt::Microsoft::ReactNative::IReactPackageBuilder const &packageBuilder) noexcept {
    AddAttributedModules(packageBuilder, true);
    // BEGIN Blixt camera and Speedloader registration
    Blixt::RegisterCameraPreview(packageBuilder);
    winrt::Microsoft::ReactNative::AddTurboModuleProvider<facebook::react::NativeSpeedloaderModule>(
        packageBuilder, L"NativeSpeedloader");
    // END Blixt
  }
};

// The entry point of the Win32 application
_Use_decl_annotations_ int CALLBACK WinMain(HINSTANCE, HINSTANCE, PSTR /* commandLine */, int showCmd) {
  // BEGIN Blixt single-instance activation. Redirect before creating UI/LND.
  winrt::init_apartment(winrt::apartment_type::single_threaded);
  try {
    if (Blixt::RedirectActivation()) return 0;
  } catch (...) {
    MessageBoxW(nullptr, L"Could not activate Blixt Wallet. Please try again.", L"Blixt Wallet", MB_OK | MB_ICONERROR);
    return 1;
  }
  // END Blixt

  // Enable per monitor DPI scaling
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

  // Find the path hosting the app exe file
  WCHAR appDirectory[MAX_PATH];
  GetModuleFileNameW(NULL, appDirectory, MAX_PATH);
  PathCchRemoveFileSpec(appDirectory, MAX_PATH);

  // BEGIN Blixt font registration
  // Fabric resolves fontFamily through DirectWrite's process font collection.
  RegisterPackagedFonts(appDirectory);
  // END Blixt

  // Create a ReactNativeWin32App with the ReactNativeAppBuilder
  auto reactNativeWin32App{winrt::Microsoft::ReactNative::ReactNativeAppBuilder().Build()};

  // Configure the initial InstanceSettings for the app's ReactNativeHost
  auto settings{reactNativeWin32App.ReactNativeHost().InstanceSettings()};
  // Blixt HTTP user agent
  winrt::Microsoft::ReactNative::HttpSettings::SetDefaultUserAgent(settings, L"BlixtWallet/0.9.0");
  // Register any autolinked native modules
  RegisterAutolinkedNativeModulePackages(settings.PackageProviders());
  // Register any native modules defined within this app project
  settings.PackageProviders().Append(winrt::make<CompReactPackageProvider>());

  // When loading the JS bundle from a file (not Metro):
  // Set the path (on disk) where the .bundle file is located
  settings.BundleRootPath(std::wstring(L"file://").append(appDirectory).append(L"\\Bundle\\").c_str());

  // Set the name of the bundle file (without the .bundle extension)
  settings.JavaScriptBundleFile(L"index.windows");

  // JS entry file to use when loading from Metro
  settings.DebugBundlePath(L"index");

#if BUNDLE
  // Disable hot reload - bundle will be loaded from the prebuilt bundle file.
  settings.UseFastRefresh(false);
#else
  // Enable hot reload - load the JS bundle from Metro.
  settings.UseFastRefresh(true);
#endif
#if _DEBUG
  // For Debug builds
  // Enable Direct Debugging of JS
  settings.UseDirectDebugger(true);
  // Enable the Developer Menu
  settings.UseDeveloperSupport(true);
#else
  // For Release builds:
  // Disable Direct Debugging of JS
  settings.UseDirectDebugger(false);
  // Disable the Developer Menu
  settings.UseDeveloperSupport(false);
#endif

  // Get the AppWindow so we can configure its initial title and size
  auto appWindow{reactNativeWin32App.AppWindow()};
  // BEGIN Blixt window setup (replaces the RNW template's title and size)
  const auto hwnd = winrt::Microsoft::UI::GetWindowFromWindowId(appWindow.Id());
  Blixt::AttachActivationWindow(hwnd);
  Blixt::WindowBackground background{hwnd};
  appWindow.Title(winrt::to_hstring(Blixt::BuildConfig::title));
  StyleTitleBar(hwnd);
  appWindow.Resize({1280, 1000});
  // Keep the DPI-aware icons alive through the event loop in Start().
  Blixt::WindowIcons icons{hwnd};
  Blixt::ConfigureWindowShutdown(appWindow);
  // END Blixt

  // Get the ReactViewOptions so we can set the initial RN component to load
  auto viewOptions{reactNativeWin32App.ReactViewOptions()};
  viewOptions.ComponentName(L"BlixtWallet");

  // Start the app
  reactNativeWin32App.Start();
}
