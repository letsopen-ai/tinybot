import { useEffect, useId, useRef, useState } from "react";
import {
  mismatchedKeyProvider,
  type ApiSecretField,
  type ApiSecretRequest,
  type ApiSecretWarning,
} from "@tinybots/protocol";
import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { usePasskeyPromptOpen } from "@/lib/passkey-prompt";
import type { AppState } from "@/lib/api";
import { StateMascot } from "./BotBits";
import { Icon } from "./Icon";
import { SecretDomainConfirm } from "./SecretDomainConfirm";

type Values = Partial<Record<ApiSecretField["key"], string>>;

export function botNames(state: Pick<AppState, "bots">, ids: readonly string[]): string {
  return ids
    .map((id) => state.bots.find((bot) => bot.id === id)?.name)
    .filter(Boolean)
    .join(", ");
}

export function formatWhen(value: number): string {
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function TestPill({ testedOk }: { testedOk: boolean | null }) {
  if (testedOk === null) return null;
  return (
    <span className={`secretPill ${testedOk ? "good" : "bad"}`}>
      {testedOk ? "Connection works" : "Connection check failed"}
    </span>
  );
}

/**
 * A secret request, drawn only from the Hub's `secret.requested` record. The
 * destination, the badge, the access line and the warnings are the Hub's; the
 * bot's own words appear only as an attributed quote. Typed values live in this
 * component until they are sent over HTTPS, and nowhere else.
 */
export function SecretCard({ request }: { request: ApiSecretRequest }) {
  const state = useAppState();
  const store = useAppStore();
  const id = useId();
  const { target } = request;
  const bot = state.bots.find((candidate) => candidate.id === request.botId);
  const botName = bot?.name ?? "This bot";
  const [values, setValues] = useState<Values>({});
  const [warnings, setWarnings] = useState<ApiSecretWarning[] | null>(null);
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const promptOpen = usePasskeyPromptOpen();
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const sending = useRef(false);

  const expired =
    request.status === "expired" || (request.status === "pending" && request.expiresAt <= now);
  const status = expired ? "expired" : request.status;
  const pending = status === "pending";

  useEffect(() => {
    if (!pending) {
      setValues({});
      setWarnings(null);
      return;
    }
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(request.expiresAt - Date.now() + 50, 2 ** 31 - 1),
    );
    return () => clearTimeout(timer);
  }, [pending, request.expiresAt]);

  function localWarnings(): ApiSecretWarning[] {
    const provider = mismatchedKeyProvider(values.secret ?? "", target.hostname);
    return [
      ...(target.verified ? [] : [{ kind: "unverified" as const }]),
      ...(provider ? [{ kind: "key_shape" as const, provider }] : []),
    ];
  }

  async function save(confirmDomain?: string): Promise<void> {
    if (sending.current) return;
    const missing = request.fields.find((field) => !field.optional && !values[field.key]?.trim());
    if (missing) {
      setError(`Enter the ${missing.label}.`);
      return;
    }
    if (target.replaces && !overwrite) {
      setError("Confirm the replacement first.");
      return;
    }
    // Checked here before anything leaves the browser, and again by the Hub.
    const found = localWarnings();
    if (found.length > 0 && confirmDomain === undefined) {
      setError(null);
      setWarnings(found);
      return;
    }
    sending.current = true;
    setBusy(true);
    setSaving(true);
    setError(null);
    const result = await store.fulfilSecretRequest(request.id, {
      values,
      ...(confirmDomain === undefined ? {} : { confirmDomain }),
      ...(target.replaces ? { confirmOverwrite: true } : {}),
    });
    sending.current = false;
    setSaving(false);
    setBusy(false);
    if (result.ok) {
      setValues({});
      setWarnings(null);
      return;
    }
    if (result.cancelled) return;
    setWarnings(result.confirm?.warnings ?? null);
    setError(result.message);
  }

  async function cancel(): Promise<void> {
    setValues({});
    setBusy(true);
    setError(await store.cancelSecretRequest(request.id));
    setBusy(false);
  }

  if (!pending) {
    const saved = status === "saved";
    return (
      <section
        className={`secretCard closed is-${status}`}
        aria-label={`Secret for ${target.label}`}
        data-secret-request={request.id}
      >
        <span className="secretMark" aria-hidden="true">
          <Icon name={saved ? "check" : status === "expired" ? "clock" : "x"} size={18} />
        </span>
        <span className="secretClosedText">
          <b>{saved ? `${target.label} secret saved` : `${target.label} secret not saved`}</b>
          <small role="status">
            {saved
              ? `Encrypted in your Hub · sent only to ${target.hostname}`
              : status === "expired"
                ? "The request expired. Ask the bot again if you still need it."
                : "The request was cancelled. Nothing was stored."}
          </small>
        </span>
        {saved ? <TestPill testedOk={request.testedOk} /> : null}
        {saved ? (
          <Button className="pill" onPress={() => store.openAppSettings("secrets")}>
            Manage
          </Button>
        ) : null}
      </section>
    );
  }

  const others = target.replaces?.botIds.filter((botId) => botId !== request.botId) ?? [];
  return (
    <section
      className="secretCard"
      aria-label={`${botName} asks for a secret for ${target.label}`}
      data-secret-request={request.id}
    >
      <div className="secretHead">
        {bot ? <StateMascot bot={bot} state="waiting" className="approvalActor" /> : null}
        <span>
          <small>Secret needed</small>
          <b>{target.label}</b>
        </span>
      </div>

      <div className={`secretDestination ${target.verified ? "verified" : "unverified"}`}>
        <small>It will be sent to</small>
        <strong>{target.origin.replace(/^https:\/\//, "")}</strong>
        <code>{target.url}</code>
        <span className="secretPills">
          <span className="secretPill">
            {target.verified ? "Address built into tinybots" : "Suggested by the bot — not verified"}
          </span>
          <span className="secretPill">{target.sentAs}</span>
        </span>
      </div>

      {target.brandWarning ? (
        <p className="secretWarning" role="alert">
          <b>Careful.</b> {target.brandWarning}
        </p>
      ) : null}

      {warnings ? (
        <SecretDomainConfirm
          hostname={target.hostname}
          warnings={warnings}
          busy={busy}
          onConfirm={(hostname) => void save(hostname)}
          onCancel={() => {
            setValues((current) => ({ ...current, secret: "" }));
            setWarnings(null);
            setError(null);
          }}
        />
      ) : (
        <>
          <figure className="secretQuote">
            <blockquote>{request.purpose}</blockquote>
            <figcaption>{botName}'s words</figcaption>
          </figure>

          <p className="secretAccess">
            {target.kind === "connector" ? (
              <>
                <b>Who can use it:</b>{" "}
                {others.length > 0
                  ? `${botName}, and ${botNames(state, others)}, who already use this connector.`
                  : `only ${botName}. You can share it later in Settings → Secrets.`}{" "}
                Its tools still ask you first.
              </>
            ) : (
              <>
                <b>Who can use it:</b>{" "}
                {target.replaces?.botIds.length
                  ? `${botNames(state, target.replaces.botIds)}, already on this model connection.`
                  : "no bot yet. Choose the model in a bot's settings to use it."}
              </>
            )}
          </p>

          {target.replaces ? (
            <label className="secretReplace">
              <input
                type="checkbox"
                checked={overwrite}
                disabled={busy}
                onChange={(event) => {
                  setOverwrite(event.target.checked);
                  setError(null);
                }}
              />
              <span>
                Replace what is saved for <b>{target.replaces.label}</b>
                {target.replaces.origin && target.replaces.origin !== target.origin
                  ? `, which now goes to ${target.replaces.origin.replace(/^https:\/\//, "")}`
                  : ""}
                {target.replaces.updatedAt ? ` (updated ${formatWhen(target.replaces.updatedAt)})` : ""}
              </span>
            </label>
          ) : null}

          {request.fields.map((field) => (
            <label className="secretField" key={field.key} htmlFor={`${id}-${field.key}`}>
              <span>
                {field.label}
                {field.optional ? " (optional)" : ""}
              </span>
              <input
                id={`${id}-${field.key}`}
                type={field.secret ? "password" : "text"}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                data-1p-ignore=""
                data-lpignore="true"
                placeholder={field.placeholder}
                value={values[field.key] ?? ""}
                disabled={busy}
                aria-describedby={error ? `${id}-error` : undefined}
                onChange={(event) => {
                  const { value } = event.target;
                  setValues((current) => ({ ...current, [field.key]: value }));
                  setError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  void save();
                }}
              />
              {field.hint ? (
                <small>
                  {botName} calls it “{field.hint}”
                </small>
              ) : null}
            </label>
          ))}
          {target.help ? <p className="secretHelp">{target.help}</p> : null}
        </>
      )}

      {error ? (
        <p id={`${id}-error`} className="secretError" role="alert">
          {error}
        </p>
      ) : null}

      {warnings ? null : (
        <div className="secretActions">
          <Button className="pill primary" onPress={() => void save()} isDisabled={busy}>
            {saving
              ? promptOpen
                ? "Waiting for your passkey…"
                : "Saving…"
              : "Save secret"}
          </Button>
          <Button className="pill" onPress={() => void cancel()} isDisabled={busy}>
            Not now
          </Button>
        </div>
      )}
      <small className="secretFoot">
        Goes straight to your Hub and is stored encrypted. {botName} never sees it. Expires{" "}
        {formatWhen(request.expiresAt)}.
      </small>
    </section>
  );
}
