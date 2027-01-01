import { EmitterSubscription } from "react-native";
import { Action, action, Thunk, thunk } from "easy-peasy";

import { IStoreModel } from "./index";
import { ITransaction } from "../storage/database/transaction";
import { setupDescription } from "../utils/NameDesc";
import { valueFiat, formatBitcoin } from "../utils/bitcoin-units";
import {
  timeout,
  bytesToHexString,
  toast,
  uint8ArrayToUnicodeString,
  hexToUint8Array,
} from "../utils";
import { TLV_RECORD_NAME, TLV_SATOGRAM, TLV_WHATSAT_MESSAGE } from "../utils/constants";
import { identifyService } from "../utils/lightning-services";
import { ILNUrlPayResponsePayerData } from "./LNURL";
import { extractZapRequestMetadata } from "../utils/nostr";
import { Chain } from "../utils/build";

import {
  AddInvoiceResponse,
  Invoice_InvoiceState,
} from "react-native-turbo-lnd/protos/lightning_pb";
import { CancelInvoiceResp } from "react-native-turbo-lnd/protos/invoicesrpc/invoices_pb";
import {
  addInvoice,
  decodePayReq,
  invoicesCancelInvoice,
  subscribeInvoices,
} from "react-native-turbo-lnd";

import logger from "./../utils/log";
const log = logger("Receive");

// TODO(hsjoberg): this should match Transaction model
interface IInvoiceTempData {
  rHash?: string;
  payer: string | null;
  type: ITransaction["type"];
  website: string | null;
  callback?: (pr: string) => void;
  lightningBox?: {
    descHash: Uint8Array;
    payerData?: ILNUrlPayResponsePayerData;
    nostrZapRequest?: string;
  };
}

interface IReceiveModelAddInvoicePayload {
  description: string;
  sat: number;
  msat?: number;
  expiry?: number;
  tmpData?: IInvoiceTempData;
  preimage?: Uint8Array;
  skipNameDesc?: boolean;
}

interface IReceiveModelAddInvoiceBlixtLspPayload {
  description: string;
  sat: number;
  expiry?: number;
  tmpData?: IInvoiceTempData;

  preimage: Uint8Array;
  chanId: string;
  cltvExpiryDelta: number;
  feeBaseMsat: number;
  feeProportionalMillionths: number;
  servicePubkey: string;
}

interface IReceiveModelCancelInvoicePayload {
  rHash: string;
}

export interface IReceiveModel {
  initialize: Thunk<IReceiveModel, void, any>;
  deinitialize: Thunk<IReceiveModel>;

  addInvoice: Thunk<
    IReceiveModel,
    IReceiveModelAddInvoicePayload,
    any,
    IStoreModel,
    Promise<AddInvoiceResponse>
  >;

  //TURBOTODO: Nitesh: Check with Hampus on
  // IReceiveModelAddInvoiceBlixtLspPayload this type def
  addInvoiceBlixtLsp: Thunk<
    IReceiveModel,
    IReceiveModelAddInvoiceBlixtLspPayload,
    any,
    IStoreModel,
    Promise<AddInvoiceResponse>
  >;
  cancelInvoice: Thunk<
    IReceiveModel,
    IReceiveModelCancelInvoicePayload,
    any,
    Promise<CancelInvoiceResp>
  >;
  subscribeInvoice: Thunk<IReceiveModel, void, any, IStoreModel>;
  setInvoiceSubscriptionStarted: Action<IReceiveModel, boolean>;
  // TURBOTODO: Nitesh - Unsure why this exists?
  // setInvoiceSubscriptionResource: Action<IReceiveModel, EmitterSubscription | undefined>;

  setInvoiceTmpData: Action<IReceiveModel, IInvoiceTempData>;
  deleteInvoiceTmpData: Action<IReceiveModel, string>;

  invoiceSubscriptionStarted: boolean; // TODO make computed value
  invoiceSubscription?: EmitterSubscription; // TURBOTODO(hsjoberg): remove
  invoiceTempData: { [key: string]: IInvoiceTempData };
}

export const receive: IReceiveModel = {
  initialize: thunk(async (actions, _, { getState }) => {
    if (getState().invoiceSubscriptionStarted) {
      log.w("Receive.initialize() called when subscription already started");
      return;
    }

    // TURBOTODO lmao this is terrible
    await timeout(2000); // Wait for the stream to get ready
    actions.subscribeInvoice();
    return true;
  }),

  deinitialize: thunk((actions, _, { getState }) => {
    const invoiceSubscription = getState().invoiceSubscription;
    if (invoiceSubscription) {
      log.i("Removing invoice subscription");
      invoiceSubscription.remove();
      actions.setInvoiceSubscriptionStarted(false);

      // TURBOTODO: Nitesh - Unsure why this exists?
      // actions.setInvoiceSubscriptionResource(undefined);
    }
  }),

  addInvoice: thunk(async (actions, payload, { getStoreState, getStoreActions }) => {
    log.d("addInvoice()");
    const name = getStoreState().settings.name;
    const invoiceExpiry = getStoreState().settings.invoiceExpiry;
    const description = payload.skipNameDesc
      ? payload.description
      : setupDescription(payload.description, name);

    const result = await addInvoice({
      ...(payload.msat !== undefined
        ? { valueMsat: BigInt(payload.msat) }
        : { value: BigInt(payload.sat) }),
      memo: description,
      expiry: payload.expiry ? BigInt(payload.expiry) : BigInt(invoiceExpiry),
      descriptionHash: payload.tmpData?.lightningBox?.descHash,
      rPreimage: payload.preimage,
      private: true,
      minHopHints: 6,
    });
    log.d("addInvoice() result", [result]);
    getStoreActions().clipboardManager.addToInvoiceCache(result.paymentRequest);

    if (payload.tmpData) {
      actions.setInvoiceTmpData({
        ...payload.tmpData,
        rHash: bytesToHexString(result.rHash),
      });
    }

    return result;
  }),

  addInvoiceBlixtLsp: thunk(async (actions, payload, { getStoreState, getStoreActions }) => {
    log.d("addInvoice()");
    const name = getStoreState().settings.name;
    const description = setupDescription(payload.description, name);

    const result = await addInvoice({
      rPreimage: payload.preimage,
      value: BigInt(payload.sat),
      memo: description,
      expiry: BigInt(600),
      routeHints: [
        {
          hopHints: [
            {
              nodeId: payload.servicePubkey,
              chanId: payload.chanId,
              cltvExpiryDelta: payload.cltvExpiryDelta,
              feeBaseMsat: payload.feeBaseMsat,
              feeProportionalMillionths: payload.feeProportionalMillionths,
            },
          ],
        },
      ],
    });

    // (payload.sat, description, payload.expiry);
    log.d("addInvoice() result", [result]);
    getStoreActions().clipboardManager.addToInvoiceCache(result.paymentRequest);

    payload.tmpData = payload.tmpData ?? {
      type: "DUNDER_ONDEMANDCHANNEL",
      payer: null,
      website: null,
    };

    if (payload.tmpData) {
      actions.setInvoiceTmpData({
        ...payload.tmpData,
        rHash: bytesToHexString(result.rHash),
        type: "DUNDER_ONDEMANDCHANNEL",
      });
    }

    return result;
  }),

  cancelInvoice: thunk(async (_, payload) => {
    return await invoicesCancelInvoice({ paymentHash: hexToUint8Array(payload.rHash) });
  }),

  subscribeInvoice: thunk((actions, _2, { getState, dispatch, getStoreState, getStoreActions }) => {
    if (getState().invoiceSubscriptionStarted) {
      log.d("Receive.subscribeInvoice() called when subscription already started");
      return;
    }
    subscribeInvoices(
      {},
      async (invoice) => {
        try {
          const rHash = bytesToHexString(invoice.rHash);
          log.d("invoice", [rHash]);

          const paymentRequest = invoice.paymentRequest
            ? await decodePayReq({ payReq: invoice.paymentRequest })
            : undefined;

          if (invoice.isKeysend) {
            if (invoice.state !== Invoice_InvoiceState.SETTLED) {
              log.i("Found keysend payment, but waiting for invoice state SETTLED");
              return;
            }
          }

          const existingTransaction = getStoreState().transaction?.getTransactionByRHash?.(rHash);
          const tmpData: IInvoiceTempData = getState().invoiceTempData[rHash] ?? {
            rHash,
            payer: existingTransaction?.payer ?? null,
            type: existingTransaction?.type ?? "NORMAL",
            website: existingTransaction?.website ?? null,
          };

          const nostrZapRequest =
            tmpData.lightningBox?.nostrZapRequest ?? existingTransaction?.nostrZapRequest ?? null;
          const nostrZapReceiptStatus =
            existingTransaction?.nostrZapReceiptStatus ?? (nostrZapRequest ? "PENDING" : null);

          const transaction: ITransaction = {
            description: invoice.memo || (invoice.isKeysend ? "Keysend payment" : ""),
            value: invoice.value,
            valueMsat: invoice.valueMsat,
            amtPaidSat: invoice.amtPaidSat,
            amtPaidMsat: invoice.amtPaidMsat,
            fee: null,
            feeMsat: null,
            date: invoice.creationDate,
            duration: 0,
            expire: paymentRequest ? invoice.creationDate + paymentRequest.expiry : 0n,
            remotePubkey: paymentRequest ? paymentRequest.destination : "", // TODO
            status: decodeInvoiceState(invoice.state),
            paymentRequest: invoice.paymentRequest,
            rHash,
            nodeAliasCached: null,
            valueUSD: null,
            valueFiat: null,
            valueFiatCurrency: null,
            tlvRecordName: null,
            lightningAddress: null,
            lud16IdentifierMimeType: null,

            payer: tmpData.payer,
            website: tmpData.website,
            identifiedService: identifyService(null, "", tmpData.website),

            type: tmpData.type,
            locationLat: null,
            locationLong: null,

            preimage: invoice.rPreimage,
            lnurlPayResponse: null,
            lud18PayerData:
              tmpData.lightningBox?.payerData ?? existingTransaction?.lud18PayerData ?? null,
            nostrZapRequest,
            nostrZapReceiptStatus,

            hops: [],
          };

          if (invoice.state === Invoice_InvoiceState.SETTLED) {
            const fiatUnit = getStoreState().settings.fiatUnit;
            const valFiat = valueFiat(invoice.amtPaidSat, getStoreState().fiat.currentRate);

            transaction.valueUSD = valueFiat(
              invoice.amtPaidSat,
              getStoreState().fiat.fiatRates.USD.last,
            );
            transaction.valueFiat = valFiat;
            transaction.valueFiatCurrency = fiatUnit;

            let tlvRecordWhatSatMessage: string | undefined = undefined;
            let isSatogram = false;
            // Loop through known TLV records
            for (const htlc of invoice.htlcs) {
              if (htlc.customRecords) {
                for (const [customRecordKey, customRecordValue] of Object.entries(
                  htlc.customRecords,
                )) {
                  if (customRecordKey === TLV_RECORD_NAME.toString()) {
                    const tlvRecordName = uint8ArrayToUnicodeString(customRecordValue);
                    log.i("Found TLV_RECORD_NAME 🎉", [tlvRecordName]);
                    transaction.tlvRecordName = tlvRecordName;
                  } else if (customRecordKey === TLV_WHATSAT_MESSAGE.toString()) {
                    tlvRecordWhatSatMessage = uint8ArrayToUnicodeString(customRecordValue);
                    log.i("Found TLV_WHATSAT_MESSAGE 🎉", [tlvRecordWhatSatMessage]);
                    if (invoice.isKeysend) {
                      transaction.description = tlvRecordWhatSatMessage;
                    }
                  } else if (customRecordKey === TLV_SATOGRAM.toString()) {
                    log.i("Got a Satogram");
                    isSatogram = true;
                  } else {
                    log.i("Unknown TLV record", [customRecordKey]);
                  }
                }
              }
            }

            const bitcoinUnit = getStoreState().settings.bitcoinUnit;
            const zapMetadata = extractZapRequestMetadata(transaction.nostrZapRequest, Chain);
            let message = zapMetadata
              ? `Received Nostr Zap of ${formatBitcoin(
                  invoice.amtPaidSat,
                  bitcoinUnit,
                )} (${valFiat.toFixed(2)} ${fiatUnit})`
              : `Received ${formatBitcoin(
                  invoice.amtPaidSat,
                  bitcoinUnit,
                )} (${valFiat.toFixed(2)} ${fiatUnit})`;
            const sender = formatReceivedPaymentSender(transaction);
            if (sender) {
              message += ` from ${sender}`;
            }
            if (zapMetadata?.comment) {
              message += `: ${zapMetadata.comment}`;
            } else if (tlvRecordWhatSatMessage) {
              message += ` with the message: ` + tlvRecordWhatSatMessage;
            }

            if (!isSatogram) {
              getStoreActions().notificationManager.localNotification({
                message,
              });
            }

            // We can now delete the temp data
            // as the invoice has been settled
            actions.deleteInvoiceTmpData(rHash);
          }

          if (
            transaction.payer === "Hampus Sjöberg" ||
            transaction.payer === "Hampus Sjoberg" ||
            transaction.tlvRecordName === "Hampus Sjöberg" ||
            transaction.tlvRecordName === "Hampus Sjoberg"
          ) {
            transaction.identifiedService = "hampus";
          }

          // Persist to SQLite before forwarding the BOLT11 invoice or publishing zap receipts
          // so zap metadata survives any restart between OPEN and SETTLED.
          await dispatch.transaction.syncTransaction(transaction);

          if (invoice.state === Invoice_InvoiceState.OPEN) {
            if (tmpData.callback) {
              await tmpData.callback(invoice.paymentRequest);
            }
          } else if (
            invoice.state === Invoice_InvoiceState.SETTLED &&
            transaction.nostrZapRequest &&
            transaction.nostrZapReceiptStatus !== "PUBLISHED"
          ) {
            getStoreActions()
              .lightningBox.publishZapReceipt({
                rHash,
                rawZapRequestJson: transaction.nostrZapRequest,
                paymentRequest: invoice.paymentRequest,
                preimageHex: bytesToHexString(invoice.rPreimage),
                settleDate: Number(invoice.settleDate),
              })
              .catch((error: any) => {
                log.w("Failed publishing zap receipt", [error?.message ?? error]);
              });
          }

          setTimeout(async () => {
            await dispatch.channel.getBalance();
            await dispatch.fiat.getRate();
          }, 500);
        } catch (error: any) {
          log.e("Error receiving invoice", [error]);
          toast("Error receiving payment: " + error.message, undefined, "danger");
        }
      },
      (e) => {
        log.w("An error occourred inside receive invoice subscription", [e]);
      },
    );
    actions.setInvoiceSubscriptionStarted(true);
    // actions.setInvoiceSubscriptionResource(invoiceSubscription);
    log.i("Transaction subscription started");
  }),

  setInvoiceSubscriptionStarted: action((state, payload) => {
    state.invoiceSubscriptionStarted = payload;
  }),

  // TURBOTODO: Nitesh - Unsure why this exists?
  // setInvoiceSubscriptionResource: action((state, payload) => {
  //   state.invoiceSubscription = payload;
  // }),

  setInvoiceTmpData: action((state, payload) => {
    state.invoiceTempData = {
      ...state.invoiceTempData,
      [payload.rHash!]: payload,
    };
  }),

  deleteInvoiceTmpData: action((state, payload) => {
    const tmpData = { ...state.invoiceTempData };
    delete tmpData[payload];
    state.invoiceTempData = tmpData;
  }),

  invoiceSubscriptionStarted: false,
  invoiceTempData: {},
};

export function formatReceivedPaymentSender(
  transaction: Pick<ITransaction, "lud18PayerData" | "tlvRecordName" | "payer" | "website">,
): string | null {
  const payerData = transaction.lud18PayerData;
  if (payerData) {
    const name = typeof payerData.name === "string" ? payerData.name.trim() : "";
    const identifier = typeof payerData.identifier === "string" ? payerData.identifier.trim() : "";
    const email = typeof payerData.email === "string" ? payerData.email.trim() : "";
    const contact = identifier || email;

    if (name && contact) {
      return name.toLowerCase() === contact.toLowerCase() ? contact : `${name} (${contact})`;
    }
    if (contact) {
      return contact;
    }
    if (name) {
      return name;
    }
  }

  const tlvRecordName =
    typeof transaction.tlvRecordName === "string" ? transaction.tlvRecordName.trim() : "";
  const payer = typeof transaction.payer === "string" ? transaction.payer.trim() : "";
  const website = typeof transaction.website === "string" ? transaction.website.trim() : "";

  return tlvRecordName || payer || website || null;
}

function decodeInvoiceState(invoiceState: Invoice_InvoiceState) {
  switch (invoiceState) {
    case Invoice_InvoiceState.ACCEPTED:
      return "ACCEPTED";
    case Invoice_InvoiceState.CANCELED:
      return "CANCELED";
    case Invoice_InvoiceState.OPEN:
      return "OPEN";
    case Invoice_InvoiceState.SETTLED:
      return "SETTLED";
    default:
      return "UNKNOWN";
  }
}
