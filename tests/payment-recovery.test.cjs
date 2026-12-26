const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const babel = require("@babel/core");
const { createStore } = require("easy-peasy");
const { Payment_PaymentStatus } = require("react-native-turbo-lnd/protos/lightning_pb");

function load(file, imports = {}) {
  const { code } = babel.transformFileSync(path.join(__dirname, "../src", file), {
    babelrc: false,
    configFile: false,
    plugins: ["@babel/plugin-transform-typescript", "@babel/plugin-transform-modules-commonjs"],
  });
  const exports = {};
  new Function("require", "exports", code)((name) => imports[name] ?? require(name), exports);
  return exports;
}

function recoveryStore() {
  const writes = [];
  const subscriptions = [];
  const { transaction } = load("state/Transaction.ts", {
    "../utils": {
      hexToUint8Array: (hex) => Buffer.from(hex, "hex"),
      bytesToHexString: (bytes) => Buffer.from(bytes).toString("hex"),
    },
    "../utils/lndmobile": load("utils/lndmobile.ts"),
    "./../utils/log": () => ({ d() {}, i() {}, w() {} }),
    "../storage/database/transaction": {
      updateTransaction: async (_db, tx) => writes.push(tx),
    },
    "react-native-turbo-lnd": {
      routerTrackPaymentV2: (options, onResult, onError) => {
        subscriptions.push({ options, onResult, onError });
        return () => {};
      },
    },
  });
  const store = createStore({ db: {}, transaction });
  store.getActions().transaction.setTransactions([
    {
      id: 1,
      rHash: "aabb",
      valueMsat: -21000n,
      status: "OPEN",
      fee: 0n,
      feeMsat: 0n,
      preimage: new Uint8Array(),
      hops: [],
      description: "Original description",
    },
  ]);
  return { store, writes, subscriptions };
}

for (const [feeSat, feeMsat] of [
  [3n, 3500n],
  [0n, 500n],
  [0n, 0n],
]) {
  test(`startup recovery persists actual fees (${feeSat} sat / ${feeMsat} msat)`, async () => {
    const { store, writes, subscriptions } = recoveryStore();
    await store.getActions().transaction.checkOpenTransactions();
    assert.equal(subscriptions.length, 1);
    const subscription = subscriptions[0];
    assert.equal(Buffer.from(subscription.options.paymentHash).toString("hex"), "aabb");
    await subscription.onResult({
      status: Payment_PaymentStatus.SUCCEEDED,
      paymentHash: "aabb",
      paymentPreimage: "ccdd",
      fee: 99n,
      feeSat,
      feeMsat,
      htlcs: [{ route: { hops: [] } }],
    });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].status, "SETTLED");
    assert.equal(writes[0].fee, feeSat);
    assert.equal(writes[0].feeMsat, feeMsat);
    assert.equal(writes[0].description, "Original description");
    assert.equal(Buffer.from(writes[0].preimage).toString("hex"), "ccdd");
    assert.deepEqual(store.getState().transaction.transactions[0], writes[0]);
  });
}

test("a recovery stream error keeps the payment open for a later confirmed result", async () => {
  const { store, writes, subscriptions } = recoveryStore();
  await store.getActions().transaction.checkOpenTransactions();
  subscriptions[0].onError("EOF");
  assert.equal(writes.length, 0);
  assert.equal(store.getState().transaction.transactions[0].status, "OPEN");

  await store.getActions().transaction.checkOpenTransactions();
  assert.equal(subscriptions.length, 2);
  await subscriptions[1].onResult({ status: Payment_PaymentStatus.FAILED });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].status, "CANCELED");
  assert.equal(store.getState().transaction.transactions[0].status, "CANCELED");
});
