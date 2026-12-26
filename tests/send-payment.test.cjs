const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const babel = require("@babel/core");
const { bech32 } = require("bech32");
const { createStore, thunk } = require("easy-peasy");
const { Payment_PaymentStatus } = require("react-native-turbo-lnd/protos/lightning_pb");

function paymentStore(lnd, syncTransaction) {
  const { code: helperCode } = babel.transformFileSync(
    path.join(__dirname, "../src/utils/lndmobile.ts"),
    {
      babelrc: false,
      configFile: false,
      plugins: ["@babel/plugin-transform-typescript", "@babel/plugin-transform-modules-commonjs"],
    },
  );
  const streamHelpers = {};
  new Function("exports", helperCode)(streamHelpers);
  const { code } = babel.transformFileSync(path.join(__dirname, "../src/state/Send.ts"), {
    babelrc: false,
    configFile: false,
    plugins: ["@babel/plugin-transform-typescript", "@babel/plugin-transform-modules-commonjs"],
  });
  const imports = {
    "../utils": { hexToUint8Array: (hex) => Buffer.from(hex, "hex") },
    "../utils/lndmobile": streamHelpers,
    "../utils/build": { LnBech32Prefix: "lnbc" },
    "../utils/constants": {},
    "../utils/lightning-services": { identifyService: () => null },
    "../utils/bitcoin-units": { valueFiat: () => 0 },
    "./../utils/log": () => ({ d() {}, i() {} }),
    "react-native-permissions": {},
    "react-native-turbo-lnd": lnd,
  };
  const exports = {};
  new Function("require", "exports", code)((name) => imports[name] ?? require(name), exports);
  return createStore({
    send: exports.send,
    lightning: {},
    settings: {},
    fiat: { fiatRates: { USD: { last: 0 } } },
    transaction: {
      getTransactionByPaymentRequest: () => undefined,
      syncTransaction: thunk((_, tx) => syncTransaction(tx)),
    },
  }).getActions().send;
}

test("overlapping requests keep the reviewed invoice, amount, alias and metadata through dispatch", async () => {
  const a = bech32.encode("lnbc", [1, 2]);
  const b = bech32.encode("lnbc", [3, 4]);
  const pending = Promise.withResolvers();
  const sending = Promise.withResolvers();
  const transactions = [];
  const sent = [];
  const send = paymentStore(
    {
      decodePayReq: async ({ payReq }) => ({
        paymentHash: payReq === a ? "hash-a" : "hash-b",
        destination: payReq === a ? "alice" : "bob",
        numSatoshis: payReq === a ? 0n : 70n,
      }),
      getNodeInfo: ({ pubKey }) =>
        pubKey === "alice" ? pending.promise : Promise.resolve({ node: { alias: "Bob" } }),
      routerSendPaymentV2(options, onResult) {
        sent.push(options);
        queueMicrotask(() =>
          onResult({
            paymentRequest: options.paymentRequest,
            status: Payment_PaymentStatus.SUCCEEDED,
            paymentPreimage: "ff",
            htlcs: [{}],
          }),
        );
        return () => {};
      },
    },
    (tx) => {
      transactions.push(tx);
      if (tx.status === "OPEN") return sending.promise;
    },
  );

  const first = send.preparePayment({
    paymentRequestStr: "lightning:" + a,
    extraData: { type: "WEBLN", website: "alice.example" },
  });
  const other = await send.preparePayment({ paymentRequestStr: b });
  pending.resolve({ node: { alias: "Alice" } });
  const reviewed = await first;
  assert.equal(other.nodeAlias, "Bob");
  assert.equal(reviewed.nodeAlias, "Alice");
  assert.equal(reviewed.paymentRequestStr, a);
  assert.equal(reviewed.paymentRequest.destination, "alice");
  await send.preparePayment({ paymentRequestStr: b });
  const result = send.sendPayment({ payment: reviewed, amount: 21n, outgoingChannelId: 7n });
  await send.preparePayment({ paymentRequestStr: b });
  assert.equal(sent.length, 0);
  sending.resolve();
  await result;
  assert.equal(sent.length, 1);
  assert.equal(sent[0].paymentRequest, a);
  assert.equal(sent[0].amt, 21n);
  assert.deepEqual(sent[0].outgoingChanIds, [7n]);
  assert.equal(reviewed.paymentRequest.numSatoshis, 0n);
  assert.deepEqual(
    transactions.map((tx) => tx.status),
    ["OPEN", "SETTLED"],
  );
  for (const tx of transactions) {
    assert.equal(tx.paymentRequest, a);
    assert.equal(tx.rHash, "hash-a");
    assert.equal(tx.value, -21n);
    assert.equal(tx.nodeAliasCached, "Alice");
    assert.equal(tx.website, "alice.example");
  }
});

for (const error of [
  "EOF",
  "error reading from server: EOF",
  "rpc error: code = Unknown desc = EOF",
  "channel event store shutting down",
  "permission denied",
]) {
  test(`payment interrupted by ${error} does not invent a settlement result`, async () => {
    const invoice = bech32.encode("lnbc", [1, 2]);
    const transactions = [];
    const send = paymentStore(
      {
        decodePayReq: async () => ({
          paymentHash: "hash-a",
          destination: "alice",
          numSatoshis: 21n,
        }),
        getNodeInfo: async () => ({ node: { alias: "Alice" } }),
        routerSendPaymentV2(_options, _onResult, onError) {
          queueMicrotask(() => onError(error));
          return () => {};
        },
      },
      (tx) => transactions.push(tx),
    );
    const payment = await send.preparePayment({ paymentRequestStr: invoice });
    const interrupted = error !== "permission denied";
    await assert.rejects(
      send.sendPayment({ payment }),
      interrupted ? /Check its status before retrying/ : /permission denied/,
    );
    assert.deepEqual(
      transactions.map((tx) => tx.status),
      interrupted ? ["OPEN"] : ["OPEN", "CANCELED"],
    );
  });
}
