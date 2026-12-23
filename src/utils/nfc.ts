// Other records on a tag (a website, for example) may precede the payment request.
// Leave decoding, network checks and confirmation to the regular scanner.
export function nfcPaymentRequest(records: string[]): string | undefined {
  for (const record of records) {
    let value = record.trim().replace(/^blixtwallet:/i, "");
    if (/^(?:bitcoin:|https?:\/\/)/i.test(value)) {
      const uri = value.split("#", 1)[0];
      const query = uri.indexOf("?");
      if (query < 0) continue;
      const lightning = /(?:^|&)lightning=([^&\s]+)/i.exec(uri.slice(query + 1))?.[1];
      if (!lightning) continue;
      try {
        value = decodeURIComponent(lightning);
      } catch {
        continue;
      }
    }
    const request = value.replace(/^lightning:/i, "");
    if (
      /^ln(?:bc|bcrt|tb|tbs|sb)(?:\d+[munp]?)?1[a-z0-9]+$/i.test(request) ||
      /^(?:lnurl1[a-z0-9]+|(?:lnurl[pwc]|keyauth):\/\/\S+)$/i.test(request) ||
      /^[^@\s/:]+@[^@\s/:]+$/.test(request)
    ) {
      return request;
    }
  }
  return undefined;
}

export function nfcPaymentErrorKey(records: string[]) {
  // Noah's amountless request contains only an on-chain address and an Ark address.
  return records.some((value) => /^bitcoin:/i.test(value.trim()) && !/[?&]lightning=/i.test(value))
    ? "nfcNoInvoice"
    : "nfcEmpty";
}
