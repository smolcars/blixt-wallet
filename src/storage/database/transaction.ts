import { Database } from "react-native-turbo-sqlite";

import { queryInsert, queryMulti, querySingle, query } from "./db-utils";
import { ILNUrlPayResponse, ILNUrlPayResponsePayerData } from "../../state/LNURL";
import { ILightningServices } from "../../utils/lightning-services";
import { hexToUint8Array, bytesToHexString } from "../../utils";
import type { NostrZapReceiptStatus } from "../../utils/nostr";

export interface IDBTransaction {
  id: number;
  date: string;
  duration: number | null;
  expire: string;
  value: string;
  valueMsat: string;
  amtPaidSat: string;
  amtPaidMsat: string;
  fee: string | null;
  feeMsat: string | null;
  description: string;
  remotePubkey: string;
  status: "ACCEPTED" | "CANCELED" | "OPEN" | "SETTLED" | "UNKNOWN" | "EXPIRED";
  paymentRequest: string;
  rHash: string;
  nodeAliasCached: string | null;
  payer: string | null;
  valueUSD: number | null;
  valueFiat: number | null;
  valueFiatCurrency: string | null;
  tlvRecordName: string | null;
  locationLong: number | null;
  locationLat: number | null;
  website: string | null;
  type: string;
  preimage: string;
  lnurlPayResponse: string | null;
  identifiedService: string | null;
  note: string | null;
  lightningAddress: string | null;
  lud16IdentifierMimeType: string | null;
  lud18PayerDataName: string | null;
  lud18PayerDataIdentifier: string | null;
  lud18PayerDataEmail: string | null;
  nostrZapRequest: string | null;
  nostrZapReceiptStatus: NostrZapReceiptStatus | null;
}

export interface ITransaction {
  id?: number;
  date: bigint;
  duration: number | null;
  expire: bigint;
  value: bigint;
  valueMsat: bigint;
  amtPaidSat: bigint;
  amtPaidMsat: bigint;
  fee: bigint | null;
  feeMsat: bigint | null;
  description: string;
  remotePubkey: string;
  paymentRequest: string;
  status: "ACCEPTED" | "CANCELED" | "OPEN" | "SETTLED" | "UNKNOWN" | "EXPIRED"; // Note: EXPIRED does not exist in lnd
  rHash: string;
  nodeAliasCached: string | null;
  payer?: string | null;
  valueUSD: number | null;
  valueFiat: number | null;
  valueFiatCurrency: string | null;
  tlvRecordName: string | null;
  locationLong: number | null;
  locationLat: number | null;
  website: string | null;
  type: "NORMAL" | "WEBLN" | "LNURL" | "DUNDER_ONDEMANDCHANNEL" | "LIGHTNINGBOX_FORWARD";
  preimage: Uint8Array;
  lnurlPayResponse: ILNUrlPayResponse | null;
  identifiedService: keyof ILightningServices | null;
  note?: string | null;
  lightningAddress: string | null;
  lud16IdentifierMimeType: string | null;
  lud18PayerData: ILNUrlPayResponsePayerData | null;
  nostrZapRequest?: string | null;
  nostrZapReceiptStatus?: NostrZapReceiptStatus | null;

  hops: ITransactionHop[];
}

export interface ITransactionHop {
  id?: number;
  txId?: number;
  chanId: bigint | null;
  chanCapacity: bigint | null;
  amtToForward: bigint | null;
  amtToForwardMsat: bigint | null;
  fee: bigint | null;
  feeMsat: bigint | null;
  expiry: number | null;
  pubKey: string | null;
}

export const clearTransactions = async (db: Database) => {
  await query(db, `DELETE FROM tx`, []);
  await query(db, `DELETE FROM lnurl_pay_onchain_request`, []);
};

export const createTransaction = async (
  db: Database,
  transaction: ITransaction,
): Promise<number> => {
  const txId = await queryInsert(
    db,
    `INSERT INTO tx
    (
      date,
      duration,
      expire,
      value,
      valueMsat,
      amtPaidSat,
      amtPaidMsat,
      fee,
      feeMsat,
      description,
      remotePubkey,
      status,
      paymentRequest,
      rHash,
      nodeAliasCached,
      payer,
      valueUSD,
      valueFiat,
      valueFiatCurrency,
      tlvRecordName,
      locationLong,
      locationLat,
      website,
      type,
      preimage,
      lnurlPayResponse,
      identifiedService,
      note,
      lightningAddress,
      lud16IdentifierMimeType,
      lud18PayerDataName,
      lud18PayerDataIdentifier,
      lud18PayerDataEmail,
      nostrZapRequest,
      nostrZapReceiptStatus
    )
    VALUES
    (
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?,
      ?
    )`,
    [
      transaction.date.toString(),
      transaction.duration ?? null,
      transaction.expire.toString(),
      transaction.value.toString(),
      transaction.valueMsat.toString(),
      transaction.amtPaidSat.toString(),
      transaction.amtPaidMsat.toString(),
      transaction.fee?.toString() ?? null,
      transaction.feeMsat?.toString() ?? null,
      transaction.description,
      transaction.remotePubkey,
      transaction.status,
      transaction.paymentRequest,
      transaction.rHash,
      transaction.nodeAliasCached ?? null,
      transaction.payer ?? null,
      transaction.valueUSD,
      transaction.valueFiat,
      transaction.valueFiatCurrency,
      transaction.tlvRecordName,
      transaction.locationLong,
      transaction.locationLat,
      transaction.website,
      transaction.type,
      bytesToHexString(transaction.preimage),
      transaction.lnurlPayResponse ? JSON.stringify(transaction.lnurlPayResponse) : null,
      transaction.identifiedService,
      transaction.note ?? null,
      transaction.lightningAddress ?? null,
      transaction.lud16IdentifierMimeType ?? null,
      transaction.lud18PayerData?.name ?? null,
      transaction.lud18PayerData?.identifier ?? null,
      transaction.lud18PayerData?.email ?? null,
      transaction.nostrZapRequest ?? null,
      transaction.nostrZapReceiptStatus ?? null,
    ],
  );

  if (transaction.hops) {
    for (const transactionHop of transaction.hops) {
      // TODO figure out what fields are always available
      await queryInsert(
        db,
        `INSERT INTO tx_hops
        (txId, chanId, chanCapacity, amtToForward, amtToForwardMsat, fee, feeMsat, expiry, pubkey)
        VALUES
        (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          txId,
          transactionHop.chanId?.toString() ?? null,
          transactionHop.chanCapacity?.toString() ?? null,
          transactionHop.amtToForward?.toString() ?? null,
          transactionHop.amtToForwardMsat?.toString() ?? null,
          transactionHop.fee?.toString() ?? null,
          transactionHop.feeMsat?.toString() ?? null,
          transactionHop.expiry?.toString() ?? null,
          transactionHop.pubKey,
        ],
      );
    }
  }

  return txId;
};

// TODO fee is not included here
export const updateTransaction = async (db: Database, transaction: ITransaction): Promise<void> => {
  await query(
    db,
    `UPDATE tx
    SET date = ?,
        duration = ?,
        expire = ?,
        value = ?,
        valueMsat = ?,
        amtPaidSat = ?,
        amtPaidMsat = ?,
        fee = ?,
        feeMsat = ?,
        description = ?,
        remotePubkey = ?,
        status = ?,
        paymentRequest = ?,
        rHash = ?,
        nodeAliasCached = ?,
        payer = ?,
        valueUSD = ?,
        valueFiat = ?,
        valueFiatCurrency = ?,
        tlvRecordName = ?,
        locationLong = ?,
        locationLat = ?,
        website = ?,
        type = ?,
        preimage = ?,
        lnurlPayResponse = ?,
        identifiedService = ?,
        note = ?,
        lightningAddress = ?,
        lud16IdentifierMimeType = ?,
        lud18PayerDataName = ?,
        lud18PayerDataIdentifier = ?,
        lud18PayerDataEmail = ?,
        nostrZapRequest = ?,
        nostrZapReceiptStatus = ?
    WHERE id = ?`,
    [
      transaction.date.toString(),
      transaction.duration,
      transaction.expire.toString(),
      transaction.value.toString(),
      transaction.valueMsat.toString(),
      transaction.amtPaidSat.toString(),
      transaction.amtPaidMsat.toString(),
      transaction.fee?.toString(),
      transaction.feeMsat?.toString(),
      transaction.description,
      transaction.remotePubkey,
      transaction.status,
      transaction.paymentRequest,
      transaction.rHash,
      transaction.nodeAliasCached,
      transaction.payer,
      transaction.valueUSD,
      transaction.valueFiat,
      transaction.valueFiatCurrency,
      transaction.tlvRecordName,
      transaction.locationLong,
      transaction.locationLat,
      transaction.website,
      transaction.type,
      bytesToHexString(transaction.preimage),
      transaction.lnurlPayResponse ? JSON.stringify(transaction.lnurlPayResponse) : null,
      transaction.identifiedService,
      transaction.note ?? null,
      transaction.lightningAddress ?? null,
      transaction.lud16IdentifierMimeType ?? null,
      transaction.lud18PayerData?.name ?? null,
      transaction.lud18PayerData?.identifier ?? null,
      transaction.lud18PayerData?.email ?? null,
      transaction.nostrZapRequest ?? null,
      transaction.nostrZapReceiptStatus ?? null,
      transaction.id,
    ],
  );
};

export const getTransactionHops = async (
  db: Database,
  txId: number,
): Promise<ITransactionHop[]> => {
  return await queryMulti<ITransactionHop>(db, `SELECT * FROM tx_hops WHERE txId = ?`, [txId]);
};

export const getTransactions = async (
  db: Database,
  getExpired: boolean,
): Promise<ITransaction[]> => {
  const sql = getExpired
    ? `SELECT * FROM tx ORDER BY date DESC;`
    : `SELECT * FROM tx WHERE status != ? ORDER BY date DESC;`;
  const transactions = await queryMulti<IDBTransaction>(db, sql, getExpired ? [] : ["EXPIRED"]);
  try {
    return (await Promise.all(
      transactions.map(async (transaction) => ({
        ...convertDBTransaction(transaction),
        // hops: await queryMulti<ITransactionHop>(db, `SELECT * FROM tx_hops WHERE txId = ?`, [transaction.id!]),
      })),
    )) as ITransaction[];
  } catch (e: any) {
    throw new Error("Error reading transactions from DB: " + e.message);
  }
};

export const getTransaction = async (db: Database, id: number): Promise<ITransaction | null> => {
  const result = await querySingle<IDBTransaction>(db, `SELECT * FROM tx WHERE id = ?`, [id]);
  return (result && convertDBTransaction(result)) || null;
};

const convertDBTransaction = (transaction: IDBTransaction): ITransaction => {
  let lnurlPayResponse: ILNUrlPayResponse | null = null;
  try {
    lnurlPayResponse = JSON.parse(transaction.lnurlPayResponse ?? "null");
  } catch (e) {}

  let lud18PayerData: ILNUrlPayResponsePayerData | null = null;
  if (
    transaction.lud18PayerDataName ||
    transaction.lud18PayerDataIdentifier ||
    transaction.lud18PayerDataEmail
  ) {
    lud18PayerData = {
      name: transaction.lud18PayerDataName ?? undefined,
      identifier: transaction.lud18PayerDataIdentifier ?? undefined,
      email: transaction.lud18PayerDataEmail ?? undefined,
    };
  }

  return {
    id: transaction.id!,
    date: BigInt(transaction.date),
    duration: transaction.duration,
    expire: BigInt(transaction.expire),
    value: BigInt(transaction.value),
    valueMsat: BigInt(transaction.valueMsat),
    amtPaidSat: BigInt(transaction.amtPaidSat),
    amtPaidMsat: BigInt(transaction.amtPaidMsat),
    fee: transaction.fee ? BigInt(transaction.fee) : null,
    feeMsat: transaction.feeMsat ? BigInt(transaction.feeMsat) : null,
    description: transaction.description,
    remotePubkey: transaction.remotePubkey,
    paymentRequest: transaction.paymentRequest,
    status: transaction.status,
    rHash: transaction.rHash,
    nodeAliasCached: transaction.nodeAliasCached,
    payer: transaction.payer,
    valueUSD: transaction.valueUSD,
    valueFiat: transaction.valueFiat,
    valueFiatCurrency: transaction.valueFiatCurrency,
    tlvRecordName: transaction.tlvRecordName,
    locationLong: transaction.locationLong,
    locationLat: transaction.locationLat,
    website: transaction.website,
    type: (transaction.type as ITransaction["type"]) || "NORMAL",
    preimage: transaction.preimage ? hexToUint8Array(transaction.preimage) : new Uint8Array([0]),
    lnurlPayResponse,
    identifiedService: transaction.identifiedService as ITransaction["identifiedService"],
    note: transaction.note,
    lightningAddress: transaction.lightningAddress,
    lud16IdentifierMimeType: transaction.lud16IdentifierMimeType,
    lud18PayerData,
    nostrZapRequest: transaction.nostrZapRequest ?? null,
    nostrZapReceiptStatus: transaction.nostrZapReceiptStatus ?? null,
    hops: [],
  };
};
