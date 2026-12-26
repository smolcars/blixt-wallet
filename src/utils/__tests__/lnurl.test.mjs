import assert from "node:assert/strict";
import { test } from "node:test";
import { getLightningBoxDomain, getLnurlProtocol } from "../lnurl.ts";

test("uses http only for local/private hosts on regtest", () => {
  for (const target of [
    "127.0.0.1:18081",
    "127.0.0.1:18081/.well-known/lnurlp/alice",
    "localhost",
    "localhost?x=1",
    "localhost#section",
    "localhost:18081",
    "localhost:18081?tag=login&k1=abcd",
    "10.0.2.2:18081",
    "192.168.1.50:18081",
    "172.16.0.10:18081",
    "my-mac.local:18081",
    "[::1]",
    "[::1]?x=1",
    "[::1]:18081",
    "[::1]:18081/path",
    "[0::1]:18081/path",
    "[::0:1]:18081/path",
    "[0:0:0:0:0:0:0:1]:18081/path",
    "[0000:0000:0000:0000:0000:0000:0000:0001]",
    "[::ffff:127.0.0.1]:18081/path",
    "[::ffff:192.168.1.50]:18081",
  ]) {
    assert.equal(getLnurlProtocol(target, "regtest"), "http", `expected http for ${target}`);
    assert.equal(
      getLnurlProtocol(target, "mainnet"),
      "https",
      `expected https on mainnet for ${target}`,
    );
    assert.equal(
      getLnurlProtocol(target, "testnet"),
      "https",
      `expected https on testnet for ${target}`,
    );
    assert.equal(
      getLnurlProtocol(target, "signet"),
      "https",
      `expected https on signet for ${target}`,
    );
  }
});

test("keeps https for public domains, malformed authorities, octal IPv4, and userinfo-spoofed hosts", () => {
  for (const target of [
    "blixtwallet.com",
    "blixtwallet.com/.well-known/lnurlp/alice",
    "1.1.1.1:18081",
    "172.32.0.1:18081",
    "010.10.10.10",
    "010.10.10.10:18081/path",
    "127.00.0.1",
    "example.org",
    "example.org?x=1",
    "localhost:80@example.org/path",
    "[::1]:80@example.org/path",
    "user@127.0.0.1:18081/path",
    "[localhost]",
    "[localhost]:18081",
    "[127.0.0.1]",
    "[::ffff:8.8.8.8]:18081",
    "[2001:db8::1]:18081",
    "[::]:18081",
    "[::1::1]",
    "[::1]:99999/path",
    "127.0.0.1:notaport/path",
    "[::1/path",
    "",
  ]) {
    assert.equal(getLnurlProtocol(target, "regtest"), "https", `expected https for ${target}`);
    assert.equal(
      getLnurlProtocol(target, "mainnet"),
      "https",
      `expected https on mainnet for ${target}`,
    );
  }
});

test("does not depend on global URL (React Native URL misparses IPv6 hosts)", () => {
  const originalUrl = globalThis.URL;
  try {
    // Simulate React Native's URL quirk (returning "[" for IPv6) and verify the
    // helper never depends on globalThis.URL at all.
    globalThis.URL = class BrokenRNUrl {
      hostname = "[";
      host = "[";
      username = "";
      password = "";
    };
    assert.equal(getLnurlProtocol("[::1]:18081/path", "regtest"), "http");
    assert.equal(getLnurlProtocol("[0:0:0:0:0:0:0:1]:18081/path", "regtest"), "http");
    assert.equal(getLnurlProtocol("localhost?x=1", "regtest"), "http");
    assert.equal(getLnurlProtocol("localhost:80@example.org/path", "regtest"), "https");
    assert.equal(getLightningBoxDomain("http://[::1]:18081"), "[::1]:18081");
  } finally {
    globalThis.URL = originalUrl;
  }
});

test("extracts host for Lightning Box registration domain display", () => {
  assert.equal(getLightningBoxDomain("https://blixtwallet.com/lightning-box"), "blixtwallet.com");
  assert.equal(getLightningBoxDomain("http://127.0.0.1:18081"), "127.0.0.1:18081");
  assert.equal(getLightningBoxDomain("http://192.168.1.50:18081"), "192.168.1.50:18081");
  assert.equal(getLightningBoxDomain("http://[::1]:18081/prefix"), "[::1]:18081");
  assert.equal(getLightningBoxDomain("http://[::ffff:127.0.0.1]:18081"), "[::ffff:127.0.0.1]:18081");
  assert.equal(getLightningBoxDomain("http://[localhost]"), "");
  assert.equal(getLightningBoxDomain("http://user@127.0.0.1:18081"), "");
  assert.equal(getLightningBoxDomain(""), "");
});
