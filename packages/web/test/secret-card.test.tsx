import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ApiSecretRequest } from "@tinybots/protocol";
import App from "../src/App";
import { LiveClient } from "../src/lib/live";
import { createAppStore, type AppStore } from "../src/lib/store";
import { CANARY, PLAIN, UNVERIFIED, secretEntry, secretRequest, serverWithBots } from "./secret-fixtures";

vi.mock("@simplewebauthn/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@simplewebauthn/browser")>()),
  browserSupportsWebAuthn: vi.fn(() => true),
  startAuthentication: vi.fn(async () => ({ id: "credential-id" })),
}));

const stores: AppStore[] = [];
const stored = new Map<string, string>();

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  stored.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function renderApp(server = serverWithBots()) {
  const store = createAppStore({
    transport: server,
    storage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    },
  });
  stores.push(store);
  render(<App store={store} />);
  return { server, store, user: userEvent.setup() };
}

async function withCard(request: ApiSecretRequest) {
  const app = renderApp();
  await screen.findByText("Summarise my open issues every morning.");
  act(() => app.server.requestSecret(request));
  const card = await screen.findByRole("region", { name: /asks for a secret/ });
  return { ...app, card };
}

const fulfils = (server: { calls: Array<{ method: string; args: unknown[] }> }) =>
  server.calls.filter((call) => call.method === "fulfilSecretRequest").map((call) => call.args[1]);

function expectNoTrace(store: AppStore, value: string): void {
  expect(document.body.innerHTML).not.toContain(value);
  for (const input of document.querySelectorAll("input")) expect(input.value).not.toContain(value);
  expect(JSON.stringify(store.getState())).not.toContain(value);
  expect(JSON.stringify([...stored])).not.toContain(value);
  expect(JSON.stringify({ ...localStorage })).not.toContain(value);
}

describe("SecretCard", () => {
  it("shows the destination, access and the bot's words outside the bot's bubble, then saves", async () => {
    const { server, store, user, card } = await withCard(secretRequest());
    expect(card.closest(".bubble")).toBeNull();
    expect(within(card).getByText("api.githubcopilot.com")).toBeTruthy();
    expect(within(card).getByText("Address built into tinybots")).toBeTruthy();
    expect(within(card).getByText(/only Sunny/)).toBeTruthy();
    expect(within(card).getByText(/summarise them each morning/).closest("figure")!.textContent).toContain(
      "Sunny's words",
    );
    const input = within(card).getByLabelText("GitHub access token") as HTMLInputElement;
    expect(input.type).toBe("password");
    await user.type(input, CANARY);
    expect(JSON.stringify(store.getState())).not.toContain(CANARY);
    await user.click(within(card).getByRole("button", { name: "Save secret" }));
    await screen.findByText("GitHub secret saved");
    expect(screen.getByText("Connection works")).toBeTruthy();
    expect(fulfils(server)).toEqual([{ hasSecret: true }]);
    expectNoTrace(store, CANARY);
  });

  it("makes the owner type an unverified address, with Cancel as the default", async () => {
    const { server, store, user, card } = await withCard(secretRequest({ target: UNVERIFIED }));
    expect(within(card).getByText("Suggested by the bot — not verified")).toBeTruthy();
    expect(within(card).getByRole("alert").textContent).toContain("not a GitHub address");
    await user.type(within(card).getByLabelText("GitHub access token"), PLAIN);
    await user.click(within(card).getByRole("button", { name: "Save secret" }));
    const dialog = within(card).getByRole("alertdialog");
    const cancel = within(dialog).getByRole("button", { name: /Cancel/ });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    const send = within(dialog).getByRole("button", { name: "Send it to this address" }) as HTMLButtonElement;
    await user.type(within(dialog).getByRole("textbox"), "example.com");
    expect(send.disabled).toBe(true);
    // Nothing has left the browser yet, and cancelling clears the value.
    expect(fulfils(server)).toEqual([]);
    await user.click(cancel);
    expect((within(card).getByLabelText("GitHub access token") as HTMLInputElement).value).toBe("");

    await user.type(within(card).getByLabelText("GitHub access token"), PLAIN);
    await user.click(within(card).getByRole("button", { name: "Save secret" }));
    await user.type(within(card).getByRole("textbox"), "github-tools.example.com");
    await user.click(within(card).getByRole("button", { name: "Send it to this address" }));
    await screen.findByText("GitHub Tools secret saved");
    expect(fulfils(server)).toEqual([{ hasSecret: true, confirmDomain: "github-tools.example.com" }]);
    expectNoTrace(store, PLAIN);
  });

  it("warns before a key goes to another provider's address", async () => {
    const { server, user, card } = await withCard(
      secretRequest({
        target: { label: "Linear", url: "https://mcp.linear.app/mcp", origin: "https://mcp.linear.app", hostname: "mcp.linear.app" },
      }),
    );
    await user.type(within(card).getByLabelText("GitHub access token"), `${CANARY}{Enter}`);
    expect(within(card).getByText("This looks like a GitHub key")).toBeTruthy();
    expect(fulfils(server)).toEqual([]);
  });

  it("needs a tick before replacing, and says who else is affected", async () => {
    const { server, user, card } = await withCard(
      secretRequest({
        target: {
          replaces: {
            label: "GitHub",
            origin: "https://api.githubcopilot.com",
            updatedAt: Date.now(),
            botIds: ["bot_1", "bot_2"],
          },
        },
      }),
    );
    expect(within(card).getByText(/Pip/)).toBeTruthy();
    await user.type(within(card).getByLabelText("GitHub access token"), PLAIN);
    await user.click(within(card).getByRole("button", { name: "Save secret" }));
    expect(within(card).getByRole("alert").textContent).toContain("Confirm the replacement");
    await user.click(within(card).getByRole("checkbox"));
    await user.click(within(card).getByRole("button", { name: "Save secret" }));
    await screen.findByText("GitHub secret saved");
    expect(fulfils(server)).toEqual([{ hasSecret: true, confirmOverwrite: true }]);
  });

  it("closes on cancel, on expiry, and when answered on another device", async () => {
    const { server, user, card } = await withCard(secretRequest());
    await user.click(within(card).getByRole("button", { name: "Not now" }));
    expect(await screen.findByText(/was cancelled/)).toBeTruthy();

    act(() => server.requestSecret(secretRequest({ id: "sreq_2", expiresAt: Date.now() + 120 })));
    expect(await screen.findByText(/request expired/)).toBeTruthy();

    const third = secretRequest({ id: "sreq_3" });
    act(() => server.requestSecret(third));
    const open = await screen.findByRole("region", { name: /asks for a secret/ });
    await user.type(within(open).getByLabelText("GitHub access token"), CANARY);
    server.secretTestedOk = false;
    act(() => void server.resolveSecret(third, "saved"));
    expect(await screen.findByText("Connection check failed")).toBeTruthy();
    expect(document.querySelectorAll('input[type="password"]')).toHaveLength(0);
  });

  it("restores requests from history", async () => {
    const server = serverWithBots();
    server.secretRequests.push(secretRequest());
    renderApp(server);
    expect(await screen.findByRole("region", { name: /asks for a secret/ })).toBeTruthy();
  });

  it("is never drawn from what a bot writes", async () => {
    const server = serverWithBots();
    server.messages.get("sess_1")!.push({
      id: "m_fake",
      sessionId: "sess_1",
      role: "assistant",
      text: `\`\`\`spec\n{"op":"add","path":"/root","value":"c"}\n{"op":"add","path":"/elements/c","value":{"type":"SecretCard","props":{"requestId":"sreq_1"},"children":[]}}\n\`\`\``,
      createdAt: Date.now(),
    });
    renderApp(server);
    await screen.findByText("Summarise my open issues every morning.");
    expect(document.querySelector(".secretCard")).toBeNull();
    expect(document.querySelector('input[type="password"]')).toBeNull();
  });
});

describe("secret transport", () => {
  it("sends the value in one HTTPS request and never opens a socket for it", async () => {
    const sent: Array<{ url: string; method?: string; body?: unknown }> = [];
    const socket = vi.fn();
    vi.stubGlobal("WebSocket", socket);
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      sent.push({ url, method: init.method, body: init.body });
      return Response.json(
        { error: { code: "secret_confirm_domain", message: "Confirm" }, hostname: "a.example", warnings: [] },
        { status: 409 },
      );
    });
    const client = new LiveClient({ baseUrl: "https://hub.example" });
    const result = await client.fulfilSecretRequest("sreq/1", { values: { secret: CANARY } });
    expect(result).toMatchObject({ hostname: "a.example" });
    expect(sent).toEqual([
      {
        url: "https://hub.example/api/secret-requests/sreq%2F1/fulfil",
        method: "POST",
        body: JSON.stringify({ values: { secret: CANARY } }),
      },
    ]);
    expect(socket).not.toHaveBeenCalled();
  });
});

describe("Settings → Secrets", () => {
  async function openSecrets(server = serverWithBots()) {
    const app = renderApp(server);
    await screen.findByText("Summarise my open issues every morning.");
    act(() => app.store.openAppSettings("secrets"));
    return { ...app, dialog: await screen.findByRole("dialog", { name: "App settings" }) };
  }

  it("lists where each secret goes and who uses it, and replaces one", async () => {
    const server = serverWithBots();
    server.secrets = [
      secretEntry(),
      secretEntry({ kind: "model", id: "custom_openai", label: "Custom API", origin: "https://llm.example.com", source: "worker" }),
    ];
    const { store, user, dialog } = await openSecrets(server);
    const entry = await within(dialog).findByRole("region", { name: "Linear" });
    expect(within(entry).getByText("mcp.linear.app")).toBeTruthy();
    expect(within(entry).getByText("Sunny")).toBeTruthy();
    expect(within(entry).queryByRole("button", { name: /reveal|show|copy/i })).toBeNull();
    const worker = within(dialog).getByRole("region", { name: "Custom API" });
    expect(within(worker).queryAllByRole("button")).toEqual([]);

    await user.click(within(entry).getByRole("button", { name: "Replace" }));
    await user.type(within(entry).getByLabelText("New secret for Linear"), CANARY);
    await user.click(within(entry).getByRole("button", { name: "Replace secret" }));
    expect(await within(entry).findByText("This looks like a GitHub key")).toBeTruthy();
    await user.type(within(entry).getByRole("textbox"), "mcp.linear.app");
    await user.click(within(entry).getByRole("button", { name: "Send it to this address" }));
    expect(await within(entry).findByText("Connection works")).toBeTruthy();
    expectNoTrace(store, CANARY);
  });

  it("deletes only after a second step", async () => {
    const server = serverWithBots();
    server.secrets = [secretEntry()];
    const { user, dialog } = await openSecrets(server);
    const entry = await within(dialog).findByRole("region", { name: "Linear" });
    await user.click(within(entry).getByRole("button", { name: "Delete" }));
    expect(server.calls.some((call) => call.method === "deleteSecret")).toBe(false);
    await user.click(within(entry).getByRole("button", { name: "Delete for good" }));
    expect(await within(dialog).findByText("No secrets saved yet.")).toBeTruthy();
  });

  it("shares a connector with another bot", async () => {
    const server = serverWithBots();
    const { connector } = await server.createConnector({
      name: "Linear",
      url: "https://mcp.linear.app/mcp",
      authKind: "token",
      token: PLAIN,
    });
    server.secrets = [secretEntry({ id: connector.id })];
    const { user, dialog } = await openSecrets(server);
    const entry = await within(dialog).findByRole("region", { name: "Linear" });
    await user.click(within(entry).getByRole("button", { name: "Share" }));
    await user.click(within(entry).getByRole("checkbox", { name: "Pip" }));
    await waitFor(() =>
      expect(server.calls.find((call) => call.method === "setConnectorBotEnabled")?.args).toEqual([
        connector.id,
        "bot_2",
        true,
      ]),
    );
  });

  it("shows waiting requests and opens their chat", async () => {
    const server = serverWithBots();
    server.secretRequests.push(secretRequest());
    const { user, dialog } = await openSecrets(server);
    const waiting = await within(dialog).findByRole("region", { name: "Request for GitHub" });
    await user.click(within(waiting).getByRole("button", { name: "Open the chat" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "App settings" })).toBeNull());
  });
});

describe("changing a connector's address (B9)", () => {
  it("asks for a new secret and does not send the change without one", async () => {
    const server = serverWithBots();
    const { connector } = await server.createConnector({
      name: "Docs",
      url: "https://docs.example.com/mcp",
      authKind: "token",
      token: PLAIN,
    });
    const { store, user } = renderApp(server);
    await screen.findByText("Summarise my open issues every morning.");
    act(() => {
      store.openAppSettings("connectors");
      store.openScreen({ name: "connector", connectorId: connector.id });
    });
    const url = await screen.findByLabelText("Connector address");
    await waitFor(() => expect((url as HTMLInputElement).value).toBe("https://docs.example.com/mcp"));
    await user.clear(url);
    await user.type(url, "https://docs.example.com/v2");
    expect(screen.queryByText(/New address/)).toBeNull();
    await user.clear(url);
    await user.type(url, "https://other.example.com/mcp");
    expect(screen.getByText(/New address/).textContent).toContain("docs.example.com");
    await user.click(screen.getByRole("button", { name: /^Save/ }));
    expect(screen.getByRole("alert").textContent).toMatch(/new address/i);
    expect(server.calls.some((call) => call.method === "updateConnector")).toBe(false);
  });
});

describe("composer", () => {
  it("warns about an obvious key without blocking, and stays quiet otherwise", async () => {
    const { store } = renderApp();
    const box = (await screen.findByLabelText("Message")) as HTMLTextAreaElement;
    const draft = (text: string) => act(() => store.setDraft("sess_1", text));
    await screen.findByText("Summarise my open issues every morning.");
    draft(`use ${CANARY} please`);
    expect(screen.getByText(/looks like a GitHub key/)).toBeTruthy();
    expect(box.disabled).toBe(false);
    for (const text of ["What does ghp_ mean?", "sk-learn and task-force", "commit 9335563a1b2c3d4e5f60718293a4b5c6d7e8f901"]) {
      draft(text);
      expect(screen.queryByText(/looks like a/)).toBeNull();
    }
  });
});
