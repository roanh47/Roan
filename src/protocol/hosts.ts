/**
 * Whether a hostname is a private, loopback or otherwise non-public
 * address, judged by spelling alone.
 *
 * Used where a model-supplied URL is fetched (web_fetch): the tailnet
 * range (100.64.0.0/10) counts as private here — it is the owner's own
 * machines — as do link-local/metadata, CGNAT, documentation and
 * multicast ranges, IPv6 loopback/ULA/link-local, IPv4-mapped IPv6,
 * and the local name suffixes. DNS is never consulted, so a public
 * name that resolves to a private address (rebinding) is not caught
 * by this check; callers must not describe it as doing so.
 */

function ipv4Parts(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const numbers = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN));
  return numbers.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? numbers : null;
}

function isPrivateIpv4(parts: readonly number[]): boolean {
  const [a = 0, b = 0] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // tailnet / CGNAT
  if (a === 169 && b === 254) return true; // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && (b === 0 || b === 168)) return true;
  if (a === 198 && (b === 18 || b === 19 || b === 51)) return true;
  if (a === 203 && b === 0) return true; // documentation
  if (a >= 224) return true; // multicast and reserved
  return false;
}

/** True for loopback/private/link-local/metadata hostnames and literals. */
export function isPrivateHostname(raw: string): boolean {
  const host = raw.toLowerCase().replace(/^\[(.*)\]$/, "$1").replace(/\.$/, "");
  if (host.length === 0) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  ) {
    return true;
  }
  const v4 = ipv4Parts(host);
  if (v4 !== null) return isPrivateIpv4(v4);
  if (host.includes(":")) {
    // IPv6 literal (the URL parser has already normalised it).
    if (host === "::1" || host === "::") return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(host);
    if (mapped?.[1] !== undefined) {
      const inner = ipv4Parts(mapped[1]);
      return inner === null ? true : isPrivateIpv4(inner);
    }
    const first = Number.parseInt(host.split(":")[0] ?? "", 16);
    if (Number.isNaN(first)) return true;
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if (host.startsWith("2001:db8:") || host === "2001:db8::") return true;
    if ((first & 0xff00) === 0xff00) return true; // multicast
    return false;
  }
  return false;
}
