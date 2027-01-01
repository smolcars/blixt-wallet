const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const babel = require("@babel/core");
const { createStore, thunk } = require("easy-peasy");
const { Invoice_InvoiceState } = require("react-native-turbo-lnd/protos/lightning_pb");

function loadTs(file, imports = {}) {
  const { code } = babel.transformFileSync(path.join(__dirname, "../src", file), {
    babelrc: false,
    configFile: false,
    plugins: ["@babel/plugin-transform-typescript", "@babel/plugin-transform-modules-commonjs"],
  });
  const exports = {};
  new Function("require", "exports", code)((name) => imports[name] ?? require(name), exports);
  return exports;
}

function loadReceiveModule(lnd) {
  return loadTs("state/Receive.ts", {
    "../utils/lndmobile": loadTs("utils/lndmobile.ts"),
    "../utils/NameDesc": { setupDescription: (desc) => desc },
    "../utils/bitcoin-units": {
      valueFiat: () => 5.2,
      formatBitcoin: (sat) => `₿ ${sat.toString()}`,
    },
    "../utils": {
      timeout: async () => {},
      bytesToHexString: (bytes) => Buffer.from(bytes).toString("hex"),
      toast: () => {},
      uint8ArrayToUnicodeString: (bytes) => Buffer.from(bytes).toString("utf8"),
      hexToUint8Array: (hex) => Uint8Array.from(Buffer.from(hex, "hex")),
    },
    "../utils/constants": {
      TLV_RECORD_NAME: 128101,
      TLV_SATOGRAM: 34349334,
      TLV_WHATSAT_MESSAGE: 34349334,
    },
    "../utils/lightning-services": { identifyService: () => null },
    "../utils/nostr": { extractZapRequestMetadata: () => null },
    "../utils/build": { Chain: "mainnet" },
    "./../utils/log": {
      __esModule: true,
      default: () => ({ d() {}, i() {}, w() {}, e() {} }),
    },
    "react-native-turbo-lnd": lnd,
  });
}

function createReceiveHarness({ existingTransactions = [] } = {}) {
  let onInvoice;
  const notifications = [];
  const syncedTransactions = [];
  const rHashBytes = Uint8Array.from([0xaa, 0xbb, 0xcc]);

  const lnd = {
    addInvoice: async () => ({
      rHash: rHashBytes,
      paymentRequest: "lnbc1000n1test",
    }),
    decodePayReq: async () => ({
      expiry: 3600n,
      destination: "02abcd",
    }),
    invoicesCancelInvoice: async () => ({}),
    subscribeInvoices: (_req, callback) => {
      onInvoice = callback;
    },
  };

  const { receive, formatReceivedPaymentSender } = loadReceiveModule(lnd);
  const store = createStore({
    receive,
    settings: {
      name: null,
      invoiceExpiry: 3600,
      fiatUnit: "SEK",
      bitcoinUnit: "bip177",
    },
    fiat: {
      currentRate: 100,
      fiatRates: { USD: { last: 100 } },
      getRate: thunk(() => {}),
    },
    channel: {
      getBalance: thunk(() => {}),
    },
    clipboardManager: {
      addToInvoiceCache: thunk(() => {}),
    },
    notificationManager: {
      localNotification: thunk((_, payload) => {
        notifications.push(payload.message);
      }),
    },
    transaction: {
      transactions: existingTransactions,
      getTransactionByRHash: (rHash) => existingTransactions.find((tx) => tx.rHash === rHash),
      syncTransaction: thunk((_, tx) => {
        syncedTransactions.push(tx);
      }),
    },
  });

  store.getActions().receive.subscribeInvoice();
  assert.ok(onInvoice, "subscribeInvoices callback should be registered");

  return {
    store,
    rHashBytes,
    notifications,
    syncedTransactions,
    formatReceivedPaymentSender,
    emitInvoice: (invoice) => onInvoice(invoice),
  };
}

test("formatReceivedPaymentSender formats LUD-18 payer data and fallbacks", () => {
  const { formatReceivedPaymentSender } = loadReceiveModule({});

  assert.equal(
    formatReceivedPaymentSender({
      lud18PayerData: { name: "Alice", identifier: "alice@noahwallet.io" },
      tlvRecordName: null,
      payer: null,
      website: "noahwallet.io",
    }),
    "Alice (alice@noahwallet.io)",
  );

  assert.equal(
    formatReceivedPaymentSender({
      lud18PayerData: { name: "alice@noahwallet.io", identifier: "alice@noahwallet.io" },
      tlvRecordName: null,
      payer: null,
      website: "noahwallet.io",
    }),
    "alice@noahwallet.io",
  );

  assert.equal(
    formatReceivedPaymentSender({
      lud18PayerData: { identifier: "alice@noahwallet.io" },
      tlvRecordName: null,
      payer: null,
      website: "noahwallet.io",
    }),
    "alice@noahwallet.io",
  );

  assert.equal(
    formatReceivedPaymentSender({
      lud18PayerData: { name: "Alice" },
      tlvRecordName: null,
      payer: null,
      website: null,
    }),
    "Alice",
  );

  assert.equal(
    formatReceivedPaymentSender({
      lud18PayerData: { name: "Alice", email: "alice@example.com" },
      tlvRecordName: null,
      payer: null,
      website: "example.com",
    }),
    "Alice (alice@example.com)",
  );

  assert.equal(
    formatReceivedPaymentSender({
      lud18PayerData: { name: "   ", identifier: "   " },
      tlvRecordName: "Bob",
      payer: null,
      website: "noahwallet.io",
    }),
    "Bob",
  );

  assert.equal(
    formatReceivedPaymentSender({
      lud18PayerData: null,
      tlvRecordName: null,
      payer: "Charlie",
      website: "example.com",
    }),
    "Charlie",
  );

  assert.equal(
    formatReceivedPaymentSender({
      lud18PayerData: null,
      tlvRecordName: null,
      payer: null,
      website: "example.com",
    }),
    "example.com",
  );

  assert.equal(
    formatReceivedPaymentSender({
      lud18PayerData: null,
      tlvRecordName: null,
      payer: null,
      website: null,
    }),
    null,
  );
});

test("settled Lightning Box invoice push notification includes LUD-18 name and identifier", async () => {
  const { store, rHashBytes, notifications, emitInvoice } = createReceiveHarness();

  await store.getActions().receive.addInvoice({
    description: "Lightning Box",
    sat: 1000,
    skipNameDesc: true,
    tmpData: {
      payer: null,
      type: "LIGHTNINGBOX_FORWARD",
      website: "noahwallet.io",
      lightningBox: {
        descHash: Uint8Array.from([1, 2, 3]),
        payerData: {
          name: "Alice",
          identifier: "alice@noahwallet.io",
        },
      },
    },
  });

  await emitInvoice({
    rHash: rHashBytes,
    paymentRequest: "lnbc1000n1test",
    memo: "Lightning Box",
    value: 1000n,
    valueMsat: 1000000n,
    amtPaidSat: 1000n,
    amtPaidMsat: 1000000n,
    creationDate: 1700000000n,
    state: Invoice_InvoiceState.SETTLED,
    rPreimage: Uint8Array.from([0x11]),
    isKeysend: false,
    htlcs: [],
  });

  assert.deepEqual(notifications, [
    "Received ₿ 1000 (5.20 SEK) from Alice (alice@noahwallet.io)",
  ]);
});

function loadLightningBoxModule(lnd) {
  return loadTs("state/LightningBox.ts", {
    "../utils/lndmobile": loadTs("utils/lndmobile.ts"),
    "../utils/lightning-box-pay": loadTs("utils/lightning-box-pay.ts"),
    "../storage/database/lnurl-pay-onchain": loadTs("storage/database/lnurl-pay-onchain.ts"),
    "react-native-turbo-lnd/protos/lightning_pb": { AddressType: {} },
    "react-native-hash": {
      CONSTANTS: { HashAlgorithms: { sha256: "sha256" } },
      JSHash: async () => "00".repeat(32),
    },
    "../utils": {
      bytesToHexString: (bytes) => Buffer.from(bytes).toString("hex"),
      hexToUint8Array: (hex) => Uint8Array.from(Buffer.from(hex, "hex")),
      stringToUint8Array: (str) => Uint8Array.from(Buffer.from(str, "utf8")),
      uint8ArrayToUnicodeString: (bytes) => Buffer.from(bytes).toString("utf8"),
      unicodeStringToUint8Array: (str) => Uint8Array.from(Buffer.from(str, "utf8")),
    },
    "../utils/build": { Chain: "mainnet" },
    "../lndmobile/index": { generateSecureRandom: async (len) => new Uint8Array(len) },
    "../storage/keystore": {
      getNostrZapperPrivkey: async () => null,
      setNostrZapperPrivkey: async () => {},
      removeNostrZapperPrivkey: async () => {},
    },
    "../utils/nostr": {
      NOSTR_ZAPPER_DERIVATION_PHRASE: "test",
      buildZapReceipt: () => {
        throw new Error("not implemented");
      },
      computeDescriptionHashHex: () => "00".repeat(32),
      decodeNsec: () => new Uint8Array(32),
      deriveZapperPrivateKeyFromSignature: () => new Uint8Array(32),
      encodeNsec: () => "nsec1test",
      extractZapRequestMetadata: () => null,
      getPublicKeyHex: () => "00".repeat(32),
      publishZapReceiptToRelays: async () => ({ published: false, results: [] }),
      validateZapRequest: () => {
        throw new Error("not implemented");
      },
    },
    "./../utils/log": {
      __esModule: true,
      default: () => ({ d() {}, i() {}, w() {}, e() {} }),
    },
    "react-native-turbo-lnd": lnd,
  });
}

test("settled invoice falls back to stored LUD-18 payer data when temp data is absent", async () => {
  const existingTransactions = [
    {
      rHash: "aabbcc",
      payer: null,
      type: "LIGHTNINGBOX_FORWARD",
      website: "noahwallet.io",
      lud18PayerData: {
        name: "Alice",
        identifier: "alice@noahwallet.io",
      },
    },
  ];
  const { rHashBytes, notifications, syncedTransactions, emitInvoice } = createReceiveHarness({
    existingTransactions,
  });

  await emitInvoice({
    rHash: rHashBytes,
    paymentRequest: "lnbc1000n1test",
    memo: "Lightning Box",
    value: 1000n,
    valueMsat: 1000000n,
    amtPaidSat: 1000n,
    amtPaidMsat: 1000000n,
    creationDate: 1700000000n,
    state: Invoice_InvoiceState.SETTLED,
    rPreimage: Uint8Array.from([0x11]),
    isKeysend: false,
    htlcs: [],
  });

  assert.deepEqual(notifications, [
    "Received ₿ 1000 (5.20 SEK) from Alice (alice@noahwallet.io)",
  ]);
  assert.deepEqual(syncedTransactions[0].lud18PayerData, {
    name: "Alice",
    identifier: "alice@noahwallet.io",
  });
  assert.equal(syncedTransactions[0].type, "LIGHTNINGBOX_FORWARD");
});

test("Lightning Box LUD-18 payerdata flows into settled push notification", async () => {
  let onCustomMessage;
  let onInvoice;
  const notifications = [];
  const rHashBytes = Uint8Array.from([0x12, 0x34, 0x56]);

  const lnd = {
    addInvoice: async () => ({
      rHash: rHashBytes,
      paymentRequest: "lnbc1000n1lnbox",
    }),
    decodePayReq: async () => ({
      expiry: 3600n,
      destination: "02abcd",
    }),
    invoicesCancelInvoice: async () => ({}),
    subscribeInvoices: (_req, callback) => {
      onInvoice = callback;
    },
    subscribeCustomMessages: (_req, callback) => {
      onCustomMessage = callback;
    },
    sendCustomMessage: async () => ({}),
  };

  const { receive } = loadReceiveModule(lnd);
  const { lightningBox } = loadLightningBoxModule(lnd);

  const store = createStore({
    receive,
    lightningBox,
    settings: {
      name: null,
      invoiceExpiry: 3600,
      fiatUnit: "SEK",
      bitcoinUnit: "bip177",
      lightningBoxAddress: "bob@blixtwallet.com",
      lightningBoxProfile: {
        message: "Pay Bob",
        longDescription: "",
        picture: null,
      },
    },
    fiat: {
      currentRate: 100,
      fiatRates: { USD: { last: 100 } },
      getRate: thunk(() => {}),
    },
    channel: {
      remoteBalance: 100000n,
      getBalance: thunk(() => {}),
    },
    clipboardManager: {
      addToInvoiceCache: thunk(() => {}),
    },
    notificationManager: {
      localNotification: thunk((_, payload) => {
        notifications.push(payload.message);
      }),
    },
    transaction: {
      transactions: [],
      getTransactionByRHash: () => undefined,
      syncTransaction: thunk(() => {}),
    },
  });

  store.getActions().receive.subscribeInvoice();
  await store.getActions().lightningBox.subscribeCustomMessages();

  const p2pPayload = {
    id: 1,
    request: "LNURLPAY_REQUEST2",
    data: {
      amount: 1000 * 1000,
      payerdata: JSON.stringify({
        name: "Alice",
        identifier: "alice@noahwallet.io",
      }),
    },
    metadata: {
      lightningAddress: "bob@blixtwallet.com",
    },
  };

  await onCustomMessage({
    type: 32768 + 691,
    peer: Uint8Array.from([1, 2, 3]),
    data: Uint8Array.from(Buffer.from(JSON.stringify(p2pPayload), "utf8")),
  });

  await onInvoice({
    rHash: rHashBytes,
    paymentRequest: "lnbc1000n1lnbox",
    memo: "Lightning Box",
    value: 1000n,
    valueMsat: 1000000n,
    amtPaidSat: 1000n,
    amtPaidMsat: 1000000n,
    creationDate: 1700000000n,
    state: Invoice_InvoiceState.SETTLED,
    rPreimage: Uint8Array.from([0x22]),
    isKeysend: false,
    htlcs: [],
  });

  assert.deepEqual(notifications, [
    "Received ₿ 1000 (5.20 SEK) from Alice (alice@noahwallet.io)",
  ]);
});
