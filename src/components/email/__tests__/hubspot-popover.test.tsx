/** @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  HubSpotPopover,
  type HubSpotEmailParticipant,
  type HubSpotPopoverProps,
} from "../hubspot-popover";

afterEach(cleanup);

/** Rita's thread from the screenshot: Rita is the HubSpot contact; Sav and Maxwell are copied. */
const SAV: HubSpotEmailParticipant = {
  email: "savannah@lcsharbor.org",
  name: "Sav Hart",
  status: "missing",
};
const MAXWELL: HubSpotEmailParticipant = {
  email: "maxwell@lcsharbor.org",
  name: "Maxwell",
  status: "error",
};

function renderPopover(overrides: Partial<HubSpotPopoverProps> = {}): HubSpotPopoverProps {
  const props: HubSpotPopoverProps = {
    open: true,
    senderName: "Rita Lara",
    senderEmail: "rita@lcsharbor.org",
    found: true,
    logging: false,
    logResult: null,
    onLog: vi.fn(),
    onOpenInHubSpot: vi.fn(),
    onClose: vi.fn(),
    associationsOpen: true,
    onToggleAssociations: vi.fn(),
    selectedAssociationIds: new Set(),
    onToggleAssociation: vi.fn(),
    assocQuery: "",
    onAssocQueryChange: vi.fn(),
    onCreateCompany: vi.fn(),
    onSuggest: vi.fn(),
    participantsToAdd: new Set(),
    onToggleParticipantToAdd: vi.fn(),
    ...overrides,
  };
  render(<HubSpotPopover {...props} />);
  return props;
}

function participantCheckbox(name: RegExp): HTMLInputElement {
  return screen.getByRole("checkbox", { name }) as HTMLInputElement;
}

describe("HubSpotPopover people on this email", () => {
  it("lets you tick people HubSpot doesn't have, or couldn't look up", () => {
    const props = renderPopover({ emailParticipants: [SAV, MAXWELL] });

    fireEvent.click(participantCheckbox(/Sav Hart/));
    fireEvent.click(participantCheckbox(/Maxwell/));

    expect(props.onToggleParticipantToAdd).toHaveBeenNthCalledWith(1, "savannah@lcsharbor.org");
    expect(props.onToggleParticipantToAdd).toHaveBeenNthCalledWith(2, "maxwell@lcsharbor.org");
  });

  it("shows a ticked person as added when the email is logged", () => {
    renderPopover({
      emailParticipants: [SAV],
      participantsToAdd: new Set(["savannah@lcsharbor.org"]),
    });

    expect(participantCheckbox(/Sav Hart/).checked).toBe(true);
    expect(screen.getByText("Added on log")).toBeTruthy();
  });

  it("keeps people already in HubSpot ticked and locked, since logging links them automatically", () => {
    renderPopover({
      emailParticipants: [{ ...SAV, status: "matched", contactId: "contact-sav" }],
    });

    const checkbox = participantCheckbox(/Sav Hart/);
    expect(checkbox.checked).toBe(true);
    expect(checkbox.disabled).toBe(true);
  });

  it("still lists the people on the email when the sender isn't in HubSpot", () => {
    renderPopover({ found: false, emailParticipants: [SAV] });

    expect(participantCheckbox(/Sav Hart/).disabled).toBe(false);
  });
});

describe("HubSpotPopover log button", () => {
  it("says it logs the whole thread when the conversation has several emails", () => {
    renderPopover({ threadEmailCount: 3 });

    expect(screen.getByRole("button", { name: /Log thread to HubSpot \(3 emails\)/ })).toBeTruthy();
  });

  it("keeps the single-email label for a one-email thread", () => {
    renderPopover({ threadEmailCount: 1 });

    expect(screen.getByRole("button", { name: /Log email to HubSpot/ })).toBeTruthy();
  });
});
