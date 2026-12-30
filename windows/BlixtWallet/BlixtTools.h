#pragma once

#include <NativeModules.h>
#include "BlixtBuildConfig.g.h"
#include <filesystem>
#include <mutex>
#include <atomic>
#include <condition_variable>
#include <memory>
#include <thread>

namespace Blixt {
namespace React = winrt::Microsoft::ReactNative;

REACT_TURBO_MODULE(BlixtTools, L"BlixtTools")
struct BlixtTools {
  ~BlixtTools();
  REACT_INIT(Initialize)
  void Initialize(React::ReactContext const &context) noexcept;

  REACT_SYNC_METHOD(getFlavor)
  std::string getFlavor() noexcept { return BuildConfig::flavor; }
  REACT_SYNC_METHOD(getDebug)
  bool getDebug() noexcept {
#ifdef _DEBUG
    return true;
#else
    return false;
#endif
  }
  REACT_SYNC_METHOD(getVersionCode)
  double getVersionCode() noexcept { return 0; }
  REACT_SYNC_METHOD(getBuildType)
  std::string getBuildType() noexcept { return getDebug() ? "debug" : "release"; }
  REACT_SYNC_METHOD(getApplicationId)
  std::string getApplicationId() noexcept { return BuildConfig::appId; }
  REACT_SYNC_METHOD(getVersionName)
  std::string getVersionName() noexcept { return "0.9.0-windows"; }
  REACT_SYNC_METHOD(getAppleTeamId)
  std::string getAppleTeamId() noexcept { return ""; }
  REACT_SYNC_METHOD(getChain)
  std::string getChain() noexcept { return BuildConfig::chain; }

  REACT_METHOD(generateSecureRandomAsBase64)
  void generateSecureRandomAsBase64(double length, React::ReactPromise<std::string> promise) noexcept;
  REACT_METHOD(writeConfig)
  void writeConfig(std::string config, React::ReactPromise<std::string> promise) noexcept;
  REACT_METHOD(log)
  void log(std::string level, std::string tag, std::string message) noexcept;
  REACT_METHOD(saveLogs)
  void saveLogs(React::ReactPromise<std::string> promise) noexcept;
  REACT_METHOD(tailLog)
  void tailLog(double count, React::ReactPromise<std::string> promise) noexcept;
  REACT_METHOD(tailSpeedloaderLog)
  void tailSpeedloaderLog(double count, React::ReactPromise<std::string> promise) noexcept;
  REACT_METHOD(getInternalFiles)
  void getInternalFiles(React::ReactPromise<React::JSValueObject> promise) noexcept;
  REACT_METHOD(getCacheDir)
  void getCacheDir(React::ReactPromise<std::string> promise) noexcept;
  REACT_METHOD(getFilesDir)
  void getFilesDir(React::ReactPromise<std::string> promise) noexcept;
  REACT_METHOD(getAppFolderPath)
  void getAppFolderPath(React::ReactPromise<std::string> promise) noexcept;
  REACT_METHOD(openAppFolder)
  void openAppFolder(React::ReactPromise<bool> promise) noexcept;
  REACT_METHOD(getClipboardString)
  void getClipboardString(React::ReactPromise<std::string> promise) noexcept;

  REACT_METHOD(DEBUG_deleteSpeedloaderLastrunFile)
  void DEBUG_deleteSpeedloaderLastrunFile(React::ReactPromise<bool> promise) noexcept;
  REACT_METHOD(DEBUG_deleteSpeedloaderDgraphDirectory)
  void DEBUG_deleteSpeedloaderDgraphDirectory(React::ReactPromise<bool> promise) noexcept;
  REACT_METHOD(DEBUG_deleteNeutrinoFiles)
  void DEBUG_deleteNeutrinoFiles(React::ReactPromise<bool> promise) noexcept;
  REACT_METHOD(DEBUG_deleteWallet)
  void DEBUG_deleteWallet(React::ReactPromise<bool> promise) noexcept;
  REACT_METHOD(DEBUG_deleteDatafolder)
  void DEBUG_deleteDatafolder(React::ReactPromise<bool> promise) noexcept;

  // File export UI remains separate Windows port work.
  REACT_METHOD(copyLndLog)
  void copyLndLog(React::ReactPromise<bool> promise) noexcept;
  REACT_METHOD(copySpeedloaderLog)
  void copySpeedloaderLog(React::ReactPromise<bool> promise) noexcept;
  REACT_METHOD(observeLndLogFile)
  void observeLndLogFile(React::ReactPromise<bool> promise) noexcept;
  REACT_METHOD(saveChannelsBackup)
  void saveChannelsBackup(std::string backups, React::ReactPromise<bool> promise) noexcept;
  REACT_METHOD(saveChannelBackupFile)
  void saveChannelBackupFile(React::ReactPromise<bool> promise) noexcept;
  REACT_METHOD(saveChannelDbFile)
  void saveChannelDbFile(React::ReactPromise<bool> promise) noexcept;
  REACT_METHOD(importChannelDbFile)
  void importChannelDbFile(std::string path, React::ReactPromise<bool> promise) noexcept;

  REACT_METHOD(getTorEnabled)
  void getTorEnabled(React::ReactPromise<bool> promise) noexcept { promise.Resolve(false); }
  REACT_METHOD(getIntentStringData)
  void getIntentStringData(React::ReactPromise<React::JSValue> promise) noexcept { promise.Resolve(nullptr); }
  REACT_METHOD(getIntentNfcData)
  void getIntentNfcData(React::ReactPromise<React::JSValue> promise) noexcept { promise.Resolve(nullptr); }
  REACT_METHOD(checkICloudEnabled)
  void checkICloudEnabled(React::ReactPromise<bool> promise) noexcept { promise.Resolve(false); }
  REACT_METHOD(checkApplicationSupportExists)
  void checkApplicationSupportExists(React::ReactPromise<bool> promise) noexcept;
  REACT_METHOD(createIOSApplicationSupportAndLndDirectories)
  void createIOSApplicationSupportAndLndDirectories(React::ReactPromise<bool> promise) noexcept;
  REACT_METHOD(excludeLndICloudBackup)
  void excludeLndICloudBackup(React::ReactPromise<bool> promise) noexcept { promise.Resolve(false); }
  REACT_METHOD(windowsOpenFileDialog)
  void windowsOpenFileDialog(React::ReactPromise<React::JSValue> promise) noexcept;
  REACT_METHOD(macosOpenFileDialog)
  void macosOpenFileDialog(React::ReactPromise<React::JSValue> promise) noexcept { promise.Resolve(nullptr); }
  REACT_METHOD(restartApp)
  void restartApp() noexcept;
  REACT_METHOD(setPersistentModeEnabled)
  void setPersistentModeEnabled(bool enabled) noexcept;

  REACT_EVENT(onLndLog)
  std::function<void(std::string)> onLndLog;

private:
  void EnsureDirectories();
  std::filesystem::path ChainDirectory();
  std::filesystem::path LndLogPath();
  React::ReactContext m_context;
  std::filesystem::path m_root;
  std::filesystem::path m_cache;
  std::mutex m_filesMutex;
  std::mutex m_observerMutex;
  std::condition_variable m_observerWake;
  std::thread m_observer;
  std::shared_ptr<std::atomic_bool> m_observerActive{std::make_shared<std::atomic_bool>(false)};
};
} // namespace Blixt
