#!/usr/bin/env bun
// Local regtest development network orchestrator for Blixt Wallet.
//
// Services:
//   - bitcoind (with BIP157/158 Neutrino compact block filters + ZMQ + RPC)
//   - lsp (LND node backing Dunder LSP and Lightning Box)
//   - payer (LND counterparty node with a balanced public channel to lsp)
//   - dunder-lsp (hsjoberg/dunder-lsp)
//   - lightning-box (hsjoberg/lightning-box)
//
// Usage: bun regtest/regtest.mjs <command> [args]

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REGTEST_DIR = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(REGTEST_DIR, ".data");
const STATE_FILE = join(DATA_DIR, "state.json");
const COMPOSE_FILE = "docker-compose.yml";
const DUNDER_CONFIG_DIR = join(DATA_DIR, "dunder-config");
const LIGHTNING_BOX_CONFIG_DIR = join(DATA_DIR, "lightning-box-config");
const IS_WINDOWS = process.platform === "win32";

const PROJECT = process.env.REGTEST_PROJECT || "blixt-regtest";
const RPC_USER = process.env.REGTEST_BITCOIND_RPC_USER || "blixt";
const RPC_PASS = process.env.REGTEST_BITCOIND_RPC_PASS || "blixt";
const NODES = ["lsp", "payer"];

const PORTS = {
  bitcoindRpc: Number(process.env.REGTEST_BITCOIND_RPC_PORT || 19443),
  bitcoindP2p: Number(process.env.REGTEST_BITCOIND_P2P_PORT || 19444),
  bitcoindZmqBlock: Number(process.env.REGTEST_BITCOIND_ZMQ_BLOCK_PORT || 29332),
  bitcoindZmqTx: Number(process.env.REGTEST_BITCOIND_ZMQ_TX_PORT || 29333),
  lspP2p: Number(process.env.REGTEST_LSP_P2P_PORT || 19735),
  lspGrpc: Number(process.env.REGTEST_LSP_GRPC_PORT || 20009),
  lspRest: Number(process.env.REGTEST_LSP_REST_PORT || 28080),
  payerP2p: Number(process.env.REGTEST_PAYER_P2P_PORT || 19736),
  payerGrpc: Number(process.env.REGTEST_PAYER_GRPC_PORT || 20011),
  payerRest: Number(process.env.REGTEST_PAYER_REST_PORT || 28081),
  dunder: Number(process.env.REGTEST_DUNDER_PORT || 18080),
  lightningBox: Number(process.env.REGTEST_LIGHTNINGBOX_PORT || 18081),
  nostrRelay: Number(process.env.REGTEST_NOSTR_RELAY_PORT || 18082),
};

const FUNDING_BTC = { lsp: 10, payer: 5 };
const PAYER_CHANNEL_SAT = 10_000_000;
const PAYER_CHANNEL_PUSH_SAT = 5_000_000;

function readSavedState() {
  if (!existsSync(STATE_FILE)) {
    return {};
  }
  try {
    return JSON.parse(readFileSync(STATE_FILE, "utf8"));
  } catch {
    return {};
  }
}

function saveState(state) {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + "\n");
}

function resolveNetworkConfig(hostOverride) {
  const saved = readSavedState();
  const host = hostOverride || process.env.REGTEST_HOST || saved.host || "127.0.0.1";
  const isLoopback = host === "127.0.0.1" || host === "localhost";
  const bindAddr = process.env.REGTEST_BIND_ADDR || (isLoopback ? "127.0.0.1" : "0.0.0.0");
  return { host, bindAddr };
}

function probeHostFor(bindAddr) {
  if (!bindAddr || bindAddr === "0.0.0.0") {
    return "127.0.0.1";
  }
  if (bindAddr === "::" || bindAddr === "[::]") {
    return "[::1]";
  }
  return bindAddr.includes(":") && !bindAddr.startsWith("[") ? `[${bindAddr}]` : bindAddr;
}

function composeEnv(networkConfig = resolveNetworkConfig()) {
  return {
    ...process.env,
    REGTEST_BIND_ADDR: networkConfig.bindAddr,
    REGTEST_BITCOIND_RPC_USER: RPC_USER,
    REGTEST_BITCOIND_RPC_PASS: RPC_PASS,
    REGTEST_BITCOIND_RPC_PORT: String(PORTS.bitcoindRpc),
    REGTEST_BITCOIND_P2P_PORT: String(PORTS.bitcoindP2p),
    REGTEST_BITCOIND_ZMQ_BLOCK_PORT: String(PORTS.bitcoindZmqBlock),
    REGTEST_BITCOIND_ZMQ_TX_PORT: String(PORTS.bitcoindZmqTx),
    REGTEST_LSP_P2P_PORT: String(PORTS.lspP2p),
    REGTEST_LSP_GRPC_PORT: String(PORTS.lspGrpc),
    REGTEST_LSP_REST_PORT: String(PORTS.lspRest),
    REGTEST_PAYER_P2P_PORT: String(PORTS.payerP2p),
    REGTEST_PAYER_GRPC_PORT: String(PORTS.payerGrpc),
    REGTEST_PAYER_REST_PORT: String(PORTS.payerRest),
    REGTEST_DUNDER_PORT: String(PORTS.dunder),
    REGTEST_LIGHTNINGBOX_PORT: String(PORTS.lightningBox),
  };
}

function safeChmod(targetPath, mode) {
  if (IS_WINDOWS) {
    return;
  }
  try {
    chmodSync(targetPath, mode);
  } catch {
    // Ignore on filesystems that do not support POSIX chmod.
  }
}

function ensureReadableDir(dirPath) {
  mkdirSync(dirPath, { recursive: true });
  safeChmod(dirPath, 0o755);
}

function compose(
  args,
  { capture = true, allowFailure = false, env = composeEnv(), binary = false } = {},
) {
  const result = spawnSync("docker", ["compose", "-f", COMPOSE_FILE, "-p", PROJECT, ...args], {
    cwd: REGTEST_DIR,
    encoding: binary ? undefined : "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    maxBuffer: 64 * 1024 * 1024,
    env,
  });
  if (result.error) {
    throw new Error(`Failed to run docker compose: ${result.error.message}`);
  }
  if (result.status !== 0 && !allowFailure) {
    const stderr = binary ? result.stderr?.toString("utf8") : result.stderr;
    const stdout = binary ? result.stdout?.toString("utf8") : result.stdout;
    const details = [stderr, stdout].filter(Boolean).join("\n").trim();
    throw new Error(`docker compose ${args.join(" ")} failed${details ? `:\n${details}` : ""}`);
  }
  return result;
}

function ensureDockerAvailable() {
  const info = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (info.error || info.status !== 0) {
    const details = (info.stderr || info.error?.message || "").trim();
    throw new Error(
      `Docker daemon is not reachable. Start Docker Desktop (Windows/macOS) or the docker service (Linux) and try again.${details ? `\n${details}` : ""}`,
    );
  }

  const composeVersion = spawnSync("docker", ["compose", "version"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (composeVersion.error || composeVersion.status !== 0) {
    throw new Error(
      "Docker Compose v2 (`docker compose`) is required. Install the docker-compose-plugin (Linux) or Docker Desktop (Windows/macOS).",
    );
  }
}

export function bitcoinCli(args, { wallet = "miner", allowFailure = false } = {}) {
  const result = compose(
    [
      "exec",
      "-T",
      "bitcoind",
      "bitcoin-cli",
      "-regtest",
      `-rpcuser=${RPC_USER}`,
      `-rpcpassword=${RPC_PASS}`,
      ...(wallet ? [`-rpcwallet=${wallet}`] : []),
      ...args,
    ],
    { allowFailure },
  );
  if (result.status !== 0) {
    return null;
  }
  return result.stdout.trim();
}

export function lncli(node, args, { allowFailure = false } = {}) {
  const result = compose(["exec", "-T", node, "lncli", "--network=regtest", ...args], {
    allowFailure,
  });
  if (result.status !== 0) {
    return null;
  }
  const out = result.stdout.trim();
  try {
    return JSON.parse(out);
  } catch {
    return out;
  }
}

export function mine(blocks = 1) {
  if (!Number.isInteger(blocks) || blocks < 1) {
    throw new Error(`Invalid block count: ${blocks}`);
  }
  const address = bitcoinCli(["getnewaddress"]);
  const raw = bitcoinCli(["generatetoaddress", String(blocks), address]);
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

async function waitFor(description, check, { timeoutMs = 120_000, intervalMs = 1000 } = {}) {
  const start = Date.now();
  let lastError;
  while (Date.now() - start < timeoutMs) {
    try {
      const value = await check();
      if (value) {
        return value;
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(
    `Timed out waiting for ${description}${lastError ? `: ${lastError.message}` : ""}`,
  );
}

function getInfo(node) {
  return lncli(node, ["getinfo"], { allowFailure: true });
}

async function waitSynced(nodes = NODES, targetHeight = null) {
  for (const node of nodes) {
    await waitFor(`${node} to sync`, () => {
      const info = getInfo(node);
      if (!info?.synced_to_chain) {
        return false;
      }
      if (targetHeight !== null && Number(info.block_height) < targetHeight) {
        return false;
      }
      return true;
    });
  }
}

function nodePaths(node) {
  const dir = join(DATA_DIR, node);
  return {
    dir,
    cert: join(dir, "tls.cert"),
    macaroon: join(dir, "admin.macaroon"),
  };
}

const CONTAINER_CREDENTIALS = {
  cert: "/root/.lnd/tls.cert",
  macaroon: "/root/.lnd/data/chain/bitcoin/regtest/admin.macaroon",
};

function copyCredentials(node) {
  const paths = nodePaths(node);
  ensureReadableDir(DATA_DIR);
  ensureReadableDir(paths.dir);
  for (const key of ["cert", "macaroon"]) {
    // Stream raw bytes via `exec cat` instead of `docker compose cp` so Windows
    // drive-letter paths (C:\...) are never misparsed as SERVICE:PATH and Linux
    // containers running as non-root `node` can always read the files.
    const result = compose(["exec", "-T", node, "cat", CONTAINER_CREDENTIALS[key]], {
      allowFailure: true,
      binary: true,
    });
    if (result.status !== 0 || !result.stdout || result.stdout.length === 0) {
      return false;
    }
    writeFileSync(paths[key], result.stdout);
    safeChmod(paths[key], 0o644);
  }
  return true;
}

function writeServiceConfigs(networkConfig) {
  ensureReadableDir(DATA_DIR);
  ensureReadableDir(DUNDER_CONFIG_DIR);
  ensureReadableDir(LIGHTNING_BOX_CONFIG_DIR);

  const dunderConfig = {
    env: "regtest",
    serverHost: "0.0.0.0:8080",
    serverDomain: `http://${networkConfig.host}:${PORTS.dunder}`,
    databasePath: "/data/dunder.db",
    htlcWaitSeconds: 30,
    minimumPaymentMultiplier: 5,
    maximumPaymentSat: 1_000_000,
    fee: {
      maxSat: 40_000,
      maxSatPerVByte: 200,
      subsidyFactor: 1,
    },
    backend: "lnd",
    backendConfig: {
      lndNode: `${networkConfig.host}:${PORTS.lspP2p}`,
      grpcServer: "lsp:10009",
      cert: "/lnd/tls.cert",
      adminMacaroon: "/lnd/admin.macaroon",
    },
    channelOpeningEnabled: true,
    allowZeroConfChannels: false,
    allowTaprootChannels: true,
    rejectPublicPublicHtlcForwards: false,
    allowLegacySignatures: true,
    maxOpenRequestsPerPubkey: 100,
    signedRequestRateLimitPerMinute: 10_000,
    ipRateLimitPerMinute: 0,
    forceCloseFeeBumpMaxSat: 50_000,
    trustProxy: false,
  };

  const lightningBoxConfig = {
    env: "development",
    serverHost: "0.0.0.0:8081",
    domain: `${networkConfig.host}:${PORTS.lightningBox}`,
    domainUrl: `http://${networkConfig.host}:${PORTS.lightningBox}`,
    backend: "lnd",
    backendConfigLnd: {
      grpcServer: "lsp:10009",
      cert: "/lnd/tls.cert",
      macaroon: "/lnd/admin.macaroon",
    },
    singlePaymentForwardWithdrawLimit: 5,
    disableCustodial: false,
  };

  const dunderPath = join(DUNDER_CONFIG_DIR, "default.json");
  const lightningBoxPath = join(LIGHTNING_BOX_CONFIG_DIR, "config.json");

  const nextDunder = JSON.stringify(dunderConfig, null, 2) + "\n";
  const nextLightningBox = JSON.stringify(lightningBoxConfig, null, 2) + "\n";

  const dunderChanged = !existsSync(dunderPath) || readFileSync(dunderPath, "utf8") !== nextDunder;
  const lightningBoxChanged =
    !existsSync(lightningBoxPath) || readFileSync(lightningBoxPath, "utf8") !== nextLightningBox;

  writeFileSync(dunderPath, nextDunder);
  safeChmod(dunderPath, 0o644);
  writeFileSync(lightningBoxPath, nextLightningBox);
  safeChmod(lightningBoxPath, 0o644);

  return { dunderChanged, lightningBoxChanged };
}

async function fetchJson(url) {
  const response = await fetch(url);
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${response.status} from ${url}: ${text}`);
  }
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${url}: ${JSON.stringify(json)}`);
  }
  return json;
}

function parseUpArgs(args) {
  let hostOverride = null;
  let rebuild = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      continue;
    } else if (arg === "--host") {
      hostOverride = args[++i];
      if (!hostOverride) {
        throw new Error("Missing value for --host");
      }
    } else if (arg.startsWith("--host=")) {
      hostOverride = arg.slice("--host=".length);
    } else if (arg === "--rebuild" || arg === "--build") {
      rebuild = true;
    } else {
      throw new Error(`Unknown option for up: ${arg}`);
    }
  }
  return { hostOverride, rebuild };
}

async function up(args) {
  ensureDockerAvailable();
  const { hostOverride, rebuild } = parseUpArgs(args);
  const networkConfig = resolveNetworkConfig(hostOverride);
  saveState(networkConfig);

  const env = composeEnv(networkConfig);
  for (const node of NODES) {
    mkdirSync(nodePaths(node).dir, { recursive: true });
  }

  console.log("Starting bitcoind, lsp, and payer containers...");
  compose(["up", "-d", "bitcoind", "lsp", "payer"], { capture: false, env });

  await waitFor("bitcoind RPC", () =>
    bitcoinCli(["getblockchaininfo"], { wallet: null, allowFailure: true }),
  );

  const wallets = bitcoinCli(["listwallets"], { wallet: null }) || "";
  if (!wallets.includes('"miner"')) {
    const created = bitcoinCli(["createwallet", "miner"], { wallet: null, allowFailure: true });
    if (created === null) {
      bitcoinCli(["loadwallet", "miner"], { wallet: null, allowFailure: true });
    }
  }

  const height = Number(bitcoinCli(["getblockcount"], { wallet: null }));
  if (height < 101) {
    console.log(`Mining ${101 - height} initial blocks (coinbase maturity + Neutrino filters)...`);
    mine(101 - height);
  } else {
    // LND marks synced_to_chain=false when the best block header is >2h old, so
    // refresh a stale regtest tip before waiting for LND to sync on resume.
    const chainInfo = JSON.parse(bitcoinCli(["getblockchaininfo"], { wallet: null }));
    if (Date.now() / 1000 - Number(chainInfo.time) > 2 * 60 * 60 - 60) {
      console.log("Mining 1 block to refresh a stale regtest tip...");
      mine(1);
    }
  }

  console.log("Waiting for LND nodes...");
  for (const node of NODES) {
    await waitFor(`${node} lnd`, () => getInfo(node)?.identity_pubkey, { timeoutMs: 180_000 });
    await waitFor(`${node} TLS cert and macaroon`, () => copyCredentials(node));
  }
  await waitSynced();

  console.log("Funding LND nodes...");
  let needsConfirmation = false;
  for (const node of NODES) {
    const balance = lncli(node, ["walletbalance"]);
    if (Number(balance.total_balance) === 0) {
      const { address } = lncli(node, ["newaddress", "p2wkh"]);
      bitcoinCli(["sendtoaddress", address, String(FUNDING_BTC[node])]);
      needsConfirmation = true;
    } else if (Number(balance.confirmed_balance) === 0) {
      needsConfirmation = true;
    }
  }
  if (needsConfirmation) {
    mine(6);
    const targetHeight = Number(bitcoinCli(["getblockcount"], { wallet: null }));
    await waitSynced(NODES, targetHeight);
    for (const node of NODES) {
      await waitFor(
        `${node} confirmed balance`,
        () => Number(lncli(node, ["walletbalance"]).confirmed_balance) > 0,
      );
    }
  }

  const lspPubkey = getInfo("lsp").identity_pubkey;
  const payerPeers = lncli("payer", ["listpeers"]).peers ?? [];
  if (!payerPeers.some((peer) => peer.pub_key === lspPubkey)) {
    lncli("payer", ["connect", `${lspPubkey}@lsp:9735`], { allowFailure: true });
  }

  const payerChannels = lncli("payer", ["listchannels"]).channels ?? [];
  const pendingOpenToLsp = (lncli("payer", ["pendingchannels"]).pending_open_channels ?? []).filter(
    (entry) => entry.channel?.remote_node_pub === lspPubkey,
  );
  if (!payerChannels.some((c) => c.remote_pubkey === lspPubkey) && pendingOpenToLsp.length === 0) {
    console.log(
      `Opening balanced public channel payer <-> lsp (${PAYER_CHANNEL_SAT} sat, ${PAYER_CHANNEL_PUSH_SAT} sat pushed)...`,
    );
    lncli("payer", [
      "openchannel",
      "--node_key",
      lspPubkey,
      "--local_amt",
      String(PAYER_CHANNEL_SAT),
      "--push_amt",
      String(PAYER_CHANNEL_PUSH_SAT),
    ]);
    mine(6);
  } else if (pendingOpenToLsp.length > 0) {
    mine(6);
  }

  const syncedHeight = Number(bitcoinCli(["getblockcount"], { wallet: null }));
  await waitSynced(NODES, syncedHeight);
  await waitFor("payer <-> lsp channel to become active", () => {
    const payerActive = (lncli("payer", ["listchannels"]).channels ?? []).some(
      (c) => c.remote_pubkey === lspPubkey && c.active,
    );
    const lspActive = (lncli("lsp", ["listchannels"]).channels ?? []).some((c) => c.active);
    return payerActive && lspActive;
  });

  const { dunderChanged, lightningBoxChanged } = writeServiceConfigs(networkConfig);

  console.log("Starting dunder-lsp and lightning-box containers...");
  if (rebuild) {
    compose(["build", "--no-cache", "dunder-lsp", "lightning-box"], { capture: false, env });
  }
  const upArgs = ["up", "-d"];
  if (dunderChanged || lightningBoxChanged) {
    upArgs.push("--force-recreate");
  }
  upArgs.push("dunder-lsp", "lightning-box");
  compose(upArgs, { capture: false, env });

  const probeHost = probeHostFor(networkConfig.bindAddr);

  await waitFor(
    "dunder-lsp service-status",
    async () => {
      const res = await fetchJson(
        `http://${probeHost}:${PORTS.dunder}/ondemand-channel/service-status`,
      );
      return res?.status === true ? res : false;
    },
    { timeoutMs: 120_000 },
  );

  await waitFor(
    "lightning-box getInfo",
    async () => {
      const res = await fetchJson(`http://${probeHost}:${PORTS.lightningBox}/getInfo`);
      return res?.identityPubkey === lspPubkey ? res : false;
    },
    { timeoutMs: 120_000 },
  );

  console.log("\nRegtest dev network is ready!\n");
  await status();
}

async function status() {
  const networkConfig = resolveNetworkConfig();
  const host = networkConfig.host;
  const probeHost = probeHostFor(networkConfig.bindAddr);

  const chainRaw = bitcoinCli(["getblockchaininfo"], { wallet: null, allowFailure: true });
  if (chainRaw) {
    const chain = JSON.parse(chainRaw);
    console.log(
      `bitcoind       chain=${chain.chain}  height=${chain.blocks}  ibd=${chain.initialblockdownload}  ` +
        `neutrino=${host}:${PORTS.bitcoindP2p}  rpc=${host}:${PORTS.bitcoindRpc}`,
    );
  } else {
    console.log("bitcoind       not running");
  }

  for (const node of NODES) {
    const info = getInfo(node);
    if (!info) {
      console.log(`${node.padEnd(14)} not running`);
      continue;
    }
    const balance = lncli(node, ["walletbalance"]);
    const channels = lncli(node, ["listchannels"]).channels ?? [];
    const p2pPort = node === "lsp" ? PORTS.lspP2p : PORTS.payerP2p;
    const grpcPort = node === "lsp" ? PORTS.lspGrpc : PORTS.payerGrpc;
    console.log(
      `${node.padEnd(14)} ${info.identity_pubkey}  height=${info.block_height}  ` +
        `wallet=${balance.confirmed_balance} sat  channels=${channels.length}  ` +
        `p2p=${host}:${p2pPort}  grpc=${probeHost}:${grpcPort}`,
    );
  }

  try {
    const dunder = await fetchJson(
      `http://${probeHost}:${PORTS.dunder}/ondemand-channel/service-status`,
    );
    console.log(
      `dunder-lsp     http://${host}:${PORTS.dunder}  status=${dunder.status}  ` +
        `min=${dunder.minimumPaymentSat} sat  approxFee=${dunder.approxFeeSat} sat  peer=${dunder.peer}`,
    );
  } catch {
    console.log("dunder-lsp     not running");
  }

  try {
    const lnbox = await fetchJson(`http://${probeHost}:${PORTS.lightningBox}/getInfo`);
    console.log(
      `lightning-box  http://${host}:${PORTS.lightningBox}  pubkey=${lnbox.identityPubkey}`,
    );
  } catch {
    console.log("lightning-box  not running");
  }

  const lspInfo = getInfo("lsp");
  console.log("\nBlixt Wallet regtest settings:");
  console.log(`  Neutrino peer:        ${host}:${PORTS.bitcoindP2p}`);
  console.log(
    `  Bitcoind RPC/ZMQ:     ${host}:${PORTS.bitcoindRpc} (user=${RPC_USER}, pass=${RPC_PASS}, ` +
      `rawblock=${host}:${PORTS.bitcoindZmqBlock}, rawtx=${host}:${PORTS.bitcoindZmqTx})`,
  );
  console.log(`  Dunder LSP server:    http://${host}:${PORTS.dunder}`);
  console.log(`  Lightning Box server: http://${host}:${PORTS.lightningBox}`);
  if (lspInfo?.identity_pubkey) {
    console.log(`  LSP Lightning peer:   ${lspInfo.identity_pubkey}@${host}:${PORTS.lspP2p}`);
  }
}

function stop() {
  ensureDockerAvailable();
  compose(["stop"], { capture: false });
  console.log("Regtest containers stopped (data and volumes preserved).");
}

function down() {
  ensureDockerAvailable();
  compose(["down", "-v", "--remove-orphans"], { capture: false });
  rmSync(DATA_DIR, { recursive: true, force: true });
  console.log("Regtest network stopped and all volumes/data removed.");
}

async function fund(args) {
  const [address, amountArg = "1", blocksArg = "1"] = args;
  if (!address) {
    throw new Error("Usage: bun run regtest:fund <bitcoin-address> [btc=1] [blocks=1]");
  }
  const amount = Number(amountArg);
  const blocks = Number(blocksArg);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error(`Invalid BTC amount: ${amountArg}`);
  }
  if (!Number.isInteger(blocks) || blocks < 0) {
    throw new Error(`Invalid block count: ${blocksArg}`);
  }
  const txid = bitcoinCli(["sendtoaddress", address, String(amount)]);
  console.log(`Sent ${amount} BTC to ${address} (txid: ${txid})`);
  if (blocks > 0) {
    mine(blocks);
    const height = Number(bitcoinCli(["getblockcount"], { wallet: null }));
    await waitSynced(NODES, height);
    console.log(`Mined ${blocks} block(s); chain height is now ${height}.`);
  }
}

async function pay(args) {
  const [targetRaw, amountSatArg, ...commentParts] = args;
  if (!targetRaw) {
    throw new Error(
      "Usage: bun run regtest:pay <bolt11-invoice | user@host:port> [amountSat] [comment]",
    );
  }

  let invoice = targetRaw.replace(/^lightning:/i, "").trim();

  if (invoice.includes("@")) {
    const [username, domain] = invoice.split("@");
    const amountSat = Number(amountSatArg);
    if (!username || !domain || !Number.isSafeInteger(amountSat) || amountSat <= 0) {
      throw new Error(
        "When paying a Lightning Address, provide a positive satoshi amount: bun run regtest:pay alice@127.0.0.1:18081 50000 [comment]",
      );
    }
    const protocol = domain.startsWith("http://") || domain.startsWith("https://") ? "" : "http://";
    const metaUrl = `${protocol}${domain}/.well-known/lnurlp/${encodeURIComponent(username)}`;
    console.log(`Resolving Lightning Address via ${metaUrl}...`);
    const meta = await fetchJson(metaUrl);
    if (meta.status === "ERROR") {
      throw new Error(meta.reason || "LNURL-pay metadata request failed");
    }
    if (meta.tag !== "payRequest" || !meta.callback) {
      throw new Error(`Unexpected LNURL-pay response: ${JSON.stringify(meta)}`);
    }

    const callbackUrl = new URL(meta.callback);
    callbackUrl.searchParams.set("amount", String(amountSat * 1000));
    const comment = commentParts.join(" ").trim();
    if (comment) {
      callbackUrl.searchParams.set("comment", comment);
    }

    console.log(`Requesting ${amountSat} sat invoice from ${callbackUrl.toString()}...`);
    const invoiceRes = await fetchJson(callbackUrl.toString());
    if (invoiceRes.status === "ERROR" || !invoiceRes.pr) {
      throw new Error(invoiceRes.reason || `Failed to obtain invoice: ${JSON.stringify(invoiceRes)}`);
    }
    invoice = invoiceRes.pr;
  }

  console.log("Paying invoice from payer node...");
  compose(["exec", "-T", "payer", "lncli", "--network=regtest", "payinvoice", "--force", invoice], {
    capture: false,
  });
}

async function zap(args) {
  const [targetRaw, amountSatArg, ...commentParts] = args;
  if (!targetRaw || !targetRaw.includes("@")) {
    throw new Error(
      "Usage: bun run regtest:zap <user@host:port> <amountSat> [comment]",
    );
  }

  const [username, domain] = targetRaw.trim().split("@");
  const amountSat = Number(amountSatArg);
  if (!username || !domain || !Number.isSafeInteger(amountSat) || amountSat <= 0) {
    throw new Error(
      "Provide a valid Lightning Address and positive satoshi amount: bun run regtest:zap alice@127.0.0.1:18081 21 \"Zap!\"",
    );
  }

  const {
    computeDescriptionHashHex,
    deriveZapperPrivateKeyFromSignature,
    getPublicKeyHex,
    signEvent,
    verifyEvent,
  } = await import("../src/utils/nostr.ts");

  const protocol = domain.startsWith("http://") || domain.startsWith("https://") ? "" : "http://";
  const metaUrl = `${protocol}${domain}/.well-known/lnurlp/${encodeURIComponent(username)}`;
  console.log(`Resolving Lightning Address via ${metaUrl}...`);
  const meta = await fetchJson(metaUrl);
  if (meta.status === "ERROR") {
    throw new Error(meta.reason || "LNURL-pay metadata request failed");
  }
  if (meta.tag !== "payRequest" || !meta.callback) {
    throw new Error(`Unexpected LNURL-pay response: ${JSON.stringify(meta)}`);
  }
  if (meta.allowsNostr !== true || typeof meta.nostrPubkey !== "string" || !/^[0-9a-f]{64}$/.test(meta.nostrPubkey)) {
    throw new Error(
      `Recipient does not advertise NIP-57 zaps (allowsNostr=${meta.allowsNostr}, nostrPubkey=${meta.nostrPubkey})`,
    );
  }
  console.log(`NIP-57 enabled! zapper nostrPubkey=${meta.nostrPubkey}`);

  const parsedCallback = new URL(meta.callback);
  const relayHost = process.env.REGTEST_NOSTR_RELAY_HOST || parsedCallback.hostname || "127.0.0.1";
  const relayUrl = `ws://${relayHost}:${PORTS.nostrRelay}`;

  let resolveReceipt;
  const receiptPromise = new Promise((resolve) => {
    resolveReceipt = resolve;
  });

  const server = Bun.serve({
    hostname: "0.0.0.0",
    port: PORTS.nostrRelay,
    fetch(req, srv) {
      if (srv.upgrade(req)) {
        return;
      }
      return new Response("Blixt regtest NIP-57 relay", { status: 200 });
    },
    websocket: {
      message(ws, message) {
        try {
          const parsed = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message));
          if (Array.isArray(parsed) && parsed[0] === "EVENT" && parsed[1]) {
            const event = parsed[1];
            ws.send(JSON.stringify(["OK", event.id, true, ""]));
            if (event.kind === 9735) {
              resolveReceipt(event);
            }
          }
        } catch {
          // Ignore malformed test frames.
        }
      },
    },
  });

  try {
    console.log(`Started local regtest NIP-01 relay on ${relayUrl}`);

    const senderPrivkey = deriveZapperPrivateKeyFromSignature("blixt-regtest-zap-sender");
    const senderPubkey = getPublicKeyHex(senderPrivkey);
    const recipientPubkey = process.env.REGTEST_ZAP_RECIPIENT_PUBKEY || meta.nostrPubkey;
    const amountMsat = amountSat * 1000;
    const comment = commentParts.join(" ").trim() || "Regtest NIP-57 Zap!";

    const zapRequest = signEvent(
      {
        pubkey: senderPubkey,
        created_at: Math.floor(Date.now() / 1000),
        kind: 9734,
        tags: [
          ["relays", relayUrl],
          ["amount", String(amountMsat)],
          ["p", recipientPubkey],
        ],
        content: comment,
      },
      senderPrivkey,
    );
    const rawZapRequestJson = JSON.stringify(zapRequest);
    const expectedDescHash = computeDescriptionHashHex(rawZapRequestJson);

    const callbackUrl = new URL(meta.callback);
    callbackUrl.searchParams.set("amount", String(amountMsat));
    callbackUrl.searchParams.set("nostr", rawZapRequestJson);

    console.log(`Requesting ${amountSat} sat NIP-57 invoice from ${callbackUrl.origin}${callbackUrl.pathname}...`);
    const invoiceRes = await fetchJson(callbackUrl.toString());
    if (invoiceRes.status === "ERROR" || !invoiceRes.pr) {
      throw new Error(invoiceRes.reason || `Failed to obtain zap invoice: ${JSON.stringify(invoiceRes)}`);
    }

    const decoded = lncli("payer", ["decodepayreq", invoiceRes.pr]);
    if (decoded.description_hash !== expectedDescHash) {
      throw new Error(
        `Invoice description_hash mismatch: expected ${expectedDescHash}, got ${decoded.description_hash}`,
      );
    }
    if (String(decoded.num_msat) !== String(amountMsat)) {
      throw new Error(`Invoice amount mismatch: expected ${amountMsat} msat, got ${decoded.num_msat}`);
    }
    console.log(`Verified BOLT11 description_hash=${decoded.description_hash} and amount=${decoded.num_msat} msat`);

    console.log("Paying zap invoice from payer node...");
    compose(["exec", "-T", "payer", "lncli", "--network=regtest", "payinvoice", "--force", invoiceRes.pr], {
      capture: false,
    });

    console.log("Waiting up to 15s for Kind 9735 Zap Receipt on local relay...");
    const receipt = await Promise.race([
      receiptPromise,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("Timed out waiting for Kind 9735 zap receipt")), 15_000),
      ),
    ]);

    if (!verifyEvent(receipt)) {
      throw new Error("Received Kind 9735 zap receipt failed NIP-01 signature verification");
    }
    if (receipt.pubkey !== meta.nostrPubkey) {
      throw new Error(`Zap receipt pubkey mismatch: expected ${meta.nostrPubkey}, got ${receipt.pubkey}`);
    }
    const bolt11Tag = receipt.tags.find((t) => t[0] === "bolt11")?.[1];
    const descTag = receipt.tags.find((t) => t[0] === "description")?.[1];
    if (bolt11Tag !== invoiceRes.pr) {
      throw new Error("Zap receipt bolt11 tag does not match paid invoice");
    }
    if (descTag !== rawZapRequestJson) {
      throw new Error("Zap receipt description tag does not match original zap request JSON");
    }

    console.log("SUCCESS! Received and verified Kind 9735 Zap Receipt:");
    console.log(JSON.stringify(receipt, null, 2));
  } finally {
    server.stop(true);
  }
}

function createInvoice(args) {
  const [amountSatArg = "10000", ...memoParts] = args;
  const amountSat = Number(amountSatArg);
  if (!Number.isSafeInteger(amountSat) || amountSat <= 0) {
    throw new Error("Usage: bun run regtest:invoice [amountSat=10000] [memo]");
  }
  const memo = memoParts.join(" ").trim() || "Blixt regtest test invoice";
  const result = lncli("payer", ["addinvoice", "--amt", String(amountSat), "--memo", memo]);
  console.log(JSON.stringify(result, null, 2));
}

async function openChannel(args) {
  const [pubkey, amountSatArg = "500000", pushSatArg = "100000"] = args;
  if (!pubkey) {
    throw new Error(
      "Usage: bun run regtest open-channel <wallet-pubkey> [amountSat=500000] [pushSat=100000]",
    );
  }
  const amountSat = Number(amountSatArg);
  const pushSat = Number(pushSatArg);
  if (!Number.isSafeInteger(amountSat) || amountSat <= 0) {
    throw new Error(`Invalid channel amount: ${amountSatArg}`);
  }
  if (!Number.isSafeInteger(pushSat) || pushSat < 0 || pushSat >= amountSat) {
    throw new Error(`Invalid push amount: ${pushSatArg}`);
  }

  console.log(`Opening ${amountSat} sat channel from lsp -> ${pubkey} (push ${pushSat} sat)...`);
  const result = lncli("lsp", [
    "openchannel",
    "--node_key",
    pubkey,
    "--local_amt",
    String(amountSat),
    ...(pushSat > 0 ? ["--push_amt", String(pushSat)] : []),
  ]);
  console.log(JSON.stringify(result, null, 2));
  mine(6);
  const height = Number(bitcoinCli(["getblockcount"], { wallet: null }));
  await waitSynced(NODES, height);
  console.log(`Mined 6 confirmation blocks; chain height is now ${height}.`);
}

function resolveAdbExecutable() {
  const binary = IS_WINDOWS ? "adb.exe" : "adb";
  const candidates = [
    process.env.ANDROID_HOME && join(process.env.ANDROID_HOME, "platform-tools", binary),
    process.env.ANDROID_SDK_ROOT && join(process.env.ANDROID_SDK_ROOT, "platform-tools", binary),
    IS_WINDOWS &&
      process.env.LOCALAPPDATA &&
      join(process.env.LOCALAPPDATA, "Android", "Sdk", "platform-tools", binary),
    !IS_WINDOWS && join(homedir(), "Android", "Sdk", "platform-tools", binary),
    process.platform === "darwin" &&
      join(homedir(), "Library", "Android", "sdk", "platform-tools", binary),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return binary;
}

function adbReverse(args) {
  const remove = args.includes("--remove");
  const adb = resolveAdbExecutable();
  const reversePorts = [
    PORTS.bitcoindRpc,
    PORTS.bitcoindP2p,
    PORTS.bitcoindZmqBlock,
    PORTS.bitcoindZmqTx,
    PORTS.lspP2p,
    PORTS.payerP2p,
    PORTS.dunder,
    PORTS.lightningBox,
    PORTS.nostrRelay,
  ];
  for (const port of reversePorts) {
    const adbArgs = remove
      ? ["reverse", "--remove", `tcp:${port}`]
      : ["reverse", `tcp:${port}`, `tcp:${port}`];
    const result = spawnSync(adb, adbArgs, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    if (result.error) {
      throw new Error(
        `Failed to execute ${adb}: ${result.error.message}. Make sure Android platform-tools are installed and on PATH (or set ANDROID_HOME).`,
      );
    }
    if (result.status !== 0) {
      throw new Error(`${adb} ${adbArgs.join(" ")} failed:\n${result.stderr.trim()}`);
    }
  }
  if (remove) {
    console.log(`Removed adb reverse rules for ports: ${reversePorts.join(", ")}`);
  } else {
    console.log(`Configured adb reverse for ports: ${reversePorts.join(", ")}`);
    console.log("Android emulator/device can now reach all regtest services on 127.0.0.1.");
  }
}

function printHelp() {
  console.log(`Blixt Wallet local regtest network

Commands:
  up [--host <ip>] [--rebuild]     Start bitcoind, lsp, payer, dunder-lsp, and lightning-box
  stop                             Stop containers without deleting data/volumes
  down                             Stop containers and delete all volumes and regtest/.data
  status                           Show node status, endpoints, and Blixt settings
  logs [service...]                Follow container logs (bitcoind, lsp, payer, dunder-lsp, lightning-box)
  mine [blocks=1]                  Mine regtest blocks and wait for LND nodes to sync
  fund <addr> [btc=1] [blocks=1]   Send regtest BTC to an on-chain address and mine blocks
  pay <bolt11 | user@host:port> [amountSat] [comment]
                                   Pay a BOLT11 invoice or Lightning Box address from payer
  zap <user@host:port> <amountSat> [comment]
                                   Send a NIP-57 Zap via a local relay and verify the Kind 9735 receipt
  invoice [amountSat=10000] [memo] Create a BOLT11 invoice on payer for Blixt to pay
  open-channel <pubkey> [amt=500000] [push=100000]
                                   Open a channel from lsp to a connected wallet peer and mine 6 blocks
  lncli <lsp|payer> [args...]      Run lncli --network=regtest on lsp or payer
  bitcoin-cli [args...]            Run bitcoin-cli -regtest on bitcoind
  adb-reverse [--remove]           Forward regtest ports to Android emulator/USB device via adb

Examples:
  bun run regtest:up
  bun run regtest:up -- --host 192.168.1.50
  bun run regtest:mine 6
  bun run regtest:fund bcrt1q... 0.5
  bun run regtest:pay lnbcrt...
  bun run regtest:pay alice@127.0.0.1:18081 50000 "Hello Lightning Box"
  bun run regtest:zap alice@127.0.0.1:18081 21 "Hello NIP-57 Zap"
  bun run regtest:invoice 25000 "Coffee"
  bun run regtest:lncli lsp listchannels`);
}

function isExecutedDirectly() {
  if (typeof import.meta.main === "boolean") {
    return import.meta.main;
  }
  if (!process.argv[1]) {
    return false;
  }
  const scriptPath = resolve(process.argv[1]);
  const modulePath = fileURLToPath(import.meta.url);
  return IS_WINDOWS
    ? scriptPath.toLowerCase() === modulePath.toLowerCase()
    : scriptPath === modulePath;
}

if (isExecutedDirectly()) {
  const [command, ...args] = process.argv.slice(2);
  try {
    switch (command) {
      case "up":
        await up(args);
        break;
      case "stop":
        stop();
        break;
      case "down":
        down();
        break;
      case "status":
        await status();
        break;
      case "logs":
        ensureDockerAvailable();
        compose(["logs", "-f", "--tail=100", ...args], { capture: false });
        break;
      case "mine": {
        const blocks = Number(args[0] ?? 1);
        mine(blocks);
        const height = Number(bitcoinCli(["getblockcount"], { wallet: null }));
        await waitSynced(NODES, height);
        console.log(`Mined ${blocks} block(s); chain height is now ${height}.`);
        break;
      }
      case "fund":
        await fund(args);
        break;
      case "pay":
        await pay(args);
        break;
      case "zap":
        await zap(args);
        break;
      case "invoice":
        createInvoice(args);
        break;
      case "open-channel":
        await openChannel(args);
        break;
      case "lncli": {
        const [node, ...rest] = args;
        if (!NODES.includes(node)) {
          throw new Error(`Specify node (${NODES.join(" | ")}): bun run regtest:lncli lsp getinfo`);
        }
        compose(["exec", "-T", node, "lncli", "--network=regtest", ...rest], { capture: false });
        break;
      }
      case "bitcoin-cli":
        compose(
          [
            "exec",
            "-T",
            "bitcoind",
            "bitcoin-cli",
            "-regtest",
            `-rpcuser=${RPC_USER}`,
            `-rpcpassword=${RPC_PASS}`,
            ...args,
          ],
          { capture: false },
        );
        break;
      case "adb-reverse":
        adbReverse(args);
        break;
      case "help":
      case "--help":
      case "-h":
      case undefined:
        printHelp();
        break;
      default:
        console.error(`Unknown command: ${command}\n`);
        printHelp();
        process.exit(1);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
