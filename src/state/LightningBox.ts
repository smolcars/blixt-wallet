import { Action, action, Thunk, thunk } from "easy-peasy";
import { CONSTANTS, JSHash } from "react-native-hash";
import {
  lookupInvoice,
  newAddress,
  sendCustomMessage,
  signMessage,
  subscribeCustomMessages,
} from "react-native-turbo-lnd";
import { AddressType } from "react-native-turbo-lnd/protos/lightning_pb";

import { IStoreModel } from "./index";
import {
  ILNUrlPayRequestMetadata,
  ILNUrlPayResponse,
  ILNUrlPayResponseError,
  ILNUrlOnchainPayResponse,
} from "./LNURL";
import { isLndStreamClosed } from "../utils/lndmobile";
import {
  bytesToHexString,
  hexToUint8Array,
  stringToUint8Array,
  uint8ArrayToUnicodeString,
  unicodeStringToUint8Array,
} from "../utils";
import { Chain } from "../utils/build";
import { generateSecureRandom } from "../lndmobile/index";
import {
  getNostrZapperPrivkey,
  removeNostrZapperPrivkey,
  setNostrZapperPrivkey,
} from "../storage/keystore";
import {
  NOSTR_ZAPPER_DERIVATION_PHRASE,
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
import {
  lightningBoxPayRequest,
  onchainPayResponse,
  parsePayCallback,
} from "../utils/lightning-box-pay";
import {
  canIssueAddress,
  saveOnchainRequest,
  withAddressLock,
} from "../storage/database/lnurl-pay-onchain";
import logger from "./../utils/log";
const log = logger("LightningBox");

const LnurlPayRequestLNP2PType = 32768 + 691;

// A custom message can come from any connected peer. Only the configured
// Lightning Box may request new wallet addresses.
async function relayPubkey(server: string): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(`${server}/getInfo`, {
      signal: controller.signal as RequestInit["signal"],
    });
    if (!response.ok) throw new Error("Lightning Box unavailable");
    const { identityPubkey } = (await response.json()) as { identityPubkey: string };
    return identityPubkey.toLowerCase();
  } finally {
    clearTimeout(timeout);
  }
}

interface ILnurlPayForwardP2PMessage {
  id: number;
  request: "LNURLPAY_REQUEST1" | "LNURLPAY_REQUEST2";
  data: Record<string, unknown> | null;
  metadata?: { lightningAddress?: string; supportsPaymentOptions?: boolean };
}

export interface IPublishZapReceiptPayload {
  rHash: string;
  rawZapRequestJson: string;
  paymentRequest: string;
  preimageHex?: string;
  settleDate?: number;
}

// Cached in memory so LNURLPAY_REQUEST1/2 do not re-hit keystore or LND on every request.
let cachedZapperKey: { mode: "derived" | "custom"; privkey: Uint8Array; pubkey: string } | null =
  null;
let signerGeneration = 0;
const publishingZapReceipts = new Map<string, Promise<boolean>>();

async function loadZapperKeypair(
  mode: "derived" | "custom",
  generation: number,
): Promise<{
  privkey: Uint8Array;
  pubkey: string;
  effectiveMode: "derived" | "custom";
}> {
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

export interface ILightningBoxModel {
  nostrPubkey: string | null;
  setNostrPubkey: Action<ILightningBoxModel, string | null>;

  initialize: Thunk<ILightningBoxModel, void, any, IStoreModel>;
  refreshNostrZapperKey: Thunk<ILightningBoxModel, void, any, IStoreModel, Promise<string | null>>;
  saveCustomNostrZapperNsec: Thunk<ILightningBoxModel, string, any, IStoreModel, Promise<string>>;
  useDerivedNostrZapperKey: Thunk<ILightningBoxModel, void, any, IStoreModel, Promise<string | null>>;
  publishZapReceipt: Thunk<
    ILightningBoxModel,
    IPublishZapReceiptPayload,
    any,
    IStoreModel,
    Promise<boolean>
  >;
  retryPendingZapReceipts: Thunk<ILightningBoxModel, void, any, IStoreModel>;

  subscribeCustomMessages: Thunk<ILightningBoxModel, void, any, IStoreModel>;
}

export const lightningBox: ILightningBoxModel = {
  nostrPubkey: null,

  setNostrPubkey: action((state, payload) => {
    state.nostrPubkey = payload;
  }),

  initialize: thunk(async (actions, _, { getStoreState }) => {
    log.i("Initializing Lightning Box subsystem");
    if (getStoreState().settings.lightningBoxNostrZapsEnabled) {
      await actions.refreshNostrZapperKey();
    }
    await actions.subscribeCustomMessages();
    // Retry any settled zaps whose receipt publishing previously failed or was interrupted.
    actions.retryPendingZapReceipts().catch((error: any) => {
      log.w("Failed retrying pending zap receipts", [error?.message ?? error]);
    });
  }),

  refreshNostrZapperKey: thunk(async (actions, _, { getState, getStoreState }) => {
    const generation = ++signerGeneration;
    try {
      cachedZapperKey = null;
      const mode = getStoreState().settings.lightningBoxNostrZapperMode;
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
    }
  }),

  saveCustomNostrZapperNsec: thunk(async (actions, nsecInput, { getStoreActions }) => {
    const privkey = decodeNsec(nsecInput);
    const normalizedNsec = encodeNsec(privkey);
    const pubkey = getPublicKeyHex(privkey);
    const generation = ++signerGeneration;

    await setNostrZapperPrivkey(normalizedNsec);
    await getStoreActions().settings.changeLightningBoxNostrZapperMode("custom");
    if (generation === signerGeneration) {
      cachedZapperKey = { mode: "custom", privkey, pubkey };
      actions.setNostrPubkey(pubkey);
    }
    return pubkey;
  }),

  useDerivedNostrZapperKey: thunk(async (actions, _, { getStoreActions }) => {
    ++signerGeneration;
    cachedZapperKey = null;
    await removeNostrZapperPrivkey();
    await getStoreActions().settings.changeLightningBoxNostrZapperMode("derived");
    return await actions.refreshNostrZapperKey();
  }),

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

    const publishPromise = (async () => {
      try {
        const metadata = extractZapRequestMetadata(rawZapRequestJson, Chain);
        if (!metadata || metadata.relays.length === 0) {
          log.w("Cannot publish zap receipt: no valid relays in zap request", [rHash]);
          if (existingTx) {
            await getStoreActions().transaction.syncTransaction({
              ...existingTx,
              nostrZapReceiptStatus: "FAILED",
            });
          }
          return false;
        }

        let settleDate = payload.settleDate;
        if (!settleDate || settleDate <= 0) {
          try {
            const invoice = await lookupInvoice({ rHash: hexToUint8Array(rHash) });
            if (invoice.settleDate && Number(invoice.settleDate) > 0) {
              settleDate = Number(invoice.settleDate);
            }
          } catch (lookupError: any) {
            log.w("Failed looking up invoice settleDate for zap receipt", [
              lookupError?.message ?? lookupError,
            ]);
          }
        }
        if ((!settleDate || settleDate <= 0) && existingTx?.date && Number(existingTx.date) > 0) {
          settleDate = Number(existingTx.date);
        }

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

        const latestTx = getStoreState().transaction.getTransactionByRHash(rHash) ?? existingTx;
        if (latestTx) {
          await getStoreActions().transaction.syncTransaction({
            ...latestTx,
            nostrZapRequest: latestTx.nostrZapRequest ?? rawZapRequestJson,
            nostrZapReceiptStatus: result.published ? "PUBLISHED" : "FAILED",
          });
        }

        return result.published;
      } catch (error: any) {
        log.e("Error publishing NIP-57 zap receipt", [error?.message ?? error]);
        const latestTx = getStoreState().transaction.getTransactionByRHash(rHash) ?? existingTx;
        if (latestTx) {
          await getStoreActions().transaction.syncTransaction({
            ...latestTx,
            nostrZapReceiptStatus: "FAILED",
          });
        }
        return false;
      } finally {
        publishingZapReceipts.delete(rHash);
      }
    })();

    publishingZapReceipts.set(rHash, publishPromise);
    return await publishPromise;
  }),

  retryPendingZapReceipts: thunk(async (actions, _, { getStoreState }) => {
    const transactions = getStoreState().transaction.transactions;
    for (const tx of transactions) {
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

  subscribeCustomMessages: thunk(async (actions, _2, { getState, getStoreActions, getStoreState }) => {
    let relay: { server: string; pubkey: Promise<string> } | undefined;
    async function isRelay(peer: Uint8Array) {
      const { lightningBoxServer: server, lightningBoxAddress } = getStoreState().settings;
      if (!server || !lightningBoxAddress) return false;
      if (relay?.server !== server) {
        relay = { server, pubkey: relayPubkey(server) };
      }
      try {
        return bytesToHexString(peer) === (await relay.pubkey);
      } catch {
        relay = undefined;
        return false;
      }
    }

    async function callback(
      data: Record<string, unknown>,
      metadata: string,
      identifier?: string,
    ): Promise<ILNUrlPayResponse | ILNUrlOnchainPayResponse | ILNUrlPayResponseError> {
      const payment = parsePayCallback(data, getStoreState().channel.remoteBalance);
      if ("status" in payment) return payment;
      const { msat, payerData, comment, rawPayerData } = payment;

      const hasNostr = data.nostr !== undefined && data.nostr !== "";
      if (hasNostr) {
        if (typeof data.nostr !== "string") {
          return { status: "ERROR", reason: "Invalid Nostr zap request." };
        }
        if (payment.option !== "lightning") {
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

        const zapperPubkey = getState().nostrPubkey ?? (await actions.refreshNostrZapperKey());
        if (!zapperPubkey) {
          return { status: "ERROR", reason: "Nostr zapper key is not available." };
        }

        let validatedZap;
        try {
          validatedZap = validateZapRequest(data.nostr, {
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
        const description = validatedZap.comment || "Nostr Zap";

        const { paymentRequest } = await getStoreActions().receive.addInvoice({
          description,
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
        return {
          pr: paymentRequest,
          routes: [],
          successAction: null,
          ...(data.paymentOption === "lightning" && { paymentOption: "lightning" }),
        };
      }

      // LUD-18 covers the original JSON bytes, including whitespace and field order.
      const descHash = await JSHash(metadata + rawPayerData, CONSTANTS.HashAlgorithms.sha256);

      if (payment.option === "onchain") {
        return withAddressLock(async () => {
          const { db, onChain } = getStoreState();
          if (!db || !(await canIssueAddress(db, onChain.transactions))) {
            return { status: "ERROR", reason: "Unsupported paymentOption" } as const;
          }

          const { address } = await newAddress({ type: AddressType.TAPROOT_PUBKEY });
          if (!address) throw new Error("No address returned");
          const sat = msat / 1000;
          await saveOnchainRequest(db, {
            address,
            amountSat: String(sat),
            descriptionHash: descHash,
            lightningAddress: identifier,
            comment,
            lud18PayerData: payerData,
          });
          return onchainPayResponse(address, sat);
        });
      }

      const { paymentRequest } = await getStoreActions().receive.addInvoice({
        description: comment ?? "Lightning Box",
        msat,
        skipNameDesc: true,
        tmpData: {
          payer: null,
          type: "LIGHTNINGBOX_FORWARD",
          website: (payerData?.identifier || payerData?.email)?.split("@")[1] ?? null,
          lightningBox: { descHash: hexToUint8Array(descHash), payerData },
        },
      });
      return {
        pr: paymentRequest,
        routes: [],
        successAction: null,
        ...(data.paymentOption === "lightning" && { paymentOption: "lightning" }),
      };
    }

    subscribeCustomMessages(
      {},
      async (customMessage) => {
        if (customMessage.type !== LnurlPayRequestLNP2PType) return;
        try {
          const payload = JSON.parse(
            uint8ArrayToUnicodeString(customMessage.data),
          ) as ILnurlPayForwardP2PMessage;
          if (payload.request !== "LNURLPAY_REQUEST1" && payload.request !== "LNURLPAY_REQUEST2") {
            return;
          }

          const { settings, channel, db, onChain } = getStoreState();
          const { lightningBoxProfile, lightningBoxAddress, lightningBoxNostrZapsEnabled } =
            settings;
          const { message, longDescription, picture } = lightningBoxProfile;
          const identifier =
            typeof payload.metadata?.lightningAddress === "string"
              ? payload.metadata.lightningAddress
              : undefined;
          const metadata: ILNUrlPayRequestMetadata = [["text/plain", message]];
          if (longDescription) {
            metadata.push(["text/long-desc", longDescription]);
          }
          if (identifier) {
            metadata.push(["text/identifier", identifier]);
            if (picture && identifier.toLowerCase() === lightningBoxAddress.toLowerCase()) {
              metadata.push([picture.type, picture.data]);
            }
          }
          const metadataStr = JSON.stringify(metadata);
          const supportsOptions = payload.metadata?.supportsPaymentOptions === true;
          let data;
          if (payload.request === "LNURLPAY_REQUEST1") {
            const available =
              supportsOptions &&
              !!db &&
              (await isRelay(customMessage.peer)) &&
              (await canIssueAddress(db, onChain.transactions).catch(() => false));
            let nostrFields: { allowsNostr: true; nostrPubkey: string } | undefined;
            if (lightningBoxNostrZapsEnabled) {
              const pubkey = getState().nostrPubkey ?? (await actions.refreshNostrZapperKey());
              if (pubkey) {
                nostrFields = {
                  allowsNostr: true,
                  nostrPubkey: pubkey,
                };
              }
            }
            data = {
              ...lightningBoxPayRequest(
                metadataStr,
                channel.remoteBalance,
                supportsOptions,
                available,
              ),
              ...nostrFields,
            };
          } else if (
            payload.data?.paymentOption === "onchain" &&
            (!supportsOptions || !(await isRelay(customMessage.peer)))
          ) {
            data = { status: "ERROR", reason: "Unsupported paymentOption" };
          } else {
            data = await callback(payload.data ?? {}, metadataStr, identifier).catch(() => {
              log.w("Failed to create Lightning Box payment request");
              return { status: "ERROR", reason: "Unable to create payment request" };
            });
          }

          const response = { id: payload.id, request: `${payload.request}_RESPONSE`, data };
          await sendCustomMessage({
            data: unicodeStringToUint8Array(JSON.stringify(response)),
            peer: customMessage.peer,
            type: LnurlPayRequestLNP2PType,
          });
        } catch (error: any) {
          log.e("Error processing custom message", [error.message]);
        }
      },
      (err) => {
        if (isLndStreamClosed(err)) {
          return;
        }
        log.w("An error occurred subscribing to custom messages", [err]);
      },
    );
  }),
};
