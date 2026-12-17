import { describe, expect, it } from "vitest";
import { isPlaceholderName, isRealName } from "../names";

describe("stand-in names", () => {
  it("treats the address or its part before @ as a stand-in", () => {
    expect(isPlaceholderName("mcheungr", ["mcheungr@wilton.edu"])).toBe(true);
    expect(isPlaceholderName("MCheungr", ["mcheungr@wilton.edu"])).toBe(true);
    expect(isPlaceholderName("mcheungr@wilton.edu", ["mcheungr@wilton.edu"])).toBe(true);
    // Gmail addresses are stored without dots or +tags.
    expect(isPlaceholderName("vc.sofia", ["vcsofia@gmail.com"])).toBe(true);
    expect(isPlaceholderName("sam+crm", ["sam@example.org"])).toBe(true);
    expect(isPlaceholderName("", ["sam@example.org"])).toBe(true);
  });
  it("keeps real names, even ones that echo the address", () => {
    expect(isPlaceholderName("Maria Jose Cheung Robles", ["mcheungr@wilton.edu"])).toBe(false);
    expect(isPlaceholderName("John Smith", ["john.smith@example.org"])).toBe(false);
    expect(isPlaceholderName("Maria", ["mcheungr@wilton.edu"])).toBe(false);
  });
  it("only counts a name with letters that isn't a stand-in as real", () => {
    expect(isRealName("Maria Jose Cheung Robles", ["mcheungr@wilton.edu"])).toBe(true);
    expect(isRealName("mcheungr", ["mcheungr@wilton.edu"])).toBe(false);
    expect(isRealName("12345", ["sam@example.org"])).toBe(false);
    expect(isRealName("Zoë", ["z@example.org"])).toBe(true);
  });
});
