import type { Database } from "react-native-turbo-sqlite";

const lnurlPayOnchainSchema = `CREATE TABLE IF NOT EXISTS lnurl_pay_onchain_request (
    address TEXT NOT NULL PRIMARY KEY,
    amountSat TEXT NOT NULL,
    descriptionHash TEXT NOT NULL,
    lightningAddress TEXT,
    comment TEXT,
    lud18PayerDataName TEXT,
    lud18PayerDataIdentifier TEXT,
    lud18PayerDataEmail TEXT
  )`;

const schema = [
  `CREATE TABLE tx (
    id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    duration REAL NULL,
    expire TEXT NOT NULL,
    value TEXT NOT NULL,
    valueMsat TEXT NOT NULL,
    amtPaidSat TEXT NOT NULL,
    amtPaidMsat TEXT NOT NULL,
    fee TEXT NULL,
    feeMsat TEXT NULL,
    description TEXT NOT NULL,
    remotePubkey TEXT NOT NULL,
    status TEXT NOT NULL,
    paymentRequest TEXT NOT NULL,
    rHash TEXT NOT NULL,
    nodeAliasCached TEXT NULL,
    payer TEXT NULL,
    valueUSD REAL NULL,
    valueFiat REAL NULL,
    valueFiatCurrency STRING NULL,
    tlvRecordName STRING NULL,
    locationLong REAL NULL,
    locationLat REAL NULL,
    website TEXT NULL,
    type TEXT NOT NULL DEFAULT "NORMAL",
    preimage TEXT NOT NULL DEFAULT "00",
    lnurlPayResponse TEXT NULL,
    identifiedService TEXT NULL,
    note TEXT NULL,
    lightningAddress TEXT NULL,
    lud16IdentifierMimeType TEXT NULL,
    lud18PayerDataName TEXT NULL,
    lud18PayerDataIdentifier TEXT NULL,
    lud18PayerDataEmail TEXT NULL,
    nostrZapRequest TEXT NULL,
    nostrZapReceiptStatus TEXT NULL
  )`,

  `CREATE TABLE tx_hops (
    id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    txId INTEGER NOT NULL,
    chanId INTEGER NULL,
    chanCapacity INTEGER NULL,
    amtToForward INTEGER NOT NULL,
    amtToForwardMsat INTEGER NOT NULL,
    fee INTEGER NOT NULL,
    feeMsat INTEGER NOT NULL,
    expiry INTEGER NULL,
    pubkey TEXT NULL
  )`,
  `CREATE INDEX tx_hops_tx_id ON tx_hops(txId)`,

  `CREATE TABLE channel_event (
    id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    txId STRING NOT NULL,
    type STRING NOT NULL
  )`,

  lnurlPayOnchainSchema,

  `CREATE TABLE contact (
    id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    domain TEXT NOT NULL,
    type TEXT NOT NULL,
    lightningAddress TEXT NULL,
    lud16IdentifierMimeType TEXT NULL,
    lnUrlPay TEXT NULL,
    lnUrlWithdraw TEXT NULL,
    note TEXT NOT NULL,
    label TEXT NULL
  )`,
];

const migrations: string[][] = [];

export const getInitialSchema = () => schema;

export const migrateLnurlPayOnchain = async (db: Database) => {
  await db.executeSql(lnurlPayOnchainSchema, []);

  // Preserve reservations issued by the first LNURL-pay builds. Keep their
  // issuance order for the address gap check, even if setup is interrupted.
  const { rows } = await db.executeSql(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'lnurl_onchain_request'",
    [],
  );
  if (rows.length > 0) {
    await db.executeSql(
      `INSERT OR IGNORE INTO lnurl_pay_onchain_request
         (address, amountSat, descriptionHash, lightningAddress, comment,
          lud18PayerDataName, lud18PayerDataIdentifier, lud18PayerDataEmail)
       SELECT address, amountSat, descriptionHash, lightningAddress, comment,
              payerName, payerIdentifier, payerEmail
       FROM lnurl_onchain_request ORDER BY rowid`,
      [],
    );
    await db.executeSql("DROP TABLE lnurl_onchain_request", []);
  }
};

export default migrations;
