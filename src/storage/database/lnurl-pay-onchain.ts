import type { Database } from "react-native-turbo-sqlite";
import type { Transaction } from "react-native-turbo-lnd/protos/lightning_pb";
import type { ILNUrlPayResponsePayerData } from "../../state/LNURL";

interface OnchainRequest {
  address: string;
  amountSat: string;
  descriptionHash: string;
  lightningAddress?: string;
  comment?: string;
  lud18PayerData?: ILNUrlPayResponsePayerData;
}

// Public callbacks can go unpaid. Leave ample room inside Blixt's 500-address
// seed recovery window, even when the user has also generated addresses manually.
const MAX_UNUSED_REQUESTS = 100;

// LND can return a freshly derived LNURL-pay address as its last unused address.
// Keep ordinary lookups outside the window between derivation and the DB insert.
let pendingAddress = Promise.resolve();

export function withAddressLock<T>(work: () => Promise<T>): Promise<T> {
  const result = pendingAddress.then(work);
  pendingAddress = result.then(
    () => {},
    () => {},
  );
  return result;
}

export async function isReservedAddress(db: Database, address: string) {
  const { rows } = await db.executeSql(
    "SELECT 1 FROM lnurl_pay_onchain_request WHERE address = ?",
    [address],
  );
  return rows.length > 0;
}

export async function canIssueAddress(db: Database, transactions: Transaction[]) {
  const { rows } = await db.executeSql(
    "SELECT address FROM lnurl_pay_onchain_request ORDER BY rowid DESC LIMIT ?",
    [MAX_UNUSED_REQUESTS],
  );
  if (rows.length < MAX_UNUSED_REQUESTS) return true;
  const recent = new Set(rows.map((row) => row.address));
  return transactions.some(
    (tx) =>
      tx.numConfirmations > 0 &&
      tx.outputDetails.some((output) => output.isOurAddress && recent.has(output.address)),
  );
}

export async function saveOnchainRequest(db: Database, request: OnchainRequest) {
  const { address, amountSat, descriptionHash, lightningAddress, comment, lud18PayerData } =
    request;
  const result = await db.executeSql(
    `INSERT INTO lnurl_pay_onchain_request
       (address, amountSat, descriptionHash, lightningAddress, comment,
        lud18PayerDataName, lud18PayerDataIdentifier, lud18PayerDataEmail)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      address,
      amountSat,
      descriptionHash,
      lightningAddress ?? null,
      comment ?? null,
      lud18PayerData?.name ?? null,
      lud18PayerData?.identifier ?? null,
      lud18PayerData?.email ?? null,
    ],
  );
  if (result.rowsAffected !== 1) throw new Error("Unable to save LNURL-pay on-chain request");
}

export interface OnchainReceipt {
  address: string;
  amountSat: bigint;
  lightningAddress: string | null;
  comment: string | null;
  lud18PayerData: ILNUrlPayResponsePayerData | null;
}

// Recompute from LND's current history. A replacement transaction can have a
// different txid, and a single batch can pay several distinct requests.
export async function matchOnchainRequests(db: Database, transactions: Transaction[]) {
  const matches = new Map<string, OnchainReceipt[]>();
  const byAddress = new Map<string, Map<Transaction, bigint>>();
  for (const tx of transactions) {
    if (tx.amount <= 0n) continue;
    for (const output of tx.outputDetails) {
      if (!output.isOurAddress || !output.address) continue;
      const amounts = byAddress.get(output.address) ?? new Map<Transaction, bigint>();
      amounts.set(tx, (amounts.get(tx) ?? 0n) + output.amount);
      byAddress.set(output.address, amounts);
    }
  }

  // Keep each query below SQLite's bind variable limit.
  const addresses = Array.from(byAddress.keys());
  for (let i = 0; i < addresses.length; i += 500) {
    const batch = addresses.slice(i, i + 500);
    const { rows } = await db.executeSql(
      `SELECT address, amountSat, lightningAddress, comment,
              lud18PayerDataName, lud18PayerDataIdentifier, lud18PayerDataEmail
       FROM lnurl_pay_onchain_request WHERE address IN (${batch.map(() => "?").join(",")})`,
      batch,
    );
    for (const row of rows) {
      const amountSat = BigInt(row.amountSat);
      // Only attribute one receipt if someone reuses the address.
      let first: Transaction | undefined;
      for (const [tx, amount] of byAddress.get(row.address)!) {
        if (amount !== amountSat) continue;
        if (
          !first ||
          tx.numConfirmations > first.numConfirmations ||
          (tx.numConfirmations === first.numConfirmations && tx.timeStamp < first.timeStamp)
        ) {
          first = tx;
        }
      }
      if (!first) continue;
      const receipts = matches.get(first.txHash) ?? [];
      receipts.push({
        address: row.address,
        amountSat,
        lightningAddress: row.lightningAddress,
        comment: row.comment,
        lud18PayerData:
          row.lud18PayerDataName || row.lud18PayerDataIdentifier || row.lud18PayerDataEmail
            ? {
                name: row.lud18PayerDataName ?? undefined,
                identifier: row.lud18PayerDataIdentifier ?? undefined,
                email: row.lud18PayerDataEmail ?? undefined,
              }
            : null,
      });
      matches.set(first.txHash, receipts);
    }
  }
  return matches;
}
