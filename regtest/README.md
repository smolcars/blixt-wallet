# Blixt Wallet Local Regtest Dev Network

Docker Compose stack and Bun CLI for running a complete local Bitcoin/Lightning regtest environment alongside Blixt Wallet.

Supports **Windows** (PowerShell / cmd / WSL2 with Docker Desktop), **Linux** (Docker Engine + Compose v2), and **macOS** (Docker Desktop), on both `amd64` and `arm64`.

## Prerequisites

- **Bun** (`bun --version`)
- **Docker** with **Docker Compose v2** (`docker compose version`):
  - **Windows:** Docker Desktop (WSL2 backend recommended). All `bitcoind`, `lnd`, and SQLite databases live in Docker named volumes to avoid bbolt/SQLite corruption on NTFS mounts.
  - **Linux:** Docker Engine + `docker-compose-plugin` (with your user in the `docker` group).
  - **macOS:** Docker Desktop.

## Topology

```
payer <--(10M sat balanced public channel)--> lsp <--(P2P / Neutrino)--> Blixt Wallet
                                               |
                                      +--------+--------+
                                      |                 |
                                 dunder-lsp       lightning-box
```

Services started by `bun run regtest:up`:

| Service | Image / Source | Host Ports (defaults) | Purpose |
| --- | --- | --- | --- |
| `bitcoind` | `bitcoin/bitcoin:31.1` | `19444` (P2P/Neutrino), `19443` (RPC), `29332`/`29333` (ZMQ) | Regtest chain with BIP157/158 compact block filters enabled for Neutrino |
| `lsp` | `lightninglabs/lnd:v0.21.8-beta` | `19735` (P2P), `20009` (gRPC), `28080` (REST) | LSP node backing both Dunder LSP and Lightning Box |
| `payer` | `lightninglabs/lnd:v0.21.8-beta` | `19736` (P2P), `20011` (gRPC), `28081` (REST) | Counterparty node with a pre-funded balanced channel to `lsp` |
| `dunder-lsp` | `hsjoberg/dunder-lsp` | `18080` (HTTP + `/admin`) | On-demand channel openings for Blixt Wallet |
| `lightning-box` | `hsjoberg/lightning-box` | `18081` (HTTP + `/.well-known/lnurlp`) | Lightning Address forwarding & inbox |

## Quick Start

```sh
# 1. Start the regtest network (first run builds dunder-lsp & lightning-box images)
bun run regtest:up

# 2. Check node pubkeys, balances, channels, and Blixt settings
bun run regtest:status

# 3. Start Blixt Wallet in regtest mode (Windows / macOS / iOS / Android)
#    Default regtest settings already point at 127.0.0.1:19444, :18080, and :18081.
bun run windows:regtest-debug
# or
bun run macos:regtest-debug
# or
bun run ios:regtest-debug
# or (Android emulator / USB device — run adb-reverse first so 127.0.0.1 reaches your host)
bun run regtest:adb-reverse
bun run android:regtest-debug
```

### Physical devices on LAN

Pass your machine's LAN IP so Dunder LSP's advertised peer (`<pubkey>@<host>:19735`) and Lightning Box's callbacks use an address reachable from the device:

```sh
bun run regtest:up -- --host 192.168.1.50
```

Then update Blixt Wallet's Neutrino peer (`192.168.1.50:19444`), Dunder server (`http://192.168.1.50:18080`), and Lightning Box server (`http://192.168.1.50:18081`) in Settings.

## Commands

```sh
bun run regtest:up                           # Boot network, fund nodes, open payer <-> lsp channel, start services
bun run regtest:up -- --rebuild              # Rebuild dunder-lsp & lightning-box images from GitHub
bun run regtest:stop                         # Stop containers (preserves volumes and state)
bun run regtest:down                         # Stop containers and wipe all volumes & regtest/.data
bun run regtest:status                       # Inspect chain, LND nodes, Dunder LSP, and Lightning Box
bun run regtest:logs [service...]            # Tail logs (e.g. bun run regtest:logs dunder-lsp)
bun run regtest:mine [blocks=1]              # Mine regtest blocks and wait for LND sync
bun run regtest:fund <addr> [btc=1] [blocks] # Send on-chain regtest BTC and confirm it
bun run regtest:pay <bolt11>                 # Pay a Blixt invoice from payer
bun run regtest:pay <user@host:port> <sats>  # Pay a Lightning Box Lightning Address from payer
bun run regtest:invoice [sats=10000] [memo]  # Generate an invoice on payer for Blixt to pay
bun run regtest:lncli <lsp|payer> [args...]  # Run lncli on lsp or payer
bun run regtest:bitcoin-cli [args...]        # Run bitcoin-cli on bitcoind
bun run regtest:adb-reverse [--remove]       # Reverse-forward all regtest ports to Android via adb
bun run regtest open-channel <pubkey> [amt] [push] # Open a channel from lsp to Blixt and mine 6 blocks
```

## Testing Common Flows

### 1. On-demand channel via Dunder LSP
1. Launch a fresh Blixt Wallet in regtest mode (no channels yet).
2. Open **Receive** and create an invoice above the Dunder minimum (e.g., `50000` sats). Blixt automatically connects to `lsp` and registers with `dunder-lsp`.
3. Pay the invoice from `payer`:
   ```sh
   bun run regtest:pay lnbcrt...
   ```
4. Confirm the newly opened channel:
   ```sh
   bun run regtest:mine 6
   ```

### 2. Lightning Box (Lightning Address)
1. Once Blixt has an active channel with `lsp` (either via Dunder above or via `bun run regtest open-channel <blixt-pubkey>`), open **Lightning Box** in Blixt and register an alias (e.g. `alice`).
2. Pay your new Lightning Address from `payer`:
   ```sh
   bun run regtest:pay alice@127.0.0.1:18081 25000 "Hello from regtest"
   ```
   When Blixt is online and connected to `lsp`, Lightning Box forwards the LNURL-pay request over LN P2P directly to Blixt. When Blixt is offline, Lightning Box accepts it custodially.

### 3. Seed + static channel backup recovery

Use a disposable **regtest** wallet. SCB recovery closes the channel and recovers
funds on-chain; it does not reopen the channel. Keep the original wallet offline
throughout recovery and afterwards.

1. Start the network and a fresh normal regtest build (for Windows,
   `bun run windows:regtest-debug`). Create a wallet and record its test seed.
2. Connect Blixt to the LSP URI from `bun run regtest:status`, then open a channel
   with a known Blixt balance:
   ```sh
   bun run regtest open-channel <blixt-pubkey> 500000 100000
   ```
   This mines six blocks. Check that Blixt has one active channel and 100,000 sats.
3. Export its static channel backup and keep it outside the app's storage.
   A valid backup with zero channels is not sufficient for this test.
4. Shut Blixt down cleanly. Preserve the source wallet's data separately, then
   use fresh storage for that disposable regtest variant. On Windows, if moving
   `LocalState` aside, recreate the empty directory before launching the app.
   Leave other variants' storage untouched and keep the Docker network running.
5. In **Restore Wallet**, enter the seed and use **Choose channel backup file on
   disk** to select the backup. Press **Restore Wallet**.
6. Wait for chain recovery and confirm LND logs `Inserting 1 SCB channel shells
   into DB`. The LSP should broadcast its closing transaction automatically.
   Check with `bun run regtest:lncli lsp pendingchannels`.
7. Mine three blocks, wait for Blixt to broadcast its sweep, then mine six more:
   ```sh
   bun run regtest:mine 3
   # Wait for the sweep transaction before continuing.
   bun run regtest:mine 6
   ```
8. Verify the recovered balance on Blixt's **On-chain** screen, a confirmed sweep,
   and no pending recovery funds. Close and reopen Blixt to check persistence.
   Fees and the required block count can vary with channel type and fee settings.

## Environment Overrides

All ports, images, and upstream Git refs can be overridden via environment variables:

- `REGTEST_HOST` / `REGTEST_BIND_ADDR`
- `REGTEST_BITCOIND_IMAGE`, `REGTEST_LND_IMAGE`
- `DUNDER_LSP_REPO`, `DUNDER_LSP_REF`
- `LIGHTNING_BOX_REPO`, `LIGHTNING_BOX_REF`
- `REGTEST_BITCOIND_RPC_PORT` (`19443`), `REGTEST_BITCOIND_P2P_PORT` (`19444`), `REGTEST_BITCOIND_ZMQ_BLOCK_PORT` (`29332`), `REGTEST_BITCOIND_ZMQ_TX_PORT` (`29333`)
- `REGTEST_LSP_P2P_PORT` (`19735`), `REGTEST_LSP_GRPC_PORT` (`20009`), `REGTEST_LSP_REST_PORT` (`28080`)
- `REGTEST_PAYER_P2P_PORT` (`19736`), `REGTEST_PAYER_GRPC_PORT` (`20011`), `REGTEST_PAYER_REST_PORT` (`28081`)
- `REGTEST_DUNDER_PORT` (`18080`), `REGTEST_LIGHTNINGBOX_PORT` (`18081`)
