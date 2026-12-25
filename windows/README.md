# Windows development

Windows uses its own generated package manifest, lockfile, node_modules, Metro
configuration and CLI entry point, following the macOS package layout. Root
dependencies remain the mobile/web baseline. Edit `dependency-overrides.json`
for RNW-specific versions; never hand-edit `windows/package.json`.
Like macOS, the generated package exposes local `start` and `bundle` scripts;
Windows also exposes `build` to invoke `run-windows` from that directory.

From the repository root:

```powershell
bun install
bun run windows:install
bun run windows:start
# In another terminal:
bun run windows --no-packager
```

Generate a production JS bundle with `bun run windows:bundle`. To build the
standalone x64 Release app without deploying or launching:

```powershell
bun run windows --release --arch x64 --no-packager --no-deploy --no-launch
```

Packaged outputs are under `windows/BlixtWallet.Package/AppPackages`; the app
layout is under `windows/BlixtWallet.Package/bin/x64/Release/AppX`. Release builds
bundle JavaScript through the Windows CLI/Metro configuration automatically.
Distribution signing and an installed Release smoke test remain separate work.

## Shared compatibility code

Metro aliases keyboard controller, permissions, geolocation, maps, document
picking and Tor to the same `src/shims/*.js` implementations used by other
unsupported platforms. These fallbacks report unavailable operations explicitly.
Browser-only implementations remain under `src/shims/web`.

Windows-specific clipboard, slider, WebView and icon adapters remain separate.
The shared `src/storage/async-storage.ts` batch adapter bridges AsyncStorage 3's
`setMany` to version 2's `multiSet` on Windows and Electrobun.
Native filesystem, DPAPI keystore, camera, Speedloader, BlixtTools and tray support
retain their Windows implementations. Camera codegen consumes the shared
`src/turbomodules/NativeBlixtCamera.ts`; only the preview view specification and
native implementation remain under `windows/camera`.

`NativeBlixtTools.setPersistentModeEnabled` is shared with macOS; its native
implementation controls each platform's tray/menu-bar lifecycle. Windows and
macOS keep their existing native shutdown integrations.

## Verification

```powershell
bun run windows:check
bun run macos:check
node --test tests/*.test.cjs
node scripts/test-restart-app.mjs
```

Native test scripts are `scripts/test-windows-{keystore,lnd-shutdown,tray,camera,blixt-tools}.ps1`.
They use synthetic fixtures and do not require the wallet to be running.
The Windows app's Debug configuration uses `/Z7` compiler symbols to avoid
VS 2026's intermittent C1090 compiler-PDB failures; linker PDBs remain enabled.
After changes to shared dependencies, regenerate both desktop manifests and
lockfiles. Android/iOS/macOS native builds still require their platform toolchains.
