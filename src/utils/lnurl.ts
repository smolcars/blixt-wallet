function isLocalRegtestHost(hostWithOptionalPort: string): boolean {
  const trimmed = hostWithOptionalPort.trim().toLowerCase();
  if (!trimmed) {
    return false;
  }
  const hostname = trimmed.startsWith("[")
    ? trimmed.slice(1, trimmed.indexOf("]"))
    : trimmed.split(":")[0];

  if (
    hostname === "localhost" ||
    hostname === "::1" ||
    hostname.endsWith(".local") ||
    hostname === "10.0.2.2"
  ) {
    return true;
  }

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!ipv4Match) {
    return false;
  }
  const octets = ipv4Match.slice(1).map(Number);
  if (octets.some((octet) => octet > 255)) {
    return false;
  }
  const [a, b] = octets;
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

/**
 * Returns "http" only for local/private dev hosts on regtest (such as the local
 * Lightning Box server), keeping "https" everywhere on other chains and for
 * public domains.
 */
export function getLnurlProtocol(hostOrAuthorityPath: string, chain: string): "http" | "https" {
  const authority = hostOrAuthorityPath.split("/")[0] ?? "";
  if (chain === "regtest" && isLocalRegtestHost(authority)) {
    return "http";
  }
  return "https";
}

export function getLightningBoxDomain(serverUrl: string): string {
  try {
    return new URL(serverUrl).host;
  } catch {
    return "";
  }
}
