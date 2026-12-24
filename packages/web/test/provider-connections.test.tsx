import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  API_RECOMMENDED_MODELS,
  type ApiGatewayList,
  type ApiGatewayModelCatalog,
  type ApiProviderModelCatalog,
} from "@tinybots/protocol";
import App from "../src/App";
import { createDemoSnapshot } from "../src/lib/api";
import { createAppStore, type AppStore } from "../src/lib/store";
import {
  AI_GATEWAY_DISCOVERY_FAILED_HINT,
  AI_GATEWAY_DISCOVERY_HINT,
  GatewayCatalogFields,
} from "../src/components/GatewayConnectionForm";
import { FAKE_PROVIDER_CATALOGS, FakeLiveServer } from "./fake-live";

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

function setupStatic(snapshot?: ReturnType<typeof createDemoSnapshot>) {
  const store = createAppStore({
    storage: memoryStorage(),
    ...(snapshot ? { snapshot } : {}),
  });
  stores.push(store);
  const user = userEvent.setup();
  return { store, user, ...render(<App store={store} />) };
}

async function openStaticCloud(
  user: ReturnType<typeof userEvent.setup>,
  connectionName: string,
) {
  await user.click(screen.getByRole("button", { name: "App settings" }));
  const providers = screen.getByRole("dialog", { name: "AI providers" });
  const row = within(providers).getByRole("button", { name: new RegExp(`^${connectionName}`) });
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
    computerMode: "auto",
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
  await screen.findByRole("button", { name: /App settings/ });
  await user.click(screen.getByRole("button", { name: "App settings" }));
  const providers = screen.getByRole("dialog", { name: "AI providers" });
  const row = within(providers).getByRole("button", { name: new RegExp(`^${connectionName}`) });
  await user.click(row);
  return dialog(connectionName);
}

describe("static provider settings screens", () => {
  it("shows a masked API key field and an error with Retry instead of built-in models", async () => {
    const { store, user } = setupStatic();
    const cloud = await openStaticCloud(user, "OpenCode Go");
    const input = within(cloud).getByLabelText("OpenCode Go API key") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input.value).toBe("");
    expect(cloud.textContent).toContain("API key not configured");

    const alert = await within(cloud).findByRole("alert");
    expect(alert.textContent).toMatch(/OpenCode Go models load live/i);
    expect(within(alert).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(within(cloud).queryByRole("option")).toBeNull();
    expect(cloud.textContent).not.toContain("DeepSeek V4.1 Flash 1214");
    expect(cloud.textContent).not.toContain("DeepSeek V4 Pro");

    const key = "sk-opencode-demo-secret-123";
    await user.type(input, key);
    await user.click(within(cloud).getByRole("button", { name: "Save key" }));
    expect(cloud.textContent).toContain("Configured · API key hidden");
    expect(cloud.textContent).not.toContain(key);
    expect((within(cloud).getByLabelText("OpenCode Go API key") as HTMLInputElement).value).toBe("");
    expect(store.getState().cloud.opencode?.hasSecret).toBe(true);
    expect(store.getState().cloud.opencode?.apiStatus).toBe("connected");
    expect(JSON.stringify(store.getState().cloud.opencode)).not.toContain(key);
  });

  it("shows no built-in OpenRouter list on failure and keeps search available", async () => {
    const { user } = setupStatic();
    const cloud = await openStaticCloud(user, "OpenRouter");
    const alert = await within(cloud).findByRole("alert");
    expect(alert.textContent).toMatch(/OpenRouter models load live/i);
    expect(within(alert).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(within(cloud).getByLabelText("Search models")).toBeTruthy();
    expect(within(cloud).queryByRole("option")).toBeNull();
    expect(cloud.textContent).not.toContain("GPT-6.2 Sol");
    expect(cloud.textContent).not.toContain("Gemini");
  });

  it("prefills the static AI Gateway form with default when Gateway ID is absent", async () => {
    const snapshot = createDemoSnapshot();
    snapshot.cloud.gateway = {
      id: "gateway",
      name: "Cloudflare AI Gateway",
      short: "AI Gateway",
      state: "keys",
      model: "google/sample",
      gatewayModel: "google/sample",
    };
    const { store, user } = setupStatic(snapshot);
    const cloud = await openStaticCloud(user, "Cloudflare AI Gateway");
    const gatewayInput = within(cloud).getByLabelText("Gateway ID") as HTMLInputElement;
    expect(gatewayInput.value).toBe("default");
    await user.clear(gatewayInput);
    expect(gatewayInput.value).toBe("");
    await user.type(gatewayInput, "custom-static");
    expect(gatewayInput.value).toBe("custom-static");
    expect(store.getState().cloud.gateway?.gatewayId).toBe("custom-static");
  });

  it("keeps AI Gateway manual inputs with errors and Retry instead of hardcoded lists", async () => {
    const { store, user } = setupStatic();
    const cloud = await openStaticCloud(user, "Cloudflare AI Gateway");
    const modelInput = within(cloud).getByLabelText("Model ID") as HTMLInputElement;
    // Existing saved custom value is preserved, not overwritten by the recommendation.
    expect(modelInput.value).toBe("google/sample");
    expect((within(cloud).getByLabelText("Gateway ID") as HTMLInputElement).value).toBe(
      "sample-main",
    );
    expect((within(cloud).getByLabelText("Gateway ID") as HTMLInputElement).placeholder).toBe(
      "default",
    );

    // Discovery is optional in static/mock mode and never blocks manual entry.
    const gatewaySection = within(cloud).getByRole("region", { name: "AI Gateway ID" });
    const discoveryHint = await within(gatewaySection).findByRole("status");
    expect(discoveryHint.textContent).toMatch(/Named gateway discovery is unavailable/);
    expect(discoveryHint.textContent).toMatch(/optional Cloudflare API token/i);
    expect(within(gatewaySection).queryByRole("alert")).toBeNull();

    const modelSection = within(cloud).getByRole("region", { name: "AI Gateway model" });
    const modelAlert = await within(modelSection).findByRole("alert");
    expect(modelAlert.textContent).toMatch(/AI Gateway models load live/i);
    expect(within(modelAlert).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(within(cloud).queryByRole("option")).toBeNull();
    expect(cloud.textContent).not.toContain("sample-lab");
    expect(cloud.textContent).not.toContain("DeepSeek V4.1 Flash 1214");

    await user.clear(modelInput);
    await user.type(modelInput, "custom/provider-model");
    expect(store.getState().cloud.gateway?.model).toBe("custom/provider-model");
    const gatewayInput = within(cloud).getByLabelText("Gateway ID") as HTMLInputElement;
    await user.clear(gatewayInput);
    await user.type(gatewayInput, "gw-manual");
    expect(store.getState().cloud.gateway?.gatewayId).toBe("gw-manual");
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
    const freeOption = within(cloud).getByRole("option", {
      name: /Iceman Contributor Free, Free/,
    });
    expect(within(freeOption).getByText("Free")).toBeTruthy();
    expect(within(freeOption).queryByText("Recommended")).toBeNull();
    const paidOption = within(cloud).getByRole("option", { name: /DeepSeek V4 Pro/ });
    expect(within(paidOption).queryByText("Free")).toBeNull();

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
      ...FAKE_PROVIDER_CATALOGS.openrouter,
      models: [
        ...FAKE_PROVIDER_CATALOGS.openrouter.models,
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
          free: false,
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
      await screen.findByRole("button", { name: /App settings/ });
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

  it("loads live gateways and models, defaults the gateway name, and preserves custom input", async () => {
    const server = serverWithBot();
    server.connections[0] = {
      ...server.connections[0]!,
      status: "not_configured",
      config: {},
    };
    const { user, store } = renderLive(server);
    const cloud = await openLiveCloud(user, "Cloudflare AI Gateway");
    const modelInput = within(cloud).getByLabelText("Model ID") as HTMLInputElement;
    const gatewayInput = within(cloud).getByLabelText("Gateway ID") as HTMLInputElement;
    expect(gatewayInput.value).toBe("default");
    await waitFor(() =>
      expect(within(cloud).getByRole("option", { name: /DeepSeek V4.1 Flash 1214, Recommended/ })).toBeTruthy(),
    );
    const gatewaySection = within(cloud).getByRole("region", { name: "AI Gateway ID" });
    await waitFor(() =>
      expect(within(gatewaySection).getByRole("listbox", { name: "Live AI Gateways" })).toBeTruthy(),
    );
    expect(within(gatewaySection).getByRole("option", { name: /tinybot/ })).toBeTruthy();
    // Discovery resolving must keep the pre-filled default untouched.
    expect(gatewayInput.value).toBe("default");
    expect(modelInput.value).toBe("@cf/deepseek-ai/deepseek-v4.1-flash-1214");
    expect(within(cloud).getByText("Recommended")).toBeTruthy();
    expect(within(cloud).getByRole("option", { name: /GPT-6\.2 Sol/ })).toBeTruthy();

    await user.click(within(gatewaySection).getByRole("option", { name: /tinybot/ }));
    expect(gatewayInput.value).toBe("tinybot");
    await user.click(within(cloud).getByRole("option", { name: /DeepSeek V4\.1 Flash 1017/ }));
    expect(modelInput.value).toBe("@cf/deepseek-ai/deepseek-v4.1-flash-1017");

    await user.clear(modelInput);
    await user.type(modelInput, "custom/gateway-model");
    await user.clear(gatewayInput);
    await user.type(gatewayInput, "gw-custom");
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

  it("prefills and routes an empty Gateway ID through the Worker AI_GATEWAY_ID default", async () => {
    const server = serverWithBot();
    server.config.gatewayDefaultId = "tinybot";
    server.connections[0] = {
      ...server.connections[0]!,
      status: "not_configured",
      config: {},
    };
    const { user, store } = renderLive(server);
    const cloud = await openLiveCloud(user, "Cloudflare AI Gateway");
    const gatewayInput = within(cloud).getByLabelText("Gateway ID") as HTMLInputElement;
    expect(gatewayInput.value).toBe("tinybot");
    expect(gatewayInput.placeholder).toBe("tinybot");
    expect(cloud.textContent).toContain("Leave empty to use the tinybot gateway");

    await waitFor(() =>
      expect(within(cloud).getByRole("option", { name: /DeepSeek V4.1 Flash 1214, Recommended/ })).toBeTruthy(),
    );
    const save = within(cloud).getByRole("button", { name: "Save gateway" }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    await user.clear(gatewayInput);
    expect(gatewayInput.value).toBe("");
    await user.click(save);
    await waitFor(() => expect(store.getState().cloud.gateway?.gatewayId).toBe("tinybot"));
    const put = server.calls.filter((call) => call.method === "putConnection").at(-1)!;
    expect(put.args).toEqual([
      "ai_gateway",
      { gatewayId: "", modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214" },
    ]);
  });

  it("saves AI Gateway with the default gateway when Gateway ID is untouched or empty", async () => {
    const server = serverWithBot();
    server.connections[0] = {
      ...server.connections[0]!,
      status: "not_configured",
      config: {},
    };
    const { user, store } = renderLive(server);
    const cloud = await openLiveCloud(user, "Cloudflare AI Gateway");
    await waitFor(() =>
      expect(within(cloud).getByRole("option", { name: /DeepSeek V4.1 Flash 1214, Recommended/ })).toBeTruthy(),
    );
    const gatewayInput = within(cloud).getByLabelText("Gateway ID") as HTMLInputElement;
    expect(gatewayInput.value).toBe("default");
    const save = within(cloud).getByRole("button", { name: "Save gateway" }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);

    await user.click(save);
    await waitFor(() => expect(store.getState().cloud.gateway?.gatewayId).toBe("default"));
    let put = server.calls.filter((call) => call.method === "putConnection").at(-1)!;
    expect(put.args).toEqual([
      "ai_gateway",
      { gatewayId: "default", modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214" },
    ]);

    // Clearing the field also saves successfully as the default gateway.
    await user.clear(gatewayInput);
    expect(save.disabled).toBe(false);
    await user.click(save);
    await waitFor(() => expect(store.getState().cloud.gateway?.gatewayId).toBe("default"));
    put = server.calls.filter((call) => call.method === "putConnection").at(-1)!;
    expect(put.args).toEqual([
      "ai_gateway",
      { gatewayId: "", modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214" },
    ]);
  });

  it("shows a non-blocking discovery hint when credentials are absent or discovery fails", async () => {
    for (const mode of ["unconfigured", "failure"] as const) {
      const server = serverWithBot();
      server.connections[0] = {
        ...server.connections[0]!,
        status: "not_configured",
        config: {},
      };
      if (mode === "unconfigured") server.config.gatewayDiscoveryUnavailable = true;
      else server.config.failGatewayGateways = "Could not load the live Cloudflare AI Gateway names.";
      const { user, store, unmount } = renderLive(server);
      const cloud = await openLiveCloud(user, "Cloudflare AI Gateway");
      const gatewaySection = within(cloud).getByRole("region", { name: "AI Gateway ID" });
      const hint = await within(gatewaySection).findByRole("status");
      const hintText = hint.querySelector("small")?.textContent ?? "";
      if (mode === "unconfigured") {
        expect(hintText).toBe(AI_GATEWAY_DISCOVERY_HINT);
        expect(hintText).toMatch(/Named gateway discovery is unavailable/);
        expect(hintText).toMatch(/optional Cloudflare API token/i);
      } else {
        expect(hintText).toBe(AI_GATEWAY_DISCOVERY_FAILED_HINT);
        expect(hintText).toMatch(/Could not load live gateway names/);
        expect(hintText).toMatch(/optional Cloudflare API token/i);
      }
      expect(hint.textContent).toMatch(/default gateway or a manual Gateway ID/i);
      expect(within(gatewaySection).queryByRole("alert")).toBeNull();

      await waitFor(() =>
        expect(within(cloud).getByRole("option", { name: /DeepSeek V4.1 Flash 1214, Recommended/ })).toBeTruthy(),
      );
      const gatewayInput = within(gatewaySection).getByLabelText("Gateway ID") as HTMLInputElement;
      expect(gatewayInput.value).toBe("default");
      const save = within(cloud).getByRole("button", { name: "Save gateway" }) as HTMLButtonElement;
      expect(save.disabled).toBe(false);
      // Saving the untouched default still works while discovery is unavailable/failing.
      await user.click(save);
      await waitFor(() => expect(store.getState().cloud.gateway?.gatewayId).toBe("default"));
      let put = server.calls.filter((call) => call.method === "putConnection").at(-1)!;
      expect(put.args).toEqual([
        "ai_gateway",
        { gatewayId: "default", modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214" },
      ]);

      // Manual entry still saves while discovery is unavailable/failing.
      await user.clear(gatewayInput);
      await user.type(gatewayInput, "manual-gw");
      await user.click(save);
      await waitFor(() => expect(store.getState().cloud.gateway?.gatewayId).toBe("manual-gw"));
      put = server.calls.filter((call) => call.method === "putConnection").at(-1)!;
      expect(put.args).toEqual([
        "ai_gateway",
        { gatewayId: "manual-gw", modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214" },
      ]);

      if (mode === "failure") {
        server.config.failGatewayGateways = null;
        await user.click(within(gatewaySection).getByRole("button", { name: "Retry" }));
        await waitFor(() =>
          expect(within(gatewaySection).getByRole("option", { name: /tinybot/ })).toBeTruthy(),
        );
      }
      unmount();
    }
  });

  it("shows an AI Gateway model error with Retry and reloads without a fallback list", async () => {
    const server = serverWithBot();
    server.config.failGatewayModels = "Could not load the live AI Gateway model list. Try again.";
    const { user } = renderLive(server);
    const cloud = await openLiveCloud(user, "Cloudflare AI Gateway");
    const modelSection = within(cloud).getByRole("region", { name: "AI Gateway model" });
    const modelAlert = await within(modelSection).findByRole("alert");
    expect(modelAlert.textContent).toMatch(/Could not load the live AI Gateway model list/);
    expect(within(modelSection).queryByRole("option")).toBeNull();
    expect(cloud.textContent).not.toContain("DeepSeek V4.1 Flash");
    // Manual inputs remain available on failure.
    expect(within(cloud).getByLabelText("Gateway ID")).toBeTruthy();
    expect(within(cloud).getByLabelText("Model ID")).toBeTruthy();

    server.config.failGatewayModels = null;
    await user.click(within(modelAlert).getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(within(modelSection).getByRole("option", { name: /DeepSeek V4.1 Flash 1214, Recommended/ })).toBeTruthy(),
    );
    expect(server.calls.filter((call) => call.method === "getGatewayModels")).toHaveLength(2);
  });

  it("preserves an existing saved custom AI Gateway model and gateway", async () => {
    const server = serverWithBot();
    server.config.gatewayDefaultId = "tinybot";
    server.connections[0] = {
      ...server.connections[0]!,
      status: "ready",
      config: { gatewayId: "gw-saved", modelId: "my-org/custom-existing-model" },
    };
    const { user } = renderLive(server);
    const cloud = await openLiveCloud(user, "Cloudflare AI Gateway");
    const modelInput = within(cloud).getByLabelText("Model ID") as HTMLInputElement;
    expect(modelInput.value).toBe("my-org/custom-existing-model");
    expect((within(cloud).getByLabelText("Gateway ID") as HTMLInputElement).value).toBe(
      "gw-saved",
    );
    await waitFor(() =>
      expect(within(cloud).getByRole("option", { name: /DeepSeek V4.1 Flash 1214, Recommended/ })).toBeTruthy(),
    );
    expect(within(cloud).getByRole("option", { name: /my-org\/custom-existing-model/ })).toBeTruthy();
    expect(
      within(cloud).getByRole("option", { name: /gw-saved/ }),
    ).toBeTruthy();
    expect(
      within(cloud)
        .getByRole("option", { name: /DeepSeek V4\.1 Flash 1214, Recommended/ })
        .getAttribute("aria-selected"),
    ).toBe("false");
    expect(modelInput.value).toBe("my-org/custom-existing-model");
  });

  it("shows the AI binding notice instead of an AI Gateway form when the Worker has no AI binding", async () => {
    const server = serverWithBot();
    server.config.gatewayAvailable = false;
    const { user, store } = renderLive(server);
    await screen.findByRole("button", { name: /App settings/ });
    await user.click(screen.getByRole("button", { name: "App settings" }));
    const providers = screen.getByRole("dialog", { name: "AI providers" });
    const gatewayRow = within(providers).getByRole("button", {
      name: /^Cloudflare AI Gateway/,
    }) as HTMLButtonElement;
    expect(gatewayRow.disabled).toBe(true);
    expect(gatewayRow.textContent).toMatch(/needs the Worker AI binding/);

    act(() => store.openScreen({ name: "cloud", connectionId: "gateway" }));
    const cloud = dialog("Cloudflare AI Gateway");
    expect(within(cloud).getByRole("status").textContent).toMatch(
      /needs the Worker AI binding/,
    );
    expect(within(cloud).getByText("Unavailable · AI binding not configured")).toBeTruthy();
    expect(within(cloud).queryByText("Ready")).toBeNull();
    expect(within(cloud).queryByLabelText("Gateway ID")).toBeNull();
    expect(within(cloud).queryByLabelText("Model ID")).toBeNull();
    expect(within(cloud).queryByRole("button", { name: "Save gateway" })).toBeNull();
    expect(server.calls.some((call) => call.method === "getGatewayModels")).toBe(false);
    expect(server.calls.some((call) => call.method === "getGatewayGateways")).toBe(false);
  });

  it("shows OpenCode Go live error + Retry and loads free labels after retry", async () => {
    const server = serverWithBot();
    server.config.failProviderCatalogs.opencode_go =
      "Could not load the live OpenCode Go model list. Try again.";
    const { user } = renderLive(server);
    const cloud = await openLiveCloud(user, "OpenCode Go");
    const alert = await within(cloud).findByRole("alert");
    expect(alert.textContent).toMatch(/Could not load the live OpenCode Go model list/);
    expect(within(cloud).queryByRole("option")).toBeNull();
    expect(cloud.textContent).not.toContain("DeepSeek V4.1 Flash");
    expect(cloud.textContent).not.toContain("DeepSeek V4 Pro");

    server.config.failProviderCatalogs.opencode_go = undefined;
    await user.click(within(alert).getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(within(cloud).getByRole("option", { name: /Iceman Contributor Free, Free/ })).toBeTruthy(),
    );
    expect(within(cloud).getByRole("option", { name: /DeepSeek V4.1 Flash 1214, Recommended/ })).toBeTruthy();
    expect(server.calls.filter((call) => call.method === "getConnectionModels")).toHaveLength(2);
  });

  it("selects the first live OpenCode Go model without a phantom recommended entry", async () => {
    const server = serverWithBot();
    server.connections[3] = {
      ...server.connections[3]!,
      status: "not_configured",
      config: {},
      hasSecret: false,
    };
    const catalog: ApiProviderModelCatalog = {
      provider: "opencode_go",
      models: [
        {
          id: "other-chat",
          name: "Other Chat",
          displayName: "Other Chat",
          description: "First live option",
          contextWindow: 128000,
          maxTokens: 16000,
          input: ["text"],
          supportsTools: true,
          recommended: false,
          free: false,
        },
      ],
      defaultModelId: "other-chat",
      recommendedModelId: null,
      source: "live",
      status: "ok",
    };
    server.config.providerCatalogs.opencode_go = catalog;
    const { user } = renderLive(server);
    const cloud = await openLiveCloud(user, "OpenCode Go");
    const option = await within(cloud).findByRole("option", { name: /Other Chat/ });
    expect(option.getAttribute("aria-selected")).toBe("true");
    expect(within(cloud).queryByText("Recommended")).toBeNull();
    expect(cloud.textContent).not.toContain("DeepSeek V4.1 Flash 1214");
    expect(within(cloud).queryByRole("option", { name: /DeepSeek V4\.1 Flash/ })).toBeNull();
  });

});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function GatewayRaceHarness({
  initialGatewayId = "",
  loadGateways,
  loadModels,
}: {
  initialGatewayId?: string;
  loadGateways: () => Promise<ApiGatewayList>;
  loadModels: () => Promise<ApiGatewayModelCatalog>;
}) {
  const [gatewayId, setGatewayId] = useState(initialGatewayId);
  const [modelId, setModelId] = useState("");
  return (
    <GatewayCatalogFields
      gatewayId={gatewayId}
      modelId={modelId}
      savedGatewayId=""
      savedModelId=""
      onGatewayIdChange={setGatewayId}
      onModelIdChange={setModelId}
      loadGateways={loadGateways}
      loadModels={loadModels}
    />
  );
}

function gatewayCatalog(ids: string[], defaultModelId = ids[0] ?? ""): ApiGatewayModelCatalog {
  return {
    models: ids.map((id) => ({
      id,
      name: id,
      provider: "Test",
      source: "catalog" as const,
      recommended: false,
    })),
    defaultModelId,
    recommendedModelId: null,
    source: "live",
    status: "ok",
  };
}

describe("AI Gateway picker async races", () => {
  it("does not overwrite manual Gateway ID or Model ID edits when live fetches resolve", async () => {
    const gatewaysDeferred = deferred<ApiGatewayList>();
    const modelsDeferred = deferred<ApiGatewayModelCatalog>();
    const user = userEvent.setup();
    render(
      <GatewayRaceHarness
        loadGateways={() => gatewaysDeferred.promise}
        loadModels={() => modelsDeferred.promise}
      />,
    );
    const gatewayInput = screen.getByLabelText("Gateway ID") as HTMLInputElement;
    const modelInput = screen.getByLabelText("Model ID") as HTMLInputElement;
    await user.type(gatewayInput, "manual-gw");
    await user.type(modelInput, "manual/model");

    gatewaysDeferred.resolve({
      gateways: [{ id: "gw-default", name: "Default" }],
      source: "live",
      status: "ok",
    });
    modelsDeferred.resolve(gatewayCatalog(["live/default", "live/other"]));
    await screen.findByRole("option", { name: /live\/default/ });
    await waitFor(() =>
      expect(screen.getByRole("option", { name: /Default \(gw-default\)/ })).toBeTruthy(),
    );
    expect(gatewayInput.value).toBe("manual-gw");
    expect(modelInput.value).toBe("manual/model");
  });

  it("does not overwrite a cleared Gateway ID when discovery resolves", async () => {
    const gatewaysDeferred = deferred<ApiGatewayList>();
    const modelsDeferred = deferred<ApiGatewayModelCatalog>();
    const user = userEvent.setup();
    render(
      <GatewayRaceHarness
        initialGatewayId="default"
        loadGateways={() => gatewaysDeferred.promise}
        loadModels={() => modelsDeferred.promise}
      />,
    );
    const gatewayInput = screen.getByLabelText("Gateway ID") as HTMLInputElement;
    expect(gatewayInput.value).toBe("default");
    await user.clear(gatewayInput);
    expect(gatewayInput.value).toBe("");

    gatewaysDeferred.resolve({
      gateways: [{ id: "gw-first", name: "First" }],
      source: "live",
      status: "ok",
    });
    modelsDeferred.resolve(gatewayCatalog(["live/model"], "live/model"));
    await screen.findByRole("option", { name: /live\/model/ });
    await waitFor(() =>
      expect(screen.getByRole("option", { name: /First \(gw-first\)/ })).toBeTruthy(),
    );
    expect(gatewayInput.value).toBe("");
    expect(
      screen.getByRole("option", { name: /First \(gw-first\)/ }).getAttribute("aria-selected"),
    ).toBe("false");
  });

  it("ignores stale live responses after a newer fetch starts", async () => {
    const stale = deferred<ApiGatewayModelCatalog>();
    const fresh = deferred<ApiGatewayModelCatalog>();
    const loadGateways = async (): Promise<ApiGatewayList> => ({
      gateways: [],
      source: "live",
      status: "ok",
    });
    const firstModels = () => stale.promise;
    const secondModels = () => fresh.promise;
    const { rerender } = render(
      <GatewayRaceHarness loadGateways={loadGateways} loadModels={firstModels} />,
    );
    rerender(<GatewayRaceHarness loadGateways={loadGateways} loadModels={secondModels} />);

    stale.resolve(gatewayCatalog(["stale/model"], "stale/model"));
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.queryByRole("option", { name: /stale\/model/ })).toBeNull();
    expect((screen.getByLabelText("Model ID") as HTMLInputElement).value).toBe("");

    fresh.resolve(gatewayCatalog(["fresh/model"], "fresh/model"));
    await screen.findByRole("option", { name: /fresh\/model/ });
    expect((screen.getByLabelText("Model ID") as HTMLInputElement).value).toBe("fresh/model");
    expect(screen.queryByRole("option", { name: /stale\/model/ })).toBeNull();
  });
});
