import { describe, expect, it } from "vitest";
import { explicitlyRequestsHolds, mayAskForMeetingTimes } from "../email-scheduling-request";

describe("explicit calendar permission in writing notes", () => {
  it.each([
    "Respond and offer some in person dates to meet in November and put holds.",
    "Offer lunch dates and place calendar holds",
    "Create three holds for a meeting",
    "Hold those times",
    "Block off those dates",
    "Don't send the email, just put holds on the calendar.",
    "Do not send anything; create three calendar holds.",
    "Don't create a draft, just put holds on those dates.",
  ])("recognizes %s", (text) => expect(explicitlyRequestsHolds(text)).toBe(true));
  it.each([
    "I'd love lunch in November. What dates work for you?",
    "Offer a few times",
    "Don't create holds",
    "Offer a few lunch dates but don't put those dates on hold.",
    "Offer November lunch dates, but do not create any new calendar holds.",
    "Don't actually add any more holds.",
    "I don't want you to create holds for these dates.",
    "Don't hold those times.",
    "Don't block off those dates.",
    "Do not block those times.",
    "Never block out those slots.",
    "Offer dates without blocking off those times.",
    "Avoid blocking those dates.",
    "No additional calendar holds; just offer dates.",
    "Offer dates without putting holds on my calendar",
    "No holds please, just draft",
    "Release the holds",
    "We already have holds on the calendar",
  ])("does not mutate for %s", (text) => expect(explicitlyRequestsHolds(text)).toBe(false));
});

/* Asking for times in your own words: words only decide whether the server's AI is asked; it decides. Cheryl asked for
   "a couple of options in November"; Arturo typed that he needed it to book him some in-person lunches. */
describe("notes that may be asking for times", () => {
  it.each([
    "I need it to book me some in-person lunches",
    "Propose a few dates for an in-person lunch in November",
    "I want the AI to propose a few dates for lunch in November",
    "Offer lunch in November",
    "Suggest we meet next week",
    "Throw out a couple of options in November",
    "Let's do lunch in November, send options",
    "Can you find us a time?",
    "Set up coffee",
    "Offer a few times",
    // These go to the AI too, which says no: words can't tell them apart.
    "Tuesday works, send the invite with the time",
    "Send the invoice before the due date",
  ])("asks about %s", (text) => expect(mayAskForMeetingTimes(text)).toBe(true));

  it.each([
    "Thank her for her email",
    "Send the slides and the pricing",
    "Tell him congratulations on the new role",
    "",
    // Ruled out in so many words: nothing to ask.
    "Offer a few lunch dates but don't put those dates on hold.",
    "Offer dates without putting holds on my calendar",
    "No holds please, just draft",
  ])("doesn't ask about %s", (text) => expect(mayAskForMeetingTimes(text)).toBe(false));
});
