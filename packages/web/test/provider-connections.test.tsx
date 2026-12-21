import { afterEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  API_AI_GATEWAY_RECOMMENDED_MODELS,
  API_RECOMMENDED_MODELS,
  bundledProviderModelCatalog,
} from "@tinybots/protocol";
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

function dialog(name: string | RegExp): HTMLElement {
  return screen.getByRole("dialog", { name });
}

function setupStatic() {
  const store = createAppStore({ storage: memoryStorage() });
  stores.push(store);
  const user = userEvent.setup();
  return { store, user, ...render(<App store={store} />) };
}

async function openStaticCloud(
  user: ReturnType<typeof userEvent.setup>,
  connectionName: string,
) {
  await user.click(screen.getByRole("button", { name: "Settings" }));
  const settings = screen.getByRole("dialog", { name: "Settings" });
  await user.click(within(settings).getByRole("button", { name: /Model/ }));
  const model = screen.getByRole("dialog", { name: "Settings" });
  const row = within(model).getByRole("button", { name: new RegExp(`^${connectionName},`) });
  await user.click(row);
  return dialog(connectionName);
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

async function openLiveCloud(
  user: ReturnType<typeof userEvent.setup>,
  connectionName: string,
) {
  await screen.findByRole("button", { name: /Settings/ });
  await user.click(screen.getByRole("button", { name: /Settings/ }));
  const settings = screen.getByRole("dialog", { name: "Settings" });
  await user.click(within(settings).getByRole("button", { name: /Model/ }));
  const model = screen.getByRole("dialog", { name: "Settings" });
  const row = within(model).getByRole("button", { name: new RegExp(`^${connectionName},`) });
  await user.click(row);
  return dialog(connectionName);
}

describe("static provider settings screens", () => {
  it("shows a masked API key field, preselects the recommended OpenCode Go model, and hides saved keys", async () => {
    const { store, user } = setupStatic();
    const cloud = await openStaticCloud(user, "OpenCode Go");
    const input = within(cloud).getByLabelText("OpenCode Go API key") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input.value).toBe("");
    expect(cloud.textContent).toContain("API key not configured");

    const recommended = within(cloud).getByRole("option", {
      name: /DeepSeek V4.1 Flash 1214, Recommended/,
    });
    expect(recommended.getAttribute("aria-selected")).toBe("true");
    expect(within(recommended).getByText("Recommended")).toBeTruthy();

    const key = "sk-opencode-demo-secret-123";
    await user.type(input, key);
    await user.click(within(cloud).getByRole("button", { name: "Save key" }));
    expect(cloud.textContent).toContain("Configured · API key hidden");
    expect(cloud.textContent).not.toContain(key);
    expect((within(cloud).getByLabelText("OpenCode Go API key") as HTMLInputElement).value).toBe("");
    expect(store.getState().cloud.opencode?.hasSecret).toBe(true);
    expect(store.getState().cloud.opencode?.apiStatus).toBe("connected");
    expect(JSON.stringify(store.getState().cloud.opencode)).not.toContain(key);

    // Save a different model without the key; the stored key remains.
    await user.click(
      within(cloud).getByRole("option", { name: /DeepSeek V4 Pro/ }),
    );
    await user.click(within(cloud).getByRole("button", { name: "Save model" }));
    expect(store.getState().cloud.opencode?.model).toBe("deepseek-v4-pro");
    expect(store.getState().cloud.opencode?.hasSecret).toBe(true);
    expect(cloud.textContent).toContain("DeepSeek V4 Pro");
  });

  it("filters OpenRouter models with search and saves model and key independently", async () => {
    const { store, user } = setupStatic();
    const cloud = await openStaticCloud(user, "OpenRouter");
    expect(
      within(cloud)
        .getByRole("option", { name: /DeepSeek V4.1 Flash 1214, Recommended/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    const search = within(cloud).getByLabelText("Search models");
    await user.type(search, "gpt-6.2");
    expect(within(cloud).getByRole("option", { name: /OpenAI: GPT-6\.2 Sol/ })).toBeTruthy();
    expect(within(cloud).queryByRole("option", { name: /Gemini 3\.8 Flash/ })).toBeNull();
    await user.click(within(cloud).getByRole("option", { name: /OpenAI: GPT-6\.2 Sol/ }));

    // Model-only save before any key is rejected with a clear error.
    await user.click(within(cloud).getByRole("button", { name: "Save model" }));
    expect((await within(cloud).findByRole("alert")).textContent).toMatch(/API key before choosing a model/);
    expect(store.getState().cloud.openrouter?.model).toBe(
      API_RECOMMENDED_MODELS.openrouter,
    );
    expect(store.getState().cloud.openrouter?.hasSecret).toBe(false);

    const key = "sk-openrouter-demo-secret-456";
    await user.type(within(cloud).getByLabelText("OpenRouter API key"), key);
    await user.click(within(cloud).getByRole("button", { name: "Save key" }));
    expect(store.getState().cloud.openrouter?.hasSecret).toBe(true);
    expect(store.getState().cloud.openrouter?.model).toBe("openai/gpt-6.2-sol");
    expect(JSON.stringify(store.getState().cloud.openrouter)).not.toContain(key);
    expect(cloud.textContent).not.toContain(key);

    // After a key is configured, model changes save independently and preserve it.
    await user.clear(search);
    await user.type(search, "astra");
    await user.click(within(cloud).getByRole("option", { name: /OpenAI: GPT-6\.3 Astra/ }));
    await user.click(within(cloud).getByRole("button", { name: "Save model" }));
    expect(store.getState().cloud.openrouter?.model).toBe("openai/gpt-6.3-astra");
    expect(store.getState().cloud.openrouter?.hasSecret).toBe(true);
  });

  it("offers AI Gateway recommended models while keeping a free-text editable Model ID", async () => {
    const { store, user } = setupStatic();
    const cloud = await openStaticCloud(user, "Cloudflare AI Gateway");
    const modelInput = within(cloud).getByLabelText("Model ID") as HTMLInputElement;
    // Existing saved custom value is preserved, not overwritten by the recommendation.
    expect(modelInput.value).toBe("google/sample");
    const recommendedButton = within(cloud).getByRole("button", {
      name: /Recommended.*DeepSeek V4\.1 Flash 1214/,
    });
    await user.click(recommendedButton);
    expect(store.getState().cloud.gateway?.model).toBe(
      API_AI_GATEWAY_RECOMMENDED_MODELS[0]!.id,
    );
    expect(modelInput.value).toBe("@cf/deepseek-ai/deepseek-v4.1-flash-1214");

    await user.clear(modelInput);
    await user.type(modelInput, "custom/provider-model");
    expect(store.getState().cloud.gateway?.model).toBe("custom/provider-model");
  });
});

describe("live provider settings screens", () => {
  it("saves OpenCode Go key and model separately without exposing the key", async () => {
    const server = serverWithBot();
    const { user, store } = renderLive(server);
    const cloud = await openLiveCloud(user, "OpenCode Go");
    await waitFor(() =>
      expect(within(cloud).getByRole("option", { name: /DeepSeek V4.1 Flash 1214, Recommended/ })).toBeTruthy(),
    );
    const keyOption = within(cloud).getByRole("option", {
      name: /DeepSeek V4.1 Flash 1214, Recommended/,
    });
    expect(keyOption.getAttribute("aria-selected")).toBe("true");
    expect(within(cloud).getByText("Recommended")).toBeTruthy();

    const key = "sk-live-opencode-secret-789";
    await user.type(within(cloud).getByLabelText("OpenCode Go API key"), key);
    await user.click(within(cloud).getByRole("button", { name: "Save key" }));
    await waitFor(() => expect(store.getState().cloud.opencode?.hasSecret).toBe(true));
    const putCalls = server.calls.filter((call) => call.method === "putConnection");
    expect(putCalls).toHaveLength(1);
    expect(putCalls[0]!.args[0]).toBe("opencode_go");
    expect(putCalls[0]!.args[1]).toEqual({
      apiKey: key,
      modelId: API_RECOMMENDED_MODELS.opencode_go,
    });
    expect(cloud.textContent).toContain("Configured · API key hidden");
    expect(cloud.textContent).not.toContain(key);
    expect((within(cloud).getByLabelText("OpenCode Go API key") as HTMLInputElement).value).toBe("");
    expect(JSON.stringify(store.getState().cloud)).not.toContain(key);

    await user.click(within(cloud).getByRole("option", { name: /DeepSeek V4 Pro/ }));
    await user.click(within(cloud).getByRole("button", { name: "Save model" }));
    await waitFor(() => expect(store.getState().cloud.opencode?.model).toBe("deepseek-v4-pro"));
    const secondPut = server.calls.filter((call) => call.method === "putConnection")[1]!;
    expect(secondPut.args[0]).toBe("opencode_go");
    expect(secondPut.args[1]).toEqual({ modelId: "deepseek-v4-pro" });
    expect(store.getState().cloud.opencode?.hasSecret).toBe(true);
    expect(store.getState().cloud.opencode?.status).toBeUndefined();
    expect(store.getState().cloud.opencode?.apiStatus).toBe("connected");
  });

  it("searches the live OpenRouter catalog, shows errors, and saves a model independently", async () => {
    const server = serverWithBot();
    const catalog = {
      ...bundledProviderModelCatalog("openrouter"),
      source: "live" as const,
      status: "ok" as const,
      models: [
        ...bundledProviderModelCatalog("openrouter").models,
        {
          id: "search-only/needle-model",
          name: "Needle Model",
          displayName: "Needle Model",
          description: "Only appears when searching",
          contextWindow: 64000,
          maxTokens: 8000,
          input: ["text" as const],
          supportsTools: true,
          recommended: false,
        },
      ],
    };
    server.config.providerCatalogs.openrouter = catalog;
    const { user, store } = renderLive(server);
    const cloud = await openLiveCloud(user, "OpenRouter");
    const search = within(cloud).getByLabelText("Search models");
    await user.type(search, "needle");
    expect(within(cloud).queryByRole("option", { name: /GPT-6\.2 Sol/ })).toBeNull();
    const option = within(cloud).getByRole("option", { name: /Needle Model/ });
    await user.click(option);
    // Saving a model before any stored key is rejected clearly.
    await user.click(within(cloud).getByRole("button", { name: "Save model" }));
    const modelAlert = await within(cloud).findByRole("alert");
    expect(modelAlert.textContent).toMatch(/apiKey is required/i);
    expect(store.getState().cloud.openrouter?.model).toBe(
      API_RECOMMENDED_MODELS.openrouter,
    );
    expect(store.getState().cloud.openrouter?.hasSecret).toBe(false);

    // Missing master key error from the server is shown clearly.
    server.config.failPutConnection = "CONNECTOR_MASTER_KEY is required to encrypt provider API keys";
    const keyValue = "sk-test-key-value";
    await user.type(within(cloud).getByLabelText("OpenRouter API key"), keyValue);
    await user.click(within(cloud).getByRole("button", { name: "Save key" }));
    const alert = await within(cloud).findByRole("alert");
    expect(alert.textContent).toContain("CONNECTOR_MASTER_KEY");
    expect(store.getState().cloud.openrouter?.hasSecret).toBe(false);

    server.config.failPutConnection = null;
    await user.click(within(cloud).getByRole("button", { name: "Save key" }));
    await waitFor(() => expect(store.getState().cloud.openrouter?.hasSecret).toBe(true));
    expect(store.getState().cloud.openrouter?.model).toBe("search-only/needle-model");
    expect(JSON.stringify(store.getState().cloud)).not.toContain(keyValue);

    // Model-only save works now and keeps the stored key.
    await user.clear(search);
    await user.type(search, "gpt-6.3");
    await user.click(within(cloud).getByRole("option", { name: /OpenAI: GPT-6\.3 Astra/ }));
    await user.click(within(cloud).getByRole("button", { name: "Save model" }));
    await waitFor(() =>
      expect(store.getState().cloud.openrouter?.model).toBe("openai/gpt-6.3-astra"),
    );
    expect(store.getState().cloud.openrouter?.hasSecret).toBe(true);
    expect(store.getState().cloud.openrouter?.apiStatus).toBe("connected");
  });

  it("recovers to the matching provider screen for missing-key blocked results", async () => {
    for (const [reason, name] of [
      ["opencode_go_missing_key", "OpenCode Go"],
      ["openrouter_missing_key", "OpenRouter"],
    ] as const) {
      const server = serverWithBot();
      server.config.nextBlocked = {
        reason,
        message: `Save an ${name} API key in Settings → Model, then send again.`,
        recovery: "Open Model",
        nothingRan: true,
      };
      const { user, unmount } = renderLive(server);
      await screen.findByRole("button", { name: /Settings/ });
      await user.type(screen.getByLabelText("Message"), "Hello?");
      await user.click(screen.getByRole("button", { name: "Send message" }));
      const alert = await screen.findByRole("alert");
      await user.click(within(alert).getByRole("button", { name: /Open Model/ }));
      const providerDialog = await screen.findByRole("dialog", { name });
      expect(within(providerDialog).getByRole("button", { name: "Save key" })).toBeTruthy();
      expect(within(providerDialog).getByLabelText(`${name} API key`)).toBeTruthy();
      unmount();
    }
  });

  it("preselects the recommended AI Gateway model only when the field is empty", async () => {
    const server = serverWithBot();
    server.connections[0] = {
      ...server.connections[0]!,
      status: "not_configured",
      config: {},
    };
    const { user, store } = renderLive(server);
    const cloud = await openLiveCloud(user, "Cloudflare AI Gateway");
    const input = within(cloud).getByLabelText("Model ID") as HTMLInputElement;
    expect(input.value).toBe("@cf/deepseek-ai/deepseek-v4.1-flash-1214");
    expect(within(cloud).getByText("Recommended")).toBeTruthy();

    await user.click(
      within(cloud).getByRole("button", { name: /DeepSeek V4\.1 Flash 1017/ }),
    );
    expect(input.value).toBe("@cf/deepseek-ai/deepseek-v4.1-flash-1017");
    await user.clear(input);
    await user.type(input, "custom/gateway-model");
    await user.type(within(cloud).getByLabelText("Gateway ID"), "gw-custom");
    await user.click(within(cloud).getByRole("button", { name: "Save gateway" }));
    await waitFor(() =>
      expect(store.getState().cloud.gateway?.model).toBe("custom/gateway-model"),
    );
    const put = server.calls.filter((call) => call.method === "putConnection").at(-1)!;
    expect(put.args).toEqual([
      "ai_gateway",
      { gatewayId: "gw-custom", modelId: "custom/gateway-model" },
    ]);
  });

  it("preserves an existing saved custom AI Gateway model", async () => {
    const server = serverWithBot();
    server.connections[0] = {
      ...server.connections[0]!,
      status: "ready",
      config: { gatewayId: "gw", modelId: "my-org/custom-existing-model" },
    };
    const { user } = renderLive(server);
    const cloud = await openLiveCloud(user, "Cloudflare AI Gateway");
    expect((within(cloud).getByLabelText("Model ID") as HTMLInputElement).value).toBe(
      "my-org/custom-existing-model",
    );
    expect(within(cloud).getByText("Recommended")).toBeTruthy();
    expect(
      within(cloud)
        .getByRole("button", { name: /Recommended.*DeepSeek V4\.1 Flash 1214/ })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });
});
