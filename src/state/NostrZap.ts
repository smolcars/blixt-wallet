import { Action, action, Thunk, thunk } from "easy-peasy";
import { lookupInvoice, signMessage } from "react-native-turbo-lnd";

import { IStoreModel } from "./index";
import type { ILNUrlPayResponse, ILNUrlPayResponseError } from "./LNURL";
import { bytesToHexString, hexToUint8Array, stringToUint8Array } from "../utils";
import { Chain } from "../utils/build";
import { generateSecureRandom } from "../lndmobile/index";
import {
  getNostrZapperPrivkey,
  removeNostrZapperPrivkey,
  setNostrZapperPrivkey,
} from "../storage/keystore";
import { lightningPayResponse } from "../utils/lightning-box-pay";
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
} from "../utils/nostr";
import logger from "./../utils/log";

const log = logger("NostrZap");

// Cached in memory so LNURLPAY_REQUEST1/2 do not re-hit keystore or LND on every request.
let cachedZapperKey: { mode: NostrZapperMode; privkey: Uint8Array; pubkey: string } | null = null;
let signerGeneration = 0;
let inFlightRefresh: { mode: NostrZapperMode; generation: number; promise: Promise<string | null> } | null =
  null;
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

export interface ICreateZapInvoicePayload {
  rawNostr: unknown;
  msat: number;
  paymentOption: "lightning" | "onchain";
  requestedPaymentOption?: unknown;
}

export interface IPublishZapReceiptPayload {
  rHash: string;
  rawZapRequestJson: string;
  paymentRequest: string;
  preimageHex?: string;
  settleDate?: number;
}

export interface INostrZapModel {
  nostrPubkey: string | null;
  setNostrPubkey: Action<INostrZapModel, string | null>;

  initialize: Thunk<INostrZapModel, void, any, IStoreModel>;
  getActiveZapperPubkey: Thunk<INostrZapModel, void, any, IStoreModel, Promise<string | null>>;
  refreshZapperKey: Thunk<INostrZapModel, void, any, IStoreModel, Promise<string | null>>;
  saveCustomZapperNsec: Thunk<INostrZapModel, string, any, IStoreModel, Promise<string>>;
  useDerivedZapperKey: Thunk<INostrZapModel, void, any, IStoreModel, Promise<string | null>>;
  createZapInvoice: Thunk<
    INostrZapModel,
    ICreateZapInvoicePayload,
    any,
    IStoreModel,
    Promise<ILNUrlPayResponse | ILNUrlPayResponseError>
  >;
  publishZapReceipt: Thunk<
    INostrZapModel,
    IPublishZapReceiptPayload,
    any,
    IStoreModel,
    Promise<boolean>
  >;
  retryPendingZapReceipts: Thunk<INostrZapModel, void, any, IStoreModel>;
}

export const nostrZap: INostrZapModel = {
  nostrPubkey: null,

  setNostrPubkey: action((state, payload) => {
    state.nostrPubkey = payload;
  }),

  initialize: thunk(async (actions, _, { getStoreState }) => {
    log.i("Initializing Nostr Zap subsystem");
    if (getStoreState().settings.lightningBoxNostrZapsEnabled) {
      await actions.refreshZapperKey();
    }
    // Retry any settled zaps whose receipt publishing previously failed or was interrupted.
    actions.retryPendingZapReceipts().catch((error: any) => {
      log.w("Failed retrying pending zap receipts", [error?.message ?? error]);
    });
  }),

  getActiveZapperPubkey: thunk(async (actions, _, { getState, getStoreState }) => {
    if (!getStoreState().settings.lightningBoxNostrZapsEnabled) {
      return null;
    }
    return getState().nostrPubkey ?? (await actions.refreshZapperKey());
  }),

  refreshZapperKey: thunk(async (actions, _, { getState, getStoreState }) => {
    const mode = getStoreState().settings.lightningBoxNostrZapperMode;
    if (
      inFlightRefresh &&
      inFlightRefresh.mode === mode &&
      inFlightRefresh.generation === signerGeneration
    ) {
      return await inFlightRefresh.promise;
    }

    const generation = ++signerGeneration;
    const promise = (async () => {
      try {
        cachedZapperKey = null;
        const { pubkey } = await loadZapperKeypair(mode, generation);
        if (generation !== signerGeneration) {
          return getState().nostrPubkey;
        }
        actions.setNostrPubkey(pubkey);
        return pubkey;
      } catch (error: any) {
        log.e("Failed to load Nostr zapper key", [error?.message ?? error]);
        if (generation === signerGeneration) {
          actions.setNostrPubkey(null);
        }
        return null;
      } finally {
        if (inFlightRefresh?.generation === generation) {
          inFlightRefresh = null;
        }
      }
    })();

    inFlightRefresh = { mode, generation, promise };
    return await promise;
  }),

  saveCustomZapperNsec: thunk(async (actions, nsecInput, { getStoreActions }) => {
    const privkey = decodeNsec(nsecInput);
    const normalizedNsec = encodeNsec(privkey);
    const pubkey = getPublicKeyHex(privkey);
    const generation = ++signerGeneration;
    inFlightRefresh = null;

    await setNostrZapperPrivkey(normalizedNsec);
    await getStoreActions().settings.changeLightningBoxNostrZapperMode("custom");
    if (generation === signerGeneration) {
      cachedZapperKey = { mode: "custom", privkey, pubkey };
      actions.setNostrPubkey(pubkey);
    }
    return pubkey;
  }),

  useDerivedZapperKey: thunk(async (actions, _, { getStoreActions }) => {
    ++signerGeneration;
    inFlightRefresh = null;
    cachedZapperKey = null;
    await removeNostrZapperPrivkey();
    await getStoreActions().settings.changeLightningBoxNostrZapperMode("derived");
    return await actions.refreshZapperKey();
  }),

  createZapInvoice: thunk(
    async (
      actions,
      payload,
      { getStoreState, getStoreActions },
    ): Promise<ILNUrlPayResponse | ILNUrlPayResponseError> => {
    const { rawNostr, msat, paymentOption, requestedPaymentOption } = payload;

    if (typeof rawNostr !== "string") {
      return { status: "ERROR", reason: "Invalid Nostr zap request." };
    }
    if (paymentOption !== "lightning") {
      return {
        status: "ERROR",
        reason: "Nostr zaps are only supported for Lightning payments.",
      };
    }
    if (!getStoreState().settings.lightningBoxNostrZapsEnabled) {
      return {
        status: "ERROR",
        reason: "Nostr zaps are not enabled for this Lightning Address.",
      };
    }

    const zapperPubkey = await actions.getActiveZapperPubkey();
    if (!zapperPubkey) {
      return { status: "ERROR", reason: "Nostr zapper key is not available." };
    }

    let validatedZap;
    try {
      validatedZap = validateZapRequest(rawNostr, {
        amountMsat: msat,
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
    const { paymentRequest } = await getStoreActions().receive.addInvoice({
      description: validatedZap.comment || "Nostr Zap",
      msat,
      skipNameDesc: true,
      tmpData: {
        payer: null,
        type: "LIGHTNINGBOX_FORWARD",
        website: null,
        lightningBox: {
          descHash: hexToUint8Array(descHashHex),
          nostrZapRequest: validatedZap.rawJson,
        },
      },
    });
    return lightningPayResponse(paymentRequest, requestedPaymentOption);
  },
  ),

  publishZapReceipt: thunk(async (actions, payload, { getStoreState, getStoreActions }) => {
    const { rHash, rawZapRequestJson, paymentRequest, preimageHex } = payload;

    const inFlight = publishingZapReceipts.get(rHash);
    if (inFlight) {
      log.d("Zap receipt publish already in progress, awaiting result", [rHash]);
      return await inFlight;
    }
    const existingTx = getStoreState().transaction.getTransactionByRHash(rHash);
    if (existingTx?.nostrZapReceiptStatus === "PUBLISHED") {
      return true;
    }

    const updateStatus = async (status: "PUBLISHED" | "FAILED") => {
      const latestTx = getStoreState().transaction.getTransactionByRHash(rHash) ?? existingTx;
      if (latestTx) {
        await getStoreActions().transaction.syncTransaction({
          ...latestTx,
          nostrZapRequest: latestTx.nostrZapRequest ?? rawZapRequestJson,
          nostrZapReceiptStatus: status,
        });
      }
    };

    const publishPromise = (async () => {
      try {
        const metadata = extractZapRequestMetadata(rawZapRequestJson, Chain);
        if (!metadata || metadata.relays.length === 0) {
          log.w("Cannot publish zap receipt: no valid relays in zap request", [rHash]);
          await updateStatus("FAILED");
          return false;
        }

        const settleDate = await resolveZapSettleDate(
          rHash,
          payload.settleDate,
          existingTx?.date ? Number(existingTx.date) : undefined,
        );

        const generation = signerGeneration;
        const mode = getStoreState().settings.lightningBoxNostrZapperMode;
        const { privkey, pubkey } = await loadZapperKeypair(mode, generation);
        if (generation === signerGeneration) {
          actions.setNostrPubkey(pubkey);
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

        await updateStatus(result.published ? "PUBLISHED" : "FAILED");
        return result.published;
      } catch (error: any) {
        log.e("Error publishing NIP-57 zap receipt", [error?.message ?? error]);
        await updateStatus("FAILED");
        return false;
      } finally {
        publishingZapReceipts.delete(rHash);
      }
    })();

    publishingZapReceipts.set(rHash, publishPromise);
    return await publishPromise;
  }),

  retryPendingZapReceipts: thunk(async (actions, _, { getStoreState }) => {
    for (const tx of getStoreState().transaction.transactions) {
      if (
        tx.status === "SETTLED" &&
        tx.nostrZapRequest &&
        (tx.nostrZapReceiptStatus === "PENDING" || tx.nostrZapReceiptStatus === "FAILED")
      ) {
        await actions.publishZapReceipt({
          rHash: tx.rHash,
          rawZapRequestJson: tx.nostrZapRequest,
          paymentRequest: tx.paymentRequest,
          preimageHex: bytesToHexString(tx.preimage),
        });
      }
    }
  }),
};
