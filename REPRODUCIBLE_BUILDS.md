# Reproducing Android releases

Use the section for [Blixt Wallet 0.9.0](#blixt-wallet-090) to check the historical GitHub APK. The current wallet uses Turbo LND and a different JavaScript toolchain.

## Compare a published APK

Use Python 3.11 or later. The comparison reads uncompressed files directly from the two archives. It checks names and SHA-256 digests, including DEX, resources, native libraries, the manifest and the Hermes bundle.

```sh
python3 scripts/android-repro.py compare published.apk rebuilt.apk
python3 scripts/android-repro.py compare published.apk first.json
python3 scripts/android-repro.py compare --strict published.apk rebuilt.apk
```

The default comparison accepts APKs or JSON manifests from CI. It excludes JAR signature files, the APK signing block and ZIP metadata such as timestamps, alignment and compression. Differences in native build IDs, JavaScript hashes and Android resources count as failures.

Use `--strict` with two APKs to also compare every byte outside the signing block and require the same block offsets. Verify the release signature separately to establish the publisher's identity. Compare like variants. A Google Play split and a standalone GitHub APK have different contents.

## Build a current mainnet APK

Use a clean Linux x86-64 environment with the Node and Bun versions in [.node-version](.node-version) and [.bun-version](.bun-version), JDK 17, Python 3.11+, Android SDK 36, build tools 36.0.0, CMake 3.22.1 and NDK 28.2.13676358. Set `ANDROID_HOME` to the SDK. Start at the commit being verified. Run the following from a checkout containing that commit, in a fresh environment each time.

```bash
set -euo pipefail
revision=$(git rev-parse HEAD)
export GRADLE_USER_HOME=/tmp/blixt-android/gradle
mkdir /tmp/blixt-android
git clone --quiet --no-checkout "$PWD" /tmp/blixt-android/wallet
cd /tmp/blixt-android/wallet
git checkout --detach "$revision"
bun install --frozen-lockfile
node scripts/verify-lnd.js
(cd android && bash gradlew :app:assembleChainmainnetNormalRelease --no-build-cache)
python3 scripts/android-repro.py record \
  android/app/build/outputs/apk/chainmainnetNormal/release/*.apk \
  /tmp/blixt-android/manifest.json
```

CI runs the [release workflow](.github/workflows/reproducible-android.yml) on version tags and manual dispatch. It uses two separate Ubuntu 24.04 runners and the same absolute paths. Android C++ tools can retain source, SDK and Gradle paths even after stripping. The release variant fixes React Native’s development server address at loopback. Debug builds keep host discovery. Neither CI job needs the release signing key.

Compare both JSON files to check the inputs as well as the payload. Before shipping, compare the final signed APK to a matching CI manifest and attach the manifest to the release.

```sh
python3 scripts/android-repro.py compare first.json second.json
python3 scripts/android-repro.py compare first.json published.apk
```

### Trace an unexpected change

- **LND** — The manifest identifies the wallet, lockfile, Turbo LND revision, fork tag and commit, archive checksum and library digests before and after Android packaging. The installer checks the four downloaded Android libraries even on a cache hit. The recorder checks the APK library against the verified input and its NDK-stripped form.
- **Turbo LND 0.0.23** — This package published archive hashes only. [The compatibility manifest](scripts/lnd-0.0.23.json) records the verified archive members and historical source pin. Newer packages need to supply these in `artifacts.json`. See [how to rebuild the native libraries](https://github.com/smolcars/react-native-turbo-lnd/blob/72b5fe2666edc8fba4406c090012f13929690549/REPRODUCIBLE_BUILDS.md).
- **Hermes** — `metroInputSha1` is the SHA-1 of the JavaScript input recorded in the Hermes header. Compare it before investigating bytecode. Check line endings, ignored generated files and tool versions. The payload uses SHA-256 for the final bundle.
- **Resources or C++** — Inspect the development server resource with `aapt2 dump resources`. For native differences check the NDK version, build directory and ELF build ID. Run in a fresh checkout to exclude old native objects.

## Blixt Wallet 0.9.0

The reference is the [mainnet GitHub APK](https://github.com/smolcars/blixt-wallet/releases/download/v0.9.0/blixt-wallet-mainnet-0.9.0.apk) from wallet commit `66472bcc5be09626c8f1cdbfc3d2fc641f74bafb`. This procedure addresses the two discrepancies in [WalletScrutiny’s report](https://github.com/smolcars/blixt-wallet/issues/1510#issuecomment-7906038752).

| Input or file | Expected digest |
| --- | --- |
| Published signed APK, SHA-256 | `2d2a5098f821acd1b7402aaf0aef661fd9d7287c251053d2ac193dcb4fb4ca52` |
| `lib/arm64-v8a/liblnd.so`, SHA-256 | `017fe449465e9d09e11de848ba8d59ed7a9da440c2f71b5cb9333fbf4348cfa7` |
| `proto/lightning.js`, SHA-256 | `43ac25f4e993a5b9116f71eec9e621c911812cd944e65c5171019e4d475befb7` |
| Metro input, SHA-1 | `5b4037bad780d6be4950cc0c68c01cdd8b918d93` |
| `assets/index.android.bundle`, SHA-256 | `91cf4e8fda2f6b654caf6b4c97e9484cae2a301150ee02b947edb0331cba30e5` |

### Rebuild the two reported files

On Windows x64, use PowerShell 7.3+, Git, WSL with a Linux distribution, Node 22.11.0 and Bun 1.3.11. These versions reproduced the release. The original workstation’s exact Node and Bun versions were not recorded. Use fresh, short directories without spaces. Run these commands from a checkout containing this guide.

```powershell
pwsh -NoProfile -File scripts/repro-0.9.0.ps1 -WalletDirectory C:\tmp\wallet090 -BundleOnly
```

[The script](scripts/repro-0.9.0.ps1) checks out v0.9.0 with LF endings. It generates the missing module separately from [the earlier proto tree](https://github.com/smolcars/blixt-wallet/tree/c35c09fd43c7a9872212fd2b440056eb219fccdc/proto) using `protobufjs@7.2.5` and `protobufjs-cli@1.1.3`. Only the generated JavaScript goes into the wallet checkout. The equivalent generator command is

```sh
node node_modules/protobufjs-cli/bin/pbjs -t static-module -w es6 --force-long -o proto/lightning.js "proto/*.proto" "proto/*/*.proto"
```

With LF throughout, Metro produces `03eeaf0f0fe1257ce9fae5f8994c21b15ee24bfd`, the hash reported by WalletScrutiny. Converting only `app.json` and `src/utils/google-drive.ts` to CRLF adds 36 carriage returns to Metro’s output. Both the input hash and the entire Hermes bundle then match the APK.

For LND, install the [historical native prerequisites](https://github.com/smolcars/react-native-turbo-lnd/blob/72b5fe2666edc8fba4406c090012f13929690549/REPRODUCIBLE_BUILDS.md#blixt-wallet-090). Use the following pinned script.

```powershell
git clone https://github.com/smolcars/react-native-turbo-lnd.git C:\tmp\turbo090
git -C C:\tmp\turbo090 checkout --detach 72b5fe2666edc8fba4406c090012f13929690549
pwsh -NoProfile -File C:\tmp\turbo090\scripts\repro-0.9.0\build.ps1 -OutputDirectory C:\tmp\lnd090
```

The binary records `f885616e334e29c9b9f39acfd5dda2bf4d16f0eb` and `vcs.modified=true`. The [recovered changes](https://github.com/hsjoberg/lnd/compare/blixt-v0.9.0-base...blixt-v0.9.0-recovered) handle shutdown in both `lnd.Main` and the mobile `LoadConfig` error path. The native recipe checks out the original base, applies the recovery diff and builds with the historical version string. Checking out the reconstruction commit directly would embed a different revision. The old wallet [packaged an existing library](https://github.com/smolcars/blixt-wallet/blob/v0.9.0/android/app/src/main/jni/CMakeLists.txt#L20-L30), so later Git operations on LND could leave that earlier build in the app.

### Check the complete GitHub APK

For a full comparison use an isolated Windows VM, JDK 17, Android SDK 36, NDK 28.2.13676358 and CMake 3.22.1. The historical C++ libraries depend on absolute Windows paths. Use the original profile `C:\Users\CocoT1`, Gradle cache under `.gradle`, SDK under `AppData\Local\Android\Sdk` and wallet directory shown below. Keep any working copy elsewhere. The script requires a new destination, uses the rebuilt unstripped LND library and restores the published development server resource for this build only. No network configuration change or release key is needed.

```powershell
pwsh -NoProfile -File scripts/repro-0.9.0.ps1 -WalletDirectory C:\Users\CocoT1\Projects\blixt-wallet -LndDirectory C:\tmp\lnd090
python scripts/android-repro.py compare --strict .\blixt-wallet-mainnet-0.9.0.apk C:\Users\CocoT1\Projects\blixt-wallet\android\app\build\outputs\apk\chainmainnetNormal\release\app-chainmainnet-normal-release.apk
```

The recovery build matched all 1,250 APK entries (128,080,382 decompressed bytes). Both APKs have 119,674,837 bytes. Every byte outside the 16,384-byte signing block at offsets 119,573,360 through 119,589,743 matched, including ZIP metadata and compressed data.

The recovery used a separate checkout and mapped source paths at compile time. Reanimated's ThinLTO build also needed the original CMake object paths and the same path separators. The VM layout above avoids that remapping. The rebuilt APK uses the debug signing key, so its whole-file SHA-256 differs from the published one.
