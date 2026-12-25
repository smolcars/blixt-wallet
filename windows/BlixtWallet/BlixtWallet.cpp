// BlixtWallet.cpp : Defines the entry point for the application.
//

#include "pch.h"
#include "BlixtBuildConfig.g.h"
#include "BlixtWallet.h"
#include "WindowShutdown.h"

#include "AutolinkedNativeModules.g.h"

#include "NativeModules.h"
#include "NativeSpeedloader.h"
#include "BlixtCamera.h"
#include <TurboModuleProvider.h>
#include <winrt/Windows.UI.h>

#include <string>

namespace {
void StyleTitleBar(winrt::Microsoft::UI::Windowing::AppWindow const &window) {
  if (!winrt::Microsoft::UI::Windowing::AppWindowTitleBar::IsCustomizationSupported()) {
    return;
  }
  const auto bar = window.TitleBar();
  // Match blixtTheme.dark while keeping the system caption controls and drag area.
  const winrt::Windows::UI::Color background{255, 21, 19, 20};
  const winrt::Windows::UI::Color foreground{255, 230, 230, 230};
  const winrt::Windows::UI::Color inactive{255, 160, 160, 160};
  bar.BackgroundColor(background);
  bar.ForegroundColor(foreground);
  bar.ButtonBackgroundColor(background);
  bar.ButtonForegroundColor(foreground);
  bar.ButtonHoverBackgroundColor(winrt::Windows::UI::Color{255, 55, 53, 54});
  bar.ButtonHoverForegroundColor(foreground);
  bar.ButtonPressedBackgroundColor(winrt::Windows::UI::Color{255, 75, 73, 74});
  bar.ButtonPressedForegroundColor(foreground);
  bar.InactiveBackgroundColor(background);
  bar.InactiveForegroundColor(inactive);
  bar.ButtonInactiveBackgroundColor(background);
  bar.ButtonInactiveForegroundColor(inactive);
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

// A PackageProvider containing any turbo modules you define within this app project
struct CompReactPackageProvider
    : winrt::implements<CompReactPackageProvider, winrt::Microsoft::ReactNative::IReactPackageProvider> {
 public: // IReactPackageProvider
  void CreatePackage(winrt::Microsoft::ReactNative::IReactPackageBuilder const &packageBuilder) noexcept {
    AddAttributedModules(packageBuilder, true);
    Blixt::RegisterCameraPreview(packageBuilder);
    winrt::Microsoft::ReactNative::AddTurboModuleProvider<facebook::react::NativeSpeedloaderModule>(
        packageBuilder, L"NativeSpeedloader");
  }
};

// The entry point of the Win32 application
_Use_decl_annotations_ int CALLBACK WinMain(HINSTANCE instance, HINSTANCE, PSTR /* commandLine */, int showCmd) {
  // Initialize WinRT
  winrt::init_apartment(winrt::apartment_type::single_threaded);

  // Enable per monitor DPI scaling
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

  // Find the path hosting the app exe file
  WCHAR appDirectory[MAX_PATH];
  GetModuleFileNameW(NULL, appDirectory, MAX_PATH);
  PathCchRemoveFileSpec(appDirectory, MAX_PATH);

  // Fabric resolves fontFamily through DirectWrite's process font collection.
  RegisterPackagedFonts(appDirectory);

  // Create a ReactNativeWin32App with the ReactNativeAppBuilder
  auto reactNativeWin32App{winrt::Microsoft::ReactNative::ReactNativeAppBuilder().Build()};

  // Configure the initial InstanceSettings for the app's ReactNativeHost
  auto settings{reactNativeWin32App.ReactNativeHost().InstanceSettings()};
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
  appWindow.Title(winrt::to_hstring(Blixt::BuildConfig::title));
  StyleTitleBar(appWindow);
  appWindow.Resize({1280, 1000});
  Blixt::ConfigureWindowShutdown(appWindow);

  // Get the ReactViewOptions so we can set the initial RN component to load
  auto viewOptions{reactNativeWin32App.ReactViewOptions()};
  viewOptions.ComponentName(L"BlixtWallet");

  // Start the app
  reactNativeWin32App.Start();
}
