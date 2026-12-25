# Windows Bring-Up

> After the macOS reconciliation, use [windows/README.md](windows/README.md) for current install/build commands and dependency/shim layout. Root-level CLI and node_modules references below describe the earlier bring-up layout.

This file tracks the current React Native Windows bring-up state for `blixt-wallet`.

For the separate upstream-facing note about the Reanimated / Worklets Windows JavaScript fallback, see:

- [WINDOWS_REANIMATED_WORKLETS_UPSTREAM.md](WINDOWS_REANIMATED_WORKLETS_UPSTREAM.md)

## Current Goal

Get a Windows MVP booting with:

- app startup
- navigation
- TurboLnd Windows build integration and real native LND startup
- TurboSqlite
- temporary JS/native shims where required

Feature parity is explicitly deferred.

## Build Status

The Windows project now uses `react-native 0.85.3`, `react-native-windows 0.85.2`, and React `19.2.3`. A Debug x64 build, MSIX package, deployment, and launch completed successfully on 2026-07-28 with Visual Studio 2026 `18.7` and the generated `v145` toolset defaults (then using RNW `0.85.0-preview.1`). The app starts and reaches the main UI. The normal `bun run windows` command was also confirmed working without `--singleproc` on 2026-07-27.

Upgraded to RNW `0.85.2` on 2026-11-14, including its CLI/codegen dependencies
and both Windows NuGet lockfiles. Debug x64 build, deployment and launch passed;
the running `Microsoft.ReactNative.dll` reports `0.85.2`. Runtime checks passed
for BlixtTools, the Windows DPAPI keystore, real LND startup, a 100-line log tail
and live log events. The existing SVG patch remains required and builds successfully.

The main class of native-package failures seen during bring-up was:

- `Microsoft.WindowsAppSDK.targets(19,9): error : No references were found for these Windows App SDK transitive dependencies`

This has shown up in third-party Windows projects that appear older than the current RNW/WinAppSDK expectations. The current app works around those packages by disabling Windows autolinking, using Metro shims, or temporarily suppressing the WinAppSDK verifier where noted below.

### RNW 0.85 preview on Visual Studio 2026

RNW 0.85's CLI requires Visual Studio `18.6.1+`, and its generated C++ app template declares `PlatformToolset=v145`. The current environment uses Visual Studio 2026 `18.7` with the C++ WinUI app development tools and `v145` toolset installed.

The `windows` package script intentionally leaves toolchain selection and MSBuild process concurrency at RNW's defaults:

- `bun run windows`

On the current x64 host, RNW defaults to an x64 build. The successful 2026-07-16 build included AsyncStorage, TurboLnd, TurboSqlite, app linking, and MSIX packaging. No `MinimumVisualStudioVersion`, `PlatformToolset`, or `--singleproc` compatibility override is currently needed.

### Disabled Windows autolinking

These packages are currently disabled for Windows in `react-native.config.js`:

- `react-native-linear-gradient`
  Reason: Windows native project failed the WinAppSDK transitive dependency check.
  App handling: `src/components/BlixtHeader.tsx` no longer imports it at module scope on Windows and uses the non-native gradient path instead.

- `react-native-permissions`
  Reason: Windows native project was generated against RNW `0.76.7` and failed the same WinAppSDK transitive dependency check.
  App handling: Windows autolinking is disabled and Metro resolves imports to `src/shims/react-native-permissions.windows.ts`, because the package's Windows JS entry still calls the native `RNPermissions` TurboModule at runtime. In this repo, Android uses `PermissionsAndroid` and `react-native-permissions` is only used for iOS-specific location permission flows.

- `@react-native-community/slider`
  Reason: Windows native project is an older UWP-style project and still fails the WinAppSDK transitive dependency verifier.
  App handling: Windows Metro resolves imports to `src/shims/slider.windows.tsx`. This keeps fee-rate entry working through the existing numeric text inputs while using a lightweight visual placeholder instead of the native slider.

- `react-native-screens`
  Reason: the package's Windows project was incompatible with the new-architecture bring-up under RNW `0.82.x`; it has not yet been revalidated against the current RNW 0.85 preview.
  App handling: Windows autolinking is disabled and `index.js` calls `enableScreens(Platform.OS !== "windows")` so React Navigation falls back to non-native screen containers on Windows.

- `react-native-webview`
  Reason: Windows native project still imports `Microsoft.ReactNative.Uwp.*` property sheets and explicitly requires `RnwNewArch=false`.
  App handling: Windows autolinking is disabled, Metro resolves imports to `src/shims/webview.windows.tsx`, and the WebLN browser menu item is hidden on Windows. The shim keeps static route imports safe without pretending to provide an embedded browser.

- `@react-native-clipboard/clipboard`
  Reason: Windows native project was created with RNW `0.75.10` and failed the same WinAppSDK transitive dependency check.
  App handling: Windows Metro resolves package imports to `src/shims/clipboard.windows.ts`, because the upstream package hard-fails at import time when `RNCClipboard` is missing. The shim delegates reads and writes to React Native core's `Clipboard`, which RNW implements with the native Windows system clipboard.

### Native filesystem and deferred ArrayBuffer compatibility

The app now uses `@dr.pogodin/react-native-fs`, pinned exactly to `2.39.2`,
in place of `react-native-fs`. Windows uses its native new-architecture module;
the in-memory filesystem shim and its Metro override have been removed.
The web/Electrobun alias still uses the existing web filesystem implementation.
SQLite keeps its existing Windows directory from `BlixtTools.getAppFolderPath()`;
this dependency change does not migrate wallet data.

The package's Windows project is patched through Bun to honor the selected
MSVC toolset (v145 here) instead of hardcoding v143, and to invoke RNW codegen
directly. The published package does not register the `codegen-windows` CLI
command when building from its own directory. Windows support was merged
upstream in [PR #138](https://github.com/birdofpreyru/react-native-fs/pull/138).
The patch also handles empty write/append payloads: Windows' base64 decoder
rejects an empty string with `E_POINTER`, so those calls use an empty buffer.
File-picker UI and channel-backup export/import integration remain separate
work; installing the filesystem does not enable those hidden controls.
Android and Apple native builds need verification after the migration, including
regenerating CocoaPods lockfiles on macOS with `pod install`.

Runtime regression check: `node scripts/test-windows-filesystem-runtime.mjs`
with Metro and a Debug app running. It exercises the public JS API using only
synthetic files in the app's temporary directory, checks the results on disk,
and removes the test directory. It does not start LND or access wallet files.

Validated on 2026-11-26: Debug x64 build, packaging, deployment and launch;
Windows Metro bundle; web production bundle; runtime UTF-8, binary and empty
file round trips, append, partial reads/writes, empty append/write preservation,
copy/move, stat/list, missing-file rejection, on-disk persistence and cleanup.
The repository-wide TypeScript check is blocked by the inherited configuration's
missing `jest` type definitions (`TS2688`); it is not recorded as passing.

Deferred: restore Windows compatibility with the newer ArrayBuffer-based JS API
before raising this pin. Version 2.41.0's shared JS reads expect a numeric handle,
then call native `getArrayBuffer(handle)`; writes pass ArrayBuffers directly.
Its Windows implementation still returns/accepts base64 strings and lacks
`getArrayBuffer`, so those contracts do not agree. See the
[2.41.0 release](https://github.com/birdofpreyru/react-native-fs/releases/tag/v2.41.0).

Windows can retain base64 transport while exposing the same public JS API:

- Add a Windows adapter and a matching string-based native/codegen contract.
- Decode native base64 reads to UTF-8/ASCII/ArrayBuffer as requested; return
  base64 directly when requested.
- Encode strings or ArrayBuffers to base64 before native write/append calls.
- Cover partial reads/writes as well as whole-file operations, empty and binary
  data, Unicode, and precise buffer lengths/offsets.
- Test the adapter and Windows codegen/build; retain direct ArrayBuffer transport
  on platforms that support it. Submit the library fix upstream separately.

This requires conversion overhead on Windows, but no native ArrayBuffer support.
Core's codegenerated C++ ArrayBuffer support first shipped in RN 0.87
([commit](https://github.com/react/react-native/commit/226ef2e7c5d1928d5696dc23efc1b8950ba00e37));
that does not automatically adapt RNW's attributed C++ module implementation.
The adapter is intentionally deferred; do not widen the dependency range yet.

### Native SVG rendering

`react-native-svg` is autolinked on Windows. Both its normal and `/css` imports now resolve to the real library; the two blank SVG shims have been removed. QR components use the native Fabric SVG renderer.

`patches/react-native-svg@15.15.4.patch` carries upstream checkout commit `6536f3ae`: resolve `RnwNewArch` into `UseFabric` before selecting project globals, and respect the selected/default Visual Studio toolset. It also preserves RNW's selected Windows SDK for Fabric instead of overwriting it with `10.0` later in the project. That avoids selecting a newer SDK than the host and losing the C++/WinRT projection for `RNSVG`. Bun applies this tracked patch through `patchedDependencies` during `bun install`; no sibling checkout is required. Remove the patch when upgrading to a release containing these fixes. Use Bun to install dependencies while this patch is required.

The isolated RNW 0.85 test app built and passed native layout/remount checks; the user also confirmed its SVG/QR display looked correct. Blixt's Debug x64 build, packaging, deployment, and launch passed on 2026-10-26 with this integration. The package includes `RNSVG.dll` and its provider, and the running app initializes the real SVG modules without module-loading errors. Scanning Blixt's QR codes remains a manual integration check. Restart Metro after changing the resolver so it stops using the old shims.

### JavaScript-only dependency shims

Screen modules and navigation routes remain statically imported and registered on every platform. Unsupported dependencies are replaced at the Metro boundary instead of conditionally removing whole screens:

- `react-native-keyboard-controller` resolves to `src/shims/react-native-keyboard-controller.windows.tsx`, which provides a pass-through provider and React Native's standard `KeyboardAvoidingView`.
- `@react-native-documents/picker` resolves to `src/shims/react-native-documents-picker.windows.ts`. Its methods reject with an explicit unsupported error; the file-picker controls remain hidden until a real Windows picker is available.
- `@react-native-community/geolocation` and `react-native-maps` resolve to explicit Windows fallbacks. Geolocation reports `POSITION_UNAVAILABLE`, and map UI remains hidden until a Windows map implementation exists.
- `react-native-vision-camera` resolves to `src/shims/react-native-vision-camera.windows.tsx`. Camera routes remain statically registered, but the shim reports no camera device or permission and the scan/Send entry points are hidden on Windows.
- `react-native-drawer-layout` uses its packaged native drawer on Windows. Metro disables `.native` preference only for internal Reanimated and Worklets imports on Windows, restoring their JavaScript fallback while preserving `.windows` precedence.
- `index.js` imports the platform-resolved `src/shims/gesture-handler` bootstrap. The Windows variant is empty because Gesture Handler's root module probes a bridgeless `UIManager` API that RNW rejects even though the package includes a Windows no-op native-module file. React Navigation's stack resolves its own generic no-gesture adapter on Windows.
- `react-native-nitro-tor` resolves to `src/shims/react-native-nitro-tor.windows.ts`, which returns an explicit unsupported result if Tor is enabled on Windows.
- `react-native-turbo-lnd` root imports resolve to the real package and native Windows `BlixtTools.getFlavor()` returns `normal`. The autolinked `TurboLndModuleCxx` calls the fetched x64 `liblnd.dll`. The selected chain remains `mainnet`.
- `src/utils/push-notification.windows.ts` prevents developer-command screens from eagerly loading Notifee on Windows.

This keeps the shared ESM import graph valid for Vite and prevents navigation links from targeting routes that were omitted only to avoid evaluating an unsupported package.

### Real LND startup

After the user confirmed the pending-channel explorer button works with LegendList
3.9.2, disabled the temporary fake-LND mode again (2026-12-01). The Windows Metro
mock redirect is removed and native `BlixtTools.getFlavor()` returns `normal`.

On 2026-12-01, removed the temporary fake-LND override after the user confirmed
the pending-channel explorer button works without a crash. Windows root imports
again use real TurboLnd, and `BlixtTools.getFlavor()` returns `normal`.

### LegendList hit testing (2026-12-01)

Upgraded `@legendapp/list` from 2.0.19 to 3.9.2 and moved all four list imports to
`@legendapp/list/react-native`, as required by the current package exports. Removed
the temporary Windows FlatList fallbacks from Overview and LightningInfo.

The cause was the interaction between LegendList 2.0.19's Fabric `PositionViewState`
and RNW 0.85.2's native hit testing. LegendList positioned absolute cells using
`translateY` (or `translateX`). RNW's `ViewComponentView::hitTest` in
`node_modules/react-native-windows/Microsoft.ReactNative/Fabric/Composition/CompositionViewComponentView.cpp`
subtracts only the Yoga layout frame origin and tests its size; it does not invert
the view transform. Rendering applies the transform separately in `FinalizeTransform`.
Thus later rows were visible at their translated positions, but their native hit
areas stayed at the original layout positions. The zero-offset first row worked.

Controlled test: with Overview restored to LegendList 2.0.19, changing only its
`PositionViewState` positioning from transforms to `top`/`left` made the older row
clickable. That temporary node_modules edit was then removed. Unmodified 3.9.2
already uses `top`/`left` for ordinary native cells; no package patch is needed.
Sticky headers and optional Reanimated positioning still use transforms, so this
upgrade does not fix RNW's general transform hit-testing limitation.

Validation: live Fabric runtime loaded `@legendapp/list/react-native.mjs` with
`LegendListInner2` and `PositionViewState2` mounted. Both older payment rows opened
their matching details. The second channel's menu opened before and after scrolling.
Windows Metro bundle and production web build passed. Project-wide TypeScript
checking remains blocked by existing errors; no list API errors appeared in the
four updated screens. Android/iOS runtime validation remains pending.

Upstream release: https://github.com/LegendApp/legend-list/releases/tag/v3.9.2

On 2026-11-14, removed the Windows Metro mock redirect and changed the native
build flavor to `normal`. Debug x64 build, deployment and launch passed. A fresh
Windows bundle contains `TurboLndModuleCxx` and no TurboLnd mock module. Calling
the app's normal `initializeApp` path started native LND on mainnet; `getState`
advanced from `WAITING_TO_START` to `NON_EXISTING`, with `walletCreated=false`.
No wallet was created by the startup check. Wallet creation, unlock after process
restart, chain sync and channel/payment flows still need testing.

After changing Metro configuration, restart Metro and rebuild the native app.
Debug builds still open `DEV_Commands`; use its `continueCallback()` button to enter the
normal app/onboarding. Windows `NativeLndmobileTools.getStatus()` now uses the
private `LndMobileToolsTurbo` module to call `liblnd.getStatus()` directly, as
Android does through JNI. It reports 0 when stopped and 1 while starting/running;
use LND's `getState` RPC for wallet/RPC readiness. No TurboLnd package patch or
public JavaScript API is needed. The app links TurboLnd's generated import library
(or the existing `LndImportLibPath` override) to read the same DLL instance.

Windows restart actions use `src/utils/restart-app.ts` to show the existing
localized manual-restart notice. This includes direct calls to the shared
`restartApp()` helper, acknowledgement dialogs, the debug action and restore.
They do not stop LND or reload JavaScript. Use a full process restart when needed.
Validated on 2026-11-14: Debug x64 build and runtime status 0 before startup,
1 after startup, with direct/acknowledgement restart notices leaving status at 1.
`node scripts/test-restart-app.mjs` covers manual notices and the existing Android
and Electrobun restart paths. The existing iOS status implementation still returns
0 and is unchanged by the Windows implementation.
Tor and the background sync worker remain unavailable on Windows.

### Speedloader

Windows registers `NativeSpeedloaderModule` from the shared
`speedloader-turbomodule/NativeSpeedloader.cpp` with RNW's JSI C++ provider. The
app project runs `scripts/generate-windows-speedloader.mjs` before compilation,
using RNW codegen's `--modulesCxx` mode (as TurboSqlite does), to generate
`BlixtTurboModulesJSI.h` from the shared TypeScript spec into its
intermediate directory. It links the same liblnd import library and DLL as
TurboLnd; no additional binary or Windows JS adapter is required.

The existing mainnet **Sync LN channels on startup** setting runs Speedloader
before starting LND, using the native cache and LND directories. The shared
loading/cancel UI and Speedloader log reader apply to Windows too. The shared C++
wrapper now owns promises through callback contexts, rejects overlapping calls,
and releases each request when its native callback arrives. Idle cancellation is
a no-op; active cancellation retains the existing user-facing error text.

Validated on 2026-11-16: Debug x64 build, shared JS spec resolution, native
24-hour skip, HTTP download/checksum rejection, native error propagation,
successful download/merge/commit of a synthetic Bolt graph, duplicate-call
rejection and cancellation of an in-flight HTTP request. All test data was
isolated under `out/`; the wallet's graph and settings were untouched.

Run `node scripts/test-windows-speedloader-runtime.mjs` on a fresh Debug launch
before Continue. An optional path to a synthetic Bolt graph enables the merge
check too. Restart the app after this test: liblnd's cancellation context is
process-wide and is not reset after cancellation. That existing liblnd behavior
also applies to mobile. Another liblnd Windows limitation: checksum rejection
can leave the rejected cache file because Go attempts deletion before closing
its handle; the rejected data is not merged into the destination graph.

### Camera and QR scanning

Windows implements the camera contracts from `origin/macos-revival` at
`d0e2ab4a`. `windows/camera/src/NativeBlixtCamera.ts` exposes the same
`requestPermission(): Promise<boolean>` and `getDevices(): Promise<{id,name}[]>`
methods, registered as `NativeBlixtCamera`. Permission requests call
`AppCapability.Create("webcam").RequestAccessAsync()` on the UI thread; they do
not return early from a passive device-access status check. Windows controls
consent prompts and honors existing user/system denials. On Windows 10 1809,
which predates AppCapability, video-only `MediaCapture.InitializeAsync()` remains
the request path. The `BlixtCameraPreview` Fabric
component has the same `active`, `deviceID`, `onRead({value})` and
`onCameraError({message})` contract. Build-time RNW codegen validates both.

`windows/camera/native` uses Windows MediaCapture and a realtime MediaFrameReader
with video only (no microphone). CPU frames are bounded to 1280 pixels on the
longest side, preview work to 15 fps, and QR recognition to 5 fps. One pending
UI frame is allowed. A Composition drawing surface renders the frames directly;
RNW supplies the visual size and the brush fits the entire frame without
cropping (letterboxing when aspect ratios differ). Only decoded text and errors
reach JavaScript. Camera frames are not saved.
QR decoding uses vendored ISC-licensed quirc v1.2 with a larger region limit for
dense invoices; its source revision and license are recorded in that directory.

Capture stops on `active=false`, navigation blur/unmount, app deactivation or
minimization. Starts/stops are serialized, and generation checks discard late
frames/errors after switching or hiding the camera. Each active session delivers
one QR result, matching macOS. MediaCapture disposal stays on its owning UI
apartment; moving it to a worker thread caused a reproducible minimize crash
(`RPC_E_WRONG_THREAD` followed by an access violation in `MediaCapture.Close`).
The scan mask uses `StyleSheet.absoluteFill`; the removed `absoluteFillObject`
alias collapsed its height after the RN upgrade.
The Windows manifest declares webcam access.
The adapter provides permission/no-device/error states, Retry, Windows privacy
settings and a scrollable camera picker (RNW Alert supports only three buttons).
The picker uses an explicitly sized desktop modal, bounded by the camera view,
with a flexing list inside it. RNW sizes modal windows to their contents, so a
full-screen flex backdrop and percentage-sized panel can collapse the list and
stretch the dialog beyond the app window.
The scan entry points are enabled, and the VisionCamera Windows stub is removed.

`src/components/Camera.types.ts` and `src/windows/Send/SendCamera.windows.tsx`
come from the macOS branch. The latter temporarily carries its shared scanner
screen on Windows without changing this branch's older mobile VisionCamera API.
After rebasing onto `macos-revival`, remove this identical Windows screen variant
and use the merged shared `SendCamera.tsx`; retain the Windows camera adapter and
native implementation. The JS specs have matching contracts but separate paths,
just like the macOS camera package.

Validation commands:

- `pwsh -NoProfile -File scripts/test-windows-camera.ps1`: native decoder tests,
  including invoice-sized, rotated and mirrored QR fixtures, blank frames and
  invalid stride. All fixtures are synthetic and isolated under `out/`.
- `node scripts/test-windows-camera-runtime.mjs`: native permission/device API
  on a fresh Debug launch, before starting LND.
- `node scripts/test-windows-camera-runtime.mjs --preview`: additionally mounts
  an invalid-device Fabric preview and verifies the error event and unmount.
  Keep Blixt foreground and restart it after the test.
- `node scripts/test-windows-camera-runtime.mjs --live`: requires an accessible
  camera. Exercises eight pause/resume and eight unmount/remount cycles,
  including cancellation during startup. Leaves the preview and scan mask open
  for minimize/restore, focus and resize checks. Does not start LND; restart the
  app afterwards.

Validated on 2026-11-16: Debug x64 build, all 12 native QR fixtures, and native
device/permission APIs. After switching to AppCapability's explicit request API,
the runtime check reported one camera and permission granted with the current
Windows settings. On a c922 Pro Stream Webcam, the live test passed eight
pause/resume and eight unmount/remount cycles with no camera errors. The
full-frame preview and centered scan mask were checked at normal and maximized
window sizes; minimize/restore resumed capture without the old crash. The
invalid-device error/unmount test also passed. A fresh-consent dialog and a
physical QR scan remain unverified.

### Closing the Windows app

Windows follows `macos-revival`'s Persistent Mode behavior using the existing
`persistentServicesEnabled` setting and `BlixtTools.setPersistentModeEnabled` API.
The setting applies immediately: enabling it adds the Blixt notification-area
icon, and closing the window hides it while React and LND keep running. Clicking
the icon or choosing **Open Blixt Wallet** restores the window. Disabling the
setting restores the window before removing the icon. **Quit Blixt Wallet** always
uses the graceful shutdown sequence below, even with Persistent Mode enabled.
With Persistent Mode disabled, closing the window also uses that sequence.

`PersistentWindow.h` owns the Win32 tray icon and menu. It recreates the icon after
Explorer restarts and keeps the wallet visible if adding the icon fails. Native
code does not persist a second setting. The icon uses the existing macOS Blixt
artwork; regenerate it with `node scripts/generate-windows-tray-icon.mjs`.
`./scripts/test-windows-tray.ps1` tests native hide/show, disable, Explorer recovery,
explicit Quit, cleanup, and icon-failure behavior in isolated Win32 windows.

`WindowShutdown.cpp` intercepts the main window's `Closing` event. The existing
wallet-state subscription enables graceful closing at `RPC_ACTIVE`/`SERVER_ACTIVE`.
The Windows-only `WindowsLifecycle` bridge carries that readiness and localized
title-bar text; the shared `LndMobileTools` API is unchanged.

When LND is running and RPC-ready, closing requests liblnd's `stopDaemon` once and
polls `getStatus()` natively every 250 ms. The window is destroyed only after status
is 0, allowing RNW to unload React and exit. RPC acknowledgement does not count as
shutdown completion. Repeated close requests during shutdown are ignored. After
15 seconds the title indicates that shutdown is still pending; there is no forced
exit timeout. An RPC failure keeps the window open, continues checking status,
and offers retry through another close request.

Both Debug and Release close immediately once status reaches 0. The temporary
Debug observation delay has been removed. The bottom error toasts observed during
shutdown were `subscribeChannelEvents` and `subscribeState` reporting
`Unavailable` / server `EOF` as their streams ended during intentional shutdown.

Before RPC readiness (including a locked wallet), or when LND is already stopped,
the window closes normally. This does not add a liblnd shutdown hook for startup
or locked-wallet states. The native close handling also survives a JS reload.

Checks:

- `./scripts/test-windows-lnd-shutdown.ps1` covers shutdown completion, duplicate
  close requests, long cleanup, failures/retries and startup/locked bypass.
- With Metro and a fresh Debug app launch for each mode,
  `node scripts/test-windows-lnd-shutdown-runtime.mjs stopped`, `locked`, or
  `running` closes the app and checks the native lifecycle log. `running` starts
  the app normally and waits for RPC readiness; `locked` uses the existing LND
  config without unlocking. The tests never force-kill the app.

Validated on 2026-11-14 with a Debug x64 build and all three runtime modes.
The running-wallet check acknowledged `stopDaemon` at 17:21:25 UTC and observed
`getStatus=0` at 17:21:33 UTC before exiting, demonstrating that the app waits
through cleanup after the RPC response.

### Windows UI behavior

- The app has a persistent dark Windows background, and `Main` renders a dark
  container while initialization is pending, avoiding the white surface between
  the developer screen and the wallet.
- NativeBase's Android ripple path is disabled on Windows. Settings ListItems
  use its highlight path so pressed rows keep their labels visible.
- The Lightning Channels FAB disables the legacy shadow on Windows, which
  otherwise produces a black square around the circular button.
- Log views follow new lines only while the reader is near the bottom. The sync
  dialog enables this behavior too. Scrolling uses immediate updates, a 24px
  bottom threshold and no animated jump; Windows keeps the long text mounted and
  reserves space for the scrollbar. RNW's compact/expanded scrollbar appearance
  remains native behavior.

Validated in the Windows app on 2026-11-15: fresh Continue/startup transition,
settings selection, FAB appearance, reading older live logs without moving, and
dragging the log scrollbar back to the bottom to resume following.

### Icon fonts

The Windows app project links the existing `assets/fonts/*.ttf` files into the package as `Assets/*.ttf`. `BlixtWallet.cpp` registers those packaged fonts with `AddFontResourceW` before RNW initializes so Fabric can resolve them through the process font collection. The NativeBase theme uses the registered `IBM Plex Sans` family and Windows font weights.

Metro also redirects `react-native-vector-icons`' internal `create-icon-set` import to `src/shims/react-native-vector-icons-create-icon-set.windows.js`. This maps Font Awesome 5 and Fontisto file names to the family/weight names Windows actually registers. The 2026-07-25 Debug x64 MSIX was inspected and contains all 18 linked font files.

### Solution file cleanup

`windows/BlixtWallet.sln` retained stale project entries for disabled packages even after autolink no longer referenced them.

Removed stale solution projects:

- `Clipboard`
- `BVLinearGradient`
- `RNPermissions`
- `RNScreens`
- `ReactNativeWebView`
- `RNSVG`

This means Windows bring-up currently requires checking both:

- `windows/BlixtWallet/AutolinkedNativeModules.g.targets`
- `windows/BlixtWallet.sln`

Autolink being clean is not sufficient on its own.

### Solution line endings

`windows/BlixtWallet.sln` must stay on consistent `CRLF` line endings.

Reason:

- the RNW CLI solution updater in `@react-native-windows/cli` detects either `CRLF` or `LF` once, then splits the whole file on only that newline style
- a mixed-ending `.sln` makes the updater fail to see existing project/config lines
- when that happens it starts reinserting project blocks and config lines, which corrupts the solution and can move the UTF-8 BOM off the header line
- the visible failure from that corruption is `MSB5010: No file format header found`

Practical rule:

- do not leave `windows/BlixtWallet.sln` with mixed line endings after manual edits
- if the file is touched manually, normalize it back to `CRLF` before running `run-windows`

Current repo safeguard:

- `.gitattributes` forces `CRLF` for Visual Studio solution/project files
- `.editorconfig` mirrors that rule for local editor behavior
- the previous `postinstall` patch for `@react-native-windows/cli` was removed because patching `node_modules` is too dirty for a commit-ready state
- mixed-ending `.sln` files can still make autolink reinsert `ReactNativeTurboSqlite` blocks, move the BOM off the header line, and trigger `MSB5010`, so avoid manual LF edits to `windows/BlixtWallet.sln`

### Temporary verifier suppression

`windows/ExperimentalFeatures.props` now sets:

- `WindowsAppSDKVerifyTransitiveDependencies=false`

Reason:

- the enabled `@react-native-async-storage/async-storage` Windows project still trips the verifier under RNW `0.84.0` and Windows App SDK `1.8.260508005`
- retested with the verifier enabled on 2026-07-14; the build fails on `@react-native-async-storage/async-storage/windows/ReactNativeAsyncStorage/ReactNativeAsyncStorage.vcxproj`
- other incompatible Windows projects remain disabled through `react-native.config.js`, so this global suppression should be revisited when AsyncStorage's Windows project is updated

This is a bring-up shortcut, not a final correctness statement about those projects.

### MSVC PCH heap workaround

`Directory.Build.props` at the repo root now applies conservative C++ build settings to all `vcxproj` builds:

- `MultiProcessorCompilation=false`
- `MinimalRebuild=false`
- `TrackFileAccess=false`
- `PreferredToolArchitecture=x64`

Reason:

- during the earlier RNW 0.82 bring-up, the Windows build progressed into `Microsoft.ReactNative.vcxproj`
- local builds then hit `C3859` and `C1076` in Fabric/Composition sources because MSVC failed while creating/using PCH-backed compiler heap or mapped virtual memory
- this was not evidence of low physical RAM; this machine has plenty of RAM, so the likely issue is MSVC/PCH mapping behavior, commit/heap limits, or too much compiler concurrency around a very large PCH
- Microsoft's recommended mitigations for this class of PCH failures are x64 hosted tools and reducing the combined MSBuild `/m` plus compiler `/MP` concurrency
- `--singleproc` only reduces MSBuild project concurrency; it does not help if `cl.exe` still uses `/MP`
- the earlier CI-style `/MP` setting was still too aggressive for this build, so compiler-level parallelism is now disabled
- the RNW 0.85 preview NuGet-based build also succeeds with these conservative compiler settings and without `--singleproc`; their necessity should be re-evaluated separately before removing them

### Microsoft.ReactNative PCH fallback

`Directory.Build.targets` keeps a fallback switch for disabling precompiled headers specifically for `Microsoft.ReactNative`, but it is off by default:

- `BlixtDisableMicrosoftReactNativePch=false`

To re-enable the fallback for troubleshooting, build with:

- `/p:BlixtDisableMicrosoftReactNativePch=true`

Reason:

- the original bring-up disabled PCH because early builds still hit `C3859` / `C1076`
- after checking Microsoft's guidance, the build was retested with PCH enabled, x64 hosted tools, `/MP` disabled, and `run-windows --singleproc`
- that build succeeded on 2026-07-04, so PCH should stay enabled by default
- the opt-in fallback remains as an escape hatch if the MSVC PCH failure returns

### Microsoft.ReactNative warning suppression

`Directory.Build.targets` also suppresses warning `C4459` for `Microsoft.ReactNative`.

Reason:

- after the PCH fallback, the build progressed into `Microsoft.ReactNative` and then failed on a Folly header warning
- `Microsoft.ReactNative.vcxproj` treats warnings as errors
- the warning is from `node_modules/.folly/.../FBString.h`, not app code

### Windows App SDK bootstrap lib path

`Directory.Build.props` now defaults `Platform=x64` for `vcxproj` evaluation when `$(Platform)` is blank.

Reason:

- the Windows App SDK native props build the bootstrap lib path from `$(Platform)`
- in this bring-up, some imports evaluate before the vcxproj configuration has populated that property
- the resulting bad path looked like `lib\native\\Microsoft.WindowsAppRuntime.Bootstrap.lib` instead of `lib\native\x64\...`

## Current Runtime Status

The earlier `react-native 0.85.x` vs `react-native-windows 0.82.x` `ReactCommon` mismatch is gone. The current aligned framework set is:

- `react-native 0.85.3`
- `react-native-windows 0.85.2`
- React `19.2.3`

The packaged 0.82 app started and reached JS. The 0.85 Debug x64 app now builds, packages, deploys, starts, and reaches the main UI with VS 2026/v145.

The current JS-side issue that showed up after startup was a Metro resolver recursion:

- `metro.config.js` overrides `resolver.resolveRequest` for Windows package shims
- the fallback path originally called Metro's `resolve(...)` with the unchanged `context`
- Metro then immediately called `context.resolveRequest` again, creating an infinite recursion and `Maximum call stack size exceeded`

The fix is to call the default Metro resolver with `resolveRequest: null` in the fallback context.

### TouchableWithoutFeedback child refs

React Native Windows' `TouchableWithoutFeedback.windows.js` forwards its own
ref by cloning the child with `{...elementProps, ref}`. When no ref is supplied
to the touchable, React receives `ref: null` and replaces any ref already set on
the child. Core React Native clones the child without supplying a replacement
ref, so this is a Windows behavior difference that is still present on RNW
`main` and `0.85-stable`.

This caused the `react-native-animatable` ref in
`src/components/BlixtWallet.tsx` to remain null, making the logo animation
handler return before calling `rubberBand`. Blixt now uses `Pressable`, which
wraps the animated image and preserves its ref.

The animation remains disabled on Windows because RNW Fabric does not reliably
apply JS-driven scale transforms around the center of the view. The native
Animated path centers the transform but is still visually unstable for this
multi-keyframe animation.

The upstream RNW fix should merge the child's existing ref and the touchable's
forwarded ref with `useMergeRefs`, with a regression test covering both refs:

- https://github.com/microsoft/react-native-windows/blob/main/vnext/src-win/Libraries/Components/Touchable/TouchableWithoutFeedback.windows.js
- https://github.com/microsoft/react-native-windows/blob/0.85-stable/vnext/src-win/Libraries/Components/Touchable/TouchableWithoutFeedback.windows.js

## Native Windows BlixtTools

`windows/BlixtWallet/BlixtTools.h` and `.cpp` implement the shared
`src/turbomodules/NativeBlixtTools.ts` contract using RNW's
`REACT_TURBO_MODULE`. The host's existing `AddAttributedModules` registration
exposes it as `BlixtTools`, including synchronous build getters and the
`onLndLog` event surface. The JavaScript Windows shim has been removed; a missing
native registration now fails through `TurboModuleRegistry.getEnforcing`.

- Random bytes come from Windows CNG `BCryptGenRandom` with the system-preferred
  RNG. Invalid lengths and native failures reject the Promise. There is no
  JavaScript RNG fallback. Requests accept integer lengths from 0 through 1 MiB.
- Packaged app files live in `ApplicationData.Current.LocalFolder/blixt`, and
  cache files in `LocalCacheFolder/blixt`. Unpackaged development uses
  `%LOCALAPPDATA%/BlixtWallet/files` and `cache`.
- `getAppFolderPath()` returns the app directory with a trailing slash;
  `getFilesDir()` returns its `lnd/` subdirectory. Config is written atomically
  to `lnd/lnd.conf`, and SQLite opens `LocalDatabase/Blixt` under the app directory.
- Existing databases under the old process-relative `blixt/LocalDatabase` path
  are not automatically moved: that path depends on the old process working
  directory. The new location starts a separate database; old bring-up files
  remain untouched.
- App logs persist to `blixt.log`; `saveLogs()` returns that path. `tailLog()`
  reads LND's chain-specific log, and `tailSpeedloaderLog()` reads the cache log.
- Windows startup passes `--logging.console.disable`: this GUI process has no
  stdout, and a failing LND console handler prevents its file handler from running.
  `observeLndLogFile()` emits complete appended lines via `onLndLog`, using one
  250 ms polling worker per module. It handles late creation, truncation and
  rotation; module teardown stops the worker and invalidates queued callbacks.
- The native title bar uses Blixt's dark background with light caption text and
  buttons through `AppWindow.TitleBar`. Windows retains caption/drag behavior;
  title-bar color customization requires Windows 11.
  Validated on 2026-11-14: Debug x64 build/deployment, dark native title bar,
  100-line tail from real LND, and 41 live log events through the TurboModule.
- Internal file listing and the existing debug deletion methods operate on disk.
  Wallet deletion targets only `wallet.db`; data-folder deletion targets only
  `lnd/data`. These operations reject paths outside their app directory and
  paths traversing symlinks/junctions.
- Build identity is `normal`, `mainnet`, `0.9.0-windows`, build code `0`.
  Debug/release status comes from the native build.
- Export/import dialogs reject with `E_NOT_SUPPORTED`.
  Tor/iCloud remain unavailable and intent/NFC/macOS-picker methods return null.
- Windows UI restart requests must go through `src/utils/restart-app.ts`, which
  prompts for a manual process restart. The low-level native `restartApp()` is a
  legacy React reload and is not a Windows process restart.

Native regression tests run without a JavaScript test runner:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/test-windows-blixt-tools.ps1
```

They cover RNG failure (with a failing native generator injected only in tests),
base64 byte counts, invalid input, config replacement, Unicode paths, log tails,
live log append/partial lines/rotation/truncation/late creation,
and deletion boundaries. Symlink checks run when Windows grants symlink creation.
The app can be built without deployment using
`bun run windows --no-packager --no-deploy --no-launch`.

With Metro and the Windows app running, `node scripts/test-windows-blixt-tools-runtime.mjs`
checks all 39 methods against the shared TypeScript contract, event subscription,
native random generation and Promise rejection, nullable results, app-local
directories, and logging persistence. It adds a diagnostic log entry but does
not create a wallet or invoke deletion/import operations.

Validated on 2026-10-26 with RNW `0.85.0`: Debug x64 solution build and MSIX
packaging, deployment/launch, Windows Metro bundle, native regression tests
(including symlinks), and the runtime checks above. Real LND lifecycle and wallet
operation still need integration testing. Protected storage is implemented below.

### Native Windows protected keystore

`src/storage/keystore.windows.ts` now uses the attributed `BlixtKeystore` C++
TurboModule. Like Electrobun, it stores a UTF-8 JSON object encrypted with
CurrentUser DPAPI and encoded as base64 in `keystore.dpapi`. RNW calls
`CryptProtectData` / `CryptUnprotectData` directly, with no PowerShell subprocess,
application-managed encryption key, or plaintext fallback.

The file lives in RNW's own app files directory (packaged:
`ApplicationData.LocalFolder/blixt`; unpackaged: `%LOCALAPPDATA%/BlixtWallet/files`).
It does not share Electrobun's wallet directory. Writes flush encrypted data to
a temporary file, then replace the destination on the same volume. A process
mutex and exclusive lock file serialize native operations; a lock held by another
process makes the operation fail so it can be retried. Missing files start empty;
empty, corrupt, unreadable, or invalid existing files fail without overwriting them.

The Windows facade calls native read/write/delete directly. There is no migration
from the old AsyncStorage keystore. Reset the old Windows development wallet before
using this build. `Reset-AppxPackage` failed on the local development installation
with `0x80073CFA`, caused by `0x80070032` (request not supported), on 2026-11-14.
For the verified local package family below, these PowerShell commands close the
app and delete its local wallet data, app settings and cache (including the entire
old AsyncStorage database, SQLite sidecar files, and any DPAPI keystore):

```powershell
Stop-Process -Name BlixtWallet -Force -ErrorAction SilentlyContinue
$blixtData = Join-Path $env:LOCALAPPDATA "Packages\BlixtWallet_ft6sjk4xr153c"
Remove-Item -LiteralPath "$blixtData\LocalState", "$blixtData\LocalCache" -Recurse -Force
```

This reset is scoped to the packaged RNW app, not the separate Electrobun backend.

New wallet creation no longer writes the duplicate app-storage password on any
platform. Debug password/PIN buttons report presence only. Windows marks a seed
as stored only after the protected write succeeds.

Validation commands (synthetic values only):

- `pwsh -NoProfile -File scripts/test-windows-keystore.ps1`: native persistence,
  Unicode/empty/large values, deletion, concurrent updates, corrupt data, failed
  replacement, interrupted-write recovery, and .NET DPAPI
  interoperability in both directions.
- With the rebuilt app and Metro running:
  `node scripts/test-windows-keystore-runtime.mjs`. This exercises the real facade
  and native promises using one unique synthetic key, then removes that key.

Validated on 2026-11-02: native keystore tests and .NET interoperability,
focused TypeScript checking, existing BlixtTools native tests,
Debug x64 build/MSIX deployment, Windows Metro bundle, and the real-app keystore
runtime checks above. The runtime check does not print wallet secrets.

On 2026-11-03, removed the added migration helpers, startup hooks, native import
method/marker, and migration tests. Revalidated native DPAPI tests, .NET
interoperability, focused TypeScript checking, the Windows Metro bundle and a
Debug x64 solution build. App data was not reset by these checks.

DPAPI protects storage at rest under the Windows account; it is not Windows Hello
or protection against malicious code running as that user. A copied encrypted file
is not a portable wallet backup. A package reset does not erase external backups
or copies made by older builds.
This change does not make the Windows port production-ready.

## Known Release Blockers and Deferrals

The current Windows target is suitable for bring-up and UI work, not for a funded production wallet. These items are intentionally deferred:

- **Only x64 is supported.** The generated solution still advertises x86 and ARM64 configurations, but `ReactNativeTurboLnd` and the fetched `liblnd.dll` support only x64. The current host defaults to x64; an ARM64 host must explicitly request `--arch x64` until the solution/package metadata is restricted or matching LND artifacts are provided.

- **QR scanning needs integration verification.** Native SVG rendering is enabled, and the isolated SVG/QR app looked correct in manual inspection. Verify that Blixt's receive QR codes scan to the displayed invoice/address.

- **Protected storage needs release qualification.** Native DPAPI storage replaces the plaintext shim; account recovery, Windows-account changes and real-wallet lifecycle testing remain release checks. Earlier plaintext copies may survive in SQLite free pages or backups.

- **A general Windows JavaScript test runner is not configured.** The repo has no top-level Jest runner, and the earlier nonfunctional `test:windows` command and config were removed. React Native 0.85 now satisfies `@rnx-kit/jest-preset`'s React Native preset requirement, but a working runner and Windows-specific configuration still need to be added and validated.

Manual 24-word recovery-phrase restore is enabled on Windows. Channel-backup files and `channel.db` import remain hidden because those paths still require the deferred document picker and filesystem work.

### react-native-turbo-lnd runtime copy path

Current `react-native-turbo-lnd` supports fetching the Windows `liblnd.dll` artifact through its package helper:

- `node_modules/react-native-turbo-lnd/fetch-lnd.js --targets=windows`

This repo's `postinstall` wrapper now asks for the Windows target when running on Windows:

- Windows: `ios,android,windows`
- other platforms: `ios,android`

`Directory.Build.props` sets `LndDllPath` for the `ReactNativeTurboLnd` project to `node_modules/react-native-turbo-lnd/windows/liblnd.dll` when that fetched artifact exists. TurboLnd `0.0.19` otherwise prefers a `liblnd.dll` found beside or above the solution, which made local builds accidentally consume an ignored root-level copy. The package-owned path was verified in MSBuild and in a full solution build on 2026-07-14.

Root-level `liblnd.dll` / `liblnd.h` files may exist as local bring-up artifacts, but they are not ignored and must not be staged. The intended source of the Windows DLL is the TurboLnd package helper, not checked-in root binaries.

## Windows-Specific Shims

These Windows-specific files are currently intentional:

- `src/storage/keystore.windows.ts`
- `src/state/ICloudBackup.windows.ts`
- `src/state/NotificationManager.windows.ts`
- `src/state/Security.windows.ts`
- `src/turbomodules/NativeLndmobileTools.windows.ts`
- `src/turbomodules/NativeScheduledSyncTurbo.windows.ts`
- `src/shims/clipboard.windows.ts`
- `src/shims/react-native-permissions.windows.ts`
- `src/shims/slider.windows.tsx`
- `src/shims/webview.windows.tsx`
- `src/shims/gesture-handler.windows.ts`
- `src/shims/react-native-documents-picker.windows.ts`
- `src/shims/react-native-keyboard-controller.windows.tsx`
- `src/shims/react-native-vector-icons-create-icon-set.windows.js`
- `src/shims/geolocation.windows.ts`
- `src/shims/react-native-maps.windows.tsx`
- `src/shims/react-native-nitro-tor.windows.ts`
- `src/utils/push-notification.windows.ts`

Windows horizontal stack transitions remain disabled in `src/hooks/useStackNavigationOptions.ts` using `animation: "none"` and `forNoAnimation`. They were re-enabled for manual testing on 2026-10-27, but the user confirmed they still do not work, so the workaround was restored. The original failure allowed navigation state to advance without correctly presenting the pushed card.

The rule is:

- keep shared files shared when possible
- only keep `.windows` files when the shared module would eagerly import unsupported native code or when a platform-specific fallback is materially simpler

`NativeSpeedloader.ts` now resolves the registered shared C++ TurboModule.
The former Windows no-op adapter has been removed.

## Windows MVP Feature Cuts

Currently expected to stay disabled or degraded on Windows:

- Tor
- scheduled sync background worker
- notifications
- biometrics
- embedded WebLN browser; its menu item is hidden
- maps and geolocation map UI
- document-picker channel-backup and `channel.db` restore/import flows; manual seed restore is enabled
- iCloud backup
- Google Drive backup
- channel.db import/export native flows until `NativeBlixtTools` grows the needed support

## Notes

- `react-native-windows init-windows` succeeded. Its `postInstall()` only failed on dependency refresh.
- The RNW template tries `yarn` when `yarn.lock` exists, otherwise `npm i`.
- This repo currently has no `yarn.lock`, so the template fell back to `npm i`.
