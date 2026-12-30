# Windows development

Windows uses its own generated package manifest, lockfile, node_modules, Metro
configuration and CLI entry point, following the macOS package layout. Root
dependencies remain the mobile/web baseline. Edit `dependency-overrides.json`
for RNW-specific versions; never hand-edit `windows/package.json`.
Like macOS, the generated package exposes local `start` and `bundle` scripts;
Windows also exposes `build` to invoke `run-windows` from that directory.
The Windows-only RNW CLI patch makes deployment discover manifests, packages and
recipes using the configured native source directory rather than appending a
hardcoded `windows/` to the package root. Metro keeps using this package's tools.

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

Packaged outputs are under `windows/variants/<chain>/<flavor>/BlixtWallet.Package/AppPackages`;
app layouts and native binaries are also under that variant root. Release builds
bundle JavaScript through the Windows CLI/Metro configuration automatically.
Distribution signing and an installed Release smoke test remain separate work.

## Chains and flavors

The commands follow the macOS/mobile naming convention. Each chain has normal
and fakeLND builds, in Debug and Release:

| Chain | Normal Debug | FakeLND Debug |
| --- | --- | --- |
| Mainnet | `bun run windows:mainnet-debug` | `bun run windows:mainnet-fakelnd-debug` |
| Testnet | `bun run windows:testnet-debug` | `bun run windows:testnet-fakelnd-debug` |
| Regtest | `bun run windows:regtest-debug` | `bun run windows:regtest-fakelnd-debug` |

Remove `-debug` for Release. `bun windows` defaults to mainnet/normal/Debug.
Direct MSBuild builds accept `BlixtChain` and `BlixtFlavor`; invalid values fail.
Regtest's node/peer configuration must still point to your own regtest setup.

Native `BlixtTools` reads generated build metadata. JavaScript selects the real
or mock TurboLnd API using that native flavor, so one Windows Metro server can
serve all variants without changing environment variables. FakeLND uses the
library's synthetic fixtures and skips Speedloader; it does not start real LND.

Every combination has a distinct package identity, private package storage and
unpackaged storage path. Native outputs and package layouts are separated so
building another variant cannot overwrite an installed variant's files. The
mainnet/normal Release package keeps the original `BlixtWallet` identity. Other
variants, including mainnet Debug, install separately and start with empty data.
Existing wallet data is neither moved nor deleted.

Power user tools provides **Open Blixt data folder** (Explorer on Windows, Finder
on macOS) and **Copy Blixt data path**. Both use the current variant's app-data
directory. Android, iOS and Electrobun offer the copy action; the browser demo
has no filesystem directory and shows neither action.

### Display names

Window titles and package display names follow the other platforms: `Blixt Wallet`,
then `Testnet` or `Regtest` when applicable, then `Debug` for Debug builds, then
`Fakelnd` for fakeLND builds. Mainnet/normal/Release is simply `Blixt Wallet`;
examples include `Blixt Wallet Debug Fakelnd` and `Blixt Wallet Testnet Debug`.
These display labels do not affect package identities, app IDs or storage paths.

CLI deployment-patch upstream work is also deferred; see [upstream fixes](../UPSTREAM_FIXES.md#react-native-windows-cli-deployment-paths).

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

## App icons

The title bar uses its own `BlixtTitleBar.ico` frames, selected by Windows'
small-icon metrics at startup and on monitor DPI changes. The large window
icon and executable use `BlixtWallet.ico`, the notification area uses
`BlixtTray.ico`, and the MSIX package has its own PNGs. All use the same
macOS Blixt artwork. Regenerate the checked-in ICO and package PNG assets with
`node scripts/generate-windows-tray-icon.mjs` (requires ImageMagick's `magick`
on PATH). Normal builds do not require ImageMagick. Rebuild and reinstall the
Windows package after changing icons; all chains/flavors share the artwork.

## Channel backups

Windows uses native, window-owned Open and Save As dialogs for static channel
backups. Settings offers export (or long-press to copy the on-disk backup) and
verification. Recovery can select a backup, and Power user tools exposes the
existing SCB restore action. Cancelling leaves the current selection unchanged.
Exports are binary `channel.backup` files; selected files are passed as Base64
to the shared LND flows, matching macOS. Files are limited to 16 MiB. Saves use
a temporary file in the destination directory before replacing the target.

General document picking, log export, and `channel.db` import/export remain
unsupported. This does not add those operations or automatic cloud backups.

Validation includes native binary-file tests and mocked Windows/macOS/mobile
callbacks. For end-to-end validation with a funded channel, follow the
[regtest recovery procedure](../regtest/README.md#3-seed--static-channel-backup-recovery).
Never exercise SCB restore against a live wallet just to test UI.

## Verification

### Protocol activation

Windows registers the same six schemes as macOS: `lightning`, `blixtwallet`,
`lnurlp`, `lnurlw`, `lnurlc`, and `keyauth`. Reinstall the package to register them.
The Windows App SDK redirects subsequent launches to the existing instance of
that exact chain/flavor/configuration before React or LND starts. Activation
restores a hidden/minimized window; native code queues URLs until the shared
invoice/LNURL handler is ready. Payments still require normal confirmation.

RNW 0.85.2's built-in Linking receiver has no public activation entry point in
the prebuilt binaries. `BlixtLinking` supplies only the Windows activation queue;
`DeeplinkManager` retains the shared parsing, RPC readiness and deduplication.
The transport preserves the original URI; shared parser behavior is unchanged.

If multiple variants are installed, Windows controls the scheme association
and may ask which app to use. Registration does not force a default handler.
Use a fakeLND variant to test a cold launch, launch during startup, another link
while open, activation while hidden in the tray, and a second ordinary launch.
Verify there is only one process per variant and no payment is sent automatically.
The native queue is bounded to 32 links of at most 8 KiB each.

```powershell
bun run windows:check
bun run macos:check
node --test tests/*.test.cjs
node scripts/test-restart-app.mjs
```

Native test scripts are `scripts/test-windows-{keystore,lnd-shutdown,tray,camera,blixt-tools}.ps1`.
They use synthetic fixtures and do not require the wallet to be running.
`Directory.Build.targets` applies `/Z7` compiler symbols to the app and native
dependencies in Debug, avoiding VS 2026's intermittent C1090 compiler-PDB
failures. Linker PDBs remain enabled; Release settings are unchanged.
After changes to shared dependencies, regenerate both desktop manifests and
lockfiles. Android/iOS/macOS native builds still require their platform toolchains.
