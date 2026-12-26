#include "../BlixtWallet/ChannelBackupFile.h"
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include "../BlixtWallet/BlixtToolsPlatform.h"

#include <iostream>
#include <limits>

namespace Platform = Blixt::Platform;
namespace fs = std::filesystem;

void Require(bool condition, const char *message) {
  if (!condition) {
    throw std::runtime_error(message);
  }
}

template <class F>
void MustThrow(F &&operation) {
  bool threw = false;
  try {
    operation();
  } catch (std::exception const &) {
    threw = true;
  }
  Require(threw, "Expected operation to fail");
}

NTSTATUS WINAPI FailedGenerator(BCRYPT_ALG_HANDLE, PUCHAR, ULONG, ULONG) {
  return static_cast<NTSTATUS>(0xC0000001L);
}

std::string Read(const fs::path &path) {
  std::ifstream input(path, std::ios::binary);
  Require(input.good(), "Expected file to exist");
  return {std::istreambuf_iterator<char>(input), std::istreambuf_iterator<char>()};
}

int main() {
  fs::path testRoot;
  try {
    Require(Platform::SecureRandomBase64(0).empty(), "Zero bytes should encode to an empty string");
    for (const auto size : {1, 2, 3, 16, 32, 1024}) {
      const auto value = Platform::SecureRandomBase64(size);
      Require(value.size() == static_cast<size_t>(4 * ((size + 2) / 3)), "Wrong base64 length or embedded terminator");
      Require(value.find_first_of("\r\n") == std::string::npos, "Base64 must not contain newlines");
      DWORD decoded = 0;
      Require(CryptStringToBinaryA(value.data(), static_cast<DWORD>(value.size()), CRYPT_STRING_BASE64,
                                  nullptr, &decoded, nullptr, nullptr) != FALSE, "Invalid base64");
      Require(decoded == static_cast<DWORD>(size), "Wrong decoded byte count");
    }
    // This catches a constant/stub implementation; it is not a statistical RNG assessment.
    Require(Platform::SecureRandomBase64(32) != Platform::SecureRandomBase64(32), "Repeated random output");
    for (const auto invalid : {-1.0, 1.5, 1048577.0, std::numeric_limits<double>::infinity(),
                               std::numeric_limits<double>::quiet_NaN()}) {
      MustThrow([&] { Platform::SecureRandomBase64(invalid); });
    }
    MustThrow([] { Platform::SecureRandomBase64(32, FailedGenerator); });

    // Only operate on a new, uniquely named test directory; never use app data.
    testRoot = fs::temp_directory_path() / (L"blixt-native-tests-" + std::to_wstring(GetCurrentProcessId()) +
                                          L"-" + std::to_wstring(GetTickCount64()));
    Require(fs::create_directory(testRoot), "Test directory already exists");
    const auto root = testRoot / L"wallet with spaces \u00e9";
    Platform::EnsureDirectory(root, root);
    Platform::WriteConfig(root, "[Application Options]\nalias=Blixt\n");
    Require(Read(root / L"lnd/lnd.conf") == "[Application Options]\nalias=Blixt\n", "Config was not persisted");
    Platform::WriteConfig(root, "replacement\n");
    Require(Read(root / L"lnd/lnd.conf") == "replacement\n", "Config was not replaced");
    Require(!fs::exists(root / L"lnd/lnd.conf.tmp"), "Temporary config was not consumed");

    const auto logfile = root / L"sample.log";
    { std::ofstream out(logfile, std::ios::binary); out << "one\r\ntwo\r\nthree\r\n"; }
    Require(Platform::TailFile(logfile, 2) == "two\nthree", "CRLF log tail is incorrect");
    Require(Platform::TailFile(logfile, 0).empty(), "Zero-line tail should be empty");
    Require(Platform::TailFile(root / L"missing.log", 10).empty(), "Missing log should be empty");
    MustThrow([&] { Platform::TailFile(logfile, -1); });
    MustThrow([&] { Platform::TailFile(logfile, 1.5); });
    { std::ofstream out(logfile, std::ios::binary); out << "one\ntwo"; }
    Require(Platform::TailFile(logfile, 1) == "two", "Unterminated final line is incorrect");

    { std::ofstream out(logfile, std::ios::binary); out << "history\n"; }
    Platform::LogTailReader reader(logfile);
    Require(reader.Read().empty(), "Observer replayed existing history");
    { std::ofstream out(logfile, std::ios::binary | std::ios::app); out << "first\r\npartial"; }
    Require(reader.Read() == std::vector<std::string>{"first"}, "Append or partial-line handling failed");
    { std::ofstream out(logfile, std::ios::binary | std::ios::app); out << " line\nsecond\n"; }
    Require(reader.Read() == std::vector<std::string>{"partial line", "second"}, "Split line or batch lost");
    Require(reader.Read().empty(), "Observer duplicated lines");
    { std::ofstream out(logfile, std::ios::binary); out << "short\n"; }
    Require(reader.Read() == std::vector<std::string>{"short"}, "Truncation was not detected");
    fs::rename(logfile, root / L"sample.log.1");
    { std::ofstream out(logfile, std::ios::binary); out << "replacement longer than previous file\n"; }
    Require(reader.Read() == std::vector<std::string>{"replacement longer than previous file"},
            "Rotation to a larger file was not detected");
    const auto delayed = root / L"delayed.log";
    Platform::LogTailReader delayedReader(delayed);
    Require(delayedReader.Read().empty(), "Missing log should be retried");
    { std::ofstream out(delayed, std::ios::binary); out << "created later\n"; }
    Require(delayedReader.Read() == std::vector<std::string>{"created later"}, "Late log creation was lost");

    const auto backup = root / L"channel backup \u00e9.backup";
    const std::string binary("\0\xff\x80\r\n", 5);
    Blixt::BackupFile::Write(backup, binary);
    Require(Blixt::BackupFile::Read(backup) == binary, "Backup bytes changed");
    Blixt::BackupFile::Write(backup, "replacement");
    Require(Blixt::BackupFile::Read(backup) == "replacement", "Backup replacement failed");
    MustThrow([&] { Blixt::BackupFile::Write(backup, ""); });
    Require(Blixt::BackupFile::Read(backup) == "replacement", "Invalid export damaged existing backup");
    MustThrow([&] { Blixt::BackupFile::Read(root / L"missing.backup"); });
    { std::ofstream empty(root / L"empty.backup"); }
    MustThrow([&] { Blixt::BackupFile::Read(root / L"empty.backup"); });
    MustThrow([&] { Platform::Remove(root, root); });
    MustThrow([&] { Platform::Remove(root, root / L"../outside"); });
    MustThrow([&] { Platform::Remove(root, testRoot / L"wallet with spaces \u00e9-sibling"); });
    const auto data = root / L"lnd/data";
    Platform::EnsureDirectory(root, data);
    { std::ofstream out(data / L"wallet.db"); out << "test wallet"; }
    { std::ofstream out(data / L"channel.db"); out << "test channel"; }
    Platform::Remove(root, data / L"wallet.db");
    Require(!fs::exists(data / L"wallet.db"), "Wallet was not removed");
    Require(fs::exists(data / L"channel.db"), "Wallet deletion removed channel data");
    Platform::Remove(root, data);
    Require(fs::exists(root / L"lnd/lnd.conf"), "Data deletion removed configuration");
    Require(Platform::Remove(root, data), "Deleting absent data should be idempotent");

    // Directory symlinks require Developer Mode or elevation; exercise when available.
    const auto outside = testRoot / L"outside";
    fs::create_directory(outside);
    { std::ofstream out(outside / L"keep.txt"); out << "keep"; }
    const auto link = root / L"link";
    if (CreateSymbolicLinkW(link.c_str(), outside.c_str(),
                            SYMBOLIC_LINK_FLAG_DIRECTORY | SYMBOLIC_LINK_FLAG_ALLOW_UNPRIVILEGED_CREATE)) {
      MustThrow([&] { Platform::Remove(root, link / L"keep.txt"); });
      MustThrow([&] { Platform::Remove(root, link); });
      Require(Read(outside / L"keep.txt") == "keep", "Deletion escaped through a symlink");
      fs::remove(link);
    } else {
      std::cout << "SKIP: symlink checks require Developer Mode or symlink privilege\n";
    }
    // testRoot was created exclusively above and contains only this test's files.
    fs::remove_all(testRoot);
    std::cout << "PASS: secure random generation/failure, input validation, config persistence, log tails, live log append/rotation/truncation/late creation, deletion boundaries\n";
    return 0;
  } catch (std::exception const &error) {
    std::cerr << "FAIL: " << error.what() << '\n';
    if (!testRoot.empty()) {
      std::cerr << "Test artifacts retained at " << testRoot << '\n';
    }
    return 1;
  }
}
