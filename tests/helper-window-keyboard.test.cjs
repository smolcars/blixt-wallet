const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const babel = require("@babel/core");
const React = require("react");
const { act, create } = require("react-test-renderer");
global.IS_REACT_ACT_ENVIRONMENT = true;

function load(file, imports) {
  const filename = path.join(__dirname, "../src/windows/HelperWindows", file);
  const { code } = babel.transformSync(fs.readFileSync(filename, "utf8"), {
    filename,
    babelrc: false,
    configFile: false,
    plugins: [
      ["@babel/plugin-transform-typescript", { isTSX: file.endsWith("tsx") }],
      "@babel/plugin-transform-react-jsx",
      "@babel/plugin-transform-modules-commonjs",
    ],
  });
  const module = { exports: {} };
  new Function("require", "module", "exports", code)(
    (name) => {
      assert.ok(Object.hasOwn(imports, name), `Unexpected import ${name}`);
      return imports[name];
    },
    module,
    module.exports,
  );
  return module.exports;
}

const keyboard = load("keyboard.ts", { "react-native": { Platform: { OS: "windows" } } });

test("Enter and Escape route to the dialog actions and stop propagation", () => {
  const calls = [];
  const props = keyboard.helperWindowKeyboard(
    () => calls.push("save"),
    () => calls.push("cancel"),
  );
  assert.deepEqual(
    props.keyDownEvents.map((e) => e.code),
    ["Enter", "NumpadEnter", "Escape"],
  );
  for (const key of ["Enter", "\u2028", "Escape", "a"]) {
    props.onKeyDownCapture({ nativeEvent: { key }, stopPropagation: () => calls.push("stop") });
  }
  assert.deepEqual(calls, ["stop", "save", "stop", "save", "stop", "cancel"]);
});

test("Windows-specific key props are omitted on other platforms", () => {
  for (const OS of ["android", "ios", "macos", "web"]) {
    const other = load("keyboard.ts", { "react-native": { Platform: { OS } } });
    assert.deepEqual(
      other.helperWindowKeyboard(() => {}),
      {},
    );
  }
});

test("Enter and TextInput submit confirm a prompt only once, with the edited value", async (t) => {
  const calls = [];
  const Prompt = load("Prompt.tsx", {
    react: React,
    "native-base": { Card: "Card", CardItem: "CardItem", Text: "Text" },
    "../../components/Button": { Button: "Button" },
    "react-native": { View: "View", StyleSheet: { create: (x) => x } },
    "../../native-base-theme/variables/commonColor": { blixtTheme: {} },
    "../../components/Input": "Input",
    "../../components/BlurModal": "Modal",
    "../LNURL/PayRequest/style": {},
    "./keyboard": keyboard,
  }).default;
  let tree;
  await act(() => {
    tree = create(
      React.createElement(Prompt, {
        navigation: { pop: () => calls.push("pop") },
        route: {
          params: {
            title: "Name",
            onOk: (value) => calls.push(value),
            onCancel: () => calls.push("cancel"),
          },
        },
      }),
    );
  });
  t.after(async () => {
    await act(() => tree.unmount());
  });
  await act(() => tree.root.findByType("Input").props.onChangeText("edited"));
  await act(async () => {
    tree.root
      .findAllByType("View")
      .find((v) => v.props.onKeyDownCapture)
      .props.onKeyDownCapture({
        nativeEvent: { key: "Enter" },
        stopPropagation() {},
      });
    tree.root.findByType("Input").props.onSubmitEditing();
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  assert.deepEqual(calls, ["pop", "edited"]);
});
