import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { transformFileSync } from "@babel/core";
import {
  getInitialSchema,
  migrateLnurlPayOnchain,
} from "../../storage/database/sqlite-migrations.ts";
import * as requests from "../../storage/database/lnurl-pay-onchain.ts";
import * as pay from "../lightning-box-pay.ts";
import * as lndmobile from "../lndmobile.ts";
import * as nostr from "../nostr.ts";

function database(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  return {
    executeSql(sql, params) {
      const stmt = db.prepare(sql);
      if (sql.startsWith("SELECT")) return { rows: stmt.all(...params) };
      return { rowsAffected: stmt.run(...params).changes };
    },
  };
}

function loadStore(name, dependencies) {
  const { code } = transformFileSync(
    fileURLToPath(new URL(`../../state/${name}.ts`, import.meta.url)),
    {
      configFile: false,
      babelrc: false,
      presets: ["@babel/preset-typescript"],
      plugins: ["@babel/plugin-transform-modules-commonjs"],
    },
  );
  const exports = {};
  new Function("require", "exports", code)((id) => dependencies[id], exports);
  return exports;
}

// Exercise Blixt's P2P handler with real SQLite and mocked native LND calls.
async function receiver(t) {
  const db = database(t);
  for (const stmt of getInitialSchema()) db.executeSql(stmt, []);
  const peer = Buffer.alloc(33, 2);
  t.mock.method(globalThis, "fetch", async () => ({
    ok: true,
    json: async () => ({ identityPubkey: peer.toString("hex") }),
  }));
  const state = {
    db,
    settings: {
      lightningBoxProfile: { message: "Thanks" },
      lightningBoxAddress: "bob@box",
      lightningBoxServer: "https://box",
    },
    channel: { remoteBalance: 2000n },
    onChain: { transactions: [] },
  };
  let onMessage;
  const replies = new Map();
  const addresses = [];
  const invoices = [];
  const hashes = [];
  const dependencies = {
    "easy-peasy": { thunk: (fn) => fn, action: (fn) => fn, computed: (fn) => fn },
    "react-native-hash": {
      CONSTANTS: { HashAlgorithms: { sha256: "sha256" } },
      JSHash: async (data) => {
        hashes.push(data);
        return "aa";
      },
    },
    "react-native-turbo-lnd": {
      subscribeCustomMessages: (_, fn) => {
        onMessage = fn;
      },
      sendCustomMessage: async ({ data }) => {
        const reply = JSON.parse(data);
        replies.set(reply.id, reply);
      },
      newAddress: async ({ type }) => {
        if (type === "unused" && addresses.length) return { address: addresses.at(-1) };
        assert.equal(type, "fresh");
        const address = "bcrt1p" + addresses.length;
        addresses.push(address);
        return { address };
      },
    },
    "react-native-turbo-lnd/protos/lightning_pb": {
      AddressType: { TAPROOT_PUBKEY: "fresh", UNUSED_TAPROOT_PUBKEY: "unused" },
    },
    "../utils": {
      bytesToHexString: (b) => b.toString("hex"),
      uint8ArrayToUnicodeString: (b) => b.toString(),
      unicodeStringToUint8Array: (str) => Buffer.from(str),
      stringToUint8Array: (str) => Buffer.from(str),
      hexToUint8Array: (hex) => Buffer.from(hex, "hex"),
    },
    "../utils/build": { Chain: "regtest" },
    "../lndmobile/index": { generateSecureRandom: async (len) => Buffer.alloc(len, 1) },
    "../storage/keystore": {
      getNostrZapperPrivkey: async () => null,
      setNostrZapperPrivkey: async () => {},
      removeNostrZapperPrivkey: async () => {},
    },
    "../utils/nostr": nostr,
    "../utils/lightning-box-pay": pay,
    "../utils/lndmobile": lndmobile,
    "../storage/database/lnurl-pay-onchain": requests,
    "./../utils/log": () => ({ w() {}, e: assert.fail }),
  };
  const { lightningBox } = loadStore("LightningBox", dependencies);
  await lightningBox.subscribeCustomMessages(null, null, {
    getStoreState: () => state,
    getStoreActions: () => ({
      receive: {
        addInvoice: async (invoice) => {
          invoices.push(invoice);
          return { paymentRequest: "lnbcrt1" };
        },
      },
    }),
  });
  let seq = 0;
  async function send(data, supportsPaymentOptions = true, from = peer) {
    const id = ++seq;
    const request = data === null ? "LNURLPAY_REQUEST1" : "LNURLPAY_REQUEST2";
    const metadata = { lightningAddress: "bob@box", supportsPaymentOptions };
    await onMessage({
      peer: from,
      type: 32768 + 691,
      data: Buffer.from(JSON.stringify({ id, request, data, metadata })),
    });
    const reply = replies.get(id);
    assert.equal(reply.request, request + "_RESPONSE");
    return reply.data;
  }
  return { db, send, invoices, addresses, hashes, state, dependencies };
}

const output = (address, amount = 500n, isOurAddress = true) => ({ address, amount, isOurAddress });
const tx = (txHash, ...outputDetails) => ({
  txHash,
  amount: 500n,
  numConfirmations: 0,
  timeStamp: 1n,
  outputDetails,
});
const callback = { paymentOption: "onchain", amount: 500000 };

test("LNURL-pay preserves earlier requests with the same LUD-18 columns as tx", async (t) => {
  const db = database(t);
  db.executeSql(
    `CREATE TABLE lnurl_onchain_request (
       address TEXT PRIMARY KEY, amountSat TEXT, descriptionHash TEXT, lightningAddress TEXT,
       comment TEXT, payerName TEXT, payerIdentifier TEXT, payerEmail TEXT
     )`,
    [],
  );
  db.executeSql("INSERT INTO lnurl_onchain_request VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
    "bcrt1pold",
    "500",
    "aa",
    "bob@box",
    "Lunch",
    "Alice",
    "alice@box",
    "mail@test.com",
  ]);
  for (const stmt of getInitialSchema()) {
    if (!stmt.includes("lnurl_pay_onchain_request")) db.executeSql(stmt, []);
  }
  await migrateLnurlPayOnchain(db);
  await migrateLnurlPayOnchain(db);
  const columns = (table) =>
    db
      .executeSql("SELECT name FROM pragma_table_info(?) WHERE name LIKE 'lud18%' ORDER BY name", [
        table,
      ])
      .rows.map((column) => column.name);
  assert.deepEqual(columns("lnurl_pay_onchain_request"), columns("tx"));
  assert.equal(await requests.isReservedAddress(db, "bcrt1pold"), true);
  const matched = await requests.matchOnchainRequests(db, [tx("late", output("bcrt1pold"))]);
  assert.deepEqual(matched.get("late"), [
    {
      address: "bcrt1pold",
      amountSat: 500n,
      lightningAddress: "bob@box",
      comment: "Lunch",
      lud18PayerData: { name: "Alice", identifier: "alice@box", email: "mail@test.com" },
    },
  ]);
});

test("legacy forwarding, explicit Lightning, and LUD-18 original bytes", async (t) => {
  const { send, invoices, hashes, addresses } = await receiver(t);
  const legacy = await send(null, false);
  assert.equal(legacy.paymentOptions, undefined);
  assert.equal(legacy.maxSendable, 2000000);
  const payerdata = '{ "identifier": "a@example.com", "name":"Alice" }';
  assert.deepEqual(await send({ amount: 1501, payerdata, comment: "hello" }, false), {
    pr: "lnbcrt1",
    routes: [],
    successAction: null,
  });
  assert.equal(hashes[0], legacy.metadata + payerdata);
  assert.equal(invoices[0].msat, 1501);
  assert.equal(invoices[0].description, "hello");
  assert.equal(invoices[0].tmpData.lightningBox.payerData.name, "Alice");
  const explicit = await send({ amount: 1000, paymentOption: "lightning" });
  assert.equal(explicit.pr, "lnbcrt1");
  assert.equal(explicit.paymentOption, "lightning");
  assert.equal(addresses.length, 0);
});

test("on-chain remains available without inbound liquidity and returns exact BIP21 amounts", async (t) => {
  const { state, send, invoices } = await receiver(t);
  state.channel.remoteBalance = 0n;
  const discovery = await send(null);
  const [ln, chain] = discovery.paymentOptions;
  assert.equal(ln.available, false);
  assert.equal(chain.available, true);
  assert.equal(chain.minSendable, 330000);
  assert.equal(chain.maxSendable, discovery.maxSendable);
  assert.equal((await send({ amount: 1000, paymentOption: "lightning" })).status, "ERROR");
  assert.deepEqual(await send({ ...callback, amount: "330000" }), {
    status: "OK",
    paymentOption: "onchain",
    paymentDestination: "bcrt1p0",
    paymentURI: "bitcoin:bcrt1p0?amount=0.00000330",
  });
  assert.equal(
    (await send({ ...callback, amount: 100000001000 })).paymentURI,
    "bitcoin:bcrt1p1?amount=1.00000001",
  );
  assert.equal(invoices.length, 0);
});

test("rejects unsupported, imprecise, and malformed requests before allocating anything", async (t) => {
  const { send, invoices, addresses } = await receiver(t);
  assert.equal((await send(callback, false)).status, "ERROR");
  assert.equal((await send(callback, true, Buffer.alloc(33, 3))).status, "ERROR");
  for (const override of [
    ...[0, -1000, 329000, 500001, 500000.01, "5e5", Number.MAX_SAFE_INTEGER + 1].map((amount) => ({
      amount,
    })),
    { paymentOption: "liquid" },
    { paymentOption: null },
    { paymentOption: "" },
    { paymentOption: "lightning", amount: 2000001 },
    { comment: "x".repeat(501) },
    { comment: {} },
    { payerdata: "bad" },
    { payerdata: '{"name":42}' },
    { payerdata: JSON.stringify({ email: "x".repeat(65) }) },
  ]) {
    assert.equal((await send({ ...callback, ...override })).status, "ERROR");
  }
  assert.deepEqual([addresses.length, invoices.length], [0, 0]);
});

test("simultaneous equal amounts, batching, history reload, and replacement preserve attribution", async (t) => {
  const { send, db } = await receiver(t);
  const [a, b] = await Promise.all([
    send({
      ...callback,
      comment: "hi ⚡",
      payerdata: JSON.stringify({
        name: "Alice",
        identifier: "alice@box",
        email: "mail@test.com",
      }),
    }),
    send({ ...callback, comment: "from Bob" }),
  ]);
  assert.notEqual(a.paymentDestination, b.paymentDestination);
  const first = output(a.paymentDestination);
  const second = output(b.paymentDestination);
  const batch = tx("batch", output("other", 123n, false), second, first);
  batch.amount = 1000n;
  const matched = await requests.matchOnchainRequests(db, [batch]);
  assert.equal(matched.get("batch").length, 2);
  const receipt = matched.get("batch").find((r) => r.address === first.address);
  assert.deepEqual(receipt, {
    address: first.address,
    amountSat: 500n,
    lightningAddress: "bob@box",
    comment: "hi ⚡",
    lud18PayerData: { name: "Alice", identifier: "alice@box", email: "mail@test.com" },
  });
  const otherReceipt = matched.get("batch").find((r) => r.address === second.address);
  assert.equal(otherReceipt.comment, "from Bob");
  assert.equal(otherReceipt.lud18PayerData, null);
  const replacement = { ...batch, txHash: "replacement", numConfirmations: 2 };
  const reloaded = await requests.matchOnchainRequests(db, [tx("reuse", first), replacement]);
  assert.deepEqual(reloaded.get("replacement"), matched.get("batch"));
  assert.equal(reloaded.has("reuse"), false);
  for (const other of [
    tx("different", output("unknown")),
    tx("foreign", output(first.address, 500n, false)),
    tx("short", output(first.address, 499n)),
    tx("extra", first, output(first.address, 1n)),
    { ...batch, amount: -1n },
  ]) {
    assert.equal((await requests.matchOnchainRequests(db, [other])).size, 0);
  }
});

test("regular receive skips a Taproot address even while its LNURL-pay reservation is being saved", async (t) => {
  const { db, send, state, dependencies, addresses } = await receiver(t);
  const { onChain } = loadStore("OnChain", dependencies);
  const displayed = [];
  const actions = {
    setAddress: ({ address }) => displayed.push(address),
    setAddressType: () => {},
  };
  const receive = () => onChain.getAddress(actions, {}, { getStoreState: () => state });
  const execute = db.executeSql;
  const saving = Promise.withResolvers();
  const resume = Promise.withResolvers();
  db.executeSql = async (sql, params) => {
    if (sql.startsWith("INSERT")) {
      saving.resolve();
      await resume.promise;
    }
    return execute(sql, params);
  };
  const pending = send(callback);
  await saving.promise;
  const ordinary = receive();
  resume.resolve();
  const [response] = await Promise.all([pending, ordinary]);
  assert.equal(response.paymentDestination, "bcrt1p0");
  await receive();
  assert.deepEqual(displayed, ["bcrt1p1", "bcrt1p1"]);
  assert.equal(addresses.length, 2);
});

test("failed reservation never releases a destination or stops future callbacks", async (t) => {
  const { send, db } = await receiver(t);
  const execute = db.executeSql;
  db.executeSql = (sql, params) =>
    sql.startsWith("INSERT") ? { rowsAffected: 0 } : execute(sql, params);
  assert.equal((await send(callback)).status, "ERROR");
  db.executeSql = execute;
  assert.equal((await send(callback)).status, "OK");
});

test("concurrent callbacks respect the address gap until a recent payment confirms", async (t) => {
  const { send, addresses, state } = await receiver(t);
  await Promise.all(Array.from({ length: 101 }, () => send(callback)));
  assert.equal(addresses.length, 100);
  assert.equal((await send(null)).paymentOptions[1].available, false);
  state.onChain.transactions = [tx("funded", output(addresses[99]))];
  assert.equal((await send(callback)).status, "ERROR");
  state.onChain.transactions[0].numConfirmations = 1;
  assert.equal((await send(callback)).status, "OK");
});
