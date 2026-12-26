#include "pch.h"
#include "BlixtTools.h"
#include "BlixtToolsPlatform.h"
#include "BlixtAppPaths.h"
#include "WindowShutdown.h"

#include <iomanip>
#include <sstream>
#include <shellapi.h>
#include <shobjidl.h>
#include "ChannelBackupFile.h"
#include <winrt/Windows.Security.Cryptography.h>
#include <winrt/Windows.ApplicationModel.DataTransfer.h>

namespace Blixt {
namespace fs = std::filesystem;
namespace {
// RNW's built-in Clipboard calls GetTextAsync even for non-text content, and
// lets that synchronous WinRT exception escape its UI dispatcher callback.
// Keep the promise by value in the coroutine (not in a coroutine lambda).
winrt::fire_and_forget ReadClipboardString(React::ReactPromise<std::string> promise) {
  try {
    namespace Transfer = winrt::Windows::ApplicationModel::DataTransfer;
    auto content = Transfer::Clipboard::GetContent();
    if (!content.Contains(Transfer::StandardDataFormats::Text())) {
      promise.Resolve("");
      co_return;
    }
    promise.Resolve(winrt::to_string(co_await content.GetTextAsync()));
  } catch (winrt::hresult_error const &error) {
    promise.Reject(React::ReactError{"E_CLIPBOARD_READ", winrt::to_string(error.message())});
  } catch (std::exception const &error) {
    promise.Reject(React::ReactError{"E_CLIPBOARD_READ", error.what()});
  } catch (...) {
    promise.Reject(React::ReactError{"E_CLIPBOARD_READ", "Could not read clipboard text"});
  }
}

template <class T, class F>
void Resolve(React::ReactPromise<T> const &promise, F &&operation) noexcept {
  try {
    promise.Resolve(operation());
  } catch (winrt::hresult_error const &error) {
    promise.Reject(React::ReactError{"E_BLIXT_TOOLS", winrt::to_string(error.message())});
  } catch (std::exception const &error) {
    promise.Reject(React::ReactError{"E_BLIXT_TOOLS", error.what()});
  } catch (...) {
    promise.Reject("Unexpected Windows BlixtTools failure");
  }
}

void Unsupported(React::ReactPromise<bool> const &promise, const char *operation) noexcept {
  promise.Reject(React::ReactError{"E_NOT_SUPPORTED", std::string(operation) + " is not supported on Windows yet"});
}

// Called on RNW's STA UI dispatcher; owner keeps the dialog attached to Blixt.
fs::path PickBackupFile(bool save) {
  const auto owner = GetActiveWindow();
  if (!owner) throw std::runtime_error("Blixt window is not available");
  winrt::com_ptr<IFileDialog> dialog;
  winrt::check_hresult(CoCreateInstance(save ? CLSID_FileSaveDialog : CLSID_FileOpenDialog,
      nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(dialog.put())));
  DWORD options{};
  winrt::check_hresult(dialog->GetOptions(&options));
  winrt::check_hresult(dialog->SetOptions(options | FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR |
      (save ? FOS_OVERWRITEPROMPT : FOS_FILEMUSTEXIST)));
  const COMDLG_FILTERSPEC filters[] = {{L"Channel backup", L"*.backup;*.bak"}, {L"All files", L"*.*"}};
  winrt::check_hresult(dialog->SetFileTypes(2, filters));
  winrt::check_hresult(dialog->SetTitle(save ? L"Save channel backup" : L"Open channel backup"));
  if (save) {
    winrt::check_hresult(dialog->SetFileName(L"channel.backup"));
    winrt::check_hresult(dialog->SetDefaultExtension(L"backup"));
  }
  const auto result = dialog->Show(owner);
  if (result == HRESULT_FROM_WIN32(ERROR_CANCELLED)) return {};
  winrt::check_hresult(result);
  winrt::com_ptr<IShellItem> item;
  winrt::check_hresult(dialog->GetResult(item.put()));
  PWSTR name{};
  winrt::check_hresult(item->GetDisplayName(SIGDN_FILESYSPATH, &name));
  const std::unique_ptr<wchar_t, decltype(&CoTaskMemFree)> freeName(name, CoTaskMemFree);
  return fs::path(name);
}

std::string DecodeBackup(std::string const &base64) {
  if (base64.size() > BackupFile::MaximumSize * 2) throw std::runtime_error("Channel backup is too large");
  auto buffer = winrt::Windows::Security::Cryptography::CryptographicBuffer::DecodeFromBase64String(winrt::to_hstring(base64));
  winrt::com_array<uint8_t> bytes;
  winrt::Windows::Security::Cryptography::CryptographicBuffer::CopyToByteArray(buffer, bytes);
  if (bytes.empty() || bytes.size() > BackupFile::MaximumSize) throw std::runtime_error("Invalid channel backup size");
  return std::string(reinterpret_cast<char const *>(bytes.data()), bytes.size());
}

std::string DirectoryString(fs::path const &path) {
  // Shared startup appends "lnd/" directly to getAppFolderPath().
  return winrt::to_string(path.generic_wstring()) + "/";
}
} // namespace

void BlixtTools::Initialize(React::ReactContext const &context) noexcept {
  m_context = context;
}

void BlixtTools::getClipboardString(React::ReactPromise<std::string> promise) noexcept {
  m_context.UIDispatcher().Post([promise] { ReadClipboardString(promise); });
}

void BlixtTools::setPersistentModeEnabled(bool enabled) noexcept {
  m_context.UIDispatcher().Post([enabled] { SetPersistentModeEnabled(enabled); });
}

BlixtTools::~BlixtTools() {
  {
    std::lock_guard lock(m_observerMutex);
    *m_observerActive = false;
  }
  m_observerWake.notify_all();
  if (m_observer.joinable()) {
    m_observer.join();
  }
}

void BlixtTools::EnsureDirectories() {
  if (m_root.empty()) {
    const auto paths = Platform::GetAppDirectories();
    m_root = paths.files;
    m_cache = paths.cache;
  }
  Platform::EnsureDirectory(m_root, m_root);
  Platform::EnsureDirectory(m_root, m_root / L"lnd");
  Platform::EnsureDirectory(m_root, m_root / L"LocalDatabase");
  Platform::EnsureDirectory(m_cache, m_cache);
}

fs::path BlixtTools::ChainDirectory() {
  return m_root / L"lnd" / L"data" / L"chain" / L"bitcoin" / getChain();
}

fs::path BlixtTools::LndLogPath() {
  return m_root / L"lnd" / L"logs" / L"bitcoin" / getChain() / L"lnd.log";
}

void BlixtTools::generateSecureRandomAsBase64(double length, React::ReactPromise<std::string> promise) noexcept {
  Resolve(promise, [&] { return Platform::SecureRandomBase64(length); });
}

void BlixtTools::writeConfig(std::string config, React::ReactPromise<std::string> promise) noexcept {
  Resolve(promise, [&] {
    std::lock_guard lock(m_filesMutex);
    EnsureDirectories();
    Platform::WriteConfig(m_root, config);
    return winrt::to_string((m_root / L"lnd" / L"lnd.conf").generic_wstring());
  });
}

void BlixtTools::log(std::string level, std::string tag, std::string message) noexcept {
  try {
    std::lock_guard lock(m_filesMutex);
    EnsureDirectories();
    SYSTEMTIME now{};
    GetSystemTime(&now);
    std::ostringstream line;
    line << std::setfill('0') << now.wYear << '-' << std::setw(2) << now.wMonth << '-' << std::setw(2) << now.wDay
         << 'T' << std::setw(2) << now.wHour << ':' << std::setw(2) << now.wMinute << ':' << std::setw(2) << now.wSecond
         << "Z " << level << "/" << tag << ": " << message << '\n';
    const auto path = m_root / L"blixt.log";
    Platform::CheckPath(m_root, path);
    std::ofstream stream;
    stream.exceptions(std::ios::failbit | std::ios::badbit);
    stream.open(path, std::ios::binary | std::ios::app);
    stream << line.str();
    OutputDebugStringW(winrt::to_hstring(line.str()).c_str());
  } catch (...) {
    // log() has no Promise in the shared contract. Never crash while reporting an error.
    OutputDebugStringW(L"BlixtTools: could not persist application log\n");
  }
}

void BlixtTools::saveLogs(React::ReactPromise<std::string> promise) noexcept {
  Resolve(promise, [&] {
    std::lock_guard lock(m_filesMutex);
    EnsureDirectories();
    const auto path = m_root / L"blixt.log";
    Platform::CheckPath(m_root, path);
    std::ofstream stream;
    stream.exceptions(std::ios::failbit | std::ios::badbit);
    stream.open(path, std::ios::binary | std::ios::app);
    stream.close();
    return winrt::to_string(path.generic_wstring());
  });
}

void BlixtTools::tailLog(double count, React::ReactPromise<std::string> promise) noexcept {
  Resolve(promise, [&] {
    std::lock_guard lock(m_filesMutex);
    EnsureDirectories();
    const auto path = LndLogPath();
    Platform::CheckPath(m_root, path);
    return Platform::TailFile(path, count);
  });
}

void BlixtTools::tailSpeedloaderLog(double count, React::ReactPromise<std::string> promise) noexcept {
  Resolve(promise, [&] {
    std::lock_guard lock(m_filesMutex);
    EnsureDirectories();
    const auto path = m_cache / L"log" / L"speedloader.log";
    Platform::CheckPath(m_cache, path);
    return Platform::TailFile(path, count);
  });
}

void BlixtTools::getInternalFiles(React::ReactPromise<React::JSValueObject> promise) noexcept {
  Resolve(promise, [&] {
    std::lock_guard lock(m_filesMutex);
    EnsureDirectories();
    React::JSValueObject files;
    for (const auto &entry : fs::recursive_directory_iterator(m_root)) {
      Platform::CheckPath(m_root, entry.path());
      if (entry.is_regular_file()) {
        files[winrt::to_string(entry.path().generic_wstring())] = static_cast<double>(entry.file_size());
      }
    }
    return files;
  });
}

void BlixtTools::getCacheDir(React::ReactPromise<std::string> promise) noexcept {
  Resolve(promise, [&] {
    std::lock_guard lock(m_filesMutex);
    EnsureDirectories();
    return DirectoryString(m_cache);
  });
}

void BlixtTools::getFilesDir(React::ReactPromise<std::string> promise) noexcept {
  Resolve(promise, [&] {
    std::lock_guard lock(m_filesMutex);
    EnsureDirectories();
    return DirectoryString(m_root / L"lnd");
  });
}

void BlixtTools::getAppFolderPath(React::ReactPromise<std::string> promise) noexcept {
  Resolve(promise, [&] {
    std::lock_guard lock(m_filesMutex);
    EnsureDirectories();
    return DirectoryString(m_root);
  });
}

void BlixtTools::openAppFolder(React::ReactPromise<bool> promise) noexcept {
  m_context.UIDispatcher().Post([promise] {
    Resolve(promise, [] {
      const auto folder = Platform::GetAppDirectories().files;
      fs::create_directories(folder);
      // Pass the directory directly to the shell, without constructing a command.
      const auto result = reinterpret_cast<INT_PTR>(
          ShellExecuteW(nullptr, L"open", folder.c_str(), nullptr, nullptr, SW_SHOWNORMAL));
      if (result <= 32) throw std::runtime_error("Unable to open Blixt data folder");
      return true;
    });
  });
}

void BlixtTools::DEBUG_deleteSpeedloaderLastrunFile(React::ReactPromise<bool> promise) noexcept {
  Resolve(promise, [&] {
    std::lock_guard lock(m_filesMutex);
    EnsureDirectories();
    return Platform::Remove(m_cache, m_cache / L"lastrun");
  });
}

void BlixtTools::DEBUG_deleteSpeedloaderDgraphDirectory(React::ReactPromise<bool> promise) noexcept {
  Resolve(promise, [&] {
    std::lock_guard lock(m_filesMutex);
    EnsureDirectories();
    return Platform::Remove(m_cache, m_cache / L"dgraph");
  });
}

void BlixtTools::DEBUG_deleteNeutrinoFiles(React::ReactPromise<bool> promise) noexcept {
  Resolve(promise, [&] {
    std::lock_guard lock(m_filesMutex);
    EnsureDirectories();
    for (const auto *name : {L"neutrino.db", L"block_headers.bin", L"reg_filter_headers.bin"}) {
      Platform::Remove(m_root, ChainDirectory() / name);
    }
    return true;
  });
}

void BlixtTools::DEBUG_deleteWallet(React::ReactPromise<bool> promise) noexcept {
  Resolve(promise, [&] {
    std::lock_guard lock(m_filesMutex);
    EnsureDirectories();
    return Platform::Remove(m_root, ChainDirectory() / L"wallet.db");
  });
}

void BlixtTools::DEBUG_deleteDatafolder(React::ReactPromise<bool> promise) noexcept {
  Resolve(promise, [&] {
    std::lock_guard lock(m_filesMutex);
    EnsureDirectories();
    return Platform::Remove(m_root, m_root / L"lnd" / L"data");
  });
}

void BlixtTools::copyLndLog(React::ReactPromise<bool> promise) noexcept { Unsupported(promise, "LND log export"); }
void BlixtTools::copySpeedloaderLog(React::ReactPromise<bool> promise) noexcept { Unsupported(promise, "Speedloader log export"); }
// Existing log screens use this as a capability result and do not await it.
void BlixtTools::observeLndLogFile(React::ReactPromise<bool> promise) noexcept {
  Resolve(promise, [&] {
    std::lock_guard observerLock(m_observerMutex);
    if (m_observer.joinable()) {
      return true;
    }
    std::lock_guard filesLock(m_filesMutex);
    EnsureDirectories();
    const auto root = m_root;
    const auto path = LndLogPath();
    Platform::CheckPath(root, path);
    Platform::LogTailReader reader(path);
    // Fabric uses CallInvoker; the legacy JSDispatcher is unavailable.
    const auto invoker = m_context.CallInvoker();
    const auto active = m_observerActive;
    const auto emit = onLndLog;
    *active = true;
    // Polling also handles a log created after observation starts. One worker
    // per module survives screen changes and is joined when Metro reloads JS.
    m_observer = std::thread([this, root, path, reader = std::move(reader), invoker, active, emit]() mutable {
      std::unique_lock lock(m_observerMutex);
      while (!m_observerWake.wait_for(lock, std::chrono::milliseconds(250), [&] { return !active->load(); })) {
        lock.unlock();
        try {
          Platform::CheckPath(root, path);
          auto lines = reader.Read();
          if (!lines.empty()) {
            invoker->invokeAsync([active, emit, lines = std::move(lines)] {
              if (active->load() && emit) {
                for (const auto &line : lines) {
                  emit(line);
                }
              }
            });
          }
        } catch (...) {
          // A temporary sharing/rotation failure should not kill observation.
          OutputDebugStringW(L"BlixtTools: could not read live LND log; retrying\n");
        }
        lock.lock();
      }
    });
    return true;
  });
}
void BlixtTools::saveChannelsBackup(std::string backups, React::ReactPromise<bool> promise) noexcept {
  m_context.UIDispatcher().Post([promise, backups = std::move(backups)] {
    Resolve(promise, [&] {
      const auto bytes = DecodeBackup(backups);
      const auto path = PickBackupFile(true);
      if (path.empty()) return false;
      BackupFile::Write(path, bytes);
      return true;
    });
  });
}
void BlixtTools::windowsOpenFileDialog(React::ReactPromise<React::JSValue> promise) noexcept {
  m_context.UIDispatcher().Post([promise] {
    Resolve(promise, [&]() -> React::JSValue {
      const auto path = PickBackupFile(false);
      if (path.empty()) return nullptr;
      const auto bytes = BackupFile::Read(path);
      const auto buffer = winrt::Windows::Security::Cryptography::CryptographicBuffer::CreateFromByteArray(
          winrt::array_view<uint8_t const>(reinterpret_cast<uint8_t const *>(bytes.data()), static_cast<uint32_t>(bytes.size())));
      return winrt::to_string(winrt::Windows::Security::Cryptography::CryptographicBuffer::EncodeToBase64String(buffer));
    });
  });
}
void BlixtTools::saveChannelBackupFile(React::ReactPromise<bool> promise) noexcept {
  try {
    fs::path source;
    { std::lock_guard lock(m_filesMutex); EnsureDirectories(); source = ChainDirectory() / L"channel.backup"; }
    m_context.UIDispatcher().Post([promise, source] {
      Resolve(promise, [&] {
        const auto bytes = BackupFile::Read(source);
        const auto path = PickBackupFile(true);
        if (path.empty()) return false;
        BackupFile::Write(path, bytes);
        return true;
      });
    });
  } catch (...) { promise.Reject("Could not locate channel backup"); }
}
void BlixtTools::saveChannelDbFile(React::ReactPromise<bool> promise) noexcept { Unsupported(promise, "channel.db export"); }
void BlixtTools::importChannelDbFile(std::string, React::ReactPromise<bool> promise) noexcept { Unsupported(promise, "channel.db import"); }

void BlixtTools::checkApplicationSupportExists(React::ReactPromise<bool> promise) noexcept {
  Resolve(promise, [&] {
    std::lock_guard lock(m_filesMutex);
    EnsureDirectories();
    return fs::is_directory(m_root);
  });
}

void BlixtTools::createIOSApplicationSupportAndLndDirectories(React::ReactPromise<bool> promise) noexcept {
  checkApplicationSupportExists(std::move(promise));
}

void BlixtTools::restartApp() noexcept {
  // Match the previous Windows behavior: reload React, not the native LND process.
  auto context = m_context;
  context.UIDispatcher().Post([context]() noexcept {
    try {
      React::ReactNativeHost::FromContext(context.Handle()).ReloadInstance();
    } catch (...) {
      OutputDebugStringW(L"BlixtTools: could not reload React instance\n");
    }
  });
}
} // namespace Blixt
