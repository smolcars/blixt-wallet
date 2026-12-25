#pragma once

#include <appmodel.h>
#include "BlixtBuildConfig.g.h"
#include <shlobj.h>
#include <filesystem>
#include <winrt/Windows.Storage.h>

namespace Blixt::Platform {
struct AppDirectories {
  std::filesystem::path files;
  std::filesystem::path cache;
};

inline AppDirectories GetAppDirectories() {
  UINT32 length = 0;
  const auto result = GetCurrentPackageFullName(&length, nullptr);
  if (result == APPMODEL_ERROR_NO_PACKAGE) {
    PWSTR localAppData = nullptr;
    winrt::check_hresult(SHGetKnownFolderPath(FOLDERID_LocalAppData, KF_FLAG_DEFAULT, nullptr, &localAppData));
    std::filesystem::path base;
    try {
      base = std::filesystem::path(localAppData) / L"BlixtWallet" / BuildConfig::appId;
    } catch (...) {
      CoTaskMemFree(localAppData);
      throw;
    }
    CoTaskMemFree(localAppData);
    return {base / L"files", base / L"cache"};
  }
  if (result != ERROR_INSUFFICIENT_BUFFER) {
    winrt::check_win32(result);
  }
  const auto data = winrt::Windows::Storage::ApplicationData::Current();
  return {std::filesystem::path(data.LocalFolder().Path().c_str()) / L"blixt",
          std::filesystem::path(data.LocalCacheFolder().Path().c_str()) / L"blixt"};
}
} // namespace Blixt::Platform
