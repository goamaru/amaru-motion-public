import { describe, expect, it } from "vitest";
import {
  isBlockedImageAddress,
  parseRemoteImageUrl,
  remoteImageProxyPath,
} from "../remote-image-url";

describe("parseRemoteImageUrl", () => {
  it("accepts an ordinary tracking-pixel URL", () => {
    expect(parseRemoteImageUrl("https://cdn.example.com/pixel.gif")?.host).toBe(
      "cdn.example.com"
    );
  });

  it("accepts plain http, which plenty of senders still use", () => {
    expect(parseRemoteImageUrl("http://cdn.example.com/logo.png")).not.toBeNull();
  });

  /* A proxy fetches whatever it is handed, and this input arrives inside
     untrusted mail. Anything that is not a web request is refused outright. */
  it.each([
    ["file:///etc/passwd", "the local filesystem"],
    ["ftp://example.com/logo.png", "a non-web protocol"],
    ["gopher://example.com/", "a protocol useful for smuggling requests"],
    ["data:image/png;base64,AAAA", "an inline payload"],
    ["javascript:alert(1)", "script"],
  ])("refuses %s (%s)", (url) => {
    expect(parseRemoteImageUrl(url)).toBeNull();
  });

  /* Credentials in an image URL are never legitimate, and they are a tidy way
     to make a request look like it is going somewhere it is not. */
  it("refuses a URL carrying embedded credentials", () => {
    expect(parseRemoteImageUrl("https://user:pass@cdn.example.com/p.gif")).toBeNull();
  });

  it("refuses a URL whose credentials are only a username", () => {
    expect(parseRemoteImageUrl("https://internal@cdn.example.com/p.gif")).toBeNull();
  });

  it("refuses something that is not a URL", () => {
    expect(parseRemoteImageUrl("not a url")).toBeNull();
  });

  it("refuses an empty value", () => {
    expect(parseRemoteImageUrl("   ")).toBeNull();
  });
});

describe("isBlockedImageAddress", () => {
  /* The address a hostname resolves to is what matters. A sender controls
     their own DNS, so evil.example.com may answer 127.0.0.1. */
  it.each([
    ["127.0.0.1", "loopback"],
    ["127.1.2.3", "loopback range"],
    ["0.0.0.0", "unspecified"],
    ["10.0.0.5", "private class A"],
    ["172.16.0.5", "private class B"],
    ["172.31.255.254", "top of private class B"],
    ["192.168.1.1", "private class C"],
    ["169.254.169.254", "cloud instance metadata"],
    ["169.254.1.1", "link-local"],
    ["100.64.0.1", "carrier-grade NAT"],
    ["192.0.0.1", "IETF protocol assignments"],
    ["198.18.0.1", "benchmarking range"],
    ["::1", "IPv6 loopback"],
    ["fc00::1", "IPv6 unique local"],
    ["fd12:3456::1", "IPv6 unique local"],
    ["fe80::1", "IPv6 link-local"],
    ["::ffff:127.0.0.1", "IPv4 loopback mapped into IPv6"],
    ["::ffff:169.254.169.254", "metadata address mapped into IPv6"],
  ])("blocks %s (%s)", (address) => {
    expect(isBlockedImageAddress(address)).toBe(true);
  });

  it.each([
    ["93.184.216.34", "an ordinary public address"],
    ["8.8.8.8", "a public resolver"],
    ["172.32.0.1", "just outside the private class B range"],
    ["11.0.0.1", "just outside private class A"],
    ["2606:2800:220:1:248:1893:25c8:1946", "a public IPv6 address"],
  ])("allows %s (%s)", (address) => {
    expect(isBlockedImageAddress(address)).toBe(false);
  });

  it("blocks an address it cannot make sense of, rather than assuming it is safe", () => {
    expect(isBlockedImageAddress("not-an-address")).toBe(true);
  });
});

describe("remoteImageProxyPath", () => {
  it("routes the image through Motion rather than the sender", () => {
    expect(remoteImageProxyPath("https://cdn.example.com/pixel.gif")).toBe(
      "/api/email/image?url=https%3A%2F%2Fcdn.example.com%2Fpixel.gif"
    );
  });

  it("encodes a query string so it survives as one parameter", () => {
    const path = remoteImageProxyPath("https://cdn.example.com/p.gif?id=1&u=2");

    expect(path).toContain("%3Fid%3D1%26u%3D2");
    expect(path.split("?").length).toBe(2);
  });
});
