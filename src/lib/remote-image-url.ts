/**
 * Rules for proxying the images a sender embeds in a message.
 *
 * Loading those directly from the sender's server tells them the reader's IP
 * address and the moment the message was opened — which is exactly what a
 * tracking pixel is for. Fetching them from Motion instead means the sender
 * learns about Motion, not the reader.
 *
 * The catch is that a proxy fetches whatever a stranger's email tells it to,
 * from inside the network Motion runs in. These rules are what keep that from
 * becoming a way to reach things the internet cannot.
 */

/** Only web requests. Not files, not inline payloads, not smuggled protocols. */
const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);

export function parseRemoteImageUrl(value: string): URL | null {
  const trimmed = value.trim();
  if (!trimmed) return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) return null;
  if (!url.hostname) return null;
  /* Credentials in an image URL are never legitimate, and they are a tidy way
     to make a request look like it is addressed somewhere it is not. */
  if (url.username || url.password) return null;
  return url;
}

function ipv4Blocked(parts: number[]): boolean {
  const [a, b] = parts;
  return (
    a === 0 || // unspecified
    a === 127 || // loopback
    a === 10 || // private
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 168) || // private
    (a === 169 && b === 254) || // link-local, and cloud instance metadata
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 192 && b === 0) || // IETF protocol assignments
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    a >= 224 // multicast and reserved
  );
}

function parseIpv4(address: string): number[] | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;

  const numbers = parts.map((part) =>
    /^\d{1,3}$/.test(part) ? Number(part) : Number.NaN
  );
  return numbers.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    ? numbers
    : null;
}

/**
 * Whether an address is one the proxy must not reach.
 *
 * Checked against the address a hostname *resolves to*, never the hostname
 * itself: a sender controls their own DNS, so `images.example.com` is free to
 * answer 127.0.0.1 or the cloud metadata address.
 *
 * Anything unparseable is treated as blocked. A proxy that cannot tell where
 * it is about to connect should not connect.
 */
export function isBlockedImageAddress(address: string): boolean {
  const normalized = address.trim().toLowerCase();
  if (!normalized) return true;

  const ipv4 = parseIpv4(normalized);
  if (ipv4) return ipv4Blocked(ipv4);

  if (!normalized.includes(":")) return true;

  /* IPv4-mapped IPv6 (::ffff:127.0.0.1) reaches the same host as the bare
     IPv4 address, so it is judged by the same rules. */
  const mapped = normalized.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) {
    const parts = parseIpv4(mapped[1]);
    return parts ? ipv4Blocked(parts) : true;
  }

  if (normalized === "::" || normalized === "::1") return true;
  // Unique local (fc00::/7) and link-local (fe80::/10).
  if (/^f[cd][0-9a-f]{0,2}:/.test(normalized)) return true;
  if (/^fe[89ab][0-9a-f]?:/.test(normalized)) return true;

  return !/^[0-9a-f:.]+$/.test(normalized);
}

/** Where the reading pane points an external image instead of the sender. */
export function remoteImageProxyPath(url: string): string {
  return `/api/email/image?url=${encodeURIComponent(url)}`;
}
