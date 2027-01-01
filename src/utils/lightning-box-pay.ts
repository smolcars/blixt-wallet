import type {
  ILNUrlOnchainPayResponse,
  ILNUrlPayRequest,
  ILNUrlPayRequestMetadata,
  ILNUrlPayResponse,
  ILNUrlPayResponseError,
  ILNUrlPayResponsePayerData,
} from "../state/LNURL";
import type { LightningBoxProfile } from "../storage/app";

const COMMENT_LIMIT = 500;
// Default Bitcoin Core dust threshold for a P2TR output.
const ONCHAIN_MIN_MSAT = 330_000;
const ONCHAIN_MAX_MSAT = Math.floor(Number.MAX_SAFE_INTEGER / 1000) * 1000;

export function buildLightningBoxMetadata(
  profile: Pick<LightningBoxProfile, "message" | "longDescription" | "picture">,
  lightningBoxAddress: string,
  identifier?: string,
): string {
  const metadata: ILNUrlPayRequestMetadata = [["text/plain", profile.message]];
  if (profile.longDescription) {
    metadata.push(["text/long-desc", profile.longDescription]);
  }
  if (identifier) {
    metadata.push(["text/identifier", identifier]);
    if (profile.picture && identifier.toLowerCase() === lightningBoxAddress.toLowerCase()) {
      metadata.push([profile.picture.type, profile.picture.data]);
    }
  }
  return JSON.stringify(metadata);
}

export function lightningBoxPayRequest(
  metadata: string,
  remoteBalance: bigint,
  supportsPaymentOptions: boolean,
  onchainAvailable: boolean,
  nostrPubkey?: string | null,
): Omit<ILNUrlPayRequest, "callback"> {
  const lightningMax = Number(remoteBalance) * 1000;
  const request: Omit<ILNUrlPayRequest, "callback"> = {
    tag: "payRequest",
    minSendable: 1000,
    maxSendable: lightningMax,
    metadata,
    commentAllowed: COMMENT_LIMIT,
    payerData: {
      name: { mandatory: false },
      identifier: { mandatory: false },
      email: { mandatory: false },
    },
  };
  if (nostrPubkey) {
    request.allowsNostr = true;
    request.nostrPubkey = nostrPubkey;
  }
  // Older relays drop paymentOption, so they can only serve the legacy flow.
  if (supportsPaymentOptions) {
    request.maxSendable = Math.max(lightningMax, ONCHAIN_MAX_MSAT);
    request.paymentOptions = [
      {
        id: "lightning",
        type: "lightning",
        available: lightningMax >= request.minSendable,
        maxSendable: lightningMax,
      },
      {
        id: "onchain",
        type: "onchain",
        available: onchainAvailable,
        minSendable: ONCHAIN_MIN_MSAT,
        maxSendable: ONCHAIN_MAX_MSAT,
      },
    ];
  }
  return request;
}

interface PayCallback {
  option: "lightning" | "onchain";
  msat: number;
  comment?: string;
  payerData?: ILNUrlPayResponsePayerData;
  rawPayerData: string;
}

export function parsePayCallback(
  data: Record<string, unknown>,
  remoteBalance: bigint,
): PayCallback | ILNUrlPayResponseError {
  const { paymentOption = "lightning", amount, comment, payerdata } = data;
  const msat = typeof amount === "string" && /^\d+$/.test(amount) ? Number(amount) : amount;
  if (
    (paymentOption !== "lightning" && paymentOption !== "onchain") ||
    typeof msat !== "number" ||
    !Number.isSafeInteger(msat) ||
    (paymentOption === "onchain"
      ? msat % 1000 !== 0 || msat < ONCHAIN_MIN_MSAT || msat > ONCHAIN_MAX_MSAT
      : msat < 1000 || msat > Number(remoteBalance) * 1000)
  ) {
    return { status: "ERROR", reason: "Unsupported paymentOption" };
  }

  if (comment !== undefined && (typeof comment !== "string" || comment.length > COMMENT_LIMIT)) {
    return { status: "ERROR", reason: "Invalid or too long comment." };
  }

  let payerData: ILNUrlPayResponsePayerData | undefined;
  if (payerdata !== undefined) {
    const invalid = { status: "ERROR", reason: "Unable to parse payer data" } as const;
    if (typeof payerdata !== "string") return invalid;
    try {
      const parsed = JSON.parse(payerdata);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return invalid;
      const { name, email, identifier } = parsed;
      for (const value of [name, email, identifier]) {
        if (value !== undefined && (typeof value !== "string" || value.length > 64)) return invalid;
      }
      payerData = { name, email, identifier };
    } catch {
      return invalid;
    }
  }

  return { option: paymentOption, msat, comment, payerData, rawPayerData: payerdata ?? "" };
}

export function lightningPayResponse(
  paymentRequest: string,
  paymentOption?: unknown,
): ILNUrlPayResponse {
  return {
    pr: paymentRequest,
    routes: [],
    successAction: null,
    ...(paymentOption === "lightning" && { paymentOption: "lightning" }),
  };
}

export function onchainPayResponse(address: string, sat: number): ILNUrlOnchainPayResponse {
  const digits = String(sat).padStart(9, "0");
  const btc = digits.slice(0, -8) + "." + digits.slice(-8);
  return {
    status: "OK",
    paymentOption: "onchain",
    paymentDestination: address,
    paymentURI: `bitcoin:${address}?amount=${btc}`,
  };
}
