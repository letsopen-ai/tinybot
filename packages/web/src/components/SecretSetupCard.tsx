import { useEffect, useId, useRef, useState } from "react";
import {
  connectorMatchesMcpProvider,
  mcpSetupProvider,
  type McpSetupProviderId,
} from "@tinybots/protocol";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { Button } from "@/components/ui/button";
import { ChromeIcon } from "./Art";
import { Icon } from "./Icon";

type ProgressStage = "saving" | "testing" | "enabling";

interface SavedReceipt {
  connectorId: string;
  name: string;
  host: string;
  toolCount: number;
  testError: string | null;
  enabledForBot: boolean;
}

function formatUpdatedAt(value: number | null): string {
  if (value === null) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  } catch {
    return date.toISOString();
  }
}

function progressText(stage: ProgressStage, botName: string): string {
  if (stage === "saving") return "Saving…";
  if (stage === "testing") return "Testing connection…";
  return `Enabling for ${botName}…`;
}

/**
 * Strictly typed, allowlisted MCP provider setup card. The token is held only
 * in local component state while the owner edits it; it is passed directly to
 * the owner-authenticated Hub connector request and is never written to the
 * reply spec, chat transcript, store state, events, logs or error strings.
 */
export function SecretSetupCard({ provider: providerId }: { provider: McpSetupProviderId }) {
  const state = useAppState();
  const store = useAppStore();
  const provider = mcpSetupProvider(providerId);
  const inputId = useId();
  const errorId = useId();
  const hintId = useId();
  const [token, setToken] = useState("");
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ProgressStage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<SavedReceipt | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      inFlightRef.current = false;
      // Drop the local token immediately when the card leaves the thread.
      setToken("");
    };
  }, []);

  const activeBot =
    state.bots.find((candidate) => candidate.id === state.activeBotId) ?? state.bots[0];
  const botName = activeBot?.name ?? "this bot";
  const botId = activeBot?.id ?? "";
  const live = state.mode === "live";
  const existing = live
    ? (state.connectors ?? []).find((connector) =>
        connectorMatchesMcpProvider(connector.url, providerId),
      ) ?? null
    : null;
  const showExistingPrompt = Boolean(existing) && !busy && !receipt;
  const progressLabel = busy && progress ? progressText(progress, botName) : null;

  if (!live) {
    return (
      <section
        className="secretSetup secretSetupDemo"
        aria-label={`${provider.name} MCP setup preview`}
      >
        <div className="secretSetupHead">
          <span className="secretSetupIcon">
            <ChromeIcon name="connectors" size={34} />
          </span>
          <span className="secretSetupHeading">
            <b>Connect {provider.name} MCP</b>
            <small>Typed setup card · preview</small>
          </span>
          <span className="secretSetupHostPill">{provider.host}</span>
        </div>
        <div className="secretSetupDestination">
          <div className="secretSetupDestRow">
            <span className="secretSetupDestLabel">Destination</span>
            <span className="secretSetupDestValue">{provider.authLabel}</span>
          </div>
          <code className="secretSetupUrl">{provider.url}</code>
          <span className="secretSetupDestMeta">
            Read-only preview. Token saving works in the live app after you pair a Hub.
          </span>
        </div>
        <label className="secretSetupField" htmlFor={`${inputId}-demo`}>
          <span>{provider.tokenLabel}</span>
          <input
            id={`${inputId}-demo`}
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={provider.tokenPlaceholder}
            value=""
            readOnly
            disabled
          />
        </label>
        <p className="secretSetupScope">{provider.scopeNote}</p>
      </section>
    );
  }

  function redact(message: string, secret: string): string {
    const cleaned = message.trim();
    if (!secret) return cleaned;
    return cleaned.split(secret).join("[redacted]");
  }

  async function submit(): Promise<void> {
    if (inFlightRef.current || busy || receipt) return;
    const secret = token.trim();
    if (!botId) {
      setError("Create a bot before connecting a connector.");
      return;
    }
    if (!secret) {
      setError(`Enter your ${provider.name} access token.`);
      return;
    }
    if (existing && !confirmOverwrite) {
      setError("Confirm replacing the saved token first.");
      return;
    }
    inFlightRef.current = true;
    setBusy(true);
    setError(null);
    setProgress("saving");
    try {
      const result = await store.connectProvider(
        {
          provider: providerId,
          botId,
          token: secret,
          ...(existing ? { confirmOverwrite: true } : {}),
        },
        {
          onProgress: (stage) => {
            if (!mountedRef.current) return;
            if (stage === "saved") {
              // Saved in the Hub: clear the local field before test/enable.
              setToken("");
              setProgress("testing");
              return;
            }
            setProgress(stage);
          },
        },
      );
      if (!mountedRef.current) return;
      if (result.saved && result.connectorId) {
        setToken("");
        setReceipt({
          connectorId: result.connectorId,
          name: result.name ?? provider.name,
          host: result.host ?? provider.host,
          toolCount: result.toolCount ?? 0,
          testError: result.testError,
          enabledForBot: result.enabledForBot,
        });
      }
      if (result.cancelled) {
        setError(null);
      } else if (result.ok && !result.testError) {
        setError(null);
        setConfirmOverwrite(false);
      } else {
        setError(redact(result.failure ?? result.testError ?? "Could not connect GitHub MCP.", secret));
        if (result.needsConfirmation) setConfirmOverwrite(false);
      }
    } catch (caught) {
      if (!mountedRef.current) return;
      const message =
        caught instanceof Error && caught.message
          ? caught.message
          : "Could not save the GitHub connector.";
      setError(redact(message, secret));
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        setBusy(false);
        setProgress(null);
      }
    }
  }

  async function retrySaved(): Promise<void> {
    if (!receipt || inFlightRef.current || busy) return;
    if (!botId) {
      setError("Create a bot before connecting a connector.");
      return;
    }
    const connectorId = receipt.connectorId;
    inFlightRef.current = true;
    setBusy(true);
    setError(null);
    setProgress("testing");
    try {
      const result = await store.connectProvider(
        { provider: providerId, botId, connectorId },
        {
          onProgress: (stage) => {
            if (!mountedRef.current || stage === "saved") return;
            setProgress(stage);
          },
        },
      );
      if (!mountedRef.current) return;
      if (result.saved && result.connectorId) {
        setReceipt({
          connectorId: result.connectorId,
          name: result.name ?? receipt.name,
          host: result.host ?? provider.host,
          toolCount: result.toolCount ?? receipt.toolCount,
          testError: result.testError,
          enabledForBot: result.enabledForBot,
        });
      }
      if (result.cancelled) setError(null);
      else if (result.ok && !result.testError) setError(null);
      else setError(result.failure ?? result.testError ?? "Could not verify GitHub MCP.");
    } catch (caught) {
      if (!mountedRef.current) return;
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : "Could not verify GitHub MCP.",
      );
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        setBusy(false);
        setProgress(null);
      }
    }
  }

  function openSettings(connectorId: string): void {
    store.openAppSettings("connectors");
    store.openScreen({ name: "connector", connectorId });
  }

  if (receipt) {
    const partial = Boolean(receipt.testError) || !receipt.enabledForBot;
    return (
      <section
        className={`secretSetup secretSetupSaved${partial ? " partial" : ""}`}
        aria-label={`${provider.name} MCP setup`}
      >
        <div className="secretSetupReceiptHead">
          <span className="secretSetupCheck" aria-hidden="true">
            <Icon name="check" size={18} />
          </span>
          <span className="secretSetupHeading">
            <b>
              {partial
                ? `Saved to ${provider.name} MCP`
                : `Connected to ${provider.name} MCP`}
            </b>
            <small>
              {receipt.host} · {provider.authLabel}
            </small>
          </span>
          <span className="secretSetupHostPill">{provider.host}</span>
        </div>
        {partial ? (
          <p className="secretSetupReceiptLine">
            Token saved encrypted in your Hub.{" "}
            {receipt.testError
              ? "The connection test did not pass yet."
              : "The connector is not enabled for this bot yet."}
          </p>
        ) : (
          <p className="secretSetupReceiptLine">
            Ready on your next message · {receipt.toolCount}{" "}
            {receipt.toolCount === 1 ? "tool" : "tools"} discovered
          </p>
        )}
        {error ? (
          <p id={errorId} className="secretSetupError" role="alert">
            {error}
          </p>
        ) : null}
        {progressLabel ? (
          <p className="secretSetupProgress" role="status">
            {progressLabel}
          </p>
        ) : null}
        <div className="secretSetupActions">
          {partial ? (
            <Button
              type="button"
              variant="solid"
              size="sm"
              className="secretSetupPrimary"
              onPress={() => void retrySaved()}
              isDisabled={busy}
            >
              {progressLabel ?? "Retry connection check"}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="surface"
            size="sm"
            className="secretSetupSecondary"
            onPress={() => openSettings(receipt.connectorId)}
            isDisabled={busy}
          >
            Manage in Settings
          </Button>
        </div>
      </section>
    );
  }

  const primaryLabel = existing
    ? "Replace token & reconnect"
    : `Save & connect ${provider.name}`;
  const buttonDisabled = busy || Boolean(existing && !confirmOverwrite);

  return (
    <section
      className="secretSetup"
      aria-label={`Connect ${provider.name} MCP`}
      aria-busy={busy}
    >
      <div className="secretSetupHead">
        <span className="secretSetupIcon">
          <ChromeIcon name="connectors" size={34} />
        </span>
        <span className="secretSetupHeading">
          <b>Connect {provider.name} MCP</b>
          <small>Typed setup card · token stays out of chat</small>
        </span>
        <span className="secretSetupHostPill">{provider.host}</span>
      </div>

      <div className="secretSetupDestination">
        <div className="secretSetupDestRow">
          <span className="secretSetupDestLabel">Destination</span>
          <span className="secretSetupDestValue">{provider.authLabel}</span>
        </div>
        <code className="secretSetupUrl">{provider.url}</code>
        <span className="secretSetupDestMeta">
          Saves directly from this browser to your Hub. Never sent as a chat message.
        </span>
      </div>

      <ol className="secretSetupSteps">
        {provider.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p className="secretSetupScope">{provider.scopeNote}</p>

      {showExistingPrompt && existing ? (
        <div className="secretSetupOverwrite" role="group" aria-label="Existing GitHub connector">
          <div className="secretSetupOverwriteHead">
            <Icon name="lock" size={15} />
            <b>{existing.name}</b>
            <span className="secretSetupHostPill">{provider.host}</span>
          </div>
          <span className="secretSetupOverwriteMeta">
            Already saved on {provider.host}
            {formatUpdatedAt(existing.updatedAt)
              ? ` · Last updated ${formatUpdatedAt(existing.updatedAt)}`
              : ""}
          </span>
          <label className="secretSetupConfirm" htmlFor={`${inputId}-replace`}>
            <input
              id={`${inputId}-replace`}
              type="checkbox"
              checked={confirmOverwrite}
              disabled={busy}
              onChange={(event) => setConfirmOverwrite(event.target.checked)}
            />
            <span>Replace saved token</span>
          </label>
        </div>
      ) : null}

      <label className="secretSetupField" htmlFor={inputId}>
        <span>{provider.tokenLabel}</span>
        <input
          id={inputId}
          type="password"
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          value={token}
          disabled={busy}
          placeholder={provider.tokenPlaceholder}
          aria-describedby={error ? `${hintId} ${errorId}` : hintId}
          onChange={(event) => {
            setToken(event.target.value);
            if (error) setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void submit();
            }
          }}
        />
      </label>
      <span id={hintId} className="secretSetupHint">
        Encrypted in your Hub. The field clears as soon as the token is saved.
      </span>

      {error ? (
        <p id={errorId} className="secretSetupError" role="alert">
          {error}
        </p>
      ) : null}
      {progressLabel ? (
        <p className="secretSetupProgress" role="status" aria-live="polite">
          {progressLabel}
        </p>
      ) : null}

      <div className="secretSetupActions">
        <Button
          type="button"
          variant="solid"
          size="sm"
          className="secretSetupPrimary"
          onPress={() => void submit()}
          isDisabled={buttonDisabled}
        >
          {progressLabel ?? primaryLabel}
        </Button>
      </div>
    </section>
  );
}
