interface ParsedAuthority {
  hostname: string;
  host: string;
  ipv6Groups?: number[];
}

function parseStrictIpv4(value: string): [number, number, number, number] | null {
  const parts = value.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const octets: number[] = [];
  for (const part of parts) {
    // Reject leading zeros (e.g. "010") which some transports interpret as octal.
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) {
      return null;
    }
    const octet = Number(part);
    if (octet > 255) {
      return null;
    }
    octets.push(octet);
  }
  return [octets[0], octets[1], octets[2], octets[3]];
}

function isPrivateOrLoopbackIpv4([a, b]: [number, number, number, number]): boolean {
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

function parseIpv6(raw: string): number[] | null {
  if (!raw || !/^[0-9a-f:.]+$/.test(raw)) {
    return null;
  }

  const halves = raw.split("::");
  if (halves.length > 2) {
    return null;
  }
  const hasCompression = halves.length === 2;
  const leftParts = halves[0] ? halves[0].split(":") : [];
  const rightParts = hasCompression && halves[1] ? halves[1].split(":") : [];

  let ipv4Groups: number[] = [];
  const tailContainer = hasCompression ? rightParts : leftParts;
  if (tailContainer.length > 0 && tailContainer[tailContainer.length - 1].includes(".")) {
    const ipv4 = parseStrictIpv4(tailContainer.pop()!);
    if (!ipv4) {
      return null;
    }
    ipv4Groups = [(ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]];
  }

  const parseHextets = (parts: string[]): number[] | null => {
    const groups: number[] = [];
    for (const part of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) {
        return null;
      }
      groups.push(Number.parseInt(part, 16));
    }
    return groups;
  };

  const leftGroups = parseHextets(leftParts);
  const rightGroups = parseHextets(rightParts);
  if (!leftGroups || !rightGroups) {
    return null;
  }

  const tailGroups = hasCompression ? [...rightGroups, ...ipv4Groups] : [];
  const headGroups = hasCompression ? leftGroups : [...leftGroups, ...ipv4Groups];

  if (hasCompression) {
    const missing = 8 - (headGroups.length + tailGroups.length);
    if (missing < 1) {
      return null;
    }
    return [...headGroups, ...new Array<number>(missing).fill(0), ...tailGroups];
  }

  if (headGroups.length !== 8) {
    return null;
  }
  return headGroups;
}

function isLocalIpv6(groups: number[]): boolean {
  const isLoopback =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    groups[6] === 0 &&
    groups[7] === 1;
  if (isLoopback) {
    return true;
  }

  const isIpv4Mapped =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff;
  if (isIpv4Mapped) {
    return isPrivateOrLoopbackIpv4([
      groups[6] >> 8,
      groups[6] & 0xff,
      groups[7] >> 8,
      groups[7] & 0xff,
    ]);
  }

  return false;
}

function isValidPort(portStr: string): boolean {
  return /^[1-9]\d{0,4}$/.test(portStr) && Number(portStr) <= 65535;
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
    const ipv6Groups = parseIpv6(ipv6);
    if (!ipv6Groups) {
      return null;
    }
    const rest = authority.slice(closeIdx + 1);
    if (rest) {
      if (!rest.startsWith(":") || !isValidPort(rest.slice(1))) {
        return null;
      }
    }
    return {
      hostname: ipv6,
      host: `[${ipv6}]${rest}`,
      ipv6Groups,
    };
  }

  if (authority.includes("[") || authority.includes("]")) {
    return null;
  }

  const colonIdx = authority.indexOf(":");
  if (colonIdx !== -1) {
    if (authority.indexOf(":", colonIdx + 1) !== -1) {
      return null;
    }
    const hostname = authority.slice(0, colonIdx).toLowerCase();
    const portStr = authority.slice(colonIdx + 1);
    if (!hostname || !isValidPort(portStr)) {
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

  if (parsed.ipv6Groups) {
    return isLocalIpv6(parsed.ipv6Groups);
  }

  const { hostname } = parsed;
  if (hostname === "localhost" || hostname.endsWith(".local")) {
    return true;
  }

  const ipv4 = parseStrictIpv4(hostname);
  return ipv4 !== null && isPrivateOrLoopbackIpv4(ipv4);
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
