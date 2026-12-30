// Keep the existing comma-separated editing format and array-backed setting.
export function parseBitcoinNodes(value: string): string[] {
  return [
    ...new Set(
      value
        .split(",")
        .map((node) => node.replaceAll('"', "").trim())
        .filter(Boolean),
    ),
  ];
}

export function serializeBitcoinNodes(nodes: string[]): string {
  return parseBitcoinNodes(nodes.join(",")).join(",");
}

export function isValidBitcoinNode(node: string): boolean {
  // Accept hostnames, IPv4, IPv6 and optional ports, including onion addresses.
  // Reject URLs and characters that cannot belong in a single lnd config value.
  return node.length > 0 && !/[\s/\\=,"#]/.test(node);
}
