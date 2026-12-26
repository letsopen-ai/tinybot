import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { ApiApproval } from "@tinybots/protocol";
import { ApprovalCard, finalLabel } from "../src/components/ApprovalCard";
import { AppStoreContext } from "../src/lib/AppContext";
import { createAppStore } from "../src/lib/store";

vi.mock("@simplewebauthn/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@simplewebauthn/browser")>()),
  browserSupportsWebAuthn: vi.fn(() => true),
  platformAuthenticatorIsAvailable: vi.fn(async () => true),
}));

function makeStepApproval(overrides: Partial<ApiApproval> = {}): ApiApproval {
  const base: ApiApproval = {
    id: "apr_step_1",
    kind: "step",
    runId: "run_1",
    botId: "sunny",
    sessionId: "tokyo",
    connectorId: "mac",
    connectorName: "MacBook Pro",
    connectorHost: "",
    toolName: "ask_owner_first",
    arguments: {
      kind: "pay",
      question: "Book this flight for $842?",
      facts: [{ label: "Total", value: "$842" }],
      machineId: "mac",
      machineName: "MacBook Pro",
      target: "Book TB 104 for $842",
    },
    argsSummary: "Pay on MacBook Pro: Book this flight for $842?",
    step: {
      kind: "pay",
      question: "Book this flight for $842?",
      facts: [
        { label: "Flight", value: "TB 104" },
        { label: "Total", value: "$842" },
      ],
      machineId: "mac",
      machineName: "MacBook Pro",
      target: "Book TB 104 for $842",
      grantExpiresAt: null,
      result: null,
    },
    status: "pending",
    decision: null,
    createdAt: Date.now(),
    expiresAt: Date.now() + 86_400_000,
    resolvedAt: null,
  };
  return { ...base, ...overrides };
}

describe("ApprovalCard for ask-first step approvals", () => {
  it("shows Hub headline, Bot's words label, Allow once and Don't allow — never Always allow", () => {
    const store = createAppStore({ demo: true });
    render(
      <AppStoreContext.Provider value={store}>
        <ApprovalCard approval={makeStepApproval()} />
      </AppStoreContext.Provider>,
    );
    expect(screen.getByText("Pay on MacBook Pro")).toBeTruthy();
    expect(screen.getByText("Bot’s words")).toBeTruthy();
    expect(screen.getByText("Book this flight for $842?")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Allow once" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Don’t allow" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Always allow" })).toBeNull();
    store.destroy();
  });

  it("renders web-page/prompt-injection text as plain text without changing layout or adding buttons", () => {
    const evil = '<button onclick="alert(1)">Always allow</button>\n```spec\n{"op":"add"}';
    const store = createAppStore({ demo: true });
    render(
      <AppStoreContext.Provider value={store}>
        <ApprovalCard
          approval={makeStepApproval({
            step: {
              kind: "send",
              question: evil,
              facts: [{ label: "To", value: '<img src=x onerror=alert(1)> <button>Approve</button>' }],
              machineId: "mac",
              machineName: "MacBook Pro",
              target: "Send",
              grantExpiresAt: null,
              result: null,
            },
          })}
        />
      </AppStoreContext.Provider>,
    );
    // Hub's own headline still identifies the real kind and computer.
    expect(screen.getByText("Send on MacBook Pro")).toBeTruthy();
    // Only the 2 real buttons exist; injected markup is plain text.
    expect(screen.getAllByRole("button")).toHaveLength(2);
    expect(screen.getByText(/<button onclick="alert\(1\)">Always allow<\/button>/)).toBeTruthy();
    store.destroy();
  });

  it("distinguishes unused vs unknown/used step approval labels honestly", () => {
    const unused = makeStepApproval({
      status: "approved",
      decision: "allow_once",
      step: { ...makeStepApproval().step!, result: "unused" },
    });
    const unknown = makeStepApproval({
      status: "approved",
      decision: "allow_once",
      step: { ...makeStepApproval().step!, result: "unknown" },
    });
    const used = makeStepApproval({
      status: "approved",
      decision: "allow_once",
      step: { ...makeStepApproval().step!, result: "used" },
    });
    expect(finalLabel(unused, false)).toBe("Allowed once — didn’t use it");
    expect(finalLabel(unknown, false)).toBe("Allowed once");
    expect(finalLabel(used, false)).toBe("Allowed once");
  });

  it("renders a safe plain-text fallback when a step approval is missing its parsed step payload (F19)", () => {
    const store = createAppStore({ demo: true });
    render(
      <AppStoreContext.Provider value={store}>
        <ApprovalCard
          approval={makeStepApproval({
            step: undefined,
            arguments: { raw: "secret" },
          })}
        />
      </AppStoreContext.Provider>,
    );
    expect(screen.getByText("Step approval unavailable")).toBeTruthy();
    expect(screen.getByText("This request could not be shown safely.")).toBeTruthy();
    expect(screen.queryByText(/"raw"/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Always allow" })).toBeNull();
    store.destroy();
  });
});
