import { useEffect, useState } from "react";
import type { ApiCodexModelCatalog } from "@tinybots/protocol";
import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import {
  cloudIssue,
  statusOf,
  type CloudConnectionId,
  type ModelConnection,
} from "@/lib/api";
import { getActiveBot } from "@/lib/store";
import { ChromeIcon, type ChromeIconName } from "../Art";
import { Icon } from "../Icon";
import { CopyButton } from "../CopyButton";
import { CodexModelPicker } from "../CodexModelPicker";
import { codeForClipboard, formatCountdown } from "@/lib/clipboard";
import { ProviderKeyBody } from "../ProviderConnectionForm";
import { GatewayCatalogFields } from "../GatewayConnectionForm";
import { LiveCloudScreen } from "../LiveScreens";

const DEMO_NOTE = (
  <small className="demoNote">
    <Icon name="lock" size={15} />
    Demo only · no real credentials
  </small>
);

function tick(active: boolean) {
  return (
    <span className={active ? "tick" : "empty"}>
      {active ? <Icon name="check" size={17} /> : null}
    </span>
  );
}

function GatewayBody({ connection }: { connection: ModelConnection }) {
  const state = useAppState();
  const store = useAppStore();
  const aiGateway = state.aiGateway ?? { available: true };
  const defaultGatewayId = aiGateway.defaultGatewayId?.trim() || "default";
  const savedGatewayId = connection.gatewayId ?? "";
  // Match the live form: an absent Gateway ID starts as the effective default,
  // while an explicitly cleared empty string stays empty for manual entry.
  const gatewayValue =
    connection.gatewayId === undefined ? defaultGatewayId : connection.gatewayId;
  const savedModelId = connection.model ?? connection.gatewayModel ?? "";
  const modelValue = savedModelId;
  return (
    <>
      <p>
        Your Worker uses the AI binding in your Cloudflare account for models. A separate
        Cloudflare token is optional and only lists gateway names; the default gateway works
        without it.
      </p>
      <GatewayCatalogFields
        gatewayId={gatewayValue}
        modelId={modelValue}
        savedGatewayId={savedGatewayId}
        savedModelId={savedModelId}
        onGatewayIdChange={(value) => store.setGatewayId(value)}
        onModelIdChange={(value) => store.setGatewayModel(value)}
        loadGateways={store.loadGatewayGateways}
        loadModels={store.loadGatewayModels}
        available={aiGateway.available}
        notice={aiGateway.notice}
        defaultGatewayId={defaultGatewayId}
      />
      <h3>{connection.state === "off" ? "Choose billing to connect" : "Gateway billing"}</h3>
      <button
        type="button"
        className="row"
        aria-pressed={connection.state === "keys"}
        onClick={() => store.setGatewayBilling("keys")}
      >
        <ChromeIcon name="permissions" size={38} />
        <span className="grow">
          <b>Stored provider keys</b>
          <small>Only the default alias is used.</small>
        </span>
        {tick(connection.state === "keys")}
      </button>
      <button
        type="button"
        className="row"
        aria-pressed={connection.state === "credits"}
        onClick={() => store.setGatewayBilling("credits")}
      >
        <ChromeIcon name="model" size={38} />
        <span className="grow">
          <b>Cloudflare credits</b>
          <small>
            Unified Billing when no default key is stored. Provider rates apply, plus 5% on credit
            purchases.
          </small>
        </span>
        {tick(connection.state === "credits")}
      </button>
    </>
  );
}

function ChatGptBody({ connection }: { connection: ModelConnection }) {
  const store = useAppStore();
  const [catalog, setCatalog] = useState<ApiCodexModelCatalog | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogReload, setCatalogReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setCatalogLoading(true);
    setCatalogError(null);
    void store
      .loadChatGptModels()
      .then((next) => {
        if (!cancelled) setCatalog(next);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setCatalog(null);
        setCatalogError(
          error instanceof Error && error.message.trim()
            ? error.message
            : "Could not load the live ChatGPT model list. Try again.",
        );
      })
      .finally(() => {
        if (!cancelled) setCatalogLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [store, catalogReload]);

  const currentModelId =
    connection.config?.modelId ?? connection.model ?? catalog?.defaultModelId;

  return (
    <>
      <div className="notice chatGptNotice">
        <b>Unofficial connection</b>
        <br />
        Terms and availability can change at any time. Usage counts against your ChatGPT plan.
      </div>
      <p className="chatGptPrivacy">
        Sign in with your ChatGPT account in a new tab using a one-time code. Tokens stay encrypted
        at rest in your Cloudflare account and are never shown in this browser.
      </p>
      {connection.state === "connected" ? (
        <>
          <div className="item chatGptStatus">
            <small>Status</small>
            <b>Connected · token hidden</b>
            <small>Model: {currentModelId ?? "Not selected"}</small>
          </div>
          <div className="chatGptActions">
            <Button
              className="pill primary wide"
              onPress={() => store.openScreen({ name: "chatgptSignIn" })}
            >
              Reconnect ChatGPT
            </Button>
            <Button className="pill wide" onPress={() => store.setChatGptState("expired")}>
              Mark as expired
            </Button>
          </div>
        </>
      ) : connection.state === "expired" ? (
        <>
          <div className="notice" role="status">
            The ChatGPT connection expired. Reconnect with ChatGPT to continue.
          </div>
          <Button
            className="pill primary wide"
            onPress={() => store.openScreen({ name: "chatgptSignIn" })}
          >
            Reconnect ChatGPT
          </Button>
        </>
      ) : (
        <Button
          className="pill primary wide"
          onPress={() => store.openScreen({ name: "chatgptSignIn" })}
        >
          Connect ChatGPT
        </Button>
      )}
      <CodexModelPicker
        catalog={catalog}
        currentModelId={currentModelId}
        error={catalogError}
        loading={catalogLoading}
        onRetry={() => setCatalogReload((value) => value + 1)}
        onSave={(modelId) => store.saveChatGptModel(modelId)}
      />
    </>
  );
}

function CustomFields({ connection }: { connection: ModelConnection }) {
  return (
    <div className="item">
      <small>Base endpoint URL</small>
      <b>{connection.baseUrl ?? "https://llm.example.com/v1"}</b>
      <small>Model ID</small>
      <b>{connection.model ?? "sample-model"}</b>
    </div>
  );
}

function CustomBody({ connection }: { connection: ModelConnection }) {
  const store = useAppStore();
  if (connection.state === "off") {
    return (
      <>
        <p>
          Use a trusted HTTPS endpoint reachable from Cloudflare. Its operator receives task
          content, including screenshots, and bills for usage.
        </p>
        <Button className="pill primary wide" onPress={() => store.setCustomState("settings")}>
          Use sample settings
        </Button>
      </>
    );
  }
  if (connection.state === "settings") {
    return (
      <>
        <p>
          Use a trusted HTTPS endpoint reachable from Cloudflare. Its operator receives task
          content, including screenshots, and bills for usage.
        </p>
        <CustomFields connection={connection} />
        <Button className="pill primary wide" onPress={() => store.setCustomState("stored")}>
          Simulate saving key
        </Button>
      </>
    );
  }
  return (
    <>
      <p>
        Use a trusted HTTPS endpoint reachable from Cloudflare. Its operator receives task
        content, including screenshots, and bills for usage.
      </p>
      <CustomFields connection={connection} />
      <div className="item">
        <small>API key stored in Workers Secrets · hidden</small>
        <div className="links">
          <button
            type="button"
            onClick={() => store.openScreen({ name: "customReplace" })}
          >
            Replace
          </button>
          <button type="button" onClick={() => store.setCustomState("settings")}>
            Remove
          </button>
        </div>
      </div>
      {connection.state === "unreachable" ? (
        <>
          <div className="notice">Check that the Worker can reach the HTTPS endpoint.</div>
          <Button className="pill primary wide" onPress={() => store.setCustomState("stored")}>
            Simulate retry
          </Button>
        </>
      ) : null}
      {connection.state === "rejected" ? (
        <div className="notice">The endpoint rejected the key. Replace it to continue.</div>
      ) : null}
      {connection.state === "stored" ? (
        <>
          <h3>Demo errors</h3>
          <div className="choices">
            <button
              type="button"
              className="pill"
              onClick={() => store.setCustomState("unreachable")}
            >
              Endpoint unreachable
            </button>
            <button
              type="button"
              className="pill"
              onClick={() => store.setCustomState("rejected")}
            >
              Key rejected
            </button>
          </div>
        </>
      ) : null}
    </>
  );
}

export function CloudScreen({ connectionId }: { connectionId: CloudConnectionId }) {
  const state = useAppState();
  if (state.mode === "live") return <LiveCloudScreen connectionId={connectionId} />;
  const store = useAppStore();
  const bot = getActiveBot(state);
  const connection = state.cloud[connectionId];
  const users = state.bots
    .filter((candidate) => candidate.model === connectionId)
    .map((candidate) => candidate.name);
  const selected = bot.model === connectionId;
  const issue = cloudIssue(connection);
  const chrome: ChromeIconName = connectionId === "gateway" ? "model" : "connectors";

  return (
    <>
      {DEMO_NOTE}
      <div className="row">
        <ChromeIcon name={chrome} size={40} />
        <span className="grow">
          <b>{statusOf(connection)}</b>
          <small>
            {users.length
              ? `Selected for ${users.join(" and ")}`
              : "No bot uses this connection"}
          </small>
        </span>
        {selected ? tick(true) : null}
      </div>

      {connectionId === "gateway" ? <GatewayBody connection={connection} /> : null}
      {connectionId === "chatgpt" ? <ChatGptBody connection={connection} /> : null}
      {connectionId === "custom" ? <CustomBody connection={connection} /> : null}
      {connectionId === "opencode" ? (
        <ProviderKeyBody connection={connection} providerKind="opencode_go" />
      ) : null}
      {connectionId === "openrouter" ? (
        <ProviderKeyBody connection={connection} providerKind="openrouter" />
      ) : null}

      {!selected && !issue ? (
        <Button
          className="pill primary wide"
          onPress={() => store.selectModel(bot.id, connectionId)}
        >
          Use for {bot.name}
        </Button>
      ) : null}
      {connection.state !== "off" ? (
        <Button className="pill wide" onPress={() => store.disconnectConnection(connectionId)}>
          Disconnect
        </Button>
      ) : null}
    </>
  );
}

export function ChatGptSignInScreen() {
  const store = useAppStore();
  const [now, setNow] = useState(() => Date.now());
  const [expiresAt] = useState(() => Date.now() + 15 * 60 * 1000);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const remainingMs = Math.max(0, expiresAt - now);

  return (
    <>
      {DEMO_NOTE}
      <div className="deviceCodeCard">
        <small>Sign in with ChatGPT</small>
        <h3>Enter this one-time code on the ChatGPT sign-in page</h3>
        <p className="deviceCodeHelp">
          Open the ChatGPT sign-in page in a new tab, then enter this code before it expires.
        </p>
        <div className="deviceCodeRow">
          <b className="deviceCode" aria-label="ChatGPT sign-in code">
            ABCD-EFGH
          </b>
          <CopyButton
            text={codeForClipboard("ABCD-EFGH")}
            label="Copy ChatGPT sign-in code"
            copyLabel="Copy code"
            className="pill copyCodeButton"
          />
        </div>
        <a
          className="pill primary wide deviceCodeLink"
          href="https://auth.openai.com/codex/device"
          target="_blank"
          rel="noreferrer"
        >
          <Icon name="link" size={17} />
          Open ChatGPT sign-in
        </a>
        <div className="deviceCodeMeta" role="status" aria-live="polite">
          <span>Waiting for you to finish signing in…</span>
          <small>
            {remainingMs > 0 ? `Code expires in ${formatCountdown(remainingMs)}` : "Code expired"}
          </small>
        </div>
      </div>
      <Button className="pill wide" onPress={() => store.backScreen()}>
        Cancel sign-in
      </Button>
      <Button
        className="pill primary wide"
        onPress={() => {
          store.setChatGptState("connected");
          store.backScreen();
        }}
      >
        Simulate sign-in
      </Button>
    </>
  );
}

export function CustomReplaceScreen() {
  const state = useAppState();
  const store = useAppStore();
  const connection = state.cloud.custom;
  return (
    <>
      <p>
        Use a trusted HTTPS endpoint reachable from Cloudflare. Its operator receives task
        content, including screenshots, and bills for usage.
      </p>
      <CustomFields connection={connection} />
      <Button
        className="pill primary wide"
        onPress={() => {
          store.setCustomState("stored");
          store.backScreen();
        }}
      >
        Simulate saving key
      </Button>
    </>
  );
}
