import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "../src/App";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";

const stores: AppStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  localStorage.clear();
});

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("condition not met");
}

function serverWithBot() {
  const server = new FakeLiveServer();
  server.connections[0] = {
    ...server.connections[0]!,
    status: "ready",
    config: { gatewayId: "gw", modelId: "fake-model" },
  };
  server.bots.push({
    id: "bot_1",
    name: "Sunny",
    themeColor: "apricot",
    personality: "Warm and concise.",
    soul: "You are Sunny, a helpful personal assistant.",
    modelConnectionId: "ai_gateway",
    modelId: "fake-model",
    autoMemory: true,
    pinnedMachineId: null,
    createdAt: 1,
    updatedAt: 1,
  });
  server.sessions.set("bot_1", [
    {
      id: "sess_1",
      botId: "bot_1",
      title: "Hello",
      lastOpenedAt: 1,
      createdAt: 1,
      updatedAt: 1,
    },
  ]);
  server.messages.set("sess_1", []);
  return server;
}

function renderLive(server: FakeLiveServer) {
  const store = createAppStore({ transport: server, storage: memoryStorage() });
  stores.push(store);
  const user = userEvent.setup();
  return { store, user, ...render(<App store={store} />) };
}

async function openChatGptDialog(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole("button", { name: /Settings/ });
  await user.click(screen.getByRole("button", { name: /Settings/ }));
  let sheet = screen.getByRole("dialog", { name: "Settings" });
  await user.click(within(sheet).getByRole("button", { name: /Model/ }));
  sheet = screen.getByRole("dialog", { name: "Settings" });
  await user.click(within(sheet).getByRole("button", { name: /ChatGPT \(Codex\),/ }));
  return screen.findByRole("dialog", { name: "ChatGPT (Codex)" });
}


function stubClipboard() {
  const writeText = vi.fn(async (_text: string) => undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

function statusCalls(server: FakeLiveServer): number {
  return server.calls.filter((call) => call.method === "getChatGptDeviceLoginStatus").length;
}

async function waitForMountStatus(server: FakeLiveServer, minimum = 1): Promise<void> {
  await waitFor(() => statusCalls(server) >= minimum);
}

describe("ChatGPT device-code sign-in UI", () => {
  it("shows the one-time code and verification link, then retries after expiry", async () => {
    const server = serverWithBot();
    const { user } = renderLive(server);
    const cloud = await openChatGptDialog(user);
    await waitForMountStatus(server);
    server.chatGptDevicePolls = [
      { status: "expired", message: "The ChatGPT sign-in code expired. Try again." },
    ];
    await user.click(within(cloud).getByRole("button", { name: "Connect ChatGPT" }));
    expect(within(cloud).getByLabelText("ChatGPT sign-in code").textContent).toBe("ABCD-EFGH");
    const link = within(cloud).getByRole("link", { name: "Open ChatGPT sign-in" });
    expect(link.getAttribute("href")).toBe("https://auth.openai.com/codex/device");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(cloud.textContent).toContain("Waiting for you to finish signing in");

    await within(cloud).findByText(/sign-in code expired/i, {}, { timeout: 6000 });
    const retry = within(cloud).getByRole("button", { name: "Reconnect ChatGPT" });
    expect(retry).toBeTruthy();
    await user.click(retry);
    expect(within(cloud).getByLabelText("ChatGPT sign-in code").textContent).toBe("ABCD-EFGH");
  }, 10_000);

  it("shows a failed sign-in with a retry button and does not poll forever", async () => {
    const server = serverWithBot();
    server.config.failChatGptDeviceStart = "OpenAI is unavailable. Try again.";
    const { user } = renderLive(server);
    const cloud = await openChatGptDialog(user);
    await user.click(within(cloud).getByRole("button", { name: "Connect ChatGPT" }));
    await within(cloud).findByText("OpenAI is unavailable. Try again.");
    expect(within(cloud).queryByLabelText("ChatGPT sign-in code")).toBeNull();

    server.config.failChatGptDeviceStart = null;
    await user.click(within(cloud).getByRole("button", { name: "Try again" }));
    expect(within(cloud).getByLabelText("ChatGPT sign-in code").textContent).toBe("ABCD-EFGH");

    server.chatGptDevicePolls = [
      { status: "failed", message: "OpenAI rejected the ChatGPT sign-in (HTTP 400). Try again." },
    ];
    await within(cloud).findByText(/OpenAI rejected the ChatGPT sign-in/, {}, { timeout: 6000 });
    expect(within(cloud).getByRole("button", { name: "Try again" })).toBeTruthy();
  }, 10_000);

  it("cancels a pending sign-in and stops polling after unmount", async () => {
    const server = serverWithBot();
    const { user, unmount } = renderLive(server);
    const cloud = await openChatGptDialog(user);
    await waitForMountStatus(server);
    const baseline = statusCalls(server);
    await user.click(within(cloud).getByRole("button", { name: "Connect ChatGPT" }));
    expect(within(cloud).getByLabelText("ChatGPT sign-in code")).toBeTruthy();
    await user.click(within(cloud).getByRole("button", { name: "Cancel sign-in" }));
    expect(within(cloud).queryByLabelText("ChatGPT sign-in code")).toBeNull();
    expect(server.calls.some((call) => call.method === "cancelChatGptDeviceLogin")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 2200));
    expect(statusCalls(server)).toBe(baseline);

    await user.click(within(cloud).getByRole("button", { name: "Connect ChatGPT" }));
    expect(within(cloud).getByLabelText("ChatGPT sign-in code")).toBeTruthy();
    unmount();
    await new Promise((resolve) => setTimeout(resolve, 2200));
    expect(statusCalls(server)).toBe(baseline);
  }, 10_000);

  it("polls status, updates the store, and shows connected without a token form", async () => {
    const server = serverWithBot();
    const { user, store } = renderLive(server);
    const cloud = await openChatGptDialog(user);
    await waitForMountStatus(server);
    server.chatGptDevicePolls = [
      {
        status: "connected",
        connection: {
          id: "chatgpt_legacy",
          kind: "chatgpt_legacy",
          label: "ChatGPT (Codex)",
          status: "connected",
          config: { modelId: "gpt-6.2-sol", accountId: "acct_device" },
          hasSecret: true,
          updatedAt: 10,
        },
      },
    ];
    await user.click(within(cloud).getByRole("button", { name: "Connect ChatGPT" }));
    expect(within(cloud).getByLabelText("ChatGPT sign-in code")).toBeTruthy();
    await within(cloud).findByText(/Connected\. The ChatGPT token is saved encrypted/, {}, {
      timeout: 6000,
    });
    expect(cloud.textContent).toContain("token hidden");
    expect(cloud.textContent).toContain("Model: gpt-6.2-sol");
    expect(within(cloud).queryByLabelText("ChatGPT access token")).toBeNull();
    expect(store.getState().cloud.chatgpt?.state).toBe("connected");
    expect(store.getState().cloud.chatgpt?.hasSecret).toBe(true);
    expect(JSON.stringify(store.getState().cloud.chatgpt)).not.toContain("accessToken");
  }, 10_000);

  it("shows the code and polls when reconnecting while already connected", async () => {
    const server = serverWithBot();
    const existing = {
      ...server.connections[1]!,
      status: "connected" as const,
      hasSecret: true,
      config: { modelId: "gpt-6.2-sol", accountId: "acct_device" },
      updatedAt: 1,
    };
    server.connections[1] = existing;
    const { user } = renderLive(server);
    const cloud = await openChatGptDialog(user);
    await waitForMountStatus(server);
    expect(within(cloud).getByText("Connected · token hidden")).toBeTruthy();
    server.chatGptDevicePolls = [
      {
        status: "connected",
        connection: { ...existing, updatedAt: 20 },
      },
    ];
    const before = statusCalls(server);
    await user.click(within(cloud).getByRole("button", { name: "Reconnect ChatGPT" }));
    expect(within(cloud).getByLabelText("ChatGPT sign-in code").textContent).toBe("ABCD-EFGH");
    expect(within(cloud).getByRole("link", { name: "Open ChatGPT sign-in" })).toBeTruthy();
    await within(cloud).findByText(/Connected\. The ChatGPT token is saved encrypted/, {}, {
      timeout: 6000,
    });
    expect(statusCalls(server)).toBeGreaterThan(before);
    expect(server.calls.some((call) => call.method === "startChatGptDeviceLogin")).toBe(true);
    expect(within(cloud).getByText("Connected · token hidden")).toBeTruthy();
  }, 10_000);

  it("copies the one-time code without display spacing and shows a countdown plus cancel", async () => {
    const server = serverWithBot();
    server.chatGptDeviceStart = {
      status: "pending",
      userCode: "WXYZ 1234",
      verificationUri: "https://auth.openai.com/codex/device",
      expiresAt: Date.now() + 15 * 60 * 1000,
      intervalSeconds: 5,
    };
    const { user } = renderLive(server);
    const writeText = stubClipboard();
    const cloud = await openChatGptDialog(user);
    await waitForMountStatus(server);
    await user.click(within(cloud).getByRole("button", { name: "Connect ChatGPT" }));
    expect(within(cloud).getByLabelText("ChatGPT sign-in code").textContent).toBe("WXYZ 1234");
    const copy = within(cloud).getByRole("button", { name: "Copy ChatGPT sign-in code" });
    expect(copy.getAttribute("aria-label")).toBe("Copy ChatGPT sign-in code");
    await user.click(copy);
    expect(writeText).toHaveBeenCalledWith("WXYZ1234");
    expect(copy.textContent).toContain("Copied");
    expect(within(cloud).getByRole("link", { name: "Open ChatGPT sign-in" }).getAttribute("href")).toBe(
      "https://auth.openai.com/codex/device",
    );
    expect(within(cloud).getByText(/Code expires in \d{1,2}:\d{2}/)).toBeTruthy();
    expect(within(cloud).getByRole("button", { name: "Cancel sign-in" })).toBeTruthy();
    expect(cloud.textContent).not.toMatch(/legacy/i);
  }, 10_000);

  it("shows visible Codex models sorted by priority with the default gpt-6.2-sol selected", async () => {
    const server = serverWithBot();
    const { user } = renderLive(server);
    const cloud = await openChatGptDialog(user);
    await waitForMountStatus(server);
    await within(cloud).findByRole("group", { name: "Available Codex models" });
    expect(cloud.textContent).not.toMatch(/legacy/i);
    const group = within(cloud).getByRole("group", { name: "Available Codex models" });
    const options = within(group).getAllByRole("button");
    expect(options.map((button) => button.querySelector("b")?.textContent)).toEqual([
      "GPT-6.3-Astra",
      "GPT-6.2-Astra",
      "GPT-6.2-Sol",
      "GPT-6.1 Terra",
      "GPT-6.1-Sol",
      "GPT-6-Astra",
      "GPT-6-Sol",
      "GPT-6-Luna",
      "GPT-5.6-Luna",
    ]);
    const sol = options.find((button) => button.textContent?.includes("GPT-6.2-Sol"))!;
    expect(sol.getAttribute("aria-pressed")).toBe("true");
    expect(sol.textContent).toContain("Fast, go-to model for coding and everyday work.");
    expect(cloud.textContent).toContain("gpt-6.2-sol");
    expect(cloud.textContent).not.toContain("GPT-Reserve");
  }, 10_000);

  it("saves a selected Codex model and shows the saved model", async () => {
    const server = serverWithBot();
    server.connections[1] = {
      ...server.connections[1]!,
      status: "connected",
      hasSecret: true,
      config: { modelId: "gpt-5.6-luna", accountId: "acct_device" },
      updatedAt: 1,
    };
    const { user, store } = renderLive(server);
    const cloud = await openChatGptDialog(user);
    await within(cloud).findByRole("group", { name: "Available Codex models" });
    expect(cloud.textContent).toContain("Model: gpt-5.6-luna");
    const group = within(cloud).getByRole("group", { name: "Available Codex models" });
    await user.click(within(group).getByRole("button", { name: /GPT-6.2-Sol/ }));
    await user.click(within(cloud).getByRole("button", { name: "Save model" }));
    await waitFor(() =>
      expect(server.calls.some((call) => call.method === "updateChatGptModel")).toBe(true),
    );
    const call = server.calls.find((entry) => entry.method === "updateChatGptModel")!;
    expect(call.args[0]).toBe("gpt-6.2-sol");
    expect(store.getState().cloud.chatgpt?.config?.modelId).toBe("gpt-6.2-sol");
    expect(cloud.textContent).toContain("Model: gpt-6.2-sol");
    await within(cloud).findByText("Saved GPT-6.2-Sol.");
    expect(
      within(group).getByRole("button", { name: /GPT-6.2-Sol/ }).getAttribute("aria-pressed"),
    ).toBe("true");
  }, 10_000);

  it("handles a saved model that is missing from the live catalog without enabling a failing save", async () => {
    const server = serverWithBot();
    server.connections[1] = {
      ...server.connections[1]!,
      status: "connected",
      hasSecret: true,
      config: { modelId: "gpt-4o-custom", accountId: "acct_device" },
      updatedAt: 1,
    };
    const { user, store } = renderLive(server);
    const cloud = await openChatGptDialog(user);
    const group = await within(cloud).findByRole("group", { name: "Available Codex models" });
    const current = within(group).getByRole("button", { name: /gpt-4o-custom/ });
    expect(current.getAttribute("aria-pressed")).toBe("true");
    expect(current.textContent).toContain("Not in the current Codex list");
    expect(cloud.textContent).toContain("is not in the current Codex list");
    const save = within(cloud).getByRole("button", { name: "Save model" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(server.calls.some((call) => call.method === "updateChatGptModel")).toBe(false);

    await user.click(within(group).getByRole("button", { name: /GPT-6.2-Sol/ }));
    expect(save.disabled).toBe(false);
    await user.click(save);
    await waitFor(() =>
      expect(server.calls.some((call) => call.method === "updateChatGptModel")).toBe(true),
    );
    expect(server.calls.find((call) => call.method === "updateChatGptModel")?.args[0]).toBe(
      "gpt-6.2-sol",
    );
    expect(store.getState().cloud.chatgpt?.config?.modelId).toBe("gpt-6.2-sol");
    await within(cloud).findByText("Saved GPT-6.2-Sol.");
    expect(cloud.textContent).not.toContain("is not in the current Codex list");
  }, 10_000);

  it("selects the first live Codex model without a phantom recommended default", async () => {
    const server = serverWithBot();
    server.chatGptModels = {
      models: [
        {
          id: "gpt-next-sol",
          displayName: "GPT-Next-Sol",
          description: "Newest live Codex model.",
          priority: 4,
        },
        {
          id: "gpt-older-luna",
          displayName: "GPT-Older-Luna",
          description: "Older live Codex model.",
          priority: 9,
        },
      ],
      defaultModelId: "gpt-next-sol",
      source: "live",
      status: "ok",
    };
    const { user } = renderLive(server);
    const cloud = await openChatGptDialog(user);
    const group = await within(cloud).findByRole("group", { name: "Available Codex models" });
    const options = within(group).getAllByRole("button");
    expect(options.map((button) => button.querySelector("b")?.textContent)).toEqual([
      "GPT-Next-Sol",
      "GPT-Older-Luna",
    ]);
    expect(options[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(options[1]?.getAttribute("aria-pressed")).toBe("false");
    expect(cloud.textContent).toContain("gpt-next-sol");
    expect(cloud.textContent).not.toContain("GPT-6.2-Sol");
    expect(cloud.textContent).not.toContain("gpt-6.2-sol");
  }, 10_000);

  it("shows a live Codex catalog error with Retry instead of bundled models and reloads on retry", async () => {
    const server = serverWithBot();
    server.config.failChatGptModels =
      "Could not reach ChatGPT for the live model list. Try again.";
    const { user } = renderLive(server);
    const cloud = await openChatGptDialog(user);
    const alert = await within(cloud).findByRole("alert");
    expect(alert.textContent).toMatch(/Could not reach ChatGPT for the live model list/);
    expect(within(alert).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(within(cloud).queryByRole("group", { name: "Available Codex models" })).toBeNull();
    expect(cloud.textContent).not.toContain("GPT-6.2-Sol");
    expect(cloud.textContent).not.toContain("GPT-6.3-Astra");

    server.config.failChatGptModels = null;
    await user.click(within(alert).getByRole("button", { name: "Retry" }));
    const group = await within(cloud).findByRole("group", { name: "Available Codex models" });
    expect(within(group).getByRole("button", { name: /GPT-6\.2-Sol/ })).toBeTruthy();
    expect(server.calls.filter((call) => call.method === "getChatGptModels")).toHaveLength(2);
  }, 10_000);

  it("switches to the expired state and stops polling when the pending code expires client-side", async () => {
    const server = serverWithBot();
    const { user } = renderLive(server);
    const cloud = await openChatGptDialog(user);
    await waitForMountStatus(server);
    server.chatGptDeviceStart = {
      status: "pending",
      userCode: "EXP1-RE00",
      verificationUri: "https://auth.openai.com/codex/device",
      expiresAt: Date.now() + 1500,
      intervalSeconds: 5,
    };
    await user.click(within(cloud).getByRole("button", { name: "Connect ChatGPT" }));
    expect(within(cloud).getByLabelText("ChatGPT sign-in code").textContent).toBe("EXP1-RE00");
    expect(within(cloud).getByText(/Code expires in \d{1,2}:\d{2}/)).toBeTruthy();

    await within(cloud).findByRole("button", { name: "Reconnect ChatGPT" }, { timeout: 3500 });
    expect(within(cloud).queryByLabelText("ChatGPT sign-in code")).toBeNull();
    expect(within(cloud).queryByRole("button", { name: "Cancel sign-in" })).toBeNull();
    expect(cloud.textContent).not.toContain("Waiting for you to finish signing in");
    expect(cloud.textContent).toContain("The ChatGPT sign-in code expired. Try again.");

    const callsAtExpiry = statusCalls(server);
    await new Promise((resolve) => setTimeout(resolve, 2300));
    expect(statusCalls(server)).toBe(callsAtExpiry);
  }, 10_000);

  it("resumes a persisted pending login after remount without starting a new one", async () => {
    const server = serverWithBot();
    server.chatGptDevice = {
      status: "pending",
      userCode: "RESU-ME1",
      verificationUri: "https://auth.openai.com/codex/device",
      expiresAt: Date.now() + 15 * 60 * 1000,
      intervalSeconds: 5,
    };
    const first = renderLive(server);
    const cloud = await openChatGptDialog(first.user);
    await waitFor(
      () => within(cloud).queryByLabelText("ChatGPT sign-in code")?.textContent === "RESU-ME1",
    );
    await waitForMountStatus(server);
    expect(server.calls.some((call) => call.method === "startChatGptDeviceLogin")).toBe(false);
    first.unmount();

    const second = renderLive(server);
    const cloudAgain = await openChatGptDialog(second.user);
    await waitFor(
      () => within(cloudAgain).queryByLabelText("ChatGPT sign-in code")?.textContent === "RESU-ME1",
    );
    await waitForMountStatus(server, 2);
    expect(server.calls.some((call) => call.method === "startChatGptDeviceLogin")).toBe(false);
    expect(statusCalls(server)).toBeGreaterThanOrEqual(2);
  }, 10_000);
});

describe("ChatGPT device store actions", () => {
  it("starts, polls, cancels and applies the connected descriptor without secrets", async () => {
    const server = serverWithBot();
    const store = createAppStore({ transport: server, storage: memoryStorage() });
    stores.push(store);
    await waitFor(() => store.getState().auth === "ready");

    const pending = await store.startChatGptDeviceLogin();
    expect(pending).toMatchObject({
      status: "pending",
      userCode: "ABCD-EFGH",
      verificationUri: "https://auth.openai.com/codex/device",
    });
    expect(server.calls.some((call) => call.method === "startChatGptDeviceLogin")).toBe(true);

    server.chatGptDevicePolls = [
      {
        status: "connected",
        connection: {
          id: "chatgpt_legacy",
          kind: "chatgpt_legacy",
          label: "ChatGPT (Codex)",
          status: "connected",
          config: { modelId: "gpt-6.2-sol", accountId: "acct_device" },
          hasSecret: true,
          updatedAt: 10,
        },
      },
    ];
    const connected = await store.pollChatGptDeviceLogin();
    expect(connected.status).toBe("connected");
    expect(store.getState().cloud.chatgpt?.state).toBe("connected");
    expect(store.getState().cloud.chatgpt?.apiStatus).toBe("connected");
    expect(store.getState().cloud.chatgpt?.config?.modelId).toBe("gpt-6.2-sol");

    await store.cancelChatGptDeviceLogin();
    expect(server.calls.some((call) => call.method === "cancelChatGptDeviceLogin")).toBe(true);

    server.config.failChatGptDeviceStart = "OpenAI is unavailable. Try again.";
    const failed = await store.startChatGptDeviceLogin();
    expect(failed).toEqual({ status: "failed", message: "OpenAI is unavailable. Try again." });
  });
});
