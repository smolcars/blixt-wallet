#include "../camera/native/CameraQrDecoder.h"
#include <cassert>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <vector>

int main(int argc, char **argv) {
  assert(argc == 2);
  Blixt::CameraQrDecoder decoder;
  int tested = 0;
  bool failed = false;
  for (auto const &file : std::filesystem::directory_iterator(argv[1])) {
    if (file.path().extension() != ".bin") continue;
    std::ifstream stream(file.path(), std::ios::binary);
    uint32_t header[4];
    stream.read(reinterpret_cast<char *>(header), sizeof(header));
    std::string expected(header[3], '\0');
    stream.read(expected.data(), expected.size());
    std::vector<uint8_t> pixels(static_cast<size_t>(header[1]) * header[2]);
    stream.read(reinterpret_cast<char *>(pixels.data()), pixels.size());
    assert(stream.good());
    const auto decoded = decoder.Decode(pixels.data(), header[0], header[1], header[2]);
    if (decoded != expected) {
      std::cerr << "Decode failed: " << file.path().filename() << '\n';
      failed = true;
    }
    ++tested;
  }
  assert(tested == 12);
  if (failed) return 1;
  std::vector<uint8_t> blank(128 * 128 * 4, 255);
  assert(decoder.Decode(blank.data(), 128, 128, 128 * 4).empty());
  bool rejected = false;
  try { decoder.Decode(blank.data(), 128, 128, 128); }
  catch (std::invalid_argument const &) { rejected = true; }
  assert(rejected);
  std::cout << "Passed 12 QR fixtures (including dense, mirrored and rotated), blank frame and invalid stride.\n";
}
