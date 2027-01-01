import * as Bech32 from "bech32";
import { schnorr, secp256k1 } from "@noble/curves/secp256k1";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils";

export const NOSTR_ZAPPER_DERIVATION_PHRASE =
  "DO NOT EVER SIGN THIS TEXT WITH YOUR PRIVATE KEYS! IT IS ONLY USED FOR DERIVATION OF BLIXT NOSTR NIP-57 ZAPPER KEY.";

export const MAX_ZAP_REQUEST_BYTES = 16_384;
export const MAX_ZAP_RELAYS = 10;
export const DEFAULT_RELAY_PUBLISH_TIMEOUT_MS = 8_000;

export type NostrZapReceiptStatus = "PENDING" | "PUBLISHED" | "FAILED";
export type NostrZapperMode = "derived" | "custom";

export interface INostrUnsignedEvent {
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
}

export interface INostrEvent extends INostrUnsignedEvent {
  id: string;
  sig: string;
}

export interface IValidatedZapRequest {
  rawJson: string;
  event: INostrEvent;
  senderPubkey: string;
  recipientPubkey: string;
  relays: string[];
  eventTag?: string[];
  addressTag?: string[];
  kindTag?: string[];
  comment: string;
}

export interface IRelayPublishResult {
  relay: string;
  ok: boolean;
  message: string;
}

export interface IPublishZapReceiptResult {
  published: boolean;
  results: IRelayPublishResult[];
}

const HEX_64_RE = /^[0-9a-f]{64}$/;
const HEX_128_RE = /^[0-9a-f]{128}$/;
const UINT_RE = /^(0|[1-9]\d*)$/;

function bytesToBigInt(bytes: Uint8Array): bigint {
  let result = 0n;
  for (const byte of bytes) {
    result = (result << 8n) | BigInt(byte);
  }
  return result;
}

export function isValidPrivateKey(privkey: Uint8Array): boolean {
  if (privkey.length !== 32) {
    return false;
  }
  const scalar = bytesToBigInt(privkey);
  return scalar >= 1n && scalar < secp256k1.CURVE.n;
}

export function deriveZapperPrivateKeyFromSignature(signature: string): Uint8Array {
  let candidate = sha256(utf8ToBytes(signature));
  while (!isValidPrivateKey(candidate)) {
    candidate = sha256(candidate);
  }
  return candidate;
}

export function getPublicKeyHex(privkey: Uint8Array): string {
  if (!isValidPrivateKey(privkey)) {
    throw new Error("Invalid Nostr private key");
  }
  return bytesToHex(schnorr.getPublicKey(privkey));
}

export function encodeNpub(pubkeyHex: string): string {
  const normalized = pubkeyHex.trim().toLowerCase();
  if (!HEX_64_RE.test(normalized)) {
    throw new Error("Invalid Nostr public key");
  }
  const words = Bech32.bech32.toWords(hexToBytes(normalized));
  return Bech32.bech32.encode("npub", words, 1024);
}

export function encodeNsec(privkey: Uint8Array): string {
  if (!isValidPrivateKey(privkey)) {
    throw new Error("Invalid Nostr private key");
  }
  const words = Bech32.bech32.toWords(privkey);
  return Bech32.bech32.encode("nsec", words, 1024);
}

export function decodeNsec(nsecInput: string): Uint8Array {
  const trimmed = nsecInput.trim().toLowerCase();
  if (!trimmed) {
    throw new Error("Empty nsec");
  }
  let decoded: { prefix: string; words: number[] };
  try {
    decoded = Bech32.bech32.decode(trimmed, 1024);
  } catch {
    throw new Error("Invalid nsec format");
  }
  if (decoded.prefix !== "nsec") {
    throw new Error("Key must start with nsec1");
  }
  const bytes = Uint8Array.from(Bech32.bech32.fromWords(decoded.words));
  if (!isValidPrivateKey(bytes)) {
    throw new Error("Invalid nsec private key");
  }
  return bytes;
}

export function computeEventId(event: INostrUnsignedEvent): string {
  const serialized = JSON.stringify([
    0,
    event.pubkey,
    event.created_at,
    event.kind,
    event.tags,
    event.content,
  ]);
  return bytesToHex(sha256(utf8ToBytes(serialized)));
}

export function signEvent(
  unsignedEvent: INostrUnsignedEvent,
  privkey: Uint8Array,
  auxRand?: Uint8Array,
): INostrEvent {
  const pubkey = getPublicKeyHex(privkey);
  const eventToSign: INostrUnsignedEvent = {
    ...unsignedEvent,
    pubkey,
  };
  const id = computeEventId(eventToSign);
  const sigBytes = schnorr.sign(id, privkey, auxRand);
  return {
    ...eventToSign,
    id,
    sig: bytesToHex(sigBytes),
  };
}

export function verifyEvent(event: unknown): event is INostrEvent {
  if (typeof event !== "object" || event === null || Array.isArray(event)) {
    return false;
  }
  const e = event as Record<string, unknown>;
  if (
    typeof e.id !== "string" ||
    !HEX_64_RE.test(e.id) ||
    typeof e.pubkey !== "string" ||
    !HEX_64_RE.test(e.pubkey) ||
    typeof e.sig !== "string" ||
    !HEX_128_RE.test(e.sig) ||
    typeof e.kind !== "number" ||
    !Number.isSafeInteger(e.kind) ||
    e.kind < 0 ||
    typeof e.created_at !== "number" ||
    !Number.isSafeInteger(e.created_at) ||
    e.created_at < 0 ||
    typeof e.content !== "string" ||
    !Array.isArray(e.tags)
  ) {
    return false;
  }
  for (const tag of e.tags) {
    if (!Array.isArray(tag) || tag.some((item) => typeof item !== "string")) {
      return false;
    }
  }

  const expectedId = computeEventId({
    pubkey: e.pubkey,
    created_at: e.created_at,
    kind: e.kind,
    tags: e.tags as string[][],
    content: e.content,
  });
  if (expectedId !== e.id) {
    return false;
  }

  try {
    return schnorr.verify(e.sig, e.id, e.pubkey);
  } catch {
    return false;
  }
}

export function computeDescriptionHashHex(rawText: string): string {
  return bytesToHex(sha256(utf8ToBytes(rawText)));
}

function parseStrictIpv4(value: string): [number, number, number, number] | null {
  const parts = value.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) {
      return null;
    }
    const octet = Number(part);
    if (octet > 255) {
      return null;
    }
    octets.push(octet);
  }
  return [octets[0], octets[1], octets[2], octets[3]];
}

function isNonPublicIpv4([a, b]: [number, number, number, number]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

function parseIpv6(raw: string): number[] | null {
  if (!raw || !/^[0-9a-f:.]+$/.test(raw)) {
    return null;
  }
  const halves = raw.split("::");
  if (halves.length > 2) {
    return null;
  }
  const hasCompression = halves.length === 2;
  const leftParts = halves[0] ? halves[0].split(":") : [];
  const rightParts = hasCompression && halves[1] ? halves[1].split(":") : [];

  let ipv4Groups: number[] = [];
  const tailContainer = hasCompression ? rightParts : leftParts;
  if (tailContainer.length > 0 && tailContainer[tailContainer.length - 1].includes(".")) {
    const ipv4 = parseStrictIpv4(tailContainer.pop()!);
    if (!ipv4) {
      return null;
    }
    ipv4Groups = [(ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]];
  }

  const parseHextets = (parts: string[]): number[] | null => {
    const groups: number[] = [];
    for (const part of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) {
        return null;
      }
      groups.push(Number.parseInt(part, 16));
    }
    return groups;
  };

  const leftGroups = parseHextets(leftParts);
  const rightGroups = parseHextets(rightParts);
  if (!leftGroups || !rightGroups) {
    return null;
  }

  const tailGroups = hasCompression ? [...rightGroups, ...ipv4Groups] : [];
  const headGroups = hasCompression ? leftGroups : [...leftGroups, ...ipv4Groups];

  if (hasCompression) {
    const missing = 8 - (headGroups.length + tailGroups.length);
    if (missing < 1) {
      return null;
    }
    return [...headGroups, ...new Array<number>(missing).fill(0), ...tailGroups];
  }
  return headGroups.length === 8 ? headGroups : null;
}

function isNonPublicIpv6(groups: number[]): boolean {
  const isAllZero = groups.every((g) => g === 0);
  const isLoopback = groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1;
  const isUniqueLocal = (groups[0] & 0xfe00) === 0xfc00;
  const isLinkLocal = (groups[0] & 0xffc0) === 0xfe80;
  const isMulticast = (groups[0] & 0xff00) === 0xff00;
  if (isAllZero || isLoopback || isUniqueLocal || isLinkLocal || isMulticast) {
    return true;
  }
  const isIpv4Mapped =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff;
  if (isIpv4Mapped) {
    return isNonPublicIpv4([
      groups[6] >> 8,
      groups[6] & 0xff,
      groups[7] >> 8,
      groups[7] & 0xff,
    ]);
  }
  return false;
}

function isValidPort(portStr: string): boolean {
  return /^[1-9]\d{0,4}$/.test(portStr) && Number(portStr) <= 65535;
}

/**
 * Validates and normalizes a Nostr relay WebSocket URL without relying on
 * React Native's URL implementation.
 *
 * On non-regtest chains, only public `wss://` relays are accepted to prevent
 * SSRF against local/LAN services. On regtest, local/private `ws://` relays
 * are also allowed for local end-to-end testing.
 */
export function sanitizeRelayUrl(rawUrl: string, chain: string = "mainnet"): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 512 || /[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    return null;
  }

  let scheme: "ws" | "wss";
  let rest: string;
  if (/^wss:\/\//i.test(trimmed)) {
    scheme = "wss";
    rest = trimmed.slice(6);
  } else if (/^ws:\/\//i.test(trimmed)) {
    scheme = "ws";
    rest = trimmed.slice(5);
  } else {
    return null;
  }

  const slashIdx = rest.search(/[/?#\\]/);
  const authority = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
  const pathAndQuery = slashIdx === -1 ? "" : rest.slice(slashIdx);
  if (!authority || authority.includes("@") || pathAndQuery.includes("\\") || pathAndQuery.includes("#")) {
    return null;
  }

  let hostname: string;
  let hostNormalized: string;
  let isNonPublic = false;

  if (authority.startsWith("[")) {
    const closeIdx = authority.indexOf("]");
    if (closeIdx <= 1) {
      return null;
    }
    const ipv6 = authority.slice(1, closeIdx).toLowerCase();
    const groups = parseIpv6(ipv6);
    if (!groups) {
      return null;
    }
    const portPart = authority.slice(closeIdx + 1);
    if (portPart && (!portPart.startsWith(":") || !isValidPort(portPart.slice(1)))) {
      return null;
    }
    hostname = ipv6;
    hostNormalized = `[${ipv6}]${portPart}`;
    isNonPublic = isNonPublicIpv6(groups);
  } else {
    if (authority.includes("[") || authority.includes("]")) {
      return null;
    }
    const colonIdx = authority.indexOf(":");
    let portPart = "";
    if (colonIdx !== -1) {
      if (authority.indexOf(":", colonIdx + 1) !== -1) {
        return null;
      }
      hostname = authority.slice(0, colonIdx).toLowerCase();
      const portStr = authority.slice(colonIdx + 1);
      if (!hostname || !isValidPort(portStr)) {
        return null;
      }
      portPart = `:${portStr}`;
    } else {
      hostname = authority.toLowerCase();
    }

    if (!hostname) {
      return null;
    }

    const ipv4 = parseStrictIpv4(hostname);
    if (ipv4) {
      isNonPublic = isNonPublicIpv4(ipv4);
    } else if (/^\d+(\.\d+)*$/.test(hostname)) {
      // Reject ambiguous numeric/octal IPv4 forms.
      return null;
    } else {
      if (
        hostname === "localhost" ||
        hostname.endsWith(".localhost") ||
        hostname.endsWith(".local") ||
        hostname.endsWith(".internal")
      ) {
        isNonPublic = true;
      } else if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(hostname)) {
        return null;
      }
    }

    hostNormalized = `${hostname}${portPart}`;
  }

  if (chain === "regtest") {
    if (scheme === "ws" && !isNonPublic) {
      return null;
    }
  } else {
    if (scheme !== "wss" || isNonPublic) {
      return null;
    }
  }

  const normalizedPath = pathAndQuery === "/" ? "" : pathAndQuery;
  return `${scheme}://${hostNormalized}${normalizedPath}`;
}

export function sanitizeRelayList(
  relays: string[],
  chain: string = "mainnet",
  maxRelays: number = MAX_ZAP_RELAYS,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of relays) {
    if (typeof raw !== "string") {
      continue;
    }
    const sanitized = sanitizeRelayUrl(raw, chain);
    if (sanitized && !seen.has(sanitized)) {
      seen.add(sanitized);
      result.push(sanitized);
      if (result.length >= maxRelays) {
        break;
      }
    }
  }
  return result;
}

function isValidEventCoordinate(coord: string): boolean {
  const firstColon = coord.indexOf(":");
  if (firstColon <= 0) {
    return false;
  }
  const secondColon = coord.indexOf(":", firstColon + 1);
  if (secondColon === -1) {
    return false;
  }
  const kindPart = coord.slice(0, firstColon);
  const pubkeyPart = coord.slice(firstColon + 1, secondColon);
  return UINT_RE.test(kindPart) && HEX_64_RE.test(pubkeyPart);
}

export interface IValidateZapRequestOptions {
  amountMsat: number;
  zapperPubkeyHex: string;
  chain?: string;
  fallbackRelays?: string[];
}

/**
 * Validates a NIP-57 Kind 9734 zap request per NIP-57 Appendix D.
 */
export function validateZapRequest(
  rawJson: string,
  options: IValidateZapRequestOptions,
): IValidatedZapRequest {
  if (typeof rawJson !== "string" || rawJson.length === 0) {
    throw new Error("Missing zap request");
  }
  if (utf8ToBytes(rawJson).length > MAX_ZAP_REQUEST_BYTES) {
    throw new Error("Zap request is too large");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error("Invalid zap request JSON");
  }

  if (!verifyEvent(parsed)) {
    throw new Error("Invalid zap request event or signature");
  }

  if (parsed.kind !== 9734) {
    throw new Error("Zap request event kind must be 9734");
  }

  if (parsed.tags.length === 0) {
    throw new Error("Zap request must include tags");
  }

  const pTags = parsed.tags.filter((t) => t[0] === "p");
  if (pTags.length !== 1 || !pTags[0][1] || !HEX_64_RE.test(pTags[0][1])) {
    throw new Error("Zap request must have exactly one valid p tag");
  }

  const eTags = parsed.tags.filter((t) => t[0] === "e");
  if (eTags.length > 1) {
    throw new Error("Zap request must have at most one e tag");
  }
  if (eTags.length === 1 && (!eTags[0][1] || !HEX_64_RE.test(eTags[0][1]))) {
    throw new Error("Zap request e tag must be a valid 32-byte hex id");
  }

  const upperPTags = parsed.tags.filter((t) => t[0] === "P");
  if (upperPTags.length > 1) {
    throw new Error("Zap request must have at most one P tag");
  }
  if (upperPTags.length === 1 && upperPTags[0][1] !== options.zapperPubkeyHex.toLowerCase()) {
    throw new Error("Zap request P tag does not match zapper pubkey");
  }

  const aTags = parsed.tags.filter((t) => t[0] === "a");
  if (aTags.length > 1) {
    throw new Error("Zap request must have at most one a tag");
  }
  if (aTags.length === 1 && (!aTags[0][1] || !isValidEventCoordinate(aTags[0][1]))) {
    throw new Error("Zap request a tag must be a valid event coordinate");
  }

  const amountTags = parsed.tags.filter((t) => t[0] === "amount");
  if (amountTags.length > 1) {
    throw new Error("Zap request must have at most one amount tag");
  }
  if (amountTags.length === 1 && amountTags[0][1] !== String(options.amountMsat)) {
    throw new Error("Zap request amount tag does not match query amount");
  }

  const kTags = parsed.tags.filter((t) => t[0] === "k");
  if (kTags.length > 1) {
    throw new Error("Zap request must have at most one k tag");
  }
  if (kTags.length === 1 && (!kTags[0][1] || !UINT_RE.test(kTags[0][1]))) {
    throw new Error("Zap request k tag must be a valid event kind");
  }

  const relayTags = parsed.tags.filter((t) => t[0] === "relays");
  const rawRelays = relayTags.flatMap((t) => t.slice(1));
  const chain = options.chain ?? "mainnet";
  const relays = sanitizeRelayList([...rawRelays, ...(options.fallbackRelays ?? [])], chain);
  if (relays.length === 0) {
    throw new Error("Zap request must include at least one valid relay");
  }

  return {
    rawJson,
    event: parsed,
    senderPubkey: parsed.pubkey,
    recipientPubkey: pTags[0][1],
    relays,
    eventTag: eTags[0],
    addressTag: aTags[0],
    kindTag: kTags[0],
    comment: parsed.content.trim(),
  };
}

export function extractZapRequestMetadata(
  rawJson: string | null | undefined,
  chain: string = "mainnet",
): {
  senderPubkey: string;
  senderNpub: string;
  recipientPubkey: string;
  relays: string[];
  comment: string;
  eventTag?: string[];
  addressTag?: string[];
  kindTag?: string[];
} | null {
  if (!rawJson) {
    return null;
  }
  try {
    const parsed = JSON.parse(rawJson) as Partial<INostrEvent>;
    if (
      !parsed ||
      parsed.kind !== 9734 ||
      typeof parsed.pubkey !== "string" ||
      !HEX_64_RE.test(parsed.pubkey) ||
      !Array.isArray(parsed.tags)
    ) {
      return null;
    }
    const pTag = parsed.tags.find((t) => Array.isArray(t) && t[0] === "p" && typeof t[1] === "string");
    if (!pTag || !HEX_64_RE.test(pTag[1])) {
      return null;
    }
    const eTag = parsed.tags.find((t) => Array.isArray(t) && t[0] === "e" && typeof t[1] === "string");
    const aTag = parsed.tags.find((t) => Array.isArray(t) && t[0] === "a" && typeof t[1] === "string");
    const kTag = parsed.tags.find((t) => Array.isArray(t) && t[0] === "k" && typeof t[1] === "string");
    const rawRelays = parsed.tags
      .filter((t) => Array.isArray(t) && t[0] === "relays")
      .flatMap((t) => t.slice(1));
    return {
      senderPubkey: parsed.pubkey,
      senderNpub: encodeNpub(parsed.pubkey),
      recipientPubkey: pTag[1],
      relays: sanitizeRelayList(rawRelays, chain),
      comment: typeof parsed.content === "string" ? parsed.content.trim() : "",
      eventTag: eTag,
      addressTag: aTag,
      kindTag: kTag,
    };
  } catch {
    return null;
  }
}

export interface IBuildZapReceiptParams {
  rawZapRequestJson: string;
  paymentRequest: string;
  preimageHex?: string;
  settleDate?: number;
  privkey: Uint8Array;
  auxRand?: Uint8Array;
}

/**
 * Builds and signs a NIP-57 Kind 9735 Zap Receipt event per NIP-57 Appendix E.
 */
export function buildZapReceipt({
  rawZapRequestJson,
  paymentRequest,
  preimageHex,
  settleDate,
  privkey,
  auxRand,
}: IBuildZapReceiptParams): INostrEvent {
  const parsed = JSON.parse(rawZapRequestJson) as INostrEvent;
  if (!parsed || parsed.kind !== 9734 || !Array.isArray(parsed.tags)) {
    throw new Error("Invalid stored zap request");
  }

  const pTag = parsed.tags.find((t) => t[0] === "p" && typeof t[1] === "string");
  if (!pTag) {
    throw new Error("Stored zap request missing p tag");
  }
  const eTag = parsed.tags.find((t) => t[0] === "e" && typeof t[1] === "string");
  const aTag = parsed.tags.find((t) => t[0] === "a" && typeof t[1] === "string");
  const kTag = parsed.tags.find((t) => t[0] === "k" && typeof t[1] === "string");

  const tags: string[][] = [
    ["p", pTag[1]],
    ["P", parsed.pubkey],
  ];
  if (eTag) {
    tags.push(["e", eTag[1]]);
  }
  if (aTag) {
    tags.push(["a", aTag[1]]);
  }
  if (kTag) {
    tags.push(["k", kTag[1]]);
  }
  tags.push(["bolt11", paymentRequest]);
  tags.push(["description", rawZapRequestJson]);
  if (preimageHex && HEX_64_RE.test(preimageHex.toLowerCase()) && !/^0+$/.test(preimageHex)) {
    tags.push(["preimage", preimageHex.toLowerCase()]);
  }

  const createdAt =
    typeof settleDate === "number" && Number.isSafeInteger(settleDate) && settleDate > 0
      ? settleDate
      : Math.floor(Date.now() / 1000);

  return signEvent(
    {
      pubkey: getPublicKeyHex(privkey),
      created_at: createdAt,
      kind: 9735,
      tags,
      content: "",
    },
    privkey,
    auxRand,
  );
}

export interface IMinimalWebSocket {
  onopen: ((event?: any) => void) | null;
  onmessage: ((event: { data: any }) => void) | null;
  onerror: ((event?: any) => void) | null;
  onclose: ((event?: any) => void) | null;
  send(data: string): void;
  close(): void;
}

export type WebSocketConstructor = new (url: string) => IMinimalWebSocket;

function publishToSingleRelay(
  relay: string,
  receipt: INostrEvent,
  timeoutMs: number,
  WebSocketCtor: WebSocketConstructor,
): Promise<IRelayPublishResult> {
  return new Promise((resolve) => {
    let settled = false;
    let ws: IMinimalWebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (ok: boolean, message: string) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        try {
          ws.close();
        } catch {
          // Ignore close errors during cleanup.
        }
        ws = null;
      }
      resolve({ relay, ok, message });
    };

    timer = setTimeout(() => {
      finish(false, `Timed out after ${timeoutMs}ms`);
    }, timeoutMs);

    try {
      ws = new WebSocketCtor(relay);
    } catch (error: any) {
      finish(false, error?.message ?? "Failed to open WebSocket");
      return;
    }

    ws.onopen = () => {
      try {
        ws?.send(JSON.stringify(["EVENT", receipt]));
      } catch (error: any) {
        finish(false, error?.message ?? "Failed to send EVENT");
      }
    };

    ws.onmessage = (event) => {
      try {
        const raw = typeof event.data === "string" ? event.data : String(event.data ?? "");
        const msg = JSON.parse(raw);
        if (Array.isArray(msg) && msg[0] === "OK" && msg[1] === receipt.id) {
          finish(msg[2] === true, typeof msg[3] === "string" ? msg[3] : "");
        }
      } catch {
        // Ignore unrelated or malformed relay frames until OK/timeout.
      }
    };

    ws.onerror = (event) => {
      finish(false, event?.message ?? "WebSocket error");
    };

    ws.onclose = () => {
      finish(false, "WebSocket closed before OK");
    };
  });
}

/**
 * Publishes a signed Kind 9735 Zap Receipt to the given relays using ephemeral
 * short-lived WebSockets that close immediately once each relay replies OK or
 * times out.
 */
export async function publishZapReceiptToRelays(
  receipt: INostrEvent,
  relays: string[],
  options?: {
    timeoutMs?: number;
    WebSocketImpl?: WebSocketConstructor;
  },
): Promise<IPublishZapReceiptResult> {
  if (relays.length === 0) {
    return { published: false, results: [] };
  }

  const WebSocketCtor =
    options?.WebSocketImpl ?? ((globalThis as any).WebSocket as WebSocketConstructor | undefined);
  if (!WebSocketCtor) {
    return {
      published: false,
      results: relays.map((relay) => ({
        relay,
        ok: false,
        message: "WebSocket is not available",
      })),
    };
  }

  const timeoutMs = options?.timeoutMs ?? DEFAULT_RELAY_PUBLISH_TIMEOUT_MS;
  const results = await Promise.all(
    relays.map((relay) => publishToSingleRelay(relay, receipt, timeoutMs, WebSocketCtor)),
  );
  return {
    published: results.some((r) => r.ok),
    results,
  };
}
