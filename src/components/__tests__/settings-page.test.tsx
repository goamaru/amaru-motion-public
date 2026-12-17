/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/components/dashboard-header", () => ({
  DashboardHeader: () => null,
}));
import SettingsPage from "@/app/(dashboard)/settings/page";

// What GET and PUT /api/settings send for a saved key: the key itself never
// leaves the server, only bullets and its last four characters.
const MASKED = "••••••••••••••••wxyz";
const KEY_LABEL = "Wave Full Access Token";
const BUSINESS_LABEL = "Wave business ID (blank = your only business)";
const PASTED = "pasted-for-this-test-not-a-real-key-4321";
const waveRows = (token: string, business = "") => ({
  wave: [
    {
      key: "wave_access_token",
      value: token,
      label: KEY_LABEL,
      category: "wave",
      is_secret: true,
    },
    {
      key: "wave_business_id",
      value: business,
      label: BUSINESS_LABEL,
      category: "wave",
      is_secret: false,
    },
  ],
});

let saved: ReturnType<typeof waveRows>;
const puts: unknown[] = [];

beforeEach(() => {
  puts.length = 0;
  saved = waveRows(MASKED);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "PUT") return Response.json(saved);
      const sent = JSON.parse(String(init.body));
      puts.push(sent);
      // The server answers with every setting, a key masked again.
      for (const { key, value } of sent.updates as Array<{
        key: string;
        value: string;
      }>) {
        const [token, business] = saved.wave.map((row) => row.value);
        saved =
          key === "wave_access_token"
            ? waveRows(`${"•".repeat(16)}${value.slice(-4)}`, business)
            : waveRows(token, value);
      }
      return Response.json(saved);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Wave on the Settings page", () => {
  it("has a Wave card that says what the key is for, with the key hidden", async () => {
    render(<SettingsPage />);

    expect(await screen.findByRole("heading", { name: "Wave" })).toBeTruthy();
    expect(
      screen.getByText(
        "Read-only access to your invoices for ongoing CRM deals. Create a Full Access Token in Wave's Developer Portal and paste it here. Motion never changes anything in Wave.",
      ),
    ).toBeTruthy();
    const key = screen.getByLabelText(KEY_LABEL) as HTMLInputElement;
    expect(key.type).toBe("password");
    // Just what the server sent, never more of the key.
    expect(key.value).toBe(MASKED);
    expect(
      (screen.getByLabelText(BUSINESS_LABEL) as HTMLInputElement).type,
    ).toBe("text");
  });

  it("saves a business without sending the key back", async () => {
    render(<SettingsPage />);

    fireEvent.change(await screen.findByLabelText(BUSINESS_LABEL), {
      target: { value: "biz-side" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));

    await screen.findByText("Settings saved");
    expect(puts).toEqual([
      { updates: [{ key: "wave_business_id", value: "biz-side" }] },
    ]);
    expect((screen.getByLabelText(KEY_LABEL) as HTMLInputElement).value).toBe(
      MASKED,
    );
  });

  it("saves a pasted key as typed, then shows it masked again", async () => {
    render(<SettingsPage />);

    fireEvent.change(await screen.findByLabelText(KEY_LABEL), {
      target: { value: PASTED },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));

    await screen.findByText("Settings saved");
    expect(puts).toEqual([
      { updates: [{ key: "wave_access_token", value: PASTED }] },
    ]);
    const key = screen.getByLabelText(KEY_LABEL) as HTMLInputElement;
    expect(key.value).toBe(`${"•".repeat(16)}4321`);
    expect(document.body.innerHTML).not.toContain(PASTED);
  });
});
