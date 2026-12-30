const assert = require("node:assert/strict");
const test = require("node:test");
const babel = require("@babel/core");
const { code } = babel.transformFileSync("src/utils/bitcoin-node-list.ts", {
  babelrc: false,
  configFile: false,
  plugins: ["@babel/plugin-transform-typescript", "@babel/plugin-transform-modules-commonjs"],
});
const loaded = { exports: {} };
new Function("module", "exports", code)(loaded, loaded.exports);
const { parseBitcoinNodes, serializeBitcoinNodes, isValidBitcoinNode } = loaded.exports;

test("comma-separated pastes preserve node order, ports and IPv6", () => {
  const nodes = ["node.example:8333", "127.0.0.1:18444", "[::1]:18333", "example.onion"];
  assert.deepEqual(parseBitcoinNodes(nodes.join(", ")), nodes);
  assert.equal(serializeBitcoinNodes(nodes), nodes.join(","));
  assert(nodes.every(isValidBitcoinNode));
});

test("legacy quoted lists and pasted duplicates normalize without empty peers", () => {
  assert.deepEqual(parseBitcoinNodes(' "one.example", ,two.example,one.example, '), [
    "one.example",
    "two.example",
  ]);
  assert.equal(
    serializeBitcoinNodes(["one.example, two.example", "one.example", ""]),
    "one.example,two.example",
  );
});

test("removing all rows or leaving only blank rows selects automatic discovery", () => {
  assert.equal(serializeBitcoinNodes([]), "");
  assert.deepEqual(parseBitcoinNodes(serializeBitcoinNodes(["", "  "])), []);
});

test("URLs, whitespace and config syntax are rejected", () => {
  for (const node of [
    "",
    "https://example.com",
    "two nodes",
    "node\nkey=value",
    "node#comment",
    "a=b",
    "a\\b",
  ]) {
    assert.equal(isValidBitcoinNode(node), false, node);
  }
});
