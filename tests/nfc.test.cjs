const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const babel = require("@babel/core");
const React = require("react");
const { act, create } = require("react-test-renderer");

global.IS_REACT_ACT_ENVIRONMENT = true;

function load(file, imports = {}) {
  const { code } = babel.transformFileSync(path.resolve(__dirname, "..", file), {
    babelrc: false, configFile: false,
    plugins: ["@babel/plugin-transform-typescript", "@babel/plugin-transform-modules-commonjs"],
  });
  const exports = {};
  new Function("require", "exports", code)(name => {
    assert.ok(Object.hasOwn(imports, name), "Unexpected import " + name);
    return imports[name];
  }, exports);
  return exports;
}

const nfc = load("src/utils/nfc.ts");
const { nfcPaymentRequest, nfcPaymentErrorKey } = nfc;

test("NFC accepts Lightning URIs, plain text and the Lightning option in Bitcoin URIs", () => {
  const invoice = "lnbc1500n1pw5gmyx";
  for (const value of [
    invoice, " lightning:" + invoice, "LIGHTNING:" + invoice, "bitcoin:?lightning=" + invoice,
    "bitcoin:bc1qexample?amount=0.01&lightning=" + invoice + "&label=coffee",
  ]) {
    assert.equal(nfcPaymentRequest(["https://example.org", value, "lnurl1second"]), invoice);
  }
  assert.equal(nfcPaymentRequest(["hello", "https://example.org", "bitcoin:bc1qexample"]), undefined);
  assert.equal(nfcPaymentRequest([]), undefined);
});

test("tags never select network resolvers or peer URIs, even inside a combined request", () => {
  for (const value of [
    "lnurl1example", "alice@example.org", "deadbeef@example.org",
    "lnurlw://example.org/w", "lnurlp://example.org/p", "keyauth://example.org/login",
  ]) {
    assert.equal(nfcPaymentRequest([value]), undefined);
    assert.equal(nfcPaymentRequest(["lightning:" + value]), undefined);
    assert.equal(nfcPaymentRequest(["bitcoin:?lightning=" + encodeURIComponent(value)]), undefined);
    assert.equal(nfcPaymentRequest([value, "lnbc1example"]), "lnbc1example");
  }
});

const noahAddress = "bitcoin:bc1qexample?ark=ark1example";
const noahInvoice = "lnbc21u1p3xnhl2";
const noahRequest = "bitcoin:bc1qexample?amount=0.000021&lightning=" + noahInvoice + "&ark=ark1example";

test("Noah's combined request supplies an invoice only after an amount is set", () => {
  assert.equal(nfcPaymentRequest([noahAddress]), undefined);
  assert.equal(nfcPaymentErrorKey([noahAddress]), "nfcNoInvoice");
  assert.equal(nfcPaymentErrorKey([]), "nfcEmpty");
  assert.equal(nfcPaymentRequest([noahRequest]), noahInvoice);
  assert.equal(nfcPaymentRequest(["bitcoin:?lightning=lightning%3A" + noahInvoice]), noahInvoice);
  assert.equal(nfcPaymentRequest(["bitcoin:?lightning=%ZZ", noahRequest]), noahInvoice);
  assert.equal(nfcPaymentRequest(["bitcoin:bc1qexample#?lightning=" + noahInvoice]), undefined);
});

test("Android NFC links open one confirmation on launch or resume and explain a missing invoice", async () => {
  const calls = [];
  let initialURL = "blixt-nfc:" + noahRequest;
  const { deeplinkManager: manager } = load("src/state/DeeplinkManager.ts", {
    "react-native": { Linking: { getInitialURL: async () => initialURL } },
    "easy-peasy": { action: fn => fn, thunk: fn => fn },
    "../utils/navigation": {},
    "../utils": { waitUntilTrue: async ready => assert.ok(ready()), toast: key => calls.push(key) },
    "../utils/nfc": nfc,
    "../i18n/i18n": { i18n: { t: key => key } },
    "../i18n/i18n.constants": { namespaces: { send: {} } },
    "../utils/build": { LnBech32Prefix: "lnbc" },
    "../utils/constants": { PLATFORM: "android" },
    "../turbomodules/NativeBlixtTools": {
      getIntentStringData: async () => null,
      getIntentNfcData: async () => "lnurl1text",
    },
    "./../utils/log": () => ({ d() {}, i() {} }),
  });
  const state = { cache: [] };
  const helpers = { getState: () => state, getStoreState: () => ({ lightning: { rpcReady: true } }) };
  const actions = {
    addToCache: data => manager.addToCache(state, data),
    tryInvoice: payload => manager.tryInvoice(null, payload, {
      dispatch: { send: { preparePayment: async input => input } },
    }),
    tryLNUrl: input => calls.push(["resolve", input]),
  };
  async function open(url) {
    const navigate = await manager.checkDeeplink(actions, url, helpers);
    if (typeof navigate === "function") {
      navigate({ navigate: (route, { screen, params }) =>
        calls.push([route, screen, params.payment?.paymentRequestStr ?? params.peerUri]) });
    }
  }
  await open();
  await open(initialURL);
  await open(noahAddress);
  await open("lightning:lnbc100n1test");
  await open(noahRequest.replace(noahInvoice, "lnbc21u1different"));
  await open("bitcoin:?lightning=alice@example.org");
  await open("bitcoin:?lightning=deadbeef@example.org");
  await open("bitcoin:?lightning=lnurl1example");
  await open("blixt-nfc:lightning:lnurl1example");
  await open("blixt-nfc:lnurlp://example.org/pay");
  initialURL = null;
  await open();
  await open("lightning:lnurl1example");
  await open("deadbeef@example.org");
  assert.deepEqual(calls, [
    ["Send", "SendConfirmation", noahInvoice], "nfcNoInvoice",
    ["Send", "SendConfirmation", "lnbc100n1test"],
    ["Send", "SendConfirmation", "lnbc21u1different"],
    "nfcEmpty", "nfcEmpty", "nfcEmpty", "nfcEmpty", "nfcEmpty", "nfcEmpty",
    ["resolve", { bech32data: "lnurl1example" }],
    ["LightningInfo", "OpenChannel", "deadbeef@example.org"],
  ]);
});

function mount(t, platform, native, useHook) {
  const events = {};
  const state = { focused: true, loggedIn: true };
  const hooks = load("src/hooks/useNfc.ts", {
    react: React,
    "react-native": {
      Platform: { OS: platform },
      AppState: {
        currentState: "active",
        addEventListener(name, callback) {
          events[name] = callback;
          return { remove: () => delete events[name] };
        },
      },
    },
    "@react-navigation/native": { useIsFocused: () => state.focused },
    "../state/store": { useStoreState: select => select({ security: state }) },
    "../turbomodules/NativeBlixtNfc": { default: native },
  });
  let tree, result;
  function Screen({ value }) {
    result = useHook(hooks, value);
    return null;
  }
  t.after(async () => { await act(() => tree?.unmount()); });
  return {
    state,
    get result() { return result; },
    async show(value) {
      await act(async () => {
        const screen = React.createElement(Screen, { value });
        if (tree) tree.update(screen);
        else tree = create(screen);
      });
    },
    async event(name, value) { await act(async () => events[name](value)); },
  };
}

test("only an open, visible, unexpired invoice can be offered", async t => {
  const calls = [];
  const h = mount(t, "android", {
    offerInvoice: async (...args) => { calls.push(args); return true; },
    stop: () => calls.push("stop"),
  }, (hooks, tx) => hooks.useNfcInvoice(tx));
  const tx = { status: "OPEN", paymentRequest: "lnbc1example", expire: BigInt(Math.floor(Date.now() / 1000) + 300) };
  await h.show(undefined);
  await h.show({ ...tx, expire: 1n });
  await h.show({ ...tx, status: "CANCELED" });
  assert.deepEqual(calls, []);
  await h.show(tx);
  assert.equal(h.result, true);
  assert.deepEqual(calls, [[tx.paymentRequest, Number(tx.expire) * 1000]]);
  await h.event("blur");
  await h.event("change", "background");
  await h.event("change", "active");
  assert.equal(h.result, false);
  await h.event("focus");
  assert.equal(h.result, true);
  h.state.focused = false;
  await h.show(tx);
  assert.equal(h.result, false);
  h.state.focused = true;
  await h.show(tx);
  await h.show({ ...tx, status: "SETTLED" });
  assert.equal(h.result, false);
  assert.deepEqual(calls.map(x => x === "stop" ? x : "offer"), ["offer", "stop", "offer", "stop", "offer", "stop"]);
});

test("Send ignores a late tag after another input takes over, then listens again", async t => {
  const reads = [], tags = [];
  const h = mount(t, "android", {
    isAvailable: async () => true,
    readTag: () => new Promise(resolve => reads.push(resolve)),
    stop() {},
  }, (hooks, active) => hooks.useNfcReader(active, values => tags.push(values)));
  await h.show(true);
  await h.show(false);
  await act(async () => reads[0](["old"]));
  await h.show(true);
  await act(async () => reads[1](["current"]));
  assert.deepEqual(tags, [["current"]]);
});

test("the NFC hint disappears and the service stops at invoice expiry", async t => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 1000 });
  let stopped = false;
  const h = mount(t, "android", {
    offerInvoice: async () => true,
    stop: () => { stopped = true; },
  }, (hooks, tx) => hooks.useNfcInvoice(tx));
  await h.show({ status: "OPEN", paymentRequest: "lnbc1example", expire: 2n });
  assert.equal(h.result, true);
  await act(async () => t.mock.timers.tick(1000));
  assert.equal(stopped, true);
  assert.equal(h.result, false);
});

test("iPhone waits for the button and only stops the sheet when leaving Send", async t => {
  let stops = 0;
  const native = {
    isAvailable: async () => true,
    readTag: () => assert.fail("automatic read"),
    stop: () => stops++,
  };
  const h = mount(t, "ios", native, (hooks, active) => hooks.useNfcReader(active, () => {}));
  await h.show(true);
  assert.equal(h.result, native);
  await h.show(false);
  await h.event("change", "inactive");
  assert.equal(stops, 0);
  await h.event("change", "background");
  assert.equal(stops, 1);
});

test("missing NFC hardware leaves Send and Receive unchanged", async t => {
  const native = {
    isAvailable: async () => false, offerInvoice: async () => false, stop() {},
  };
  const send = mount(t, "android", native, hooks => hooks.useNfcReader(true, () => {}));
  await send.show();
  assert.equal(send.result, null);
  const receive = mount(t, "android", native, (hooks, tx) => hooks.useNfcInvoice(tx));
  await receive.show({ status: "OPEN", paymentRequest: "lnbc1example", expire: 4000000000n });
  assert.equal(receive.result, false);
});
