import { lookup } from "node:dns/promises";
import net from "node:net";

/** True for loopback, private, link-local, CGNAT, unique-local and unspecified addresses. */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v === "::" || v === "::1") return true;
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return /^(fc|fd|fe8|fe9|fea|feb)/.test(v);
  }
  return false;
}

export function hostAllowed(host: string, allowlist: string[]): boolean {
  const h = host.toLowerCase();
  return allowlist.some((a) => h === a || h.endsWith(`.${a}`));
}

/**
 * Refuse URLs that point into the server's own network (SSRF), unless the host is allowlisted.
 * Checks every address the name resolves to.
 */
export async function assertPublicUrl(rawUrl: string, allowlist: string[] = []): Promise<URL> {
  const url = new URL(rawUrl);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error(`Only http and https URLs can be fetched (got ${url.protocol}).`);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (hostAllowed(host, allowlist)) return url;
  if (host === "localhost" || host.endsWith(".localhost")) throw new Error(`${host} is a local address; add it to the allowed hosts to fetch it.`);
  const addrs = net.isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  if (addrs.some(isPrivateAddress)) throw new Error(`${host} points to a private network address; add it to the allowed hosts to fetch it.`);
  return url;
}
