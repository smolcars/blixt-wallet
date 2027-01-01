import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildZapReceipt,
  computeDescriptionHashHex,
  decodeNsec,
  deriveZapperPrivateKeyFromSignature,
  encodeNpub,
  encodeNsec,
  extractZapRequestMetadata,
  getPublicKeyHex,
  publishZapReceiptToRelays,
  sanitizeRelayList,
  sanitizeRelayUrl,
  signEvent,
  validateZapRequest,
  verifyEvent,
} from "../nostr.ts";

const SENDER_PRIVKEY = deriveZapperPrivateKeyFromSignature("sender-test-signature");
const SENDER_PUBKEY = getPublicKeyHex(SENDER_PRIVKEY);

const RECIPIENT_PRIVKEY = deriveZapperPrivateKeyFromSignature("recipient-test-signature");
const RECIPIENT_PUBKEY = getPublicKeyHex(RECIPIENT_PRIVKEY);

const ZAPPER_PRIVKEY = deriveZapperPrivateKeyFromSignature("zapper-test-signature");
const ZAPPER_PUBKEY = getPublicKeyHex(ZAPPER_PRIVKEY);

const TARGET_EVENT_ID = "a".repeat(64);
const TEST_AUX_RAND = new Uint8Array(32).fill(7);

function createSignedZapRequest(overrides = {}, privkey = SENDER_PRIVKEY) {
  const pubkey = getPublicKeyHex(privkey);
  return signEvent(
    {
      pubkey,
      created_at: 1_700_000_000,
      kind: 9734,
      tags: [
        ["relays", "wss://relay.damus.io", "wss://nos.lol/"],
        ["amount", "21000"],
        ["p", RECIPIENT_PUBKEY],
        ["e", TARGET_EVENT_ID],
        ["k", "1"],
      ],
      content: "Great post!",
      ...overrides,
    },
    privkey,
    TEST_AUX_RAND,
  );
}

test("deterministic zapper key derivation and nsec/npub encoding round-trip", () => {
  const key1 = deriveZapperPrivateKeyFromSignature("deterministic-lnd-sig");
  const key2 = deriveZapperPrivateKeyFromSignature("deterministic-lnd-sig");
  assert.deepEqual(key1, key2);
  assert.equal(key1.length, 32);

  const nsec = encodeNsec(key1);
  assert.ok(nsec.startsWith("nsec1"));
  assert.deepEqual(decodeNsec(nsec), key1);

  const pubkey = getPublicKeyHex(key1);
  assert.match(pubkey, /^[0-9a-f]{64}$/);
  const npub = encodeNpub(pubkey);
  assert.ok(npub.startsWith("npub1"));

  assert.throws(() => decodeNsec(npub), /nsec1/);
  assert.throws(() => decodeNsec("not-bech32"), /Invalid nsec/);
});

test("signEvent and verifyEvent validate NIP-01 BIP-340 signatures", () => {
  const event = createSignedZapRequest();
  assert.equal(verifyEvent(event), true);

  // Tampering with content invalidates id/signature
  assert.equal(verifyEvent({ ...event, content: "Tampered!" }), false);
  // Tampering with sig invalidates verification
  const badSig = (event.sig[0] === "a" ? "b" : "a") + event.sig.slice(1);
  assert.equal(verifyEvent({ ...event, sig: badSig }), false);
});

test("sanitizeRelayUrl blocks SSRF/non-public hosts on mainnet and allows local ws on regtest", () => {
  assert.equal(sanitizeRelayUrl("wss://relay.damus.io/", "mainnet"), "wss://relay.damus.io");
  assert.equal(sanitizeRelayUrl("WSS://NOS.LOL/v1?x=1", "mainnet"), "wss://nos.lol/v1?x=1");
  assert.equal(sanitizeRelayUrl("wss://relay.example.com:8443/ws", "mainnet"), "wss://relay.example.com:8443/ws");

  for (const blocked of [
    "ws://relay.damus.io",
    "https://relay.damus.io",
    "wss://127.0.0.1:8080",
    "wss://localhost:8080",
    "wss://10.0.0.1",
    "wss://192.168.1.5:8080",
    "wss://172.16.0.1",
    "wss://169.254.169.254",
    "wss://[::1]:8080",
    "wss://[::ffff:127.0.0.1]:8080",
    "wss://[fe80::1]",
    "wss://user@relay.damus.io",
    "wss://mybox.local",
    "wss://010.0.0.1",
    "",
  ]) {
    assert.equal(sanitizeRelayUrl(blocked, "mainnet"), null, `expected mainnet rejection for ${blocked}`);
  }

  assert.equal(sanitizeRelayUrl("ws://127.0.0.1:18082", "regtest"), "ws://127.0.0.1:18082");
  assert.equal(sanitizeRelayUrl("ws://10.0.2.2:18082/", "regtest"), "ws://10.0.2.2:18082");
  assert.equal(sanitizeRelayUrl("ws://[::1]:18082", "regtest"), "ws://[::1]:18082");
  // Public plaintext ws:// is still rejected even on regtest
  assert.equal(sanitizeRelayUrl("ws://relay.damus.io", "regtest"), null);

  const deduped = sanitizeRelayList(
    [
      "wss://relay.damus.io/",
      "wss://relay.damus.io",
      "ws://127.0.0.1:8080",
      "wss://nos.lol",
    ],
    "mainnet",
  );
  assert.deepEqual(deduped, ["wss://relay.damus.io", "wss://nos.lol"]);
});

test("validateZapRequest accepts valid NIP-57 Appendix D request and preserves exact raw JSON", () => {
  const event = createSignedZapRequest();
  // Add extra whitespace in raw JSON to verify raw string is preserved verbatim
  const rawJson = `  ${JSON.stringify(event)}  `;

  const validated = validateZapRequest(rawJson, {
    amountMsat: 21000,
    zapperPubkeyHex: ZAPPER_PUBKEY,
    chain: "mainnet",
  });

  assert.equal(validated.rawJson, rawJson);
  assert.equal(validated.senderPubkey, SENDER_PUBKEY);
  assert.equal(validated.recipientPubkey, RECIPIENT_PUBKEY);
  assert.deepEqual(validated.relays, ["wss://relay.damus.io", "wss://nos.lol"]);
  assert.equal(validated.comment, "Great post!");
  assert.deepEqual(validated.eventTag, ["e", TARGET_EVENT_ID]);
  assert.deepEqual(validated.kindTag, ["k", "1"]);
});

test("validateZapRequest enforces NIP-57 Appendix D rejection rules", () => {
  // Wrong kind
  assert.throws(
    () =>
      validateZapRequest(JSON.stringify(createSignedZapRequest({ kind: 1 })), {
        amountMsat: 21000,
        zapperPubkeyHex: ZAPPER_PUBKEY,
      }),
    /kind must be 9734/,
  );

  // Missing p tag
  assert.throws(
    () =>
      validateZapRequest(
        JSON.stringify(createSignedZapRequest({ tags: [["relays", "wss://nos.lol"]] })),
        { amountMsat: 21000, zapperPubkeyHex: ZAPPER_PUBKEY },
      ),
    /exactly one valid p tag/,
  );

  // Multiple p tags
  assert.throws(
    () =>
      validateZapRequest(
        JSON.stringify(
          createSignedZapRequest({
            tags: [
              ["p", RECIPIENT_PUBKEY],
              ["p", SENDER_PUBKEY],
            ],
          }),
        ),
        { amountMsat: 21000, zapperPubkeyHex: ZAPPER_PUBKEY },
      ),
    /exactly one valid p tag/,
  );

  // Multiple e tags
  assert.throws(
    () =>
      validateZapRequest(
        JSON.stringify(
          createSignedZapRequest({
            tags: [
              ["p", RECIPIENT_PUBKEY],
              ["e", TARGET_EVENT_ID],
              ["e", "b".repeat(64)],
            ],
          }),
        ),
        { amountMsat: 21000, zapperPubkeyHex: ZAPPER_PUBKEY },
      ),
    /at most one e tag/,
  );

  // Amount mismatch
  assert.throws(
    () =>
      validateZapRequest(JSON.stringify(createSignedZapRequest()), {
        amountMsat: 42000,
        zapperPubkeyHex: ZAPPER_PUBKEY,
      }),
    /amount tag does not match/,
  );

  // Mismatched P tag (Appendix D rule 8)
  assert.throws(
    () =>
      validateZapRequest(
        JSON.stringify(
          createSignedZapRequest({
            tags: [
              ["p", RECIPIENT_PUBKEY],
              ["P", SENDER_PUBKEY],
              ["amount", "21000"],
            ],
          }),
        ),
        { amountMsat: 21000, zapperPubkeyHex: ZAPPER_PUBKEY },
      ),
    /P tag does not match zapper pubkey/,
  );

  // Matching P tag succeeds
  const withValidP = createSignedZapRequest({
    tags: [
      ["p", RECIPIENT_PUBKEY],
      ["P", ZAPPER_PUBKEY],
      ["amount", "21000"],
      ["a", `30023:${RECIPIENT_PUBKEY}:my-article`],
      ["relays", "wss://nos.lol"],
    ],
  });
  const ok = validateZapRequest(JSON.stringify(withValidP), {
    amountMsat: 21000,
    zapperPubkeyHex: ZAPPER_PUBKEY,
  });
  assert.deepEqual(ok.addressTag, ["a", `30023:${RECIPIENT_PUBKEY}:my-article`]);

  // Invalid a tag
  assert.throws(
    () =>
      validateZapRequest(
        JSON.stringify(
          createSignedZapRequest({
            tags: [
              ["p", RECIPIENT_PUBKEY],
              ["a", "not-a-coordinate"],
              ["relays", "wss://nos.lol"],
            ],
          }),
        ),
        { amountMsat: 21000, zapperPubkeyHex: ZAPPER_PUBKEY },
      ),
    /valid event coordinate/,
  );

  // Missing relays tag
  assert.throws(
    () =>
      validateZapRequest(
        JSON.stringify(
          createSignedZapRequest({
            tags: [
              ["p", RECIPIENT_PUBKEY],
              ["amount", "21000"],
            ],
          }),
        ),
        { amountMsat: 21000, zapperPubkeyHex: ZAPPER_PUBKEY },
      ),
    /at least one valid relay/,
  );

  // Only invalid/blocked relays
  assert.throws(
    () =>
      validateZapRequest(
        JSON.stringify(
          createSignedZapRequest({
            tags: [
              ["p", RECIPIENT_PUBKEY],
              ["amount", "21000"],
              ["relays", "ws://127.0.0.1:8080", "https://example.com"],
            ],
          }),
        ),
        { amountMsat: 21000, zapperPubkeyHex: ZAPPER_PUBKEY, chain: "mainnet" },
      ),
    /at least one valid relay/,
  );
});

test("buildZapReceipt creates valid NIP-57 Appendix E receipt matching description hash", () => {
  const zapReq = createSignedZapRequest({
    tags: [
      ["relays", "wss://relay.damus.io"],
      ["amount", "21000"],
      ["p", RECIPIENT_PUBKEY],
      ["e", TARGET_EVENT_ID],
      ["a", `30023:${RECIPIENT_PUBKEY}:post-1`],
      ["k", "1"],
    ],
  });
  const rawZapRequestJson = JSON.stringify(zapReq);
  const expectedDescHash = computeDescriptionHashHex(rawZapRequestJson);
  const preimageHex = "c".repeat(64);

  // Also test recipient-as-signer mode (privkey === RECIPIENT_PRIVKEY)
  const receipt = buildZapReceipt({
    rawZapRequestJson,
    paymentRequest: "lnbc210n1fakebolt11",
    preimageHex,
    settleDate: 1_700_000_123,
    privkey: RECIPIENT_PRIVKEY,
    auxRand: TEST_AUX_RAND,
  });

  assert.equal(verifyEvent(receipt), true);
  assert.equal(receipt.kind, 9735);
  assert.equal(receipt.pubkey, RECIPIENT_PUBKEY);
  assert.equal(receipt.created_at, 1_700_000_123);
  assert.equal(receipt.content, "");
  assert.deepEqual(receipt.tags, [
    ["p", RECIPIENT_PUBKEY],
    ["P", SENDER_PUBKEY],
    ["e", TARGET_EVENT_ID],
    ["a", `30023:${RECIPIENT_PUBKEY}:post-1`],
    ["k", "1"],
    ["bolt11", "lnbc210n1fakebolt11"],
    ["description", rawZapRequestJson],
    ["preimage", preimageHex],
  ]);

  const descriptionTag = receipt.tags.find((t) => t[0] === "description");
  assert.equal(computeDescriptionHashHex(descriptionTag[1]), expectedDescHash);

  const meta = extractZapRequestMetadata(rawZapRequestJson);
  assert.equal(meta?.senderPubkey, SENDER_PUBKEY);
  assert.equal(meta?.senderNpub, encodeNpub(SENDER_PUBKEY));
  assert.equal(meta?.comment, "Great post!");
});

test("publishZapReceiptToRelays sends EVENT, handles OK/rejection/timeout, and closes all sockets", async () => {
  const receipt = buildZapReceipt({
    rawZapRequestJson: JSON.stringify(createSignedZapRequest()),
    paymentRequest: "lnbc210n1fakebolt11",
    settleDate: 1_700_000_123,
    privkey: ZAPPER_PRIVKEY,
    auxRand: TEST_AUX_RAND,
  });

  const closedUrls = [];
  class MockWebSocket {
    constructor(url) {
      this.url = url;
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.onclose = null;
      setTimeout(() => {
        if (url.includes("ok.relay")) {
          this.onopen?.();
        } else if (url.includes("reject.relay")) {
          this.onopen?.();
        } else if (url.includes("error.relay")) {
          this.onerror?.({ message: "connection refused" });
        }
        // timeout.relay never responds
      }, 5);
    }
    send(payload) {
      const parsed = JSON.parse(payload);
      assert.equal(parsed[0], "EVENT");
      assert.equal(parsed[1].id, receipt.id);
      if (this.url.includes("ok.relay")) {
        setTimeout(() => {
          this.onmessage?.({ data: JSON.stringify(["OK", receipt.id, true, ""]) });
        }, 5);
      } else if (this.url.includes("reject.relay")) {
        setTimeout(() => {
          this.onmessage?.({ data: JSON.stringify(["OK", receipt.id, false, "rate-limited"]) });
        }, 5);
      }
    }
    close() {
      closedUrls.push(this.url);
    }
  }

  const res = await publishZapReceiptToRelays(
    receipt,
    [
      "wss://ok.relay",
      "wss://reject.relay",
      "wss://error.relay",
      "wss://timeout.relay",
    ],
    { timeoutMs: 40, WebSocketImpl: MockWebSocket },
  );

  assert.equal(res.published, true);
  assert.deepEqual(res.results, [
    { relay: "wss://ok.relay", ok: true, message: "" },
    { relay: "wss://reject.relay", ok: false, message: "rate-limited" },
    { relay: "wss://error.relay", ok: false, message: "connection refused" },
    { relay: "wss://timeout.relay", ok: false, message: "Timed out after 40ms" },
  ]);
  assert.equal(closedUrls.length, 4);
});
