import { useEffect, useState } from "react";
import type { ConnectorAuthKind, ConnectorToolPolicy } from "@tinybots/protocol";
import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { ChromeIcon } from "./Art";
import { MascotMoment } from "./BotBits";
import { Icon } from "./Icon";

const AUTH_OPTIONS: ReadonlyArray<{ kind: ConnectorAuthKind; label: string }> = [
  { kind: "none", label: "No auth" },
  { kind: "token", label: "Access token" },
  { kind: "header", label: "Custom header" },
];

const OAUTH_OPTION: { kind: ConnectorAuthKind; label: string } = {
  kind: "oauth",
  label: "Sign-in",
};

const POLICIES: ReadonlyArray<{ value: ConnectorToolPolicy; label: string }> = [
  { value: "off", label: "Off" },
  { value: "ask", label: "Ask" },
  { value: "allow", label: "Allow" },
];

function urlOrigin(url: string): string {
  try {
    return new URL(url.trim()).origin;
  } catch {
    return url.trim();
  }
}

function hostOf(url: string): string {
  return urlOrigin(url).replace(/^https?:\/\//, "");
}

function statusLabel(status: string): string {
  return status === "ready" ? "Ready" : status === "error" ? "Error" : "Not tested";
}

function shortHost(host: string, max = 24): string {
  if (host.length <= max) return host;
  return `${host.slice(0, Math.max(1, max - 1))}…`;
}

function authLabel(kind: ConnectorAuthKind): string {
  return kind === "none"
    ? "No auth"
    : kind === "token"
      ? "Access token"
      : kind === "header"
        ? "Custom header"
        : "Sign-in";
}

function ConnectorFields({
  name,
  url,
  authKind,
  token,
  headerName,
  headerValue,
  hasSecret,
  showSignInOption,
  onName,
  onUrl,
  onAuthKind,
  onToken,
  onHeaderName,
  onHeaderValue,
}: {
  name: string;
  url: string;
  authKind: ConnectorAuthKind;
  token: string;
  headerName: string;
  headerValue: string;
  hasSecret?: boolean;
  showSignInOption?: boolean;
  onName: (value: string) => void;
  onUrl: (value: string) => void;
  onAuthKind: (value: ConnectorAuthKind) => void;
  onToken: (value: string) => void;
  onHeaderName: (value: string) => void;
  onHeaderValue: (value: string) => void;
}) {
  const options =
    showSignInOption && authKind === "oauth" ? [...AUTH_OPTIONS, OAUTH_OPTION] : AUTH_OPTIONS;
  return (
    <>
      <label>
        Connector name
        <input
          aria-label="Connector name"
          value={name}
          maxLength={80}
          placeholder="e.g. Docs search"
          onChange={(event) => onName(event.target.value)}
        />
      </label>
      <label>
        Connector address
        <input
          aria-label="Connector address"
          value={url}
          autoComplete="off"
          placeholder="https://mcp.example.com/mcp"
          onChange={(event) => onUrl(event.target.value)}
        />
      </label>
      <div className="choices connectorAuth" role="group" aria-label="Connector authentication">
        {options.map((option) => (
          <button
            type="button"
            key={option.kind}
            className={`pill${authKind === option.kind ? " primary" : ""}`}
            aria-pressed={authKind === option.kind}
            onClick={() => onAuthKind(option.kind)}
          >
            {option.label}
          </button>
        ))}
      </div>
      {authKind === "token" ? (
        <label>
          Access token
          <input
            type="password"
            aria-label="Access token"
            autoComplete="off"
            value={token}
            placeholder={hasSecret ? "Leave blank to keep the saved token" : "Bearer token"}
            onChange={(event) => onToken(event.target.value)}
          />
        </label>
      ) : null}
      {authKind === "header" ? (
        <>
          <label>
            Header name
            <input
              aria-label="Header name"
              autoComplete="off"
              value={headerName}
              placeholder="X-Api-Key"
              onChange={(event) => onHeaderName(event.target.value)}
            />
          </label>
          <label>
            Header value
            <input
              type="password"
              aria-label="Header value"
              autoComplete="off"
              value={headerValue}
              placeholder={hasSecret ? "Leave blank to keep the saved value" : "Header value"}
              onChange={(event) => onHeaderValue(event.target.value)}
            />
          </label>
        </>
      ) : null}
    </>
  );
}

function AddConnectorForm() {
  const store = useAppStore();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [authKind, setAuthKind] = useState<ConnectorAuthKind>("none");
  const [token, setToken] = useState("");
  const [headerName, setHeaderName] = useState("");
  const [headerValue, setHeaderValue] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(): Promise<void> {
    if (!name.trim() || !url.trim()) {
      setError("Enter a connector name and HTTPS address.");
      return;
    }
    if (authKind === "token" && !token.trim()) {
      setError("Enter the access token.");
      return;
    }
    if (authKind === "header" && (!headerName.trim() || !headerValue)) {
      setError("Enter the custom header name and value.");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    const result = await store.createConnector({
      name: name.trim(),
      url: url.trim(),
      authKind,
      ...(authKind === "token" ? { token: token.trim() } : {}),
      ...(authKind === "header" ? { headerName: headerName.trim(), headerValue } : {}),
    });
    if (result.cancelled) {
      setBusy(false);
      return;
    }
    if (result.failure || !result.connector) {
      setBusy(false);
      setError(result.failure ?? "Could not add the connector.");
      return;
    }
    setName("");
    setUrl("");
    setAuthKind("none");
    setToken("");
    setHeaderName("");
    setHeaderValue("");
    setMessage("Connector saved. Checking how to connect...");
    // Check the address once so a service that needs sign-in shows its one
    // clear button immediately, without the owner pressing Test first.
    await store.testConnector(result.connector.id);
    setBusy(false);
    store.openScreen({ name: "connector", connectorId: result.connector.id });
  }

  return (
    <form
      className="connectorForm"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h3>Add connector</h3>
      <p>
        Add a public HTTPS remote MCP server. If the service needs sign-in, tinybots shows one
        button here after it checks the address. Tokens and header values are encrypted in the
        Hub and never shown again.
      </p>
      <ConnectorFields
        name={name}
        url={url}
        authKind={authKind}
        token={token}
        headerName={headerName}
        headerValue={headerValue}
        onName={setName}
        onUrl={setUrl}
        onAuthKind={setAuthKind}
        onToken={setToken}
        onHeaderName={setHeaderName}
        onHeaderValue={setHeaderValue}
      />
      {error ? (
        <p id="error" role="alert">
          {error}
        </p>
      ) : null}
      {message ? <p role="status">{message}</p> : null}
      <Button type="submit" className="pill primary wide" isDisabled={busy}>
        {busy ? "Waiting for your passkey…" : "Add connector"}
      </Button>
    </form>
  );
}

export function ConnectorListScreen() {
  const state = useAppState();
  const store = useAppStore();
  const connectors = state.connectors ?? [];

  useEffect(() => {
    store.loadConnectors();
  }, [store]);

  if (state.mode !== "live") {
    return (
      <>
        <p>
          Remote connectors connect a public HTTPS MCP server to your bots. Tokens are encrypted
          in the Hub and tools start off for each bot.
        </p>
        <MascotMoment
          family
          title="Connectors are available in the live app."
          body="Pair a Hub, then add a remote MCP server and switch on the tools each bot may use."
        />
      </>
    );
  }

  return (
    <>
      <p>
        Remote connectors are off for every bot until you switch one on. Each tool can be Off,
        Ask, or Allow; Ask waits for your approval in the chat.
      </p>
      {connectors.length === 0 ? (
        <MascotMoment
          family
          title="No connectors yet."
          body="Connect a remote MCP server and every bot can reach its tools, with your approval."
        />
      ) : (
        connectors.map((connector) => (
          <button
            type="button"
            className="row connectorRow"
            key={connector.id}
            onClick={() => store.openScreen({ name: "connector", connectorId: connector.id })}
          >
            <ChromeIcon name="connectors" size={38} />
            <span className="grow">
              <b>{connector.name}</b>
              <small>
                {connector.oauth?.reauthNeeded
                  ? "Sign in again"
                  : connector.oauth?.signInNeeded
                    ? "Sign-in needed"
                    : connector.status === "ready"
                      ? `Ready · ${connector.tools.length} tools`
                      : connector.status === "error"
                        ? `Error · ${connector.lastError ?? "could not connect"}`
                        : "Not tested"}{" "}
                · {authLabel(connector.authKind)}
              </small>
            </span>
            <Icon name="right" size={17} />
          </button>
        ))
      )}
      <AddConnectorForm />
    </>
  );
}

export function ConnectorDetailScreen({ connectorId }: { connectorId: string }) {
  const state = useAppState();
  const store = useAppStore();
  const connector = (state.connectors ?? []).find((candidate) => candidate.id === connectorId);
  const [name, setName] = useState(connector?.name ?? "");
  const [url, setUrl] = useState(connector?.url ?? "");
  const [authKind, setAuthKind] = useState<ConnectorAuthKind>(connector?.authKind ?? "none");
  const [token, setToken] = useState("");
  const [headerName, setHeaderName] = useState(connector?.headerName ?? "");
  const [headerValue, setHeaderValue] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [passkeyKeys, setPasskeyKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [editingConnection, setEditingConnection] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  useEffect(() => {
    if (!connector) return;
    setName(connector.name);
    setUrl(connector.url);
    setAuthKind(connector.authKind);
    setHeaderName(connector.headerName ?? "");
  }, [connector?.id, connector?.authKind, connector?.name, connector?.url, connector?.headerName]);

  useEffect(() => {
    setEditingConnection(false);
  }, [connectorId]);

  if (!connector) {
    return <p>Connector not found.</p>;
  }
  const current = connector;
  const oauth = current.oauth;
  const isOauth = current.authKind === "oauth";
  // A saved secret belongs to one address. The Hub refuses to move it.
  const originChanged =
    current.hasSecret &&
    authKind !== "none" &&
    authKind === current.authKind &&
    !isOauth &&
    urlOrigin(url) !== urlOrigin(current.url);
  const secretMissing =
    (originChanged && !(authKind === "token" ? token.trim() : headerValue)) ||
    (authKind === "token" && !token.trim() && (!current.hasSecret || current.authKind !== "token")) ||
    (authKind === "header" &&
      (!headerName.trim() ||
        (!headerValue && (!current.hasSecret || current.authKind !== "header"))));
  const showTools = current.tools.length > 0;
  const signInLabel = oauth?.reauthNeeded
    ? "Sign in again"
    : oauth?.signInNeeded
      ? `Sign in to ${shortHost(oauth.host)}`
      : "";
  const signInTitle = oauth?.needsMoreAccess
    ? "More access needed"
    : oauth?.reauthNeeded
      ? "Sign in again"
      : "Sign in needed";
  const authHostLine =
    oauth && oauth.signInHost !== oauth.host
      ? ` You'll sign in at ${oauth.signInHost}.`
      : "";
  const summaryState = oauth?.reauthNeeded
    ? "Sign in again"
    : oauth?.signInNeeded
      ? "Sign-in needed"
      : statusLabel(current.status);
  const showConnectionFields = !isOauth || editingConnection;

  async function save(): Promise<void> {
    if (secretMissing) {
      setError(
        originChanged
          ? "This is a new address. Enter a secret for it, or switch to No auth."
          : "Enter the connector's secret for this authentication type.",
      );
      return;
    }
    const addressOrAuthChanged =
      url.trim() !== current.url || authKind !== current.authKind;
    setBusy(true);
    setError("");
    setMessage("");
    const outcome = await store.updateConnector(current.id, {
      name: name.trim(),
      url: url.trim(),
      authKind,
      ...(authKind === "token" && token.trim() ? { token: token.trim() } : {}),
      ...(authKind === "header"
        ? { headerName: headerName.trim(), ...(headerValue ? { headerValue } : {}) }
        : {}),
    });
    const cancelled = typeof outcome === "object" && outcome !== null && outcome.cancelled === true;
    const failure = typeof outcome === "string" ? outcome : outcome?.failure ?? null;
    if (cancelled) {
      setBusy(false);
      return;
    }
    if (failure) {
      setBusy(false);
      setError(failure);
      return;
    }
    setToken("");
    setHeaderValue("");
    if (isOauth) {
      setEditingConnection(false);
      if (addressOrAuthChanged) {
        await store.testConnector(current.id);
      }
    }
    setBusy(false);
    setMessage("Saved. Run Test and refresh tools if the address or auth changed.");
  }

  async function test(): Promise<void> {
    setBusy(true);
    setError("");
    setMessage("");
    const failure = await store.testConnector(current.id);
    setBusy(false);
    if (failure) {
      setError(failure);
      return;
    }
    const updated = store.getState().connectors?.find((entry) => entry.id === current.id);
    setMessage(
      updated?.status === "ready" ? "Test finished. The tool list is updated below." : "",
    );
  }

  async function signIn(): Promise<void> {
    setBusy(true);
    setError("");
    const outcome = await store.beginConnectorSignIn(current.id);
    const cancelled = typeof outcome === "object" && outcome !== null && outcome.cancelled === true;
    const failure = typeof outcome === "string" ? outcome : outcome?.failure ?? null;
    if (cancelled) {
      setBusy(false);
      return;
    }
    if (failure) {
      setBusy(false);
      setError(failure);
    }
  }

  async function toggleBot(botId: string, enabled: boolean): Promise<void> {
    const key = `bot:${botId}`;
    if (pendingKeys.has(key)) return;
    setPendingKeys((prev) => new Set(prev).add(key));
    if (enabled) setPasskeyKeys((prev) => new Set(prev).add(key));
    try {
      await store.setConnectorBotEnabled(current.id, botId, enabled);
    } finally {
      setPendingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
      if (enabled) {
        setPasskeyKeys((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    }
  }

  async function changePolicy(
    botId: string,
    toolName: string,
    policy: ConnectorToolPolicy,
  ): Promise<void> {
    const key = `tool:${botId}:${toolName}`;
    if (pendingKeys.has(key)) return;
    const widens = policy === "allow";
    setPendingKeys((prev) => new Set(prev).add(key));
    if (widens) setPasskeyKeys((prev) => new Set(prev).add(key));
    try {
      await store.setConnectorToolPolicy(current.id, botId, toolName, policy);
    } finally {
      setPendingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
      if (widens) {
        setPasskeyKeys((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    }
  }

  async function signOut(): Promise<void> {
    setBusy(true);
    setError("");
    setMessage("");
    const failure = await store.signOutConnector(current.id);
    setBusy(false);
    if (failure) {
      setError(failure);
      return;
    }
    setMessage("Signed out. The stored tokens were deleted.");
  }

  async function remove(): Promise<void> {
    setBusy(true);
    setError("");
    const failure = await store.deleteConnector(current.id);
    setBusy(false);
    if (failure) {
      setError(failure);
      return;
    }
    store.backScreen();
  }

  return (
    <>
      <div className="item connectorSummary">
        <small>Remote MCP connector · {summaryState}</small>
        <b>{current.name}</b>
        <small>{current.url}</small>
      </div>
      {current.status === "error" && current.lastError && !oauth?.reauthNeeded ? (
        <div className="notice" role="alert">
          {current.lastError}
        </div>
      ) : null}
      {oauth && signInLabel && !editingConnection ? (
        <div className="item connectorSignIn">
          <ChromeIcon name="permissions" size={38} />
          <span className="grow">
            <b>{signInTitle}</b>
            <small>
              {oauth.needsMoreAccess
                ? `${oauth.host} needs more access for one tool. Other tools keep working.${authHostLine}`
                : oauth.reauthNeeded
                  ? `${oauth.host} can no longer refresh the saved access. Sign in again to keep using it.${authHostLine}`
                  : `${oauth.host} asks you to sign in before tinybots can use this connector.${authHostLine}`}
            </small>
          </span>
          <Button className="pill primary" onPress={() => void signIn()} isDisabled={busy}>
            {busy ? "Waiting for your passkey…" : signInLabel}
          </Button>
        </div>
      ) : null}
      {oauth && current.hasSecret ? (
        <Button className="pill wide" onPress={() => void signOut()} isDisabled={busy}>
          Sign out
        </Button>
      ) : null}
      {isOauth && !editingConnection ? (
        <Button
          className="pill wide"
          onPress={() => setEditingConnection(true)}
          isDisabled={busy}
        >
          <Icon name="edit" size={17} />
          Edit connection
        </Button>
      ) : null}

      {showConnectionFields ? (
        <>
          <ConnectorFields
            name={name}
            url={url}
            authKind={authKind}
            token={token}
            headerName={headerName}
            headerValue={headerValue}
            hasSecret={current.hasSecret && !originChanged}
            showSignInOption
            onName={setName}
            onUrl={setUrl}
            onAuthKind={setAuthKind}
            onToken={setToken}
            onHeaderName={setHeaderName}
            onHeaderValue={setHeaderValue}
          />
          {originChanged ? (
            <div className="notice" role="status">
              New address. The saved {authKind === "token" ? "token" : "value"} stays with{" "}
              <b>{hostOf(current.url)}</b> and is never sent anywhere else. Enter one for{" "}
              <b>{hostOf(url)}</b>.
            </div>
          ) : null}
          {error ? (
            <p id="error" role="alert">
              {error}
            </p>
          ) : null}
          {message ? <p role="status">{message}</p> : null}
          <Button className="pill wide" onPress={() => void save()} isDisabled={busy}>
            {busy ? "Waiting for your passkey…" : "Save changes"}
          </Button>
          <Button className="pill wide" onPress={() => void test()} isDisabled={busy}>
            <Icon name="link" size={17} />
            Test and refresh tools
          </Button>
          {isOauth ? (
            <Button
              className="pill wide"
              onPress={() => {
                setEditingConnection(false);
                setError("");
                setMessage("");
              }}
              isDisabled={busy}
            >
              Cancel
            </Button>
          ) : null}
        </>
      ) : (
        <>
          {error ? (
            <p id="error" role="alert">
              {error}
            </p>
          ) : null}
          {message ? <p role="status">{message}</p> : null}
        </>
      )}

      <h3>Tools</h3>
      {!showTools ? (
        <p>
          {oauth?.signInNeeded
            ? "Sign in first, then tinybots lists the tools this service offers."
            : "No tools stored yet. Run Test and refresh tools to connect and list them."}
        </p>
      ) : (
        <div className="list connectorTools">
          {current.tools.map((tool) => (
            <div className="row" key={tool.name}>
              <span className="grow">
                <b>{tool.name}</b>
                <small>
                  {tool.readonly ? "Read-only · " : ""}
                  {tool.description || "No description"}
                </small>
              </span>
            </div>
          ))}
        </div>
      )}

      <h3>Bots and tools</h3>
      <p>
        Each bot has its own switch. Ask tools wait for your approval; Allow tools run directly.
        Read-only tools also start at Ask.
      </p>
      {state.bots.length === 0 ? <p>Create a bot before enabling connectors.</p> : null}
      {state.bots.map((bot) => {
        const setting = current.bots.find((entry) => entry.botId === bot.id);
        const enabled = setting?.enabled ?? false;
        const botKey = `bot:${bot.id}`;
        const botPending = pendingKeys.has(botKey);
        const botWaitingPasskey = passkeyKeys.has(botKey);
        return (
          <div className="item connectorBot" key={bot.id}>
            <div className="connectorBotHead">
              <span className="grow">
                <b>{bot.name}</b>
                <small>
                  {botWaitingPasskey
                    ? "Waiting for your passkey…"
                    : enabled
                      ? "Connector on for this bot"
                      : "Connector off for this bot"}
                </small>
              </span>
              <button
                type="button"
                className="connectionSwitch"
                role="switch"
                aria-checked={enabled}
                aria-label={`Enable ${current.name} for ${bot.name}`}
                disabled={botPending}
                onClick={() => void toggleBot(bot.id, !enabled)}
              >
                <span className="switch" aria-hidden="true" />
                <span>{enabled ? "On" : "Off"}</span>
              </button>
            </div>
            {enabled && showTools ? (
              current.tools.map((tool) => {
                const policy = setting?.tools[tool.name] ?? "ask";
                const toolKey = `tool:${bot.id}:${tool.name}`;
                const toolPending = pendingKeys.has(toolKey);
                const toolWaitingPasskey = passkeyKeys.has(toolKey);
                return (
                  <div className="toolPolicy" key={tool.name}>
                    <span className="grow">
                      <b>{tool.name}</b>
                      <small>
                        {toolWaitingPasskey
                          ? "Waiting for your passkey…"
                          : tool.description || "Connector tool"}
                      </small>
                    </span>
                    <div
                      className="choices toolChoices"
                      role="group"
                      aria-label={`${tool.name} policy for ${bot.name}`}
                    >
                      {POLICIES.map((option) => (
                        <button
                          type="button"
                          key={option.value}
                          className={`pill${policy === option.value ? " primary" : ""}`}
                          aria-pressed={policy === option.value}
                          disabled={toolPending}
                          onClick={() => void changePolicy(bot.id, tool.name, option.value)}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })
            ) : null}
            {enabled && !showTools ? (
              <small>Test and refresh tools before choosing an Off, Ask, or Allow policy.</small>
            ) : null}
          </div>
        );
      })}

      <h3>Remove</h3>
      <p>
        Removing the connector deletes its stored tokens, tools and per-bot switches, and asks
        the service to revoke the tokens when it offers that.
      </p>
      {confirmRemove ? (
        <div className="notice" role="alert">
          <b>Remove {current.name}?</b> This deletes its stored tokens, tools and per-bot
          switches.
          <div className="actions">
            <Button className="pill danger" onPress={() => void remove()} isDisabled={busy}>
              Remove connector
            </Button>
            <Button
              className="pill"
              onPress={() => setConfirmRemove(false)}
              isDisabled={busy}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button
          className="pill wide danger"
          onPress={() => setConfirmRemove(true)}
          isDisabled={busy}
        >
          Remove connector
        </Button>
      )}
    </>
  );
}
