import { Action, action, Thunk, thunk } from "easy-peasy";
import { CONSTANTS, JSHash } from "react-native-hash";

import { IStoreModel } from "./index";
import {
  ILNUrlPayRequest,
  ILNUrlPayRequestMetadata,
  ILNUrlPayRequestPayerData,
  ILNUrlPayResponse,
  ILNUrlPayResponseError,
  ILNUrlPayResponsePayerData,
} from "./LNURL";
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
  sendCustomMessage,
  signMessage,
  subscribeCustomMessages,
} from "react-native-turbo-lnd";

import logger from "./../utils/log";
const log = logger("LightningBox");

const LnurlPayRequestLNP2PType = 32768 + 691;
const PeerSwapMessagesRange = [42069, 42085];
const MIN_SENDABLE_MSAT = 1 * 1000;

interface ILnurlPayForwardP2PMessage {
  id: number;
  request:
    | "LNURLPAY_REQUEST1"
    | "LNURLPAY_REQUEST1_RESPONSE"
    | "LNURLPAY_REQUEST2"
    | "LNURLPAY_REQUEST2_RESPONSE";
  data: any;
  metadata?: { lightningAddress?: string };
}

export interface IPublishZapReceiptPayload {
  rHash: string;
  rawZapRequestJson: string;
  paymentRequest: string;
  preimageHex?: string;
  settleDate?: number;
}

const lnboxPayerDataRequest: ILNUrlPayRequestPayerData = {
  name: { mandatory: false },
  identifier: { mandatory: false },
  email: { mandatory: false },
};

// Cached in memory so LNURLPAY_REQUEST1/2 do not re-hit keystore or LND on every request.
let cachedZapperKey: { mode: "derived" | "custom"; privkey: Uint8Array; pubkey: string } | null =
  null;
const publishingZapReceipts = new Set<string>();

async function loadZapperKeypair(mode: "derived" | "custom"): Promise<{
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
      cachedZapperKey = { mode: "custom", privkey, pubkey };
      return { privkey, pubkey, effectiveMode: "custom" };
    }
    log.w("Custom Nostr zapper mode selected, but no nsec found in keystore; falling back to derived key");
  }

  const signature = await signMessage({
    msg: stringToUint8Array(NOSTR_ZAPPER_DERIVATION_PHRASE),
  });
  const privkey = deriveZapperPrivateKeyFromSignature(signature.signature);
  const pubkey = getPublicKeyHex(privkey);
  cachedZapperKey = { mode: "derived", privkey, pubkey };
  return { privkey, pubkey, effectiveMode: "derived" };
}

async function sendP2PError(peer: Uint8Array, id: number, reason: string) {
  const errorResponse: ILNUrlPayResponseError = {
    status: "ERROR",
    reason,
  };
  const p2pResponse: ILnurlPayForwardP2PMessage = {
    id,
    request: "LNURLPAY_REQUEST2_RESPONSE",
    data: errorResponse,
  };
  await sendCustomMessage({
    data: unicodeStringToUint8Array(JSON.stringify(p2pResponse)),
    peer,
    type: LnurlPayRequestLNP2PType,
  });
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

  refreshNostrZapperKey: thunk(async (actions, _, { getStoreState }) => {
    try {
      cachedZapperKey = null;
      const mode = getStoreState().settings.lightningBoxNostrZapperMode;
      const { pubkey } = await loadZapperKeypair(mode);
      actions.setNostrPubkey(pubkey);
      return pubkey;
    } catch (error: any) {
      log.e("Failed to load Nostr zapper key", [error?.message ?? error]);
      actions.setNostrPubkey(null);
      return null;
    }
  }),

  saveCustomNostrZapperNsec: thunk(async (actions, nsecInput, { getStoreActions }) => {
    const privkey = decodeNsec(nsecInput);
    const normalizedNsec = encodeNsec(privkey);
    const pubkey = getPublicKeyHex(privkey);

    await setNostrZapperPrivkey(normalizedNsec);
    await getStoreActions().settings.changeLightningBoxNostrZapperMode("custom");
    cachedZapperKey = { mode: "custom", privkey, pubkey };
    actions.setNostrPubkey(pubkey);
    return pubkey;
  }),

  useDerivedNostrZapperKey: thunk(async (actions, _, { getStoreActions }) => {
    await removeNostrZapperPrivkey();
    await getStoreActions().settings.changeLightningBoxNostrZapperMode("derived");
    return await actions.refreshNostrZapperKey();
  }),

  publishZapReceipt: thunk(async (actions, payload, { getStoreState, getStoreActions }) => {
    const { rHash, rawZapRequestJson, paymentRequest, preimageHex, settleDate } = payload;

    if (publishingZapReceipts.has(rHash)) {
      log.d("Zap receipt publish already in progress", [rHash]);
      return false;
    }
    const existingTx = getStoreState().transaction.getTransactionByRHash(rHash);
    if (existingTx?.nostrZapReceiptStatus === "PUBLISHED") {
      return true;
    }

    publishingZapReceipts.add(rHash);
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

      const mode = getStoreState().settings.lightningBoxNostrZapperMode;
      const { privkey, pubkey } = await loadZapperKeypair(mode);
      actions.setNostrPubkey(pubkey);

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
          settleDate: Number(tx.date),
        });
      }
    }
  }),

  subscribeCustomMessages: thunk(async (actions, _2, { getState, getStoreActions, getStoreState }) => {
    subscribeCustomMessages(
      {},
      async (customMessage) => {
        try {
          log.i("NEW CUSTOM MESSAGE");
          log.d("customMessage", [customMessage]);

          if (customMessage.type !== LnurlPayRequestLNP2PType) {
            if (
              customMessage.type >= PeerSwapMessagesRange[0] &&
              customMessage.type <= PeerSwapMessagesRange[1]
            ) {
              return;
            }
            log.e(`Unknown custom message type ${customMessage.type}`);
            return;
          }

          const payload = JSON.parse(
            uint8ArrayToUnicodeString(customMessage.data),
          ) as ILnurlPayForwardP2PMessage;
          log.d("payload", [payload]);

          // The invoice description hash must cover exactly the metadata shown to the payer.
          const {
            lightningBoxProfile,
            lightningBoxAddress,
            lightningBoxNostrZapsEnabled,
          } = getStoreState().settings;
          const { message, longDescription, picture } = lightningBoxProfile;
          const identifier = payload.metadata?.lightningAddress;
          const metadata: ILNUrlPayRequestMetadata = [["text/plain", message]];
          if (longDescription) {
            metadata.push(["text/long-desc", longDescription]);
          }
          if (typeof identifier === "string" && identifier) {
            metadata.push(["text/identifier", identifier]);
            if (picture && identifier.toLowerCase() === lightningBoxAddress.toLowerCase()) {
              metadata.push([picture.type, picture.data]);
            }
          }
          const metadataStr = JSON.stringify(metadata);
          const maxSendable = Number(getStoreState().channel.remoteBalance) * 1000;

          if (payload.request === "LNURLPAY_REQUEST1") {
            log.d("request === LNURLPAY_REQUEST1");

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

            // Omit callback as the server will handle that
            const lnurlPayResponse: Omit<ILNUrlPayRequest, "callback"> = {
              tag: "payRequest",
              minSendable: MIN_SENDABLE_MSAT,
              maxSendable,
              metadata: metadataStr,
              commentAllowed: 500,
              payerData: lnboxPayerDataRequest,
              ...nostrFields,
            };

            const p2pResponse: ILnurlPayForwardP2PMessage = {
              id: payload.id,
              request: "LNURLPAY_REQUEST1_RESPONSE",
              data: lnurlPayResponse,
            };

            await sendCustomMessage({
              data: unicodeStringToUint8Array(JSON.stringify(p2pResponse)),
              peer: customMessage.peer,
              type: LnurlPayRequestLNP2PType,
            });
          } else if (payload.request === "LNURLPAY_REQUEST2") {
            log.d("request === LNURLPAY_REQUEST2");

            const amountMsat = Number(payload?.data?.amount);
            if (!Number.isSafeInteger(amountMsat) || amountMsat < MIN_SENDABLE_MSAT || amountMsat > maxSendable) {
              await sendP2PError(
                customMessage.peer,
                payload.id,
                `Amount must be between ${MIN_SENDABLE_MSAT} and ${maxSendable} millisatoshi.`,
              );
              return;
            }

            // NIP-57 Zap Request flow
            if (typeof payload?.data?.nostr === "string" && payload.data.nostr.length > 0) {
              if (!lightningBoxNostrZapsEnabled) {
                await sendP2PError(
                  customMessage.peer,
                  payload.id,
                  "Nostr zaps are not enabled for this Lightning Address.",
                );
                return;
              }

              const zapperPubkey = getState().nostrPubkey ?? (await actions.refreshNostrZapperKey());
              if (!zapperPubkey) {
                await sendP2PError(
                  customMessage.peer,
                  payload.id,
                  "Nostr zapper key is not available.",
                );
                return;
              }

              let validatedZap;
              try {
                validatedZap = validateZapRequest(payload.data.nostr, {
                  amountMsat,
                  zapperPubkeyHex: zapperPubkey,
                  chain: Chain,
                });
              } catch (error: any) {
                log.w("Invalid NIP-57 zap request", [error?.message]);
                await sendP2PError(
                  customMessage.peer,
                  payload.id,
                  error?.message ?? "Invalid Nostr zap request.",
                );
                return;
              }

              // Per NIP-57 step 6, description_hash MUST be SHA-256 of the raw zap request JSON only.
              const descHashHex = computeDescriptionHashHex(validatedZap.rawJson);
              const description = validatedZap.comment || "Nostr Zap";

              await getStoreActions().receive.addInvoice({
                description,
                sat: Math.floor(amountMsat / 1000),
                msat: amountMsat,
                skipNameDesc: true,
                tmpData: {
                  callback: async (pr: string) => {
                    const lnurlPayResponse2: ILNUrlPayResponse = {
                      pr,
                      routes: [],
                      successAction: null,
                    };

                    const p2pResponse: ILnurlPayForwardP2PMessage = {
                      id: payload.id,
                      request: "LNURLPAY_REQUEST2_RESPONSE",
                      data: lnurlPayResponse2,
                    };

                    await sendCustomMessage({
                      data: unicodeStringToUint8Array(JSON.stringify(p2pResponse)),
                      peer: customMessage.peer,
                      type: LnurlPayRequestLNP2PType,
                    });
                  },
                  payer: null,
                  type: "LIGHTNINGBOX_FORWARD",
                  website: null,
                  lightningBox: {
                    descHash: hexToUint8Array(descHashHex),
                    nostrZapRequest: validatedZap.rawJson,
                  },
                },
              });
              return;
            }

            let dataToHash = metadataStr;

            let payerData: ILNUrlPayResponsePayerData | undefined = undefined;
            let website = null;
            if (payload?.data?.payerdata) {
              try {
                const parsedPayerData = JSON.parse(payload?.data?.payerdata);
                payerData = {
                  name: typeof parsedPayerData?.name === "string" ? parsedPayerData.name : undefined,
                  email:
                    typeof parsedPayerData?.email === "string" ? parsedPayerData.email : undefined,
                  identifier:
                    typeof parsedPayerData?.identifier === "string"
                      ? parsedPayerData.identifier
                      : undefined,
                };

                if (
                  (payerData.name && payerData.name.length > 64) ||
                  (payerData.email && payerData.email.length > 64) ||
                  (payerData.identifier && payerData.identifier.length > 64)
                  // (payerData.pubkey && payerData.pubkey?.length > 64)
                  // TODO auth
                ) {
                  throw new Error("Fields too big");
                }

                if (payerData.identifier) {
                  website = payerData.identifier.split("@")[1] ?? null;
                } else if (payerData.email) {
                  website = payerData.email.split("@")[1] ?? null;
                }
              } catch (error) {
                log.e("Failed to parse payerData", [error, payload?.data?.payerdata]);
                await sendP2PError(customMessage.peer, payload.id, "Unable to parse payer data");
                return;
              }
              dataToHash += payload?.data?.payerdata;
            }

            const descHash = await JSHash(dataToHash, CONSTANTS.HashAlgorithms.sha256);

            let description = "Lightning Box";
            if (typeof payload.data.comment === "string") {
              if (payload.data.comment?.length > 500) {
                await sendP2PError(customMessage.peer, payload.id, "Comment is too long.");
                return;
              }

              description = payload.data.comment;
            }

            // TODO(hsjoberg): LUD-12 to NameDesc is not working properly

            await getStoreActions().receive.addInvoice({
              description, // TODO this is ass. Add a new db field
              sat: Math.floor(amountMsat / 1000),
              msat: amountMsat,
              skipNameDesc: true,
              tmpData: {
                callback: async (pr: string) => {
                  const lnurlPayResponse2: ILNUrlPayResponse = {
                    pr,
                    routes: [],
                    successAction: null,
                  };

                  const p2pResponse: ILnurlPayForwardP2PMessage = {
                    id: payload.id,
                    request: "LNURLPAY_REQUEST2_RESPONSE",
                    data: lnurlPayResponse2,
                  };

                  await sendCustomMessage({
                    data: unicodeStringToUint8Array(JSON.stringify(p2pResponse)),
                    peer: customMessage.peer,
                    type: LnurlPayRequestLNP2PType,
                  });
                },
                payer: null,
                type: "LIGHTNINGBOX_FORWARD",
                website,
                lightningBox: {
                  descHash: hexToUint8Array(descHash),
                  payerData,
                },
              },
            });
          }
        } catch (error: any) {
          log.e("Error processing custom message", [error.message]);
        }
      },
      (err) => {
        log.w("An error occourred subscribing to custom messages", [err]);
      },
    );
  }),
};
