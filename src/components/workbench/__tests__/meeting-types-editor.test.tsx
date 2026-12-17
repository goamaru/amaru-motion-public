/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MeetingTypesEditor } from "../meeting-types-editor";
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("adds regular meetings, coaching, sales and office hours with independent links and preserves existing types", async () => {
  const original = { id: "intro", name: "Intro call", durationMinutes: 30, meetingMode: "zoom", bookingLink: "https://example.test/intro", keywords: [], enabled: true, isDefault: true };
  let saved: Array<Record<string, unknown>> = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "PUT") { saved = JSON.parse(String(init.body)).profiles; return Response.json(saved); }
    return Response.json([original]);
  }));
  render(<MeetingTypesEditor />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit meeting types" }));
  for (const name of ["Regular meeting", "Coaching session", "Sales meeting", "Office hours"]) fireEvent.click(screen.getByRole("button", { name }));
  const links = screen.getAllByLabelText("Booking link for this type");
  expect(links).toHaveLength(5);
  for (const [index, path] of ["regular", "coaching", "sales", "office-hours"].entries()) fireEvent.change(links[index + 1], { target: { value: `https://example.test/${path}` } });
  fireEvent.click(screen.getByRole("button", { name: "Save meeting types" }));
  await waitFor(() => expect(screen.getByText("Saved")).toBeTruthy());
  expect(saved[0]).toEqual(original);
  expect(saved[1]).toMatchObject({ name: "Regular meeting", durationMinutes: 30, meetingMode: "zoom" });
  expect(saved.slice(1).map((item) => item.bookingLink)).toEqual(["https://example.test/regular", "https://example.test/coaching", "https://example.test/sales", "https://example.test/office-hours"]);
});

const type = (id: string, name: string, durationMinutes: number, bookingLink: string, meetingMode = "zoom") =>
  ({ id, name, durationMinutes, meetingMode, bookingLink, keywords: [], enabled: true, isDefault: id === "intro" });

it("warns when meeting types of different lengths share one booking link", async () => {
  const shared = "https://example.test/book";
  vi.stubGlobal("fetch", vi.fn(async () => Response.json([
    type("intro", "Intro call", 30, shared),
    type("in-person", "In person", 60, shared, "in_person"),
    type("coaching", "Coaching session", 60, "https://example.test/coaching"),
  ])));
  render(<MeetingTypesEditor />);
  expect(await screen.findByText(
    "Intro call and In person use the same booking link, but they last 30 and 60 minutes. A booking link books one length, so give each length its own link."
  )).toBeTruthy();
});

it("says nothing when a shared link serves one length only", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json([
    type("intro", "Intro call", 30, "https://example.test/book"),
    type("regular", "Regular meeting", 30, "https://example.test/book"),
    type("in-person", "In person", 60, "https://example.test/lunch-hour", "in_person"),
  ])));
  render(<MeetingTypesEditor />);
  await screen.findByText("Intro call");
  expect(screen.queryByText(/use the same booking link/)).toBeNull();
});

it("reloads quietly when the default link changes, so the warning matches the links in use", async () => {
  let link = "https://example.test/book";
  const fetcher = vi.fn(async () => Response.json([
    type("intro", "Intro call", 30, "https://example.test/book"),
    type("in-person", "In person", 60, link, "in_person"),
  ]));
  vi.stubGlobal("fetch", fetcher);
  const { rerender } = render(<MeetingTypesEditor defaultBookingLink="https://example.test/book" />);
  await screen.findByText(/use the same booking link/);
  link = "https://example.test/lunch-hour";
  rerender(<MeetingTypesEditor defaultBookingLink="https://example.test/new" />);
  expect(screen.queryByText("Loading meeting types…")).toBeNull();
  await waitFor(() => expect(screen.queryByText(/use the same booking link/)).toBeNull());
  expect(fetcher).toHaveBeenCalledTimes(2);
});
