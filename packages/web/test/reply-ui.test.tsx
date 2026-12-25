import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { parseReplyText, parseStreamingReply, extractStreamingSpec } from "@tinybots/protocol";
import { cardFixture, renderCardReply } from "../../protocol/test/fixtures/cards";
import { ReplyBlocks } from "../src/components/ReplyContent";
import { AppStoreContext } from "../src/lib/AppContext";
import { createAppStore } from "../src/lib/store";

function renderReply(
  text: string,
  onReplyClick?: (blockId: string, elementId: string, message: string) => void,
) {
  return render(
    <AppStoreContext.Provider value={createAppStore()}>
      <ReplyBlocks
        blocks={parseReplyText(text).blocks}
        {...(onReplyClick ? { onReplyClick } : {})}
      />
    </AppStoreContext.Provider>,
  );
}

const renderFixture = (id: string) => renderReply(renderCardReply(cardFixture(id).spec));

const firstColumn = (table: HTMLElement) =>
  Array.from(table.querySelectorAll("tbody tr"), (row) => row.firstElementChild?.textContent);

describe("Table", () => {
  it("searches and sorts locally, numbers by value", async () => {
    const user = userEvent.setup();
    renderFixture("table_root");
    const table = screen.getByRole("table", { name: "Hosting plans" });
    const price = within(table).getByRole("button", { name: "Price per month" });
    await user.click(price);
    expect(firstColumn(table)).toEqual(["Starter", "Team", "Business"]);
    await user.click(price);
    expect(firstColumn(table)).toEqual(["Business", "Team", "Starter"]);
    expect(price.closest("th")?.getAttribute("aria-sort")).toBe("descending");
    await user.type(screen.getByRole("searchbox"), "email");
    expect(firstColumn(table)).toEqual(["Business", "Team"]);
    await user.type(screen.getByRole("searchbox"), "zzz");
    expect(screen.getByText("No matching rows.")).toBeTruthy();
  });
});

describe("Chart", () => {
  it("draws all four kinds and switches each to a table", async () => {
    const user = userEvent.setup();
    const { container } = renderFixture("charts");
    expect(container.querySelectorAll(".replyChart svg")).toHaveLength(4);
    const toggles = screen.getAllByRole("button", { name: "Table" });
    for (const toggle of toggles) await user.click(toggle);
    expect(container.querySelectorAll(".replyChart svg")).toHaveLength(0);
    const temperature = screen.getByRole("table", { name: "Temperature" });
    expect(temperature.textContent).toContain("-2 °C");
  });

  it("reads values with the keyboard", () => {
    const { container } = renderFixture("charts");
    const plot = screen.getByRole("img", { name: /^Visits by day/ });
    fireEvent.focus(plot);
    fireEvent.keyDown(plot, { key: "ArrowRight" });
    const tip = container.querySelector(".replyChartReadout");
    expect(tip?.textContent).toBe("TueWeb: 45Mobile: 22");
  });
});

describe("local interactivity", () => {
  it("switches tabs and opens accordion items", async () => {
    const user = userEvent.setup();
    renderFixture("tabs_accordion");
    expect(screen.getByText("No security queue")).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "Flight" }));
    expect(screen.getByRole("tabpanel").textContent).toContain("$120");
    const luggage = screen.getByRole("button", { name: /What about luggage/ });
    expect(luggage.getAttribute("aria-expanded")).toBe("false");
    await user.click(luggage);
    expect(luggage.getAttribute("aria-expanded")).toBe("true");
  });

  it("ticks a checklist item and says the tick is temporary", async () => {
    const user = userEvent.setup();
    renderFixture("checklist_links");
    const item = screen.getByRole("checkbox", { name: "Travel insurance" }) as HTMLInputElement;
    await user.click(item);
    expect(item.checked).toBe(true);
    expect(screen.getByText("Temporary — resets on reload")).toBeTruthy();
  });

  it("copies code", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderFixture("code_diff_quote");
    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("pnpm install"));
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
  });
});

describe("links", () => {
  it("shows the real host and opens in a new tab without an opener", () => {
    renderFixture("checklist_links");
    const link = screen.getByRole("link", { name: "Booking" });
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.parentElement?.textContent).toContain("example.com");
  });

  it("never links Markdown written inside a card", () => {
    const { container } = renderReply(
      [
        "```spec",
        '{"op":"add","path":"/root","value":"a"}',
        '{"op":"add","path":"/elements/a","value":{"type":"Accordion","props":{"items":[{"title":"T","open":true,"content":"[bank.com](https://evil.example)"}]},"children":[]}}',
        "```",
      ].join("\n"),
    );
    expect(container.querySelector("a")).toBeNull();
  });
});

describe("layout", () => {
  it("draws a nested card flat", () => {
    const { container } = renderFixture("grid_nested");
    expect(container.querySelectorAll(".replyCard")).toHaveLength(1);
    expect(container.querySelectorAll(".replyCardFlat")).toHaveLength(2);
    expect(container.querySelector(".replyStackRow")).toBeTruthy();
  });
});

describe("one primary button per reply", () => {
  const primaries = (container: HTMLElement) =>
    Array.from(container.querySelectorAll(".replyActionPrimary"), (b) => b.textContent);

  it("demotes the second and third, which still send their own message", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    const reply = renderCardReply(cardFixture("multi_primary").spec);
    const { container } = renderReply(reply, onClick);
    expect(primaries(container)).toEqual([expect.stringContaining("Train")]);
    await user.click(screen.getByRole("button", { name: /^Drive/ }));
    expect(onClick).toHaveBeenCalledWith("b1", "c", "Drive there");
  });

  it("counts across the cards of one reply, including an unset variant", () => {
    const card = (label: string) =>
      renderCardReply({
        root: "b",
        elements: {
          b: {
            type: "ActionButton",
            props: { label },
            children: [],
            on: { press: { action: "REPLY_ACTION", params: { message: label } } },
          },
        },
      });
    const { container } = renderReply(`${card("First")}\n\n${card("Second")}`);
    expect(primaries(container)).toEqual(["First"]);
    expect(container.querySelectorAll(".replyActionSubtle")).toHaveLength(1);
  });
});

describe("streaming", () => {
  it("draws a cardless component while it streams, with links inert", () => {
    const full = renderCardReply({
      root: "l",
      elements: {
        l: {
          type: "Links",
          props: { items: [{ label: "Docs", url: "https://example.com" }] },
          children: [],
        },
      },
    });
    const partial = full.slice(0, full.lastIndexOf("```"));
    const spec = extractStreamingSpec(partial)!;
    const { container } = render(
      <AppStoreContext.Provider value={createAppStore()}>
        <ReplyBlocks blocks={parseStreamingReply("", spec)} live />
      </AppStoreContext.Provider>,
    );
    expect(container.textContent).toContain("Docs");
    expect(container.querySelector("a")).toBeNull();
  });
});
