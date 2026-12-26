#pragma once
#include <windows.h>
#include <filesystem>
#include <fstream>
#include <stdexcept>
#include <string>

namespace Blixt::BackupFile {
constexpr size_t MaximumSize = 16 * 1024 * 1024;
inline std::string Read(std::filesystem::path const &path) {
  std::ifstream input(path, std::ios::binary | std::ios::ate);
  if (!input) throw std::runtime_error("Could not open channel backup");
  const auto size = input.tellg();
  if (size <= 0 || size > static_cast<std::streamoff>(MaximumSize)) throw std::runtime_error("Channel backup must be between 1 byte and 16 MiB");
  std::string bytes(static_cast<size_t>(size), '\0');
  input.seekg(0);
  if (!input.read(bytes.data(), bytes.size())) throw std::runtime_error("Could not read channel backup");
  return bytes;
}
// Write beside the destination, then replace it only after the complete write.
inline void Write(std::filesystem::path const &path, std::string const &bytes) {
  if (bytes.empty() || bytes.size() > MaximumSize) throw std::runtime_error("Invalid channel backup size");
  wchar_t temporary[MAX_PATH];
  if (!GetTempFileNameW(path.parent_path().c_str(), L"scb", 0, temporary))
    throw std::runtime_error("Could not create temporary backup file");
  try {
    std::ofstream output;
    output.exceptions(std::ios::failbit | std::ios::badbit);
    output.open(temporary, std::ios::binary | std::ios::trunc);
    output.write(bytes.data(), bytes.size());
    output.close();
    if (!MoveFileExW(temporary, path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH))
      throw std::runtime_error("Could not save channel backup");
  } catch (...) { DeleteFileW(temporary); throw; }
}
}
