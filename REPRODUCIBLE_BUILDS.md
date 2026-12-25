# Reproducing and signing Blixt Android releases

To verify a published GitHub APK, check out its release tag and [rebuild independently](#rebuild-independently). These instructions apply to releases that include the unsigned build workflow.

## Release from CI

Pushing a `v*` tag automatically starts the [Reproducible Android release workflow](.github/workflows/reproducible-android.yml). It builds the **mainnet, normal, arm64-v8a** release variant twice on separate runners. The ordinary pull request build produces a debug APK.

An optional test run before tagging uses the same checks. Once the workflow is on the default branch, open **Actions → Reproducible Android release → Run workflow** and select the branch to test. Use the tagged run for distribution.

1. Commit and review the release sources, version name and version code. Tag that commit. The tag, dependency lockfile and native source pins must remain available to reviewers.
2. Wait for **both** clean Docker builds and the comparison job. CI compares every byte of the unsigned APK, unsigned AAB and manifest. It checks each file's SHA-256 and reports changed ZIP entries on a mismatch. Resolve any difference before signing.
3. Confirm the commit in the run summary. Download **verified-unsigned-mainnet**. Ignore the short-lived `candidate-*` artifacts. Copy the SHA-256 of **manifest.json** from the comparison job summary, independently of the downloaded ZIP.
4. Check out that exact commit on the signing machine. Run the local command below. Keep the release and Play upload keys off CI.

The artifact contains `blixt-mainnet-unsigned.apk`, `blixt-mainnet-unsigned.aab` and `manifest.json`. The workflow has read-only repository access and never signs or publishes a release.

## Sign locally without recompiling

Use a trusted checkout, Git, [Bun](.bun-version), JDK 17 on PATH and Android SDK Build Tools 36.0.0 under `ANDROID_HOME`. No Gradle build, dependency install or Docker is needed for signing. Run from the checkout root. Replace the example digest and key details.

```sh
bun run android:release sign verified-unsigned-mainnet.zip signed --manifest-sha256 MANIFEST_SHA256_FROM_CI --keystore /path/to/release.jks --alias release
```

The command also accepts an extracted directory in place of the ZIP. By default the same key signs both files. If Google Play uses a separate upload key, append `--upload-keystore /path/to/upload.jks --upload-alias upload`. Supply passwords at the Android and JDK tool prompts. The bundle check may ask for the keystore password again to export the public certificate.

The helper checks the manifest digest, checkout revision, unsigned state and both file digests before signing private temporary copies. It signs the APK with [apksigner](https://developer.android.com/tools/apksigner) and the AAB with [jarsigner](https://docs.oracle.com/en/java/javase/17/docs/specs/man/jarsigner.html). It verifies both signatures and compares every non-signature entry with the CI manifest. Strict JAR verification trusts only the selected public certificate in a temporary store. The original unsigned files stay intact.

A successful run creates a new `signed` directory containing `blixt-wallet-mainnet.apk`, `blixt-wallet-mainnet.aab` and `SHA256SUMS`. Check the printed APK certificate fingerprint against the established release certificate. Publish the signed APK, checksums and CI manifest with the tag. Upload the signed AAB to Play Console. Play distributes separately signed, device-specific APKs, which require a separate comparison.

## Rebuild independently

Use Git, [Bun](.bun-version), Docker with Linux amd64 support, and a clean checkout of the tag. Allow about 30 GB of free space for an image and a build. The build downloads the Android SDK and NDK subject to [Google's SDK terms](https://developer.android.com/studio/terms). Run the same command as CI from the repository root. Choose a new destination each time.

```sh
bun run android:release build dist/first
bun run android:release build dist/second
bun run android:release compare-unsigned dist/first dist/second
```

On Linux and macOS, `./build.sh dist/first` is a shortcut for the first command. With no argument it writes to `dist/unsigned-mainnet`. On Apple Silicon, enable Linux amd64 emulation in Docker.

The [Dockerfile](Dockerfile) pins the Linux image and tool downloads. Only the Dockerfile and tool version files enter the image build. The [build script](scripts/build-android.sh) receives a Git archive, with no host directories, user caches or signing settings mounted. Each run uses the same in-container paths and a fresh Gradle home. The Gradle property `-PblixtUnsignedRelease=true` disables both release signing and the usual debug key fallback. Local development builds keep their existing behavior.

For independent verification, compare the locally built manifest digest with the published one. Put Android's `apksigner` on PATH and use the same tag and variant as the published GitHub APK.

```sh
apksigner verify --verbose --print-certs published.apk
bun run android:release compare --strict published.apk dist/first/blixt-mainnet-unsigned.apk
bun run android:release compare published.apk dist/first/manifest.json
```

Check the signing certificate fingerprint printed by `apksigner` against the established release certificate. The Bun command checks the contents separately. `compare --strict` checks the APK byte for byte, allowing only the signing block, its zero padding and the updated ZIP directory offset. It also accepts two signed APKs with matching signing block boundaries. The manifest comparison checks the uncompressed names and SHA-256 digests of the payload entries.

## Maintain the build inputs

- R8 includes compilation duration in the app bundle. For unsigned releases, Gradle sets only `compilation.buildTimeNs` to zero in the intermediate R8 metadata before packaging. Keep the DEX checksums and other fields intact. Recheck this step when upgrading the Android Gradle plugin.
- Keep [Node](.node-version), [Bun](.bun-version) and the matching Dockerfile hashes in sync. Pin the Gradle distribution checksum in [gradle-wrapper.properties](android/gradle/wrapper/gradle-wrapper.properties).
- The release build installs JavaScript dependencies from the frozen Bun lockfile and downloads only the Turbo LND Android archive. It verifies each ABI against the package manifest or the [0.0.23 compatibility manifest](scripts/lnd-0.0.23.json). It checks packaged LND against the verified library or its NDK-stripped form, and verifies that the APK and AAB contain the same LND and Hermes bytes.
- The wallet build checks a prebuilt LND library. To rebuild it from source, check out [Turbo LND](https://github.com/smolcars/react-native-turbo-lnd) at `turboLnd.revision` from the wallet manifest. Follow the native build instructions for that revision and compare the Android archive digest with `archive` in the wallet manifest.
- Gradle verifies release dependency checksums from [the Linux verification metadata](scripts/android-verification-metadata.xml). Update it in a disposable build of the pinned image with Gradle's `--write-verification-metadata sha256` when changing dependencies. Review the new coordinates and digests before committing. CI only reads the reviewed metadata.
- On a mismatch, compare `payload` and `bundlePayload` in the two manifests. For Hermes, `metroInputSha1` identifies the JavaScript input recorded in the bytecode header. Check generated sources and line endings. For native libraries inspect the NDK version, ELF build IDs and absolute build paths. The release development server address is fixed at loopback.
