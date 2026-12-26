interface ParsedAuthority {
  hostname: string;
  host: string;
}

function parseAuthority(hostOrAuthorityPath: string): ParsedAuthority | null {
  const trimmed = hostOrAuthorityPath.trim();
  if (!trimmed) {
    return null;
  }

  // Isolate the authority component before any path, query, fragment, or backslash delimiter.
  const authority = trimmed.split(/[/?#\\]/, 1)[0] ?? "";
  if (!authority || authority.includes("@") || /\s/.test(authority)) {
    return null;
  }

  if (authority.startsWith("[")) {
    const closeIdx = authority.indexOf("]");
    if (closeIdx <= 1) {
      return null;
    }
    const ipv6 = authority.slice(1, closeIdx).toLowerCase();
    const rest = authority.slice(closeIdx + 1);
    if (rest) {
      if (!/^:\d{1,5}$/.test(rest) || Number(rest.slice(1)) > 65535) {
        return null;
      }
    }
    return {
      hostname: ipv6,
      host: `[${ipv6}]${rest}`,
    };
  }

  const colonIdx = authority.indexOf(":");
  if (colonIdx !== -1) {
    if (authority.indexOf(":", colonIdx + 1) !== -1) {
      return null;
    }
    const hostname = authority.slice(0, colonIdx).toLowerCase();
    const portStr = authority.slice(colonIdx + 1);
    if (!hostname || !/^\d{1,5}$/.test(portStr) || Number(portStr) > 65535) {
      return null;
    }
    return {
      hostname,
      host: `${hostname}:${portStr}`,
    };
  }

  const hostname = authority.toLowerCase();
  return {
    hostname,
    host: hostname,
  };
}

function isLocalRegtestHost(hostOrAuthorityPath: string): boolean {
  const parsed = parseAuthority(hostOrAuthorityPath);
  if (!parsed) {
    return false;
  }
  const { hostname } = parsed;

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
 *
 * Parses the authority directly instead of relying on global `URL`, because
 * React Native's built-in `URL` implementation misparses bracketed IPv6 hosts
 * (e.g. returning "[" for `http://[::1]:18081/path`).
 */
export function getLnurlProtocol(hostOrAuthorityPath: string, chain: string): "http" | "https" {
  if (chain === "regtest" && isLocalRegtestHost(hostOrAuthorityPath)) {
    return "http";
  }
  return "https";
}

export function getLightningBoxDomain(serverUrl: string): string {
  const match = /^https?:\/\/(.+)$/i.exec(serverUrl.trim());
  if (!match) {
    return "";
  }
  return parseAuthority(match[1])?.host ?? "";
}
