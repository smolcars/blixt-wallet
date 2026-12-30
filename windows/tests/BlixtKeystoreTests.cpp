#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include "../BlixtWallet/BlixtKeystorePlatform.h"
#include <iostream>
#include <thread>

namespace Platform = Blixt::Platform;
namespace fs = std::filesystem;

void Require(bool condition, const char *message) {
  if (!condition) throw std::runtime_error(message);
}

template <class F> void MustThrow(F &&operation) {
  bool threw = false;
  try { operation(); } catch (...) { threw = true; }
  Require(threw, "Expected failure");
}

std::string Read(const fs::path &path) {
  std::ifstream input(path, std::ios::binary);
  Require(input.good(), "Expected test file");
  return {std::istreambuf_iterator<char>(input), std::istreambuf_iterator<char>()};
}

void Write(const fs::path &path, const std::string &value) {
  std::ofstream output(path, std::ios::binary | std::ios::trunc);
  output.exceptions(std::ios::failbit | std::ios::badbit);
  output << value;
}

BOOL WINAPI FailReplace(LPCWSTR, LPCWSTR, DWORD) {
  SetLastError(ERROR_DISK_FULL);
  return FALSE;
}

int wmain(int argc, wchar_t **argv) {
  fs::path root;
  try {
    winrt::init_apartment();
    if (argc == 2) {
      // The runner creates an isolated .NET DPAPI fixture, never wallet data.
      Platform::ProtectedKeystore compatible(argv[1]);
      Require(compatible.Get("interop") == "synthetic-dotnet", "Cannot read .NET DPAPI format");
      compatible.Set("interop", "synthetic-native");
      std::cout << "DPAPI interoperability fixture passed\n";
      return 0;
    }
    root = fs::temp_directory_path() / (L"blixt-keystore-test-" + std::to_wstring(GetCurrentProcessId()) +
                                      L"-" + std::to_wstring(GetTickCount64()));
    Require(fs::create_directory(root), "Test directory must be new");
    Platform::ProtectedKeystore store(root);
    Require(!store.Get("missing"), "Missing key must be null");
    store.Set("password", "synthetic-password");
    const auto path = root / L"keystore.dpapi";
    const auto original = Read(path);
    Require(original.find("synthetic-password") == std::string::npos, "Secret was written as plaintext");
    Require(store.Get("password") == "synthetic-password", "Roundtrip failed");
    store.Set("unicode", "synthetic-å漢字🔒");
    store.Set("empty", "");
    store.Set("large", std::string(4096, 'x'));
    store.Set("nul", std::string("a\0b", 3));
    Platform::ProtectedKeystore reopened(root);
    Require(reopened.Get("unicode") == "synthetic-å漢字🔒", "Unicode failed");
    Require(reopened.Get("empty") == "", "Empty string was lost");
    Require(reopened.Get("large") == std::string(4096, 'x'), "Large secret failed");
    Require(reopened.Get("nul") == std::string("a\0b", 3), "Embedded null failed");
    store.Set("seed", R"(["synthetic"])");
    store.Remove("seed");
    store.Remove("missing");
    Require(!reopened.Get("seed") && reopened.Get("password") == "synthetic-password", "Remove failed");

    // A failed final replacement leaves the previous file byte-for-byte intact.
    const auto beforeFailure = Read(path);
    Platform::ProtectedKeystore failing(root, FailReplace);
    MustThrow([&] { failing.Set("password", "replacement"); });
    Require(Read(path) == beforeFailure, "Failed write damaged old file");
    Require(!fs::exists(root / L"keystore.dpapi.tmp"), "Failed write left temporary file");
    Write(root / L"keystore.dpapi.tmp", "simulated interrupted encrypted write");
    store.Set("afterCrash", "ok");
    Require(store.Get("afterCrash") == "ok", "Stale temporary file prevented recovery");

    // Concurrent read-modify-write operations must preserve both keys.
    std::exception_ptr firstError, secondError;
    std::thread first([&] {
      try { winrt::init_apartment(); for (int i = 0; i < 10; ++i) store.Set("first", std::to_string(i)); }
      catch (...) { firstError = std::current_exception(); }
    });
    std::thread second([&] {
      try { winrt::init_apartment(); for (int i = 0; i < 10; ++i) reopened.Set("second", std::to_string(i)); }
      catch (...) { secondError = std::current_exception(); }
    });
    first.join(); second.join();
    if (firstError) std::rethrow_exception(firstError);
    if (secondError) std::rethrow_exception(secondError);
    Require(store.Get("first") == "9" && store.Get("second") == "9", "Concurrent update lost data");
    {
      Platform::KeystoreDetail::Handle lock(CreateFileW((root / L"keystore.lock").c_str(), GENERIC_READ | GENERIC_WRITE,
                                                       0, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
      MustThrow([&] { store.Set("locked", "value"); });
    }

    const auto good = Read(path);
    auto tampered = good;
    tampered[tampered.size() - 8] = tampered[tampered.size() - 8] == 'A' ? 'B' : 'A';
    for (const auto &bad : {std::string(), std::string("not-base64!"), good.substr(0, good.size() / 2), tampered}) {
      Write(path, bad);
      MustThrow([&] { store.Get("password"); });
      MustThrow([&] { store.Set("password", "do-not-overwrite"); });
      MustThrow([&] { store.Remove("password"); });
      Require(Read(path) == bad, "Corrupt data was overwritten");
    }
    // Valid DPAPI containing an invalid schema also must fail closed.
    auto malformed = std::string(R"({"password":42})");
    Write(path, Platform::KeystoreDetail::Protect(malformed));
    MustThrow([&] { store.Get("password"); });
    Write(path, good);
    MustThrow([&] { store.Set("tooLarge", std::string(Platform::KeystoreDetail::MaxBytes, 'x')); });
    Require(Read(path) == good, "Oversized write damaged old data");
    fs::remove_all(root);
    std::cout << "DPAPI keystore tests passed (synthetic data only)\n";
    return 0;
  } catch (...) {
    // Do not print exception payloads: parser diagnostics could contain values.
    std::cerr << "DPAPI keystore test failed; isolated fixtures retained for diagnosis\n";
    return 1;
  }
}
