const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const babel = require("@babel/core");
const React = require("react");
const { act, create } = require("react-test-renderer");

global.IS_REACT_ACT_ENVIRONMENT = true;

function load(file, imports) {
  const filename = path.join(__dirname, "..", file);
  const { code } = babel.transformSync(fs.readFileSync(filename, "utf8"), {
    filename,
    babelrc: false,
    configFile: false,
    plugins: [
      ["@babel/plugin-transform-typescript", { isTSX: file.endsWith(".tsx") }],
      "@babel/plugin-transform-react-jsx",
      "@babel/plugin-transform-modules-commonjs",
    ],
  });
  const module = { exports: {} };
  new Function("require", "module", "exports", "__DEV__", code)(
    (name) => {
      assert.ok(Object.hasOwn(imports, name), `Unmocked import: ${name}`);
      return imports[name];
    },
    module,
    module.exports,
    false,
  );
  return module.exports.default;
}

test("Windows clipboard reads use the guarded native reader, including hasString", async () => {
  let value = "";
  let failure;
  const tools = {
    getClipboardString: async () => {
      if (failure) throw failure;
      return value;
    },
  };
  const clipboard = load("src/shims/clipboard.windows.ts", {
    react: React,
    "react-native": { Clipboard: { getString: () => assert.fail("Unsafe RNW reader called") } },
    "../turbomodules/NativeBlixtTools": tools,
  });
  assert.equal(await clipboard.getString(), "");
  assert.equal(await clipboard.hasString(), false);
  value = "invoice text ⚡";
  assert.equal(await clipboard.getString(), value);
  assert.equal(await clipboard.hasString(), true);
  failure = Error("Clipboard unavailable");
  await assert.rejects(clipboard.getString(), failure);
  await assert.rejects(clipboard.hasString(), failure);
  delete tools.getClipboardString;
  await assert.rejects(clipboard.getString(), /Rebuild the Windows app/);
});

async function mountCamera(t, { read, evaluate }) {
  const navigations = [];
  const messages = [];
  const Camera = load("src/windows/Send/SendCamera.windows.tsx", {
    react: React,
    "react-native": {
      Button: "Button",
      Pressable: "Pressable",
      Text: "Text",
      View: "View",
      StyleSheet: { create: (value) => value, absoluteFill: {} },
    },
    "@react-navigation/native": { useIsFocused: () => true },
    "@react-native-clipboard/clipboard": { getString: read },
    "native-base": { Icon: "Icon" },
    "../../components/Camera": React.forwardRef(({ children, active }, _ref) =>
      React.createElement("Camera", { active }, children),
    ),
    "../../utils/constants": { PLATFORM: "windows" },
    "../../utils/build": { Chain: "mainnet" },
    "react-native-status-bar-height": { getStatusBarHeight: () => 0 },
    "../../components/BarCodeMask": () => null,
    "../../components/GoBackIcon": () => null,
    "../../native-base-theme/variables/commonColor": { blixtTheme: {} },
    "../../state/store": { useStoreState: (select) => select({ lightning: { rpcReady: true } }) },
    "../../hooks/useEvaluateLightningCode": () => evaluate,
    "../../hooks/usePromptLightningAddress": () => () => {},
    "../../utils": { toast: (message) => messages.push(message) },
  });
  let tree;
  await act(() => {
    tree = create(
      React.createElement(Camera, {
        navigation: { replace: (...args) => navigations.push(args) },
      }),
    );
  });
  t.after(async () => {
    await act(() => tree.unmount());
  });
  return {
    tree,
    navigations,
    messages,
    paste: () =>
      act(async () => {
        tree.root.findByProps({ testID: "paste-clipboard" }).props.onPress();
      }),
  };
}

test("Windows paste forwards the prepared payment to confirmation", async (t) => {
  const payment = { paymentRequest: "test-invoice" };
  const h = await mountCamera(t, {
    read: async () => "test-invoice",
    evaluate: async (value) => {
      assert.equal(value, "test-invoice");
      return { type: "BOLT11", payment };
    },
  });
  await h.paste();
  assert.deepEqual(h.navigations, [
    [
      "Send",
      {
        screen: "SendConfirmation",
        params: { payment },
      },
    ],
  ]);
  assert.deepEqual(h.messages, []);
});

test("a rejected clipboard read stays on camera and allows retry", async (t) => {
  let fail = true;
  const h = await mountCamera(t, {
    read: async () => {
      if (fail) throw Error("Clipboard unavailable");
      return "";
    },
    evaluate: async (value) => {
      assert.equal(value, "");
      return null;
    },
  });
  await h.paste();
  assert.deepEqual(h.messages, ["Clipboard unavailable"]);
  assert.deepEqual(h.navigations, []);
  await act(() => treeScanAgain(h.tree));
  assert.equal(h.tree.root.findByType("Camera").props.active, true);
  fail = false;
  await h.paste();
  assert.deepEqual(h.navigations, []);
  assert.deepEqual(h.messages, ["Clipboard unavailable"]);
});

function treeScanAgain(tree) {
  tree.root.findByProps({ title: "Scan again" }).props.onPress();
}
