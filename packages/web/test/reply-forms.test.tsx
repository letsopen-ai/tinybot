import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { parseReplyText, type FormValues } from "@tinybots/protocol";
import { ReplyBlocks } from "@/components/ReplyContent";
import {
  TRIP_FORM,
  cardFixture,
  renderCardReply,
} from "../../protocol/test/fixtures/cards";

const blocksOf = (id: string) => parseReplyText(renderCardReply(cardFixture(id).spec)).blocks;
type Forms = NonNullable<Parameters<typeof ReplyBlocks>[0]["forms"]>;

function host(answer?: FormValues, result: Awaited<ReturnType<Forms["submit"]>> = { ok: true }) {
  return { answer: vi.fn(() => answer), submit: vi.fn<Forms["submit"]>(async () => result) };
}

const el = <T extends Element = HTMLInputElement>(node: unknown) => node as T;
const alertText = () => screen.getByRole("alert").textContent;
const statusText = () => screen.getByRole("status").textContent;
const primaries = () => document.querySelectorAll(".replyActionPrimary");

describe("Choices", () => {
  it("shows what a tap sends and reports the option index", async () => {
    const onReplyClick = vi.fn();
    render(<ReplyBlocks blocks={blocksOf("choices_card")} onReplyClick={onReplyClick} />);
    expect(screen.getByRole("group", { name: "Which day works?" })).toBeTruthy();
    expect(screen.getByText("Sends “Book Saturday at 10:00 for two”")).toBeTruthy();
    expect(screen.queryByText("Sends “Friday”")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /Saturday/ }));
    expect(onReplyClick).toHaveBeenCalledWith("b1", "pick", "Book Saturday at 10:00 for two", 1);
  });

  it("sends the message when there is no live click path", async () => {
    const onReplyAction = vi.fn();
    render(<ReplyBlocks blocks={blocksOf("choices_card")} onReplyAction={onReplyAction} />);
    await userEvent.click(screen.getByRole("button", { name: /^Friday/ }));
    expect(onReplyAction).toHaveBeenCalledWith("Friday");
  });

  it("draws one primary across Choices, ActionButton and Form", () => {
    const choices = blocksOf("choices_card")[0]!;
    const form = blocksOf("form_card")[0]!;
    const view = render(<ReplyBlocks blocks={[{ ...choices, id: "b1" }, { ...form, id: "b2" }]} />);
    expect(primaries()).toHaveLength(1);
    expect(primaries()[0]!.textContent).toContain("Friday");
    view.unmount();
    render(<ReplyBlocks blocks={[{ ...form, id: "b1" }, { ...choices, id: "b2" }]} />);
    expect(primaries()).toHaveLength(1);
    expect(primaries()[0]!.textContent).toContain("Plan my trip");
  });

  it("is inert while streaming", () => {
    render(<ReplyBlocks blocks={blocksOf("choices_card")} live />);
    for (const button of screen.getAllByRole("button")) expect(el(button).matches(":disabled")).toBe(true);
  });
});

describe("Form", () => {
  it("draws all eight field kinds", () => {
    render(<ReplyBlocks blocks={blocksOf("form_card")} />);
    expect(el(screen.getByRole("textbox", { name: /Destination/ })).required).toBe(true);
    expect(screen.getByRole("textbox", { name: "Anything else" }).tagName).toBe("TEXTAREA");
    expect(el(screen.getByRole("spinbutton", { name: "Travellers" })).value).toBe("2");
    expect(screen.getByRole("combobox", { name: "Seat" })).toBeTruthy();
    const likes = screen.getByRole("group", { name: "Interests" });
    expect(el(within(likes).getByRole("checkbox", { name: "Food" })).checked).toBe(true);
    expect(el(screen.getByRole("switch", { name: "Need a hotel" })).checked).toBe(true);
    expect(el(screen.getByRole("slider", { name: "Budget" })).value).toBe("1200");
    expect(el(screen.getByLabelText("Departure")).type).toBe("date");
    expect(TRIP_FORM.fields).toHaveLength(9);
  });

  it("reveals a dependent field, validates, submits and then shows Answered and Edit", async () => {
    const forms = host();
    const user = userEvent.setup();
    render(<ReplyBlocks blocks={blocksOf("form_card")} forms={forms} />);
    await user.click(screen.getByRole("switch", { name: "Need a hotel" }));
    expect(screen.queryByLabelText("Hotel nights")).toBeNull();
    await user.click(screen.getByRole("switch", { name: "Need a hotel" }));
    await user.type(screen.getByLabelText("Hotel nights"), "3");

    await user.click(screen.getByRole("button", { name: "Plan my trip" }));
    expect(alertText()).toContain("Destination is required.");
    expect(forms.submit).not.toHaveBeenCalled();

    await user.type(screen.getByRole("textbox", { name: /Destination/ }), "Kyoto");
    await user.selectOptions(screen.getByLabelText("Seat"), "Aisle");
    await user.click(screen.getByRole("checkbox", { name: "Hiking" }));
    act(() => {
      fireEvent.change(screen.getByLabelText("Budget"), { target: { value: "900" } });
    });
    await user.click(screen.getByRole("button", { name: "Plan my trip" }));
    const values = {
      city: "Kyoto",
      people: 2,
      seat: "Aisle",
      likes: ["Food", "Hiking"],
      hotel: true,
      nights: 3,
      budget: 900,
      day: "2026-06-12",
    };
    expect(forms.submit).toHaveBeenCalledWith("b1", "form", values, expect.stringMatching(/^[0-9a-f]{32}$/));
    expect(statusText()).toContain("Answered");
    expect(screen.getByText("Destination: Kyoto")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Edit" }));
    expect(el(screen.getByRole("textbox", { name: /Destination/ })).value).toBe("Kyoto");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(statusText()).toContain("Answered");
  });

  it("restores the answered state from the chat", () => {
    render(<ReplyBlocks blocks={blocksOf("form_card")} forms={host({ city: "Oslo", hotel: false })} />);
    expect(screen.getByText("Need a hotel: No")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("keeps the values and says why when the bot is busy, then retries with the same id", async () => {
    const forms = host(undefined, { ok: false, message: "This chat is still working." });
    const user = userEvent.setup();
    render(<ReplyBlocks blocks={blocksOf("form_card")} forms={forms} />);
    const city = screen.getByRole("textbox", { name: /Destination/ });
    await user.type(city, "Kyoto");
    await user.click(screen.getByRole("button", { name: "Plan my trip" }));
    await user.click(screen.getByRole("button", { name: "Plan my trip" }));
    expect(alertText()).toContain("This chat is still working.");
    expect(el(city).value).toBe("Kyoto");
    expect(forms.submit.mock.calls[1]![3]).toBe(forms.submit.mock.calls[0]![3]);
    await user.type(city, "!");
    await user.click(screen.getByRole("button", { name: "Plan my trip" }));
    expect(forms.submit.mock.calls[2]![3]).not.toBe(forms.submit.mock.calls[0]![3]);
  });

  it("refuses a pasted secret before sending", async () => {
    const forms = host();
    const user = userEvent.setup();
    render(<ReplyBlocks blocks={blocksOf("form_card")} forms={forms} />);
    await user.type(screen.getByRole("textbox", { name: /Destination/ }), "password: hunter2!");
    await user.click(screen.getByRole("button", { name: "Plan my trip" }));
    expect(alertText()).toContain("looks like a secret");
    expect(forms.submit).not.toHaveBeenCalled();
  });

  it("is inert while streaming", () => {
    render(<ReplyBlocks blocks={blocksOf("form_card")} live />);
    expect(el(screen.getByRole("textbox", { name: /Destination/ })).matches(":disabled")).toBe(true);
    expect(el(screen.getByRole("switch")).matches(":disabled")).toBe(true);
    expect(el(screen.getByRole("checkbox", { name: "Food" })).matches(":disabled")).toBe(true);
    expect(el(screen.getByRole("button", { name: "Plan my trip" })).matches(":disabled")).toBe(true);
  });
});
