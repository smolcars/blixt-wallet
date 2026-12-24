#!/usr/bin/env bash
# Inside the pinned image, in a fresh archive of the selected commit.
set -euo pipefail
mkdir -p "$HOME" /tmp/blixt-android/out
# Keep a baseline for tracked and generated file checks. No host .git is mounted.
cp scripts/android-verification-metadata.xml android/gradle/verification-metadata.xml
git init -q
git add -f .

bun install --frozen-lockfile --ignore-scripts
node node_modules/react-native-turbo-lnd/fetch-lnd.js --targets=android | sed -E 's/\?.*$//'
node scripts/verify-lnd.js
(
  cd android
  export JAVA_TOOL_OPTIONS="-XX:ActiveProcessorCount=4 -Dfile.encoding=UTF-8"
  bash gradlew --no-daemon --no-build-cache --max-workers=4 \
    -PblixtUnsignedRelease=true -Pandroid.builder.sdkDownload=false \
    :app:assembleChainmainnetNormalRelease :app:bundleChainmainnetNormalRelease
)

out=/tmp/blixt-android/out
cp android/app/build/outputs/apk/chainmainnetNormal/release/*.apk "$out/blixt-mainnet-unsigned.apk"
cp android/app/build/outputs/bundle/chainmainnetNormalRelease/*.aab "$out/blixt-mainnet-unsigned.aab"
zipalign -c -P 16 4 "$out/blixt-mainnet-unsigned.apk"
python3 scripts/android-repro.py record "$out/blixt-mainnet-unsigned.apk" "$out/manifest.json" \
  --bundle "$out/blixt-mainnet-unsigned.aab"
