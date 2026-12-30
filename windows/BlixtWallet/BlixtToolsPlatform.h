#pragma once

#include <windows.h>
#include <bcrypt.h>
#include <wincrypt.h>

#include <cmath>
#include <deque>
#include <filesystem>
#include <fstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace Blixt::Platform {
namespace fs = std::filesystem;

inline size_t CheckedCount(double value, size_t maximum) {
  if (!std::isfinite(value) || value < 0 || std::floor(value) != value || value > maximum) {
    throw std::invalid_argument("Expected a non-negative integer within the supported limit");
  }
  return static_cast<size_t>(value);
}

// The injectable function is only for native failure-path tests. Production uses CNG.
inline std::string SecureRandomBase64(double length, decltype(&BCryptGenRandom) generate = BCryptGenRandom) {
  const auto count = CheckedCount(length, 1024 * 1024);
  if (count == 0) {
    return "";
  }
  std::vector<BYTE> bytes(count);
  const auto status = generate(nullptr, bytes.data(), static_cast<ULONG>(count), BCRYPT_USE_SYSTEM_PREFERRED_RNG);
  if (status < 0) {
    SecureZeroMemory(bytes.data(), bytes.size());
    throw std::runtime_error("BCryptGenRandom failed; secure randomness is unavailable");
  }

  DWORD size = 0;
  constexpr DWORD flags = CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF;
  if (!CryptBinaryToStringA(bytes.data(), static_cast<DWORD>(count), flags, nullptr, &size)) {
    SecureZeroMemory(bytes.data(), bytes.size());
    throw std::runtime_error("Could not encode secure random bytes");
  }
  std::string result(size, '\0');
  const auto encoded = CryptBinaryToStringA(bytes.data(), static_cast<DWORD>(count), flags, result.data(), &size);
  SecureZeroMemory(bytes.data(), bytes.size());
  if (!encoded) {
    throw std::runtime_error("Could not encode secure random bytes");
  }
  result.resize(size);
  return result;
}

// Never follow a junction/symlink through an app-owned path, including during deletion.
inline void CheckPath(const fs::path &root, const fs::path &path) {
  const auto base = fs::absolute(root).lexically_normal();
  const auto target = fs::absolute(path).lexically_normal();
  const auto relative = target.lexically_relative(base);
  if (relative.empty() || *relative.begin() == L"..") {
    throw std::runtime_error("Path is outside the application directory");
  }
  auto current = target.root_path();
  for (const auto &part : target.relative_path()) {
    current /= part;
    const auto attributes = GetFileAttributesW(current.c_str());
    if (attributes == INVALID_FILE_ATTRIBUTES) {
      const auto error = GetLastError();
      if (error != ERROR_FILE_NOT_FOUND && error != ERROR_PATH_NOT_FOUND) {
        throw std::system_error(static_cast<int>(error), std::system_category(), "Inspect application path");
      }
    } else if ((attributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) {
      throw std::runtime_error("Reparse points are not supported in application paths");
    }
  }
}

inline void EnsureDirectory(const fs::path &root, const fs::path &path) {
  CheckPath(root, path);
  fs::create_directories(path);
}

inline void WriteConfig(const fs::path &root, const std::string &config) {
  const auto directory = root / L"lnd";
  EnsureDirectory(root, directory);
  const auto destination = directory / L"lnd.conf";
  const auto temporary = directory / L"lnd.conf.tmp";
  CheckPath(root, destination);
  CheckPath(root, temporary);
  {
    std::ofstream stream;
    stream.exceptions(std::ios::failbit | std::ios::badbit);
    stream.open(temporary, std::ios::binary | std::ios::trunc);
    stream.write(config.data(), static_cast<std::streamsize>(config.size()));
    stream.close();
  }
  if (!MoveFileExW(temporary.c_str(), destination.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
    throw std::system_error(static_cast<int>(GetLastError()), std::system_category(), "Replace lnd.conf");
  }
}

inline std::string TailFile(const fs::path &path, double numberOfLines) {
  const auto count = CheckedCount(numberOfLines, 100000);
  if (count == 0 || !fs::exists(path)) {
    return "";
  }
  std::ifstream stream(path, std::ios::binary);
  if (!stream) {
    throw std::runtime_error("Could not open log file");
  }
  std::deque<std::string> lines;
  std::string line;
  while (std::getline(stream, line)) {
    if (!line.empty() && line.back() == '\r') {
      line.pop_back();
    }
    lines.push_back(std::move(line));
    if (lines.size() > count) {
      lines.pop_front();
    }
  }
  if (stream.bad()) {
    throw std::runtime_error("Could not read log file");
  }
  std::string result;
  for (size_t i = 0; i < lines.size(); ++i) {
    if (i != 0) {
      result += '\n';
    }
    result += lines[i];
  }
  return result;
}

inline bool Remove(const fs::path &root, const fs::path &path) {
  CheckPath(root, path);
  if (fs::absolute(root).lexically_normal() == fs::absolute(path).lexically_normal()) {
    throw std::runtime_error("Refusing to delete the application root");
  }
  if (fs::is_directory(path)) {
    for (const auto &entry : fs::recursive_directory_iterator(path)) {
      CheckPath(root, entry.path());
    }
  }
  fs::remove_all(path);
  return true;
}

// Reopen with delete sharing on each poll so LND can rotate its log freely.
// Keep byte offsets (not text positions) and only emit complete UTF-8 lines.
class LogTailReader {
public:
  explicit LogTailReader(fs::path path) : m_path(std::move(path)) { Read(true); }

  std::vector<std::string> Read(bool skipExisting = false) {
    const auto handle = CreateFileW(m_path.c_str(), GENERIC_READ,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
        FILE_ATTRIBUTE_NORMAL, nullptr);
    if (handle == INVALID_HANDLE_VALUE) {
      const auto error = GetLastError();
      if (error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND) {
        m_offset = 0;
        m_pending.clear();
        m_hasIdentity = false;
        return {};
      }
      throw std::system_error(static_cast<int>(error), std::system_category(), "Open live LND log");
    }
    struct CloseHandleOnExit {
      HANDLE value;
      ~CloseHandleOnExit() { CloseHandle(value); }
    } close{handle};
    BY_HANDLE_FILE_INFORMATION info{};
    if (!GetFileInformationByHandle(handle, &info)) {
      throw std::runtime_error("Could not inspect live LND log");
    }
    const auto size = (static_cast<uint64_t>(info.nFileSizeHigh) << 32) | info.nFileSizeLow;
    if (!m_hasIdentity || info.dwVolumeSerialNumber != m_identity.dwVolumeSerialNumber ||
        info.nFileIndexHigh != m_identity.nFileIndexHigh || info.nFileIndexLow != m_identity.nFileIndexLow ||
        size < m_offset) {
      m_offset = 0;
      m_pending.clear();
    }
    m_identity = info;
    m_hasIdentity = true;
    if (skipExisting) {
      m_offset = size;
      return {};
    }
    LARGE_INTEGER position{};
    position.QuadPart = static_cast<LONGLONG>(m_offset);
    if (!SetFilePointerEx(handle, position, nullptr, FILE_BEGIN)) {
      throw std::runtime_error("Could not seek live LND log");
    }
    // Bound work per poll, even during an unusually large burst of logging.
    char buffer[64 * 1024];
    DWORD read = 0;
    if (!ReadFile(handle, buffer, sizeof(buffer), &read, nullptr)) {
      throw std::runtime_error("Could not read live LND log");
    }
    m_offset += read;
    m_pending.append(buffer, read);
    std::vector<std::string> lines;
    size_t begin = 0;
    for (auto end = m_pending.find('\n'); end != std::string::npos; end = m_pending.find('\n', begin)) {
      auto line = m_pending.substr(begin, end - begin);
      if (!line.empty() && line.back() == '\r') {
        line.pop_back();
      }
      lines.push_back(std::move(line));
      begin = end + 1;
    }
    m_pending.erase(0, begin);
    // A corrupt/unterminated line must not grow memory without limit.
    if (m_pending.size() > 1024 * 1024) {
      m_pending.clear();
    }
    return lines;
  }

private:
  fs::path m_path;
  BY_HANDLE_FILE_INFORMATION m_identity{};
  bool m_hasIdentity{false};
  uint64_t m_offset{0};
  std::string m_pending;
};
} // namespace Blixt::Platform
