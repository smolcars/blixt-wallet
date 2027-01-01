import { lookupInvoice, signMessage } from "react-native-turbo-lnd";

import type { ILNUrlPayResponseError } from "../state/LNURL";
import { hexToUint8Array, stringToUint8Array } from "./index";
import { Chain } from "./build";
import { generateSecureRandom } from "../lndmobile/index";
import {
  getNostrZapperPrivkey,
  removeNostrZapperPrivkey,
  setNostrZapperPrivkey,
} from "../storage/keystore";
import {
  NOSTR_ZAPPER_DERIVATION_PHRASE,
  NostrZapperMode,
  buildZapReceipt,
  computeDescriptionHashHex,
  decodeNsec,
  deriveZapperPrivateKeyFromSignature,
  encodeNsec,
  extractZapRequestMetadata,
  getPublicKeyHex,
  publishZapReceiptToRelays,
  validateZapRequest,
} from "./nostr";
import logger from "./log";

const log = logger("LightningBoxZaps");

// Cached in memory so LNURLPAY_REQUEST1/2 do not re-hit keystore or LND on every request.
let cachedZapperKey: { mode: NostrZapperMode; privkey: Uint8Array; pubkey: string } | null = null;
let signerGeneration = 0;
const publishingZapReceipts = new Map<string, Promise<boolean>>();

async function loadZapperKeypair(
  mode: NostrZapperMode,
  generation: number,
): Promise<{ privkey: Uint8Array; pubkey: string; effectiveMode: NostrZapperMode }> {
  if (cachedZapperKey && cachedZapperKey.mode === mode) {
    return {
      privkey: cachedZapperKey.privkey,
      pubkey: cachedZapperKey.pubkey,
      effectiveMode: cachedZapperKey.mode,
    };
  }

  if (mode === "custom") {
    const storedNsec = await getNostrZapperPrivkey();
    if (storedNsec) {
      const privkey = decodeNsec(storedNsec);
      const pubkey = getPublicKeyHex(privkey);
      if (generation === signerGeneration) {
        cachedZapperKey = { mode: "custom", privkey, pubkey };
      }
      return { privkey, pubkey, effectiveMode: "custom" };
    }
    log.w(
      "Custom Nostr zapper mode selected, but no nsec found in keystore; falling back to derived key",
    );
  }

  const signature = await signMessage({
    msg: stringToUint8Array(NOSTR_ZAPPER_DERIVATION_PHRASE),
  });
  const privkey = deriveZapperPrivateKeyFromSignature(signature.signature);
  const pubkey = getPublicKeyHex(privkey);
  if (generation === signerGeneration) {
    cachedZapperKey = { mode: "derived", privkey, pubkey };
  }
  return { privkey, pubkey, effectiveMode: "derived" };
}

export async function refreshZapperKeypair(
  mode: NostrZapperMode,
  onPubkey: (pubkey: string | null) => void,
  getCurrentPubkey: () => string | null,
): Promise<string | null> {
  const generation = ++signerGeneration;
  try {
    cachedZapperKey = null;
    const { pubkey } = await loadZapperKeypair(mode, generation);
    if (generation !== signerGeneration) {
      return getCurrentPubkey();
    }
    onPubkey(pubkey);
    return pubkey;
  } catch (error: any) {
    log.e("Failed to load Nostr zapper key", [error?.message ?? error]);
    if (generation === signerGeneration) {
      onPubkey(null);
    }
    return null;
  }
}

export async function saveCustomZapperKey(
  nsecInput: string,
  persistMode: () => Promise<void>,
  onPubkey: (pubkey: string) => void,
): Promise<string> {
  const privkey = decodeNsec(nsecInput);
  const normalizedNsec = encodeNsec(privkey);
  const pubkey = getPublicKeyHex(privkey);
  const generation = ++signerGeneration;

  await setNostrZapperPrivkey(normalizedNsec);
  await persistMode();
  if (generation === signerGeneration) {
    cachedZapperKey = { mode: "custom", privkey, pubkey };
    onPubkey(pubkey);
  }
  return pubkey;
}

export async function clearCustomZapperKey(persistMode: () => Promise<void>): Promise<void> {
  ++signerGeneration;
  cachedZapperKey = null;
  await removeNostrZapperPrivkey();
  await persistMode();
}

export interface IPreparedZapInvoice {
  description: string;
  descHash: Uint8Array;
  rawZapRequestJson: string;
}

export function prepareZapInvoice({
  rawNostr,
  amountMsat,
  paymentOption,
  zapsEnabled,
  zapperPubkey,
}: {
  rawNostr: unknown;
  amountMsat: number;
  paymentOption: "lightning" | "onchain";
  zapsEnabled: boolean;
  zapperPubkey: string | null;
}): IPreparedZapInvoice | ILNUrlPayResponseError {
  if (typeof rawNostr !== "string") {
    return { status: "ERROR", reason: "Invalid Nostr zap request." };
  }
  if (paymentOption !== "lightning") {
    return {
      status: "ERROR",
      reason: "Nostr zaps are only supported for Lightning payments.",
    };
  }
  if (!zapsEnabled) {
    return {
      status: "ERROR",
      reason: "Nostr zaps are not enabled for this Lightning Address.",
    };
  }
  if (!zapperPubkey) {
    return { status: "ERROR", reason: "Nostr zapper key is not available." };
  }

  let validatedZap;
  try {
    validatedZap = validateZapRequest(rawNostr, {
      amountMsat,
      zapperPubkeyHex: zapperPubkey,
      chain: Chain,
    });
  } catch (error: any) {
    log.w("Invalid NIP-57 zap request", [error?.message]);
    return {
      status: "ERROR",
      reason: error?.message ?? "Invalid Nostr zap request.",
    };
  }

  // Per NIP-57 step 6, description_hash MUST be SHA-256 of the raw zap request JSON only.
  const descHashHex = computeDescriptionHashHex(validatedZap.rawJson);
  return {
    description: validatedZap.comment || "Nostr Zap",
    descHash: hexToUint8Array(descHashHex),
    rawZapRequestJson: validatedZap.rawJson,
  };
}

async function resolveZapSettleDate(
  rHash: string,
  explicitSettleDate?: number,
  fallbackDate?: number,
): Promise<number | undefined> {
  if (explicitSettleDate && explicitSettleDate > 0) {
    return explicitSettleDate;
  }
  try {
    const invoice = await lookupInvoice({ rHash: hexToUint8Array(rHash) });
    if (invoice.settleDate && Number(invoice.settleDate) > 0) {
      return Number(invoice.settleDate);
    }
  } catch (lookupError: any) {
    log.w("Failed looking up invoice settleDate for zap receipt", [
      lookupError?.message ?? lookupError,
    ]);
  }
  return fallbackDate && fallbackDate > 0 ? fallbackDate : undefined;
}

export interface IPublishZapReceiptOnceParams {
  rHash: string;
  rawZapRequestJson: string;
  paymentRequest: string;
  preimageHex?: string;
  settleDate?: number;
  fallbackDate?: number;
  zapperMode: NostrZapperMode;
  onPubkeyLoaded: (pubkey: string) => void;
  onStatusChange: (status: "PUBLISHED" | "FAILED") => Promise<void>;
}

export async function publishZapReceiptOnce(
  params: IPublishZapReceiptOnceParams,
): Promise<boolean> {
  const {
    rHash,
    rawZapRequestJson,
    paymentRequest,
    preimageHex,
    settleDate: explicitSettleDate,
    fallbackDate,
    zapperMode,
    onPubkeyLoaded,
    onStatusChange,
  } = params;

  const inFlight = publishingZapReceipts.get(rHash);
  if (inFlight) {
    log.d("Zap receipt publish already in progress, awaiting result", [rHash]);
    return await inFlight;
  }

  const publishPromise = (async () => {
    try {
      const metadata = extractZapRequestMetadata(rawZapRequestJson, Chain);
      if (!metadata || metadata.relays.length === 0) {
        log.w("Cannot publish zap receipt: no valid relays in zap request", [rHash]);
        await onStatusChange("FAILED");
        return false;
      }

      const settleDate = await resolveZapSettleDate(rHash, explicitSettleDate, fallbackDate);

      const generation = signerGeneration;
      const { privkey, pubkey } = await loadZapperKeypair(zapperMode, generation);
      if (generation === signerGeneration) {
        onPubkeyLoaded(pubkey);
      }

      const auxRand = await generateSecureRandom(32);
      const receipt = buildZapReceipt({
        rawZapRequestJson,
        paymentRequest,
        preimageHex,
        settleDate,
        privkey,
        auxRand,
      });

      log.i("Publishing NIP-57 zap receipt", [receipt.id, metadata.relays]);
      const result = await publishZapReceiptToRelays(receipt, metadata.relays);
      log.i("Zap receipt publish result", [result]);

      await onStatusChange(result.published ? "PUBLISHED" : "FAILED");
      return result.published;
    } catch (error: any) {
      log.e("Error publishing NIP-57 zap receipt", [error?.message ?? error]);
      await onStatusChange("FAILED");
      return false;
    } finally {
      publishingZapReceipts.delete(rHash);
    }
  })();

  publishingZapReceipts.set(rHash, publishPromise);
  return await publishPromise;
}
