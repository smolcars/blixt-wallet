#Requires -Version 7.3
# Run in a new PowerShell process. Only write into a new disposable checkout.
param(
    [Parameter(Mandatory)][string]$WalletDirectory,
    [string]$LndDirectory,
    [switch]$BundleOnly
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$repo = 'https://github.com/smolcars/blixt-wallet.git'
$wallet = '66472bcc5be09626c8f1cdbfc3d2fc641f74bafb'
$proto = 'c35c09fd43c7a9872212fd2b440056eb219fccdc'
$root = [IO.Path]::GetFullPath($WalletDirectory, (Get-Location).Path)
$tools = "$root-pbjs"
if ($root -match '\s' -or (Test-Path -LiteralPath $root) -or
    (Test-Path -LiteralPath $tools) -or (Test-Path -LiteralPath "$tools.tar")) {
    throw 'Choose a fresh wallet directory without spaces.'
}
if ((node -v) -ne 'v22.11.0' -or (bun -v) -ne '1.3.11') {
    throw 'This recipe was verified with Node 22.11.0 and Bun 1.3.11.'
}
if (!$BundleOnly) {
    if (!$LndDirectory) { throw 'Supply the output of the historical Turbo LND build with -LndDirectory.' }
    $library = (Resolve-Path "$LndDirectory/lnd/mobile/build/cgo/android/arm64-v8a/liblnd.so").Path
}

git init -q "$root"
git -C "$root" config core.autocrlf false
git -C "$root" fetch --no-tags --depth=1 $repo 'refs/tags/v0.9.0:refs/tags/v0.9.0' $proto
if ((git -C "$root" rev-parse 'v0.9.0^{commit}') -ne $wallet) { throw 'Wrong wallet release.' }
git -C "$root" checkout -q --detach $wallet
git -C "$root" archive --format=tar "--output=$tools.tar" $proto -- proto
New-Item -ItemType Directory -Path $tools | Out-Null
tar.exe -xf "$tools.tar" -C "$tools"
Set-Location -LiteralPath $tools
Set-Content package.json '{"private":true,"dependencies":{"protobufjs":"7.2.5","protobufjs-cli":"1.1.3"}}' -Encoding utf8
bun install --ignore-scripts
node node_modules/protobufjs-cli/bin/pbjs -t static-module -w es6 --force-long -o proto/lightning.js "proto/*.proto" "proto/*/*.proto"
if ((Get-FileHash proto/lightning.js).Hash -ne '43ac25f4e993a5b9116f71eec9e621c911812cd944e65c5171019e4d475befb7') {
    throw 'Unexpected legacy lightning.js.'
}
Copy-Item -LiteralPath proto/lightning.js -Destination "$root/proto/lightning.js"
Set-Location -LiteralPath $root
bun install --frozen-lockfile --ignore-scripts

# These two inputs contribute 36 extra CR bytes to the Metro source.
foreach ($file in 'app.json', 'src/utils/google-drive.ts') {
    $path = Join-Path $root $file
    $content = [IO.File]::ReadAllText($path)
    [IO.File]::WriteAllText($path, ($content -replace '\r?\n', "`r`n"))
}
$dir = 'android/app/build/generated/assets/react/chainmainnetNormalRelease'
if ($BundleOnly) {
    $env:NODE_ENV = 'production'
    $assets = 'android/app/build/generated/res/react/chainmainnetNormalRelease'
    $maps = 'android/app/build/intermediates/sourcemaps/react/chainmainnetNormalRelease'
    New-Item -ItemType Directory -Path $dir, $assets, $maps -Force | Out-Null
    node node_modules/react-native/cli.js bundle --platform android --dev false --reset-cache --entry-file index.js --bundle-output "$dir/index.android.bundle" --assets-dest $assets --sourcemap-output "$maps/index.android.bundle.packager.map" --minify false --max-workers 6
    if ((Get-FileHash "$dir/index.android.bundle" -Algorithm SHA1).Hash -ne '5b4037bad780d6be4950cc0c68c01cdd8b918d93') {
        throw 'Different input to Hermes.'
    }
    wsl.exe --exec node_modules/hermes-compiler/hermesc/linux64-bin/hermesc -w -emit-binary -max-diagnostic-width=80 -out "$dir/rebuilt.hbc" "$dir/index.android.bundle" -O -output-source-map
    $bundle = "$dir/rebuilt.hbc"
} else {
    $jni = 'android/app/src/main/jniLibs/arm64-v8a'
    New-Item -ItemType Directory -Path $jni -Force | Out-Null
    Copy-Item -LiteralPath $library -Destination "$jni/liblnd.so"
    # Run the installed CLI directly. Newer npx can reject this old project's overrides.
    $settings = "$root/android/settings.gradle"
    $text = [IO.File]::ReadAllText($settings).Replace('ex.autolinkLibrariesFromCommand()', 'ex.autolinkLibrariesFromCommand(["node", "node_modules/@react-native-community/cli/build/bin.js", "config"])')
    [IO.File]::WriteAllText($settings, $text)
    # RN 0.84 embedded the host IP. Recreate the public resource in this build only.
    $app = "$root/android/app/build.gradle"
    $marker = 'manifestPlaceholders = [buildType: ""]'
    $text = [IO.File]::ReadAllText($app).Replace($marker, $marker + "`n" + '            resValue "string", "react_native_dev_server_ip", "192.168.1.120"')
    [IO.File]::WriteAllText($app, $text)
    Set-Location android
    .\gradlew.bat :app:assembleChainmainnetNormalRelease --no-daemon
    Set-Location -LiteralPath $root
    $bundle = "$dir/index.android.bundle"
}
if ((Get-FileHash $bundle).Hash -ne '91cf4e8fda2f6b654caf6b4c97e9484cae2a301150ee02b947edb0331cba30e5') {
    throw 'Different Hermes bytecode.'
}
Write-Output "Verified the Blixt 0.9.0 Hermes bundle at $root/$bundle"
