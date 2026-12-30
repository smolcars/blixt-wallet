const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const babel = require("@babel/core");
const React = require("react");
const { act, create } = require("react-test-renderer");
const en = require("../locales/en.json");

global.IS_REACT_ACT_ENVIRONMENT = true;

const { code } = babel.transformFileSync(
  path.resolve(__dirname, "../src/components/TransactionMetaData.tsx"),
  {
    babelrc: false,
    configFile: false,
    plugins: [
      ["@babel/plugin-transform-typescript", { isTSX: true }],
      "@babel/plugin-transform-react-jsx",
      "@babel/plugin-transform-modules-commonjs",
    ],
  },
);

async function renderPayer(t, payerData, fallbackPayer) {
  let copied;
  const imports = {
    react: React,
    "react-native": {
      StyleSheet: { create: (styles) => styles },
      Platform: { select: () => ({}) },
    },
    "native-base": { Text: "Text" },
    "@react-native-clipboard/clipboard": {
      setString: (value) => {
        copied = value;
      },
    },
    "react-i18next": {
      useTranslation: (ns) => ({ t: (key) => key.split(".").reduce((obj, k) => obj[k], en[ns]) }),
    },
    "../i18n/i18n.constants": {
      namespaces: { common: "common", transactionDetails: "transactionDetails" },
    },
    "../utils": { toast: () => {} },
    "./TextLink": "TextLink",
  };
  const exports = {};
  new Function("require", "exports", code)((name) => imports[name], exports);
  let tree;
  await act(() => {
    tree = create(React.createElement(exports.PayerMetaData, { payerData, fallbackPayer }));
  });
  t.after(async () => {
    await act(() => tree.unmount());
  });
  const rows = tree.root.findAllByType(exports.MetaData);
  return rows.map((row) => {
    row.findByType("Text").props.onPress();
    assert.equal(copied, row.props.data);
    return [row.props.title, row.props.data];
  });
}

test("renders separately copyable LUD-18 fields in place of the legacy payer", async (t) => {
  const payer = { name: "Alice", identifier: "alice@wallet.test", email: "alice@mail.test" };
  assert.deepEqual(await renderPayer(t, payer, "Legacy"), [
    ["Payer name", payer.name],
    ["Payer's Lightning Address", payer.identifier],
    ["Payer email", payer.email],
  ]);
});

test("partial and empty receipts omit missing fields", async (t) => {
  assert.deepEqual(await renderPayer(t, { name: " ", email: "alice@mail.test" }), [
    ["Payer email", "alice@mail.test"],
  ]);
  assert.deepEqual(await renderPayer(t, null), []);
});

test("missing or blank LUD-18 data preserves the Lightning payer", async (t) => {
  for (const payer of [null, { name: "  ", identifier: "" }]) {
    assert.deepEqual(await renderPayer(t, payer, "Alice"), [["Payer", "Alice"]]);
  }
});
