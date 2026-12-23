import { BlockList, isIP } from "node:net";

/** Header a trusted proxy uses to pass on the client address. */
export const trustedProxyHeaders = ["x-real-ip", "x-forwarded-for"] as const;
export type TrustedProxyHeader = (typeof trustedProxyHeaders)[number];

type Network = { address: string; prefix: number; type: "ipv4" | "ipv6" };

/** Accepts an exact address (`10.0.0.5`, `fd00::5`) or a CIDR network (`10.0.0.0/8`, `fd00::/8`). */
function network(entry: string): Network | undefined {
  const [address, bits, extra] = entry.split("/");
  const version = isIP(address ?? "");
  if (!address || !version || extra !== undefined) return undefined;
  const max = version === 4 ? 32 : 128;
  if (bits !== undefined && !/^\d{1,3}$/.test(bits)) return undefined;
  const prefix = bits === undefined ? max : Number(bits);
  // A zero-length prefix would trust every client.
  if (prefix < 1 || prefix > max) return undefined;
  return { address, prefix, type: version === 4 ? "ipv4" : "ipv6" };
}

/**
 * Keeps one list per family: BlockList matches IPv4 addresses against IPv6
 * rules through their mapped form, so `::/1` would otherwise trust all IPv4.
 */
function trustedNetworks(entries: readonly string[]) {
  const lists = { ipv4: new BlockList(), ipv6: new BlockList() };
  for (const entry of entries) {
    const value = network(entry);
    if (!value) throw new Error(`TRUSTED_PROXY_IPS accepts IP addresses and CIDR networks only: ${entry}`);
    try {
      lists[value.type].addSubnet(value.address, value.prefix, value.type);
    } catch {
      throw new Error(`TRUSTED_PROXY_IPS accepts IP addresses and CIDR networks only: ${entry}`);
    }
  }
  return (ip: string) => isIP(ip) === 4 ? lists.ipv4.check(ip, "ipv4") : lists.ipv6.check(ip, "ipv6");
}

/** Splits and validates the comma-separated TRUSTED_PROXY_IPS setting. */
export function parseTrustedProxies(value: string): string[] {
  const entries = value.split(",").map((entry) => entry.trim()).filter(Boolean);
  trustedNetworks(entries);
  return entries;
}

/** Returns a plain IP address, unwrapping IPv4-mapped IPv6 and `ip:port` forms, or undefined. */
function address(value: string): string | undefined {
  const raw = value.trim();
  const withPort = /^\[([^\]]+)\](?::\d{1,5})?$/.exec(raw) ?? /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/.exec(raw);
  const trimmed = withPort?.[1] ?? raw;
  const unmapped = /^::ffff:/i.test(trimmed) && isIP(trimmed.slice(7)) === 4 ? trimmed.slice(7) : trimmed;
  return isIP(unmapped) ? unmapped : undefined;
}

/**
 * Resolves the client address for rate limits and audit records.
 *
 * Headers are read only when the connecting peer is a trusted proxy. With
 * `x-forwarded-for`, hops are read right to left and the first address outside
 * the trusted networks is the client, so addresses a client adds itself are ignored.
 */
export function createClientIpResolver(trustedProxies: readonly string[], header: TrustedProxyHeader) {
  const isTrusted = trustedNetworks(trustedProxies);
  return (peerAddress: string, headers: Headers): string => {
    const peer = address(peerAddress);
    if (!peer) return peerAddress.replace(/^::ffff:/i, "");
    if (!isTrusted(peer)) return peer;
    if (header === "x-real-ip") return address(headers.get("x-real-ip") ?? "") ?? peer;
    const hops = (headers.get("x-forwarded-for") ?? "").split(",");
    let client = peer;
    for (let index = hops.length - 1; index >= 0; index--) {
      const hop = address(hops[index] ?? "");
      // Stop at a malformed hop: everything to its left is unverifiable.
      if (!hop) return client;
      client = hop;
      if (!isTrusted(hop)) return hop;
    }
    return client;
  };
}
