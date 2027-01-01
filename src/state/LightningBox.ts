import { Action, action, Thunk, thunk } from "easy-peasy";
import { CONSTANTS, JSHash } from "react-native-hash";
import { newAddress, sendCustomMessage, subscribeCustomMessages } from "react-native-turbo-lnd";
import { AddressType } from "react-native-turbo-lnd/protos/lightning_pb";

import { IStoreModel } from "./index";
import type {
  ILNUrlOnchainPayResponse,
  ILNUrlPayResponse,
  ILNUrlPayResponseError,
  ILNUrlPayResponsePayerData,
} from "./LNURL";
import { isLndStreamClosed } from "../utils/lndmobile";
import {
  bytesToHexString,
  hexToUint8Array,
  uint8ArrayToUnicodeString,
  unicodeStringToUint8Array,
} from "../utils";
import {
  buildLightningBoxMetadata,
  lightningBoxPayRequest,
  lightningPayResponse,
  onchainPayResponse,
  parsePayCallback,
} from "../utils/lightning-box-pay";
import {
  clearCustomZapperKey,
  prepareZapInvoice,
  publishZapReceiptOnce,
  refreshZapperKeypair,
  saveCustomZapperKey,
} from "../utils/lightning-box-zaps";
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
    return await refreshZapperKeypair(
      getStoreState().settings.lightningBoxNostrZapperMode,
      actions.setNostrPubkey,
      () => getState().nostrPubkey,
    );
  }),

  saveCustomNostrZapperNsec: thunk(async (actions, nsecInput, { getStoreActions }) => {
    return await saveCustomZapperKey(
      nsecInput,
      async () => {
        await getStoreActions().settings.changeLightningBoxNostrZapperMode("custom");
      },
      actions.setNostrPubkey,
    );
  }),

  useDerivedNostrZapperKey: thunk(async (actions, _, { getStoreActions }) => {
    await clearCustomZapperKey(async () => {
      await getStoreActions().settings.changeLightningBoxNostrZapperMode("derived");
    });
    return await actions.refreshNostrZapperKey();
  }),

  publishZapReceipt: thunk(async (actions, payload, { getStoreState, getStoreActions }) => {
    const existingTx = getStoreState().transaction.getTransactionByRHash(payload.rHash);
    if (existingTx?.nostrZapReceiptStatus === "PUBLISHED") {
      return true;
    }

    return await publishZapReceiptOnce({
      ...payload,
      fallbackDate: existingTx?.date ? Number(existingTx.date) : undefined,
      zapperMode: getStoreState().settings.lightningBoxNostrZapperMode,
      onPubkeyLoaded: actions.setNostrPubkey,
      onStatusChange: async (status) => {
        const latestTx =
          getStoreState().transaction.getTransactionByRHash(payload.rHash) ?? existingTx;
        if (latestTx) {
          await getStoreActions().transaction.syncTransaction({
            ...latestTx,
            nostrZapRequest: latestTx.nostrZapRequest ?? payload.rawZapRequestJson,
            nostrZapReceiptStatus: status,
          });
        }
      },
    });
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

    async function getActiveZapperPubkey(): Promise<string | null> {
      if (!getStoreState().settings.lightningBoxNostrZapsEnabled) return null;
      return getState().nostrPubkey ?? (await actions.refreshNostrZapperKey());
    }

    async function handleDiscovery(
      peer: Uint8Array,
      metadataStr: string,
      supportsOptions: boolean,
    ) {
      const { channel, db, onChain } = getStoreState();
      const onchainAvailable =
        supportsOptions &&
        !!db &&
        (await isRelay(peer)) &&
        (await canIssueAddress(db, onChain.transactions).catch(() => false));
      const nostrPubkey = await getActiveZapperPubkey();
      return lightningBoxPayRequest(
        metadataStr,
        channel.remoteBalance,
        supportsOptions,
        onchainAvailable,
        nostrPubkey,
      );
    }

    async function handleOnchainCallback(
      msat: number,
      descHash: string,
      identifier?: string,
      comment?: string,
      payerData?: ILNUrlPayResponsePayerData,
    ): Promise<ILNUrlOnchainPayResponse | ILNUrlPayResponseError> {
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

    async function handlePayCallback(
      data: Record<string, unknown>,
      metadata: string,
      identifier?: string,
    ): Promise<ILNUrlPayResponse | ILNUrlOnchainPayResponse | ILNUrlPayResponseError> {
      const payment = parsePayCallback(data, getStoreState().channel.remoteBalance);
      if ("status" in payment) return payment;
      const { msat, payerData, comment, rawPayerData } = payment;

      if (data.nostr !== undefined && data.nostr !== "") {
        const zapsEnabled = getStoreState().settings.lightningBoxNostrZapsEnabled;
        const zapperPubkey =
          zapsEnabled && payment.option === "lightning" && typeof data.nostr === "string"
            ? await getActiveZapperPubkey()
            : null;
        const prepared = prepareZapInvoice({
          rawNostr: data.nostr,
          amountMsat: msat,
          paymentOption: payment.option,
          zapsEnabled,
          zapperPubkey,
        });
        if ("status" in prepared) return prepared;

        const { paymentRequest } = await getStoreActions().receive.addInvoice({
          description: prepared.description,
          msat,
          skipNameDesc: true,
          tmpData: {
            payer: null,
            type: "LIGHTNINGBOX_FORWARD",
            website: null,
            lightningBox: {
              descHash: prepared.descHash,
              nostrZapRequest: prepared.rawZapRequestJson,
            },
          },
        });
        return lightningPayResponse(paymentRequest, data.paymentOption);
      }

      // LUD-18 covers the original JSON bytes, including whitespace and field order.
      const descHash = await JSHash(metadata + rawPayerData, CONSTANTS.HashAlgorithms.sha256);

      if (payment.option === "onchain") {
        return handleOnchainCallback(msat, descHash, identifier, comment, payerData);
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
      return lightningPayResponse(paymentRequest, data.paymentOption);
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

          const { lightningBoxProfile, lightningBoxAddress } = getStoreState().settings;
          const identifier =
            typeof payload.metadata?.lightningAddress === "string"
              ? payload.metadata.lightningAddress
              : undefined;
          const metadataStr = buildLightningBoxMetadata(
            lightningBoxProfile,
            lightningBoxAddress,
            identifier,
          );
          const supportsOptions = payload.metadata?.supportsPaymentOptions === true;

          let data;
          if (payload.request === "LNURLPAY_REQUEST1") {
            data = await handleDiscovery(customMessage.peer, metadataStr, supportsOptions);
          } else if (
            payload.data?.paymentOption === "onchain" &&
            (!supportsOptions || !(await isRelay(customMessage.peer)))
          ) {
            data = { status: "ERROR", reason: "Unsupported paymentOption" };
          } else {
            data = await handlePayCallback(payload.data ?? {}, metadataStr, identifier).catch(
              () => {
                log.w("Failed to create Lightning Box payment request");
                return { status: "ERROR", reason: "Unable to create payment request" };
              },
            );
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
