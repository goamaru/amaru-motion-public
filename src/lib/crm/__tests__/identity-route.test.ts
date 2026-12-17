import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => vi.fn());
const changeIdentity = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ auth }));
vi.mock("@/lib/crm/store/records", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/crm/store/records")>()),
  changeIdentity,
}));
import { PATCH } from "@/app/api/crm/[[...path]]/route";

const owner = "00000000-0000-4000-8000-0000000000aa";
const person = "11111111-1111-4111-8111-111111111111";
beforeEach(() => {
  auth.mockReset().mockResolvedValue({ user: { id: owner } });
  changeIdentity.mockReset();
});
describe("Changing someone's LinkedIn profile", () => {
  it("sends the change to their record and answers with what was saved", async () => {
    const change = {
      kind: "linkedin",
      from: "https://www.linkedin.com/in/sam-old",
      to: "linkedin.com/in/sam-new",
    };
    changeIdentity.mockResolvedValue({
      value: "https://www.linkedin.com/in/sam-new",
    });
    const response = await PATCH(
      new Request(`https://motion.test/api/crm/identity/${person}`, {
        method: "PATCH",
        body: JSON.stringify(change),
      }),
      { params: Promise.resolve({ path: ["identity", person] }) },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      value: "https://www.linkedin.com/in/sam-new",
    });
    expect(changeIdentity).toHaveBeenCalledWith(person, change);
  });
});
