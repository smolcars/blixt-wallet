# Reproducing and signing Blixt Android releases

For the historical GitHub APK see [Blixt Wallet 0.9.0](#blixt-wallet-090). The procedure below applies to commits that include the unsigned release workflow.

## Release from CI

The [Reproducible Android release workflow](.github/workflows/reproducible-android.yml) runs on pushes of `v*` tags and on manual dispatch. It covers the **mainnet, normal, arm64-v8a** release variant. The ordinary pull request build produces a debug APK.

1. Commit and review the release sources, version name and version code. Tag that commit. The tag, dependency lockfile and native source pins must remain available to reviewers.
2. Wait for **both** clean Docker builds and the comparison job. CI compares every byte of the unsigned APK, unsigned AAB and manifest. It checks each file's SHA-256 and reports changed ZIP entries on a mismatch. Resolve any difference before signing.
3. Confirm the commit in the run summary. Download **verified-unsigned-mainnet**. Ignore the short-lived `candidate-*` artifacts. Copy the SHA-256 of **manifest.json** from the comparison job summary, independently of the downloaded ZIP.
4. Check out that exact commit on the signing machine. Run the local command below. Keep the release and Play upload keys off CI.

The artifact contains `blixt-mainnet-unsigned.apk`, `blixt-mainnet-unsigned.aab` and `manifest.json`. The workflow has read-only repository access and never signs or publishes a release.

## Sign locally without recompiling

Use a trusted checkout, Git, Python 3.11+, JDK 17 on PATH and Android SDK Build Tools 36.0.0 under `ANDROID_HOME`. No Gradle build, dependency install or Docker is needed for signing. Run from the checkout root. Replace the example digest and key details. On Windows you can use `py -3.12` in place of `python3`.

```sh
python3 scripts/android-repro.py sign verified-unsigned-mainnet.zip signed --manifest-sha256 MANIFEST_SHA256_FROM_CI --keystore /path/to/release.jks --alias release
```

The command also accepts an extracted directory in place of the ZIP. By default the same key signs both files. If Google Play uses a separate upload key, append `--upload-keystore /path/to/upload.jks --upload-alias upload`. Supply passwords at the Android and JDK tool prompts. The bundle check may ask for the keystore password again to export the public certificate.

The helper checks the manifest digest, checkout revision, unsigned state and both file digests before signing private temporary copies. It signs the APK with [apksigner](https://developer.android.com/tools/apksigner) and the AAB with [jarsigner](https://docs.oracle.com/en/java/javase/17/docs/specs/man/jarsigner.html). It verifies both signatures and compares every non-signature entry with the CI manifest. Strict JAR verification trusts only the selected public certificate in a temporary store. The original unsigned files stay intact.

A successful run creates a new `signed` directory containing `blixt-wallet-mainnet.apk`, `blixt-wallet-mainnet.aab` and `SHA256SUMS`. Check the printed APK certificate fingerprint against the established release certificate. Publish the signed APK, checksums and CI manifest with the tag. Upload the signed AAB to Play Console. Play distributes separately signed, device-specific APKs, which require a separate comparison.

## Rebuild independently

Use Git, Python 3.11+, Docker with Linux amd64 support, and a clean checkout of the tag. Allow about 30 GB of free space for an image and a build. The build downloads the Android SDK and NDK subject to [Google's SDK terms](https://developer.android.com/studio/terms). Run the same command as CI from the repository root. Choose a new destination each time.

```sh
python3 scripts/android-repro.py build dist/first
python3 scripts/android-repro.py build dist/second
python3 scripts/android-repro.py compare-unsigned dist/first dist/second
```

On Linux and macOS, `./build.sh dist/first` is a shortcut for the first command. With no argument it writes to `dist/unsigned-mainnet`. On Apple Silicon, enable Linux amd64 emulation in Docker.

The [Dockerfile](Dockerfile) pins the Linux image and tool downloads. Only the Dockerfile and tool version files enter the image build. The [build script](scripts/build-android.sh) receives a Git archive, with no host directories, user caches or signing settings mounted. Each run uses the same in-container paths and a fresh Gradle home. The Gradle property `-PblixtUnsignedRelease=true` disables both release signing and the usual debug key fallback. Local development builds keep their existing behavior.

For independent verification, compare the locally built manifest digest with the published one. To check the signed GitHub APK, install [apksigcopier](https://pypi.org/project/apksigcopier/) and put Android's `apksigner` on PATH. Use the same tag and variant.

```sh
apksigner verify --verbose --print-certs published.apk
apksigcopier compare --unsigned published.apk dist/first/blixt-mainnet-unsigned.apk
python3 scripts/android-repro.py compare published.apk dist/first/manifest.json
```

The signature comparison verifies the published signing data against the independent rebuild. Blixt targets API 24 and above, so the local signer preserves the APK's existing alignment and uses the APK signing block without adding JAR signature files. The Python comparison checks uncompressed entry names and SHA-256 digests. It excludes JAR signature files, the APK signing block and ZIP metadata. For two already signed APKs with identical signing block offsets, `compare --strict published.apk rebuilt.apk` also checks every byte outside that block. It requires two signing blocks and cannot compare an unsigned file.

## Maintain the build inputs

- R8 includes compilation duration in the app bundle. For unsigned releases, Gradle sets only `compilation.buildTimeNs` to zero in the intermediate R8 metadata before packaging. Keep the DEX checksums and other fields intact. Recheck this step when upgrading the Android Gradle plugin.
- Keep [Node](.node-version), [Bun](.bun-version) and the matching Dockerfile hashes in sync. Pin the Gradle distribution checksum in [gradle-wrapper.properties](android/gradle/wrapper/gradle-wrapper.properties).
- The release build installs JavaScript dependencies from the frozen Bun lockfile and explicitly downloads only the Turbo LND Android archive. It verifies each ABI against the package manifest or the [0.0.23 compatibility manifest](scripts/lnd-0.0.23.json). It checks packaged LND against the verified library or its NDK-stripped form, and verifies that both formats contain the same LND and Hermes bytes. This authenticates the pinned binary input. To audit its source independently, also follow the [Turbo LND native reproduction guide](https://github.com/smolcars/react-native-turbo-lnd/blob/72b5fe2666edc8fba4406c090012f13929690549/REPRODUCIBLE_BUILDS.md).
- Gradle verifies release dependency checksums from [the Linux verification metadata](scripts/android-verification-metadata.xml). Update it in a disposable build of the pinned image with Gradle's `--write-verification-metadata sha256` when changing dependencies. Review the new coordinates and digests before committing. CI only reads the reviewed metadata.
- On a mismatch, compare `payload` and `bundlePayload` in the two manifests. For Hermes, `metroInputSha1` identifies the JavaScript input recorded in the bytecode header. Check generated sources and line endings. For native libraries inspect the NDK version, ELF build IDs and absolute build paths. The release development server address is fixed at loopback.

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
