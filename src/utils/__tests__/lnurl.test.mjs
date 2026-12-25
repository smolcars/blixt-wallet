import assert from "node:assert/strict";
import { test } from "node:test";
import { getLightningBoxDomain, getLnurlProtocol } from "../lnurl.ts";

test("uses http only for local/private hosts on regtest", () => {
  for (const target of [
    "127.0.0.1:18081",
    "127.0.0.1:18081/.well-known/lnurlp/alice",
    "localhost:18081",
    "10.0.2.2:18081",
    "192.168.1.50:18081",
    "172.16.0.10:18081",
    "my-mac.local:18081",
    "[::1]:18081",
  ]) {
    assert.equal(getLnurlProtocol(target, "regtest"), "http");
    assert.equal(getLnurlProtocol(target, "mainnet"), "https");
    assert.equal(getLnurlProtocol(target, "testnet"), "https");
    assert.equal(getLnurlProtocol(target, "signet"), "https");
  }
});

test("keeps https for public domains even on regtest", () => {
  for (const target of [
    "blixtwallet.com",
    "blixtwallet.com/.well-known/lnurlp/alice",
    "1.1.1.1:18081",
    "172.32.0.1:18081",
    "example.org",
  ]) {
    assert.equal(getLnurlProtocol(target, "regtest"), "https");
    assert.equal(getLnurlProtocol(target, "mainnet"), "https");
  }
});

test("extracts host for Lightning Box registration domain display", () => {
  assert.equal(getLightningBoxDomain("https://blixtwallet.com/lightning-box"), "blixtwallet.com");
  assert.equal(getLightningBoxDomain("http://127.0.0.1:18081"), "127.0.0.1:18081");
  assert.equal(getLightningBoxDomain("http://192.168.1.50:18081"), "192.168.1.50:18081");
  assert.equal(getLightningBoxDomain(""), "");
});
