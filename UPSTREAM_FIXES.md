# Upstream fixes

Dependency fixes found during Blixt's platform work. Status reflects the last recorded work in this checkout; PR merge/release status should be checked before removing patches.

## Tracker

| Dependency | Fix | Status | Blixt workaround / next step |
| --- | --- | --- | --- |
| React Native iOS | [Status bar style on iOS 27](#ios-status-bar) | Fixed in [0.88.1](https://github.com/react/react-native/blob/v0.88.1/packages/react-native/React/CoreModules/RCTStatusBarManager.mm#L169-L198) | Remove the JavaScript and Swift workarounds together when upgrading from 0.85.2. |
| React Native macOS | Await runtime teardown before app exit | Local workaround; upstream work deferred | Keep the host/instance completion patch; document its thread-exit limitation below. |
| React Native macOS | Select Turbo Animated on bridgeless macOS | Merged into main in [PR #3145](https://github.com/microsoft/react-native-macos/pull/3145) | Keep local patch for pinned 0.83.2; prepared branch now contains regression tests only. |
| react-native-svg | Missing RCTAssert import | [PR #3069](https://github.com/software-mansion/react-native-svg/pull/3069) submitted | Keep patch until included in an adopted release. |
| react-native-svg | Read the resolved RN package path | [PR #3070](https://github.com/software-mansion/react-native-svg/pull/3070) submitted | Keep patch until included in an adopted release. |
| react-native-screens | Experimental tabs exports break macOS package loading | Local workaround; upstream approach undecided | Two-import patch uses plain-view fallbacks. |
| react-native-hash | Declare macOS in podspec | Deferred | Podfile adds osx support locally. |
| react-native-permissions | macOS notification permissions | Deferred | Custom permission handling in BlixtNotifications. |
| react-native-vector-icons | macOS native helper support | Deferred | Bundled fonts work; native helpers disabled. |
| React Native macOS | glog headers imported inside a C++ namespace | Local workaround; upstream ownership undecided | Podfile marks two headers textual. |
| React Native macOS | FlatList rendering/scrolling failure | Investigation deferred; no upstream fix yet | Settings screens use ScrollView. |
| React Native Windows | Non-text clipboard read terminates the process | Confirmed in 0.85.2; upstream work deferred | Windows shim uses the guarded native `BlixtTools.getClipboardString` reader. |

## Prepared and submitted fixes

### React Native Windows: non-text clipboard reads terminate the app

Confirmed against the installed RNW 0.85.2 binary: pressing Paste on the Windows
Send camera screen with non-text clipboard content raises `0x8004006a`
("DataPackage does not contain the specified format"), followed by process
termination `0xc0000409`. `Microsoft.ReactNative/Modules/ClipboardModule.cpp`
calls `GetTextAsync()` without checking `Contains(StandardDataFormats::Text())`
and without catching synchronous WinRT errors in its UI dispatcher callback.

The Windows clipboard shim now reads through `BlixtTools.getClipboardString`:
check the format on the UI thread, return an empty string for non-text content,
and reject the promise for synchronous or asynchronous read failures. The app
uses prebuilt RNW NuGet binaries, so patching the npm C++ source alone would not
change the executing implementation. Other platforms retain their existing
clipboard implementations.

Upstream work is deferred. Apply the format guard and exception handling to
RNW's Clipboard module, including failures from `GetContent`, `GetTextAsync`,
and `GetResults`. Test empty, image/file-only, Unicode text, and failed reads.
Remove the Blixt native read workaround only after adopting a fixed RNW binary.

### iOS status bar

On iOS 27, apps built with the iOS 27 SDK ignore the app-wide status bar calls used by React Native 0.85.2 ([issue #58758](https://github.com/react/react-native/issues/58758)). Blixt's root view controller forces white text. [index.js](index.js) disables the private `StatusBar._updatePropsStack` method on iOS to prevent React Native and NativeBase from sending those legacy updates.

React Native 0.88.1 includes the [view-controller approach described in PR #58926](https://github.com/react/react-native/pull/58926). When upgrading to a release with this fix, update both sides together.

1. Remove the iOS override and unused `StatusBar` import from [index.js](index.js). Keep the existing `<StatusBar>` components.
2. Remove `BlixtRootViewController` and `ReactNativeDelegate.createRootViewController()` from [AppDelegate.swift](ios/BlixtWallet/AppDelegate.swift). The [upstream root controller](https://github.com/react/react-native/blob/v0.88.1/packages/react-native/Libraries/AppDelegate/RCTDefaultReactNativeFactoryDelegate.mm#L21-L42) reads `RCTStatusBarAppearance`. If a custom controller is still necessary, forward its style, visibility and animation to those same values.
3. Keep `UIViewControllerBasedStatusBarAppearance` enabled in [Info.plist](ios/BlixtWallet/Info.plist). Preserve the scene lifecycle and the light launch style.

Build with the iOS 27 SDK and test on iOS 27. Check for white text at launch, on Overview and after opening and dismissing Send. Temporarily toggle `barStyle` between `dark-content` and `light-content` on a light background to confirm React Native controls the color. Check the log for status bar warnings.

### React Native macOS: Animated

The bridgeless module-selection helper only selected Turbo Animated on iOS. Microsoft merged the equivalent macOS fix in [PR #3145](https://github.com/microsoft/react-native-macos/pull/3145), commit `5af9f9f`, on 2026-11-17. The original local implementation is therefore no longer needed as a contribution to main.

- Local patch: [react-native-macos@0.83.2.patch](patches/react-native-macos@0.83.2.patch). Both the Animated fix and runtime-teardown completion API are still needed on 0.83.2.
- Checkout: `~/Projects/Blixt/react-native-macos-animation-fix`.
- Branch: `test/animated-module-selection`; commit: `ed48ef3`, rebased onto Microsoft main `0dbf922`. Contains only the 16 platform/architecture regression cases; the implementation and obsolete changeset were dropped.
- Original commit `3be54f4` is retained on local branch `backup/macos-animated-before-rebase-20261211`.
- Reproducer: `~/Projects/Blixt/react-native-macos-animation-reproducer`.
- PR draft: `~/Projects/Blixt/react-native-macos-animation-pr.md`.
- Historical exported fix: `~/Projects/Blixt/react-native-macos-animation-fix.patch`.
- Rebase validation: 228 Animated tests pass across 15 suites; full Flow, repository-wide ESLint and formatting checks pass. The tests explicitly annotate and restore their override of the read-only runtime flag. The original standalone native reproduction stalled before the fix and completed afterward; it was not rerun for the test-only rebase.
- Pushed to [hsjoberg/react-native-macos:test/animated-module-selection](https://github.com/hsjoberg/react-native-macos/tree/test/animated-module-selection). No PR has been opened for this test-only follow-up.

### react-native-svg

Both fixes are in [react-native-svg@15.15.5.patch](patches/react-native-svg@15.15.5.patch).

- **RCTAssert:** explicit header import in the macOS source. Unpatched translation unit failed; patched source compiled.
- **RN resolution:** preserve Node's resolved package JSON path instead of reconstructing a `react-native/package.json` path. Four regression tests cover normal resolution, a symlinked fork, fallback, and nightly versions.

## Deferred contributions and investigations

### React Native Windows CLI: deployment paths

Deferred; retain [the CLI 0.85.1 patch](patches/@react-native-windows%2Fcli@0.85.1.patch). No upstream PR has been opened for this work.

The CLI assumes deployment artifacts live under `<project root>/windows`. Our isolated Windows JS package already uses `windows/` as its root, causing deployment to search `windows/windows` after a successful build. The patch resolves the configured native source directory and solution path, accepts an empty `sourceDir`, and handles DesktopBridge's extra project-name directory when locating manifests.

Prepare the source-directory/solution-path corrections as a focused upstream change with regression coverage for conventional and isolated package layouts. Evaluate the DesktopBridge fallback separately, preserving unambiguous manifest/recipe selection. Current upstream `deploy.ts` still contains the hardcoded paths (checked 2026-12-26).

Our patch also accepts `WindowsDeploymentRoot` through MSBuild properties for per-chain/flavor outputs. Treat that as a separate API/design discussion for custom output discovery, rather than submitting our override unchanged. Keep the local variant support until an adopted upstream solution covers it.

### @dr.pogodin/react-native-fs: Windows writes and build integration

The [2.39.2 patch](patches/@dr.pogodin%2Freact-native-fs@2.39.2.patch) has three upstream candidates:

- Empty Base64 content: supply a zero-length buffer for `writeFile`, `appendFile`, and `write`, avoiding the Windows decoder's empty-input failure. Add tests for creating/truncating empty files and preserving content on empty append/positioned writes.
- Toolset selection: respect an existing `PlatformToolset`, otherwise use `DefaultPlatformToolset`, instead of forcing v143. Validate VS 2022 and VS 2026 builds.
- Codegen for installed consumers: resolve RNW codegen from consumer dependencies rather than relying on library development dependencies/platform registration. Reproduce using the published tarball in a minimal app and agree on the supported codegen entry point and packaging before proposing the exact wrapper.

These are independent of the deferred ArrayBuffer compatibility work. Upstream master still uses the unguarded Base64 decoder and hardcoded v143, and has no explicit `CodegenCommand` in the Windows project (checked 2026-12-26). No PR has been opened for these local fixes.

### React Native macOS: teardown completion

Upstream API design and further investigation are deferred for the macOS revival merge. Keep the teardown portion of [react-native-macos@0.83.2.patch](patches/react-native-macos@0.83.2.patch) and Blixt's AppDelegate integration. No upstream PR has been opened for this change.

The existing `invalidate()` schedules cleanup and returns without notifying its caller when that cleanup has run. Blixt's patch adds host/instance `invalidateWithCompletion`, coalesces repeated invalidations, and dispatches completion to the main queue after the JS-thread cleanup block releases runtime resources and calls `quitSynchronous()` on the JS message queue. AppDelegate waits for that callback before allowing normal termination, after its separate LND shutdown wait.

**Completion does not guarantee that the OS JavaScript thread has fully exited.** In this call path, `quitSynchronous()` runs on the JS thread: it marks the message queue shut down and requests `CFRunLoopStop`, without joining the thread. The callback therefore acknowledges runtime cleanup and the stop request; thread unwinding may still be in progress. The existing thread-manager destructor already calls `quitSynchronous()`; the patch makes that call explicit before signalling completion.

The reported quit crash involved Fabric work on the JS thread during process/C++ finalization. Isolated animation probes exited normally with the patch, the native coordinator test verifies that termination waits for the callback, and the user confirmed normal wallet quits without a crash. These results support retaining the local workaround; they do not prove a general thread-exit guarantee or establish that the patch is ready for upstream unchanged.

Before proposing an upstream change:

- Reproduce the quit race in a minimal app without wallet code on current upstream.
- Define the completion contract, including whether it requires full thread exit and how to ensure that without deadlocking the main or JS thread.
- Add native tests for completion ordering, repeated invalidation, reload interactions, and callbacks on the main queue.
- Discuss an explicit completion API versus automatic host teardown with maintainers, and determine ownership in shared React Native Apple runtime code versus the macOS fork.

### react-native-hash

Add macOS to the upstream podspec. [macos/Podfile](macos/Podfile) currently adds `:osx => "14.0"` before autolinking.

The real JSHash SHA-256 implementation passes empty, ASCII, Unicode, and multi-block vectors in Hermes; bundle/native build pass. The Apple native module is placeholder code, so this does not establish native hashing support. Remove the Podfile workaround after adopting an upstream release.

### react-native-permissions

Reuse the Apple UserNotifications handler, with:

- Guards for iOS-only ephemeral authorization and CarPlay settings.
- macOS equivalents/guards for UIApplication registration and settings APIs.
- macOS podspec support and JavaScript routing.

A podspec-only change is insufficient. Blixt currently handles notification permission in [BlixtNotifications.swift](macos/BlixtWallet/BlixtNotifications.swift); its general permissions shim remains unavailable.

### react-native-vector-icons

Check the current upstream implementation before preparing a port. Installed 9.2.0 declares only iOS/tvOS and uses UIKit glyph-image APIs.

Add macOS podspec support and AppKit drawing equivalents/guards as needed. Validate `getImageSource()`, `getImageSourceSync()`, applicable font-loading APIs, and new-architecture interop before removing Blixt's native exclusion. Ordinary font-icon rendering already works.

### react-native-screens

[The local patch](patches/react-native-screens@4.25.0.patch) redirects experimental TabsHost/TabsScreen exports to existing plain-view web implementations. Eager package imports otherwise fail on macOS, even when using JS navigators.

Investigate a platform-specific fallback upstream; do not submit the unconditional redirects as a general mobile fix. This is separate from a full native Screens port.

### glog module map

`logging.h` includes `log_severity.h` and `vlog_is_on.h` inside namespace `google`. Inferred Clang submodules conflict with that inclusion during Swift/C++ compilation.

The Podfile marks both headers textual. Establish the appropriate upstream owner/version and prepare a minimal reproduction before proposing a fix.

### React Native macOS virtualized lists

Settings and Power User Tools stopped rendering/scrolling correctly with FlatList. The bounded menus now use ScrollView. Isolate the underlying issue in a reproducer before filing or patching upstream; this is separate from Animated.

## Released fixes

- **NitroTor 1.0.0:** macOS pod configuration, universal arm64/x86_64 framework, build/smoke tests, and CI release gate. Both architectures and an RN macOS host were exercised; Blixt uses the real library.
- **Turbo LND 0.0.23:** includes LND's V1 shell-node fix for Speedloader. Adopted by Blixt; supplied macOS logs show successful download, checksum verification, database opening, merge, and commit.

For app integration history, see [macOS restoration notes](macos/RESTORATION.md). For platform coverage, see [PLATFORM_SUPPORT.md](PLATFORM_SUPPORT.md).
