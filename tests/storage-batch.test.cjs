const assert = require("node:assert/strict");
const test = require("node:test");
const { transformFileSync } = require("@babel/core");
const path = require("node:path");
const { code } = transformFileSync(path.resolve(__dirname, "../src/storage/async-storage.ts"), {
  babelrc: false,
  configFile: false,
  plugins: ["@babel/plugin-transform-typescript", "@babel/plugin-transform-modules-commonjs"],
});
function load(storage) {
  const exports = {};
  new Function("require", "exports", code)(() => storage, exports);
  return exports.setMany;
}
test("profile batch writes use the native v3 or legacy v2 batch operation", async () => {
  const values = { description: "test", picture: "null" };
  for (const version of [2, 3]) {
    const calls = [];
    const storage =
      version === 3
        ? { setMany: async (value) => calls.push(value) }
        : { multiSet: async (value) => calls.push(value) };
    await load(storage)(values);
    assert.deepEqual(calls, [version === 3 ? values : Object.entries(values)]);
  }
});
test("batch storage failures reach the caller on either API", async () => {
  for (const method of ["setMany", "multiSet"]) {
    await assert.rejects(
      load({
        [method]: async () => {
          throw new Error("write failed");
        },
      })({ key: "value" }),
      /write failed/,
    );
  }
});
