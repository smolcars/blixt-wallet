const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const babel = require("@babel/core");

const { code: helperCode } = babel.transformFileSync(
  path.join(__dirname, "../src/utils/lndmobile.ts"),
  {
    babelrc: false,
    configFile: false,
    plugins: ["@babel/plugin-transform-typescript", "@babel/plugin-transform-modules-commonjs"],
  },
);
const helper = {};
new Function("exports", helperCode)(helper);

const closures = [
  "EOF",
  "error reading from server: EOF",
  "rpc error: code = Unknown desc = EOF",
  "channel event store shutting down",
];
const failures = [
  "unexpected EOF",
  "rpc error: code = Unavailable desc = transport is closing",
  "rpc error: code = PermissionDenied desc = access denied",
  "error reading from server: unexpected EOF",
  "database failed: EOF",
  "closed",
  "",
];

test("only known stream termination messages are classified as closure", () => {
  for (const message of closures) {
    assert.equal(helper.isLndStreamClosed(message), true, message);
    assert.equal(helper.isLndStreamClosed(new Error(message)), true, message);
  }
  for (const message of failures) {
    assert.equal(helper.isLndStreamClosed(message), false, message);
    assert.equal(helper.isLndStreamClosed(new Error(message)), false, message);
  }
  for (const invalid of [undefined, null, 0, {}, { error_desc: "EOF" }]) {
    assert.equal(helper.isLndStreamClosed(invalid), false);
  }
});

// Execute the actual subscription error callbacks without starting a wallet or
// loading native modules. Only their UI, logging and cleanup effects are stubbed.
function errorCallback(file, rpc, bindings) {
  const ast = babel.parseSync(fs.readFileSync(path.join(__dirname, "../src", file), "utf8"), {
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
  });
  const callbacks = [];
  babel.traverse(ast, {
    CallExpression(p) {
      if (p.node.callee.name === rpc) {
        callbacks.push(p.node.arguments.at(-1));
      }
    },
  });
  assert.equal(callbacks.length, 1, `${file}: expected one ${rpc} subscription`);
  const { code } = babel.transformFromAstSync(
    babel.types.file(babel.types.program([babel.types.expressionStatement(callbacks[0])])),
    undefined,
    { babelrc: false, configFile: false },
  );
  return new Function(...Object.keys(bindings), `return ${code}`)(...Object.values(bindings));
}

const subscriptions = [
  ["state/Autopilot.ts", "subscribeTransactions", "setTransactionSubscriptionStarted"],
  ["state/OnChain.ts", "subscribeTransactions", "setTransactionSubscriptionStarted"],
  ["state/Channel.ts", "subscribeChannelEvents", "setChannelUpdateSubscriptionStarted"],
  ["state/GoogleDriveBackup.ts", "subscribeChannelEvents", "setChannelUpdateSubscriptionStarted"],
  ["state/ICloudBackup.ts", "subscribeChannelEvents", "setChannelUpdateSubscriptionStarted"],
  ["state/Receive.ts", "subscribeInvoices", "setInvoiceSubscriptionStarted"],
  ["state/BlixtLsp.ts", "subscribeChannelEvents"],
  ["state/ChannelAcceptanceManager.ts", "channelAcceptor"],
  ["state/LightningBox.ts", "subscribeCustomMessages"],
  ["state/Transaction.ts", "routerTrackPaymentV2"],
  ["state/index.ts", "subscribeState"],
  ["windows/Contacts/Contact.tsx", "subscribeInvoices"],
];

for (const [file, rpc, flag] of subscriptions) {
  test(`${file}: closure stays quiet, cleanup runs, genuine errors are reported`, () => {
    let reports, resets, closes;
    const report = (...args) => reports.push(args);
    const onError = errorCallback(file, rpc, {
      ...helper,
      toast: report,
      log: { e: report, w: report },
      console: { log: report },
      actions: flag ? { [flag]: (value) => resets.push(value) } : {},
      close: () => closes++,
    });
    for (const message of [...closures, ...failures]) {
      reports = [];
      resets = [];
      closes = 0;
      onError(message);
      assert.equal(reports.length, closures.includes(message) ? 0 : 1, message);
      if (reports.length) {
        assert.ok(JSON.stringify(reports).includes(message), "preserve the original error");
      }
      assert.deepEqual(resets, flag ? [false] : [], "ended subscription must not stay active");
      assert.equal(closes, rpc === "channelAcceptor" ? 1 : 0);
    }
  });
}

test("an interrupted LNURL withdrawal rejects and releases its subscription", async () => {
  for (const message of [...closures, failures[0]]) {
    let closed = 0;
    const request = new Promise((_, reject) => {
      const onError = errorCallback("state/LNURL.ts", "subscribeInvoices", {
        reject,
        unsubscribe: () => closed++,
      });
      onError(message);
    });
    await assert.rejects(request, (error) => error.message === message);
    assert.equal(closed, 1);
  }
});

test("closing a channel still reports interruption of the requested operation", () => {
  const reports = [];
  const onError = errorCallback("state/Channel.ts", "closeChannel", {
    toast: (message) => reports.push(message),
  });
  onError("EOF");
  assert.deepEqual(reports, ["closeChannel: EOF"]);
});
