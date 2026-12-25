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
    "[::1]:18081",
  ]) {
    assert.equal(getLnurlProtocol(target, "regtest"), "http", `expected http for ${target}`);
    assert.equal(getLnurlProtocol(target, "mainnet"), "https", `expected https on mainnet for ${target}`);
    assert.equal(getLnurlProtocol(target, "testnet"), "https", `expected https on testnet for ${target}`);
    assert.equal(getLnurlProtocol(target, "signet"), "https", `expected https on signet for ${target}`);
  }
});

test("keeps https for public domains and userinfo-spoofed hosts even on regtest", () => {
  for (const target of [
    "blixtwallet.com",
    "blixtwallet.com/.well-known/lnurlp/alice",
    "1.1.1.1:18081",
    "172.32.0.1:18081",
    "example.org",
    "example.org?x=1",
    "localhost:80@example.org/path",
    "[::1]:80@example.org/path",
    "user@127.0.0.1:18081/path",
  ]) {
    assert.equal(getLnurlProtocol(target, "regtest"), "https", `expected https for ${target}`);
    assert.equal(getLnurlProtocol(target, "mainnet"), "https", `expected https on mainnet for ${target}`);
  }
});

test("extracts host for Lightning Box registration domain display", () => {
  assert.equal(getLightningBoxDomain("https://blixtwallet.com/lightning-box"), "blixtwallet.com");
  assert.equal(getLightningBoxDomain("http://127.0.0.1:18081"), "127.0.0.1:18081");
  assert.equal(getLightningBoxDomain("http://192.168.1.50:18081"), "192.168.1.50:18081");
  assert.equal(getLightningBoxDomain(""), "");
});
