#pragma once

#include "BlixtToolsPlatform.h"
#include <winrt/Windows.Data.Json.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <mutex>
#include <optional>

namespace Blixt::Platform {
namespace Json = winrt::Windows::Data::Json;

// Matches Electrobun: UTF-8 JSON -> CurrentUser DPAPI (no entropy) -> base64.
// This protects data at rest, not against code running as the same Windows user.
namespace KeystoreDetail {
constexpr DWORD MaxBytes = 1024 * 1024;
inline std::mutex StoreMutex;

struct Handle {
  HANDLE value;
  explicit Handle(HANDLE handle) : value(handle) {
    if (value == INVALID_HANDLE_VALUE) {
      throw std::system_error(static_cast<int>(GetLastError()), std::system_category(), "Open protected storage");
    }
  }
  ~Handle() { CloseHandle(value); }
  Handle(const Handle &) = delete;
  Handle &operator=(const Handle &) = delete;
};

struct Blob {
  DATA_BLOB value{};
  ~Blob() {
    if (value.pbData) {
      SecureZeroMemory(value.pbData, value.cbData);
      LocalFree(value.pbData);
    }
  }
};

struct WipeString {
  std::string &value;
  ~WipeString() { if (!value.empty()) SecureZeroMemory(value.data(), value.size()); }
};

inline std::string Protect(std::string &plaintext) {
  WipeString wipe{plaintext};
  if (plaintext.size() > MaxBytes) throw std::runtime_error("Keystore is too large");
  DATA_BLOB input{static_cast<DWORD>(plaintext.size()), reinterpret_cast<BYTE *>(plaintext.data())};
  Blob output;
  if (!CryptProtectData(&input, nullptr, nullptr, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &output.value)) {
    throw std::runtime_error("DPAPI encryption failed");
  }
  DWORD size = 0;
  constexpr DWORD flags = CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF;
  if (!CryptBinaryToStringA(output.value.pbData, output.value.cbData, flags, nullptr, &size)) {
    throw std::runtime_error("Keystore encoding failed");
  }
  std::string encoded(size, '\0');
  if (!CryptBinaryToStringA(output.value.pbData, output.value.cbData, flags, encoded.data(), &size)) {
    throw std::runtime_error("Keystore encoding failed");
  }
  encoded.resize(size);
  return encoded;
}

inline Json::JsonObject Parse(const std::string &plaintext) {
  auto object = Json::JsonObject::Parse(winrt::to_hstring(plaintext));
  for (const auto &entry : object) {
    if (entry.Value().ValueType() != Json::JsonValueType::String) {
      throw std::runtime_error("Invalid keystore value type");
    }
  }
  return object;
}

inline Json::JsonObject Unprotect(const std::string &encoded) {
  if (encoded.empty() || encoded.size() > MaxBytes * 2) throw std::runtime_error("Invalid keystore size");
  DWORD size = 0;
  constexpr DWORD flags = CRYPT_STRING_BASE64 | CRYPT_STRING_STRICT;
  if (!CryptStringToBinaryA(encoded.data(), static_cast<DWORD>(encoded.size()), flags, nullptr, &size, nullptr, nullptr)) {
    throw std::runtime_error("Invalid keystore encoding");
  }
  std::vector<BYTE> bytes(size);
  if (!CryptStringToBinaryA(encoded.data(), static_cast<DWORD>(encoded.size()), flags, bytes.data(), &size, nullptr, nullptr)) {
    throw std::runtime_error("Invalid keystore encoding");
  }
  DATA_BLOB input{size, bytes.data()};
  Blob output;
  if (!CryptUnprotectData(&input, nullptr, nullptr, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &output.value)) {
    throw std::runtime_error("DPAPI decryption failed");
  }
  if (output.value.cbData > MaxBytes) throw std::runtime_error("Keystore is too large");
  std::string plaintext(reinterpret_cast<char *>(output.value.pbData), output.value.cbData);
  WipeString wipe{plaintext};
  return Parse(plaintext);
}
} // namespace KeystoreDetail

class ProtectedKeystore {
 public:
  explicit ProtectedKeystore(fs::path root, decltype(&MoveFileExW) replace = MoveFileExW)
      : m_root(std::move(root)), m_replace(replace) {}

  std::optional<std::string> Get(const std::string &key) {
    return Access([&](Json::JsonObject const &store) -> std::optional<std::string> {
      const auto name = winrt::to_hstring(key);
      if (!store.HasKey(name)) return std::nullopt;
      return winrt::to_string(store.GetNamedString(name));
    });
  }

  void Set(const std::string &key, const std::string &value) {
    Access([&](Json::JsonObject const &store) {
      store.Insert(winrt::to_hstring(key), Json::JsonValue::CreateStringValue(winrt::to_hstring(value)));
      Save(store);
    });
  }

  void Remove(const std::string &key) {
    Access([&](Json::JsonObject const &store) {
      const auto name = winrt::to_hstring(key);
      if (store.HasKey(name)) {
        store.Remove(name);
        Save(store);
      }
    });
  }

 private:
  template <class F>
  auto Access(F &&operation) -> decltype(operation(std::declval<Json::JsonObject>())) {
    // Serialize module instances in this process. An exclusive lock file also prevents
    // lost updates across app processes; a busy store fails and can be retried.
    std::lock_guard lock(KeystoreDetail::StoreMutex);
    EnsureDirectory(m_root, m_root);
    const auto lockPath = m_root / L"keystore.lock";
    CheckPath(m_root, lockPath);
    KeystoreDetail::Handle fileLock(CreateFileW(lockPath.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr,
                                               OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
    return operation(Load());
  }

  Json::JsonObject Load() {
    const auto path = m_root / L"keystore.dpapi";
    CheckPath(m_root, path);
    if (!fs::exists(path)) return Json::JsonObject();
    const auto size = fs::file_size(path);
    if (size == 0 || size > KeystoreDetail::MaxBytes * 2) throw std::runtime_error("Invalid keystore size");
    std::ifstream stream(path, std::ios::binary);
    stream.exceptions(std::ios::badbit | std::ios::failbit);
    std::string encoded(static_cast<size_t>(size), '\0');
    stream.read(encoded.data(), static_cast<std::streamsize>(size));
    return KeystoreDetail::Unprotect(encoded);
  }

  void Save(Json::JsonObject const &store) {
    auto plaintext = winrt::to_string(store.Stringify());
    const auto encoded = KeystoreDetail::Protect(plaintext);
    const auto destination = m_root / L"keystore.dpapi";
    const auto temporary = m_root / L"keystore.dpapi.tmp";
    CheckPath(m_root, destination);
    CheckPath(m_root, temporary);
    // A prior crash may leave ciphertext here. Unlink before CREATE_NEW so a hard
    // link can never cause an unrelated file to be truncated.
    if (!DeleteFileW(temporary.c_str()) && GetLastError() != ERROR_FILE_NOT_FOUND) {
      throw std::runtime_error("Could not clear temporary keystore file");
    }
    try {
      {
        KeystoreDetail::Handle file(CreateFileW(temporary.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW,
                                                FILE_ATTRIBUTE_NORMAL | FILE_FLAG_WRITE_THROUGH, nullptr));
        DWORD written = 0;
        if (!WriteFile(file.value, encoded.data(), static_cast<DWORD>(encoded.size()), &written, nullptr) ||
            written != encoded.size() || !FlushFileBuffers(file.value)) {
          throw std::runtime_error("Could not flush protected keystore");
        }
      }
      if (!m_replace(temporary.c_str(), destination.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
        throw std::runtime_error("Could not replace protected keystore");
      }
    } catch (...) {
      DeleteFileW(temporary.c_str());
      throw;
    }
  }

  fs::path m_root;
  decltype(&MoveFileExW) m_replace;
};
} // namespace Blixt::Platform
