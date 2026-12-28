const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const babel = require("@babel/core");
const { createStore } = require("easy-peasy");

function loadTs(relPath, resolver) {
  const filename = path.resolve(__dirname, "..", relPath);
  const { code } = babel.transformFileSync(filename, {
    babelrc: false,
    configFile: false,
    plugins: ["@babel/plugin-transform-typescript", "@babel/plugin-transform-modules-commonjs"],
  });
  const mod = { exports: {} };
  new Function("require", "module", "exports", code)(
    (id) => (resolver ? resolver(id) : require(id)),
    mod,
    mod.exports,
  );
  return mod.exports;
}

function createAppStorageStub() {
  const items = new Map();
  return {
    items,
    StorageItem: {
      loginMethods: "loginMethods",
      seedStored: "seedStored",
    },
    getItemObject: async (key) => (items.has(key) ? items.get(key) : null),
    setItemObject: async (key, value) => {
      items.set(key, value);
    },
  };
}

test("native Security + keystore removes pincode and seed using react-native-keychain v10 options", async () => {
  const keychainEntries = new Map();
  const resetCalls = [];
  const keychain = {
    ACCESSIBLE: { ALWAYS: "AccessibleAlways" },
    setInternetCredentials: async (server, username, password) => {
      assert.equal(typeof server, "string");
      keychainEntries.set(server, { username, password });
    },
    getInternetCredentials: async (server) => {
      assert.equal(typeof server, "string");
      return keychainEntries.get(server) ?? false;
    },
    resetInternetCredentials: async (options) => {
      // react-native-keychain v10 expects a BaseOptions object ({ server }), not a string
      assert.equal(typeof options, "object");
      assert.notEqual(options, null);
      assert.equal(typeof options.server, "string");
      resetCalls.push(options);
      keychainEntries.delete(options.server);
    },
  };

  const keystore = loadTs("src/storage/keystore.ts", (id) => {
    if (id === "react-native-keychain") return keychain;
    if (id === "react-native") return { Platform: { OS: "android" } };
    if (id === "../turbomodules/NativeBlixtTools") return { getApplicationId: () => "com.blixtwallet" };
    return require(id);
  });

  const appStorage = createAppStorageStub();
  const securityModule = loadTs("src/state/Security.ts", (id) => {
    if (id === "react-native-fingerprint-scanner") return { isSensorAvailable: async () => null, release: () => {} };
    if (id === "react-native") return { Alert: { alert: () => {} } };
    if (id === "../storage/app") return appStorage;
    if (id === "../storage/keystore") return keystore;
    if (id === "./../utils/log") return () => ({ d() {}, e() {} });
    return require(id);
  });

  const store = createStore({ security: securityModule.security });
  await store.getActions().security.initialize();

  await store.getActions().security.setPincode("123456");
  assert.equal(store.getState().security.loginMethods.has(securityModule.LoginMethods.pincode), true);
  assert.equal(await store.getActions().security.checkPincode("000000"), false);
  assert.equal(await store.getActions().security.checkPincode("123456"), true);

  assert.equal(await store.getActions().security.removePincode("000000"), false);
  assert.equal(store.getState().security.loginMethods.has(securityModule.LoginMethods.pincode), true);
  assert.equal(resetCalls.length, 0);

  assert.equal(await store.getActions().security.removePincode("123456"), true);
  assert.equal(store.getState().security.loginMethods.has(securityModule.LoginMethods.pincode), false);
  assert.deepEqual(appStorage.items.get("loginMethods"), []);
  assert.deepEqual(resetCalls, [{ server: "pin" }]);
  assert.equal(await store.getActions().security.checkPincode("123456"), false);

  await store.getActions().security.storeSeed(["abandon", "ability"]);
  assert.deepEqual(await store.getActions().security.getSeed(), ["abandon", "ability"]);
  await store.getActions().security.deleteSeedFromDevice();
  assert.equal(await store.getActions().security.getSeed(), null);
  assert.deepEqual(resetCalls, [{ server: "pin" }, { server: "seed" }]);
});

test("web Security.web + keystore.web persists, verifies, and removes pincode and seed", async () => {
  const storage = new Map();
  const prevLocalStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => {
      storage.set(k, String(v));
    },
    removeItem: (k) => {
      storage.delete(k);
    },
  };

  try {
    const keystoreWeb = loadTs("src/storage/keystore.web.ts");
    const appStorage = createAppStorageStub();
    const securityModule = loadTs("src/state/Security.web.ts", (id) => {
      if (id === "react-native") return { Alert: { alert: () => {} } };
      if (id === "../storage/app") return appStorage;
      if (id === "../storage/keystore") return keystoreWeb;
      if (id === "./../utils/log") return () => ({ d() {}, e() {} });
      return require(id);
    });

    const store = createStore({ security: securityModule.security });
    await store.getActions().security.initialize();

    await store.getActions().security.setPincode("123456");
    assert.equal(store.getState().security.loginMethods.has(securityModule.LoginMethods.pincode), true);
    assert.equal(await store.getActions().security.checkPincode("654321"), false);
    assert.equal(await store.getActions().security.checkPincode("123456"), true);

    store.getActions().security.setLoggedIn(false);
    assert.equal(await store.getActions().security.loginPincode("654321"), false);
    assert.equal(store.getState().security.loggedIn, false);
    assert.equal(await store.getActions().security.loginPincode("123456"), true);
    assert.equal(store.getState().security.loggedIn, true);

    assert.equal(await store.getActions().security.removePincode("654321"), false);
    assert.equal(store.getState().security.loginMethods.has(securityModule.LoginMethods.pincode), true);

    assert.equal(await store.getActions().security.removePincode("123456"), true);
    assert.equal(store.getState().security.loginMethods.has(securityModule.LoginMethods.pincode), false);
    assert.deepEqual(appStorage.items.get("loginMethods"), []);
    assert.equal(await store.getActions().security.checkPincode("123456"), false);

    await store.getActions().security.storeSeed(["abandon", "ability"]);
    assert.deepEqual(await store.getActions().security.getSeed(), ["abandon", "ability"]);
    await store.getActions().security.deleteSeedFromDevice();
    assert.equal(await store.getActions().security.getSeed(), null);
  } finally {
    if (prevLocalStorage === undefined) {
      delete globalThis.localStorage;
    } else {
      globalThis.localStorage = prevLocalStorage;
    }
  }
});
