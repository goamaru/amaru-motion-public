import { describe, it, expect, vi } from "vitest";
vi.mock("../store/transaction", () => ({ withCrmTransaction: vi.fn() }));
import { publicAddress, websiteUrl, websiteMetadata } from "../enrichment";
describe("public company metadata boundary", () => {
  it.each([
    "127.0.0.1",
    "10.2.3.4",
    "100.64.1.1",
    "169.254.169.254",
    "172.31.1.1",
    "192.168.1.1",
    "0.0.0.0",
    "::1",
    "::ffff:127.0.0.1",
    "fc00::1",
    "fe80::1",
    "2001:db8::1",
    "2002:7f00:1::1",
  ])("blocks nonpublic %s", (address) =>
    expect(publicAddress(address)).toBe(false),
  );
  it.each(["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"])(
    "allows routable %s",
    (address) => expect(publicAddress(address)).toBe(true),
  );
  it.each([
    "http://example.com",
    "https://localhost",
    "https://intranet.local",
    "https://u:p@example.com",
    "https://example.com:444",
  ])("rejects unsafe URL %s", (url) => expect(() => websiteUrl(url)).toThrow());
  it("limits logos to the requested origin and never embeds website markup", () => {
    const origin = new URL("https://example.com");
    expect(
      websiteMetadata(
        '<meta name="description" content="Plain description"><meta property="og:image" content="https://private.example/logo">',
        origin,
      ),
    ).toEqual({ description: "Plain description", logo_url: null });
    expect(
      websiteMetadata('<link rel="icon" href="/logo.png">', origin).logo_url,
    ).toBe("https://example.com/logo.png");
  });
});
