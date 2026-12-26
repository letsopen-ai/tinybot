import { useEffect, useId, useState } from "react";
import type { ApiSecretEntry, ApiSecretWarning } from "@tinybots/protocol";
import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { usePasskeyPromptOpen } from "@/lib/passkey-prompt";
import { ChromeIcon } from "../Art";
import { MascotMoment } from "../BotBits";
import { Icon } from "../Icon";
import { TestPill, botNames, formatWhen } from "../SecretCard";
import { SecretDomainConfirm } from "../SecretDomainConfirm";

type Panel = "replace" | "share" | "delete" | null;

function sourceText(entry: ApiSecretEntry): string {
  if (entry.source === "worker") return "Worker secret, managed outside tinybots";
  if (entry.source === "sign_in") return entry.hasSecret ? "Signed in" : "Sign-in needed";
  return entry.hasSecret ? "Saved · hidden" : "Missing";
}

function ReplaceForm({ entry, onDone }: { entry: ApiSecretEntry; onDone: (testedOk: boolean | null) => void }) {
  const store = useAppStore();
  const id = useId();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ hostname: string; warnings: ApiSecretWarning[] } | null>(null);
  const promptOpen = usePasskeyPromptOpen();

  async function save(confirmDomain?: string): Promise<void> {
    if (busy) return;
    if (!value.trim()) {
      setError("Enter the new secret.");
      return;
    }
    setBusy(true);
    setError(null);
    const result = await store.replaceSecret(entry.kind, entry.id, {
      value,
      ...(confirmDomain ? { confirmDomain } : {}),
    });
    setBusy(false);
    if (result.ok) {
      setValue("");
      onDone(result.testedOk);
      return;
    }
    if (result.cancelled) return;
    setConfirm(result.confirm ?? null);
    if (!result.confirm) setError(result.message);
  }

  if (confirm) {
    return (
      <SecretDomainConfirm
        {...confirm}
        busy={busy}
        onConfirm={(hostname) => void save(hostname)}
        onCancel={() => {
          setValue("");
          setConfirm(null);
        }}
      />
    );
  }
  return (
    <form
      className="secretPanel"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label className="secretField" htmlFor={id}>
        <span>New secret for {entry.label}</span>
        <input
          id={id}
          type="password"
          autoComplete="off"
          spellCheck={false}
          data-1p-ignore=""
          data-lpignore="true"
          value={value}
          disabled={busy}
          onChange={(event) => setValue(event.target.value)}
        />
      </label>
      {error ? (
        <p className="secretError" role="alert">
          {error}
        </p>
      ) : null}
      <Button type="submit" className="pill primary" isDisabled={busy}>
        {busy ? (promptOpen ? "Waiting for your passkey…" : "Saving…") : "Replace secret"}
      </Button>
    </form>
  );
}

function SecretEntry({ entry }: { entry: ApiSecretEntry }) {
  const state = useAppState();
  const store = useAppStore();
  const [panel, setPanel] = useState<Panel>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState<boolean | null | undefined>(undefined);
  const used = botNames(state, entry.botIds);
  const toggle = (next: Panel) => {
    setPanel((current) => (current === next ? null : next));
    setError(null);
    setTested(undefined);
  };

  const [sharing, setSharing] = useState(false);
  const promptOpen = usePasskeyPromptOpen();

  async function share(botId: string, enabled: boolean): Promise<void> {
    setBusy(true);
    setSharing(true);
    try {
      await store.setConnectorBotEnabled(entry.id, botId, enabled);
      store.loadSecrets();
    } finally {
      setSharing(false);
      setBusy(false);
    }
  }

  async function remove(): Promise<void> {
    setBusy(true);
    setError(await store.deleteSecret(entry.kind, entry.id));
    setBusy(false);
  }

  return (
    <section className="secretEntry" aria-label={entry.label}>
      <div className="secretEntryHead">
        <ChromeIcon name={entry.kind === "model" ? "model" : "connectors"} size={38} />
        <span>
          <b>{entry.label}</b>
          <code>{entry.origin.replace(/^https:\/\//, "") || "No address yet"}</code>
        </span>
        <span className={`secretPill ${entry.hasSecret ? "good" : "bad"}`}>{sourceText(entry)}</span>
      </div>
      <dl>
        <div>
          <dt>Used by</dt>
          <dd>{used || "No bot"}</dd>
        </div>
        <div>
          <dt>Updated</dt>
          <dd>{entry.updatedAt ? formatWhen(entry.updatedAt) : "—"}</dd>
        </div>
        <div>
          <dt>Last used</dt>
          <dd>{entry.lastUsedAt ? formatWhen(entry.lastUsedAt) : "Not yet"}</dd>
        </div>
      </dl>
      {entry.source === "worker" ? null : (
        <div className="secretActions">
          {entry.source === "key" ? (
            <Button className="pill" aria-expanded={panel === "replace"} onPress={() => toggle("replace")}>
              Replace
            </Button>
          ) : null}
          <Button className="pill" aria-expanded={panel === "share"} onPress={() => toggle("share")}>
            Share
          </Button>
          <Button className="pill" aria-expanded={panel === "delete"} onPress={() => toggle("delete")}>
            Delete
          </Button>
        </div>
      )}
      {tested !== undefined ? (
        <p role="status" className="secretReplaced">
          Replaced. <TestPill testedOk={tested} />
        </p>
      ) : null}
      {panel === "replace" ? (
        <ReplaceForm
          entry={entry}
          onDone={(testedOk) => {
            setPanel(null);
            setTested(testedOk);
          }}
        />
      ) : null}
      {panel === "share" ? (
        entry.kind === "connector" ? (
          <div className="secretPanel" role="group" aria-label={`Bots that can use ${entry.label}`}>
            {state.bots.map((bot) => {
              const enabled = entry.botIds.includes(bot.id);
              return (
                <label className="secretShare" key={bot.id}>
                  <input
                    type="checkbox"
                    checked={enabled}
                    disabled={busy}
                    onChange={() => void share(bot.id, !enabled)}
                  />
                  <span>{bot.name}</span>
                </label>
              );
            })}
            {sharing && promptOpen ? <small role="status">Waiting for your passkey…</small> : null}
            <small>Each bot's tools start at Off or Ask. Set them in Connectors.</small>
          </div>
        ) : (
          <div className="secretPanel">
            <small>Any bot can use this model connection. Choose it in Bots → Model.</small>
          </div>
        )
      ) : null}
      {panel === "delete" ? (
        <div className="secretPanel">
          <p>
            {entry.kind === "connector"
              ? "This removes the connector and its secret from every bot."
              : "This removes the key. Bots that use this model connection stop until you choose another."}{" "}
            It does not cancel the key at {entry.origin.replace(/^https:\/\//, "")}.
          </p>
          <div className="secretActions">
            <Button className="pill primary" onPress={() => setPanel(null)} isDisabled={busy}>
              Keep it
            </Button>
            <Button className="pill secretRisky" onPress={() => void remove()} isDisabled={busy}>
              Delete for good
            </Button>
          </div>
        </div>
      ) : null}
      {error ? (
        <p className="secretError" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

/** Everything saved, where it goes and who uses it. There is no way to show a value. */
export function SecretsScreen() {
  const state = useAppState();
  const store = useAppStore();

  useEffect(() => {
    store.loadSecrets();
  }, [store]);

  if (state.mode !== "live") {
    return (
      <MascotMoment
        family
        title="Secrets are available in the live app."
        body="Pair a Hub to see where each key goes and which bots can use it."
      />
    );
  }
  const { secrets = [], requests = [] } = state.secrets ?? {};
  return (
    <>
      <p>
        Keys and tokens are encrypted in your Hub. Each one is sent only to its own address, and
        cannot be shown again.
      </p>
      {requests.length > 0 ? (
        <>
          <h4 className="secretGroup">Waiting for you</h4>
          {requests.map((request) => (
            <section className="secretEntry waiting" key={request.id} aria-label={`Request for ${request.target.label}`}>
              <div className="secretEntryHead">
                <Icon name="lock" size={20} />
                <span>
                  <b>{request.target.label}</b>
                  <code>{request.target.hostname}</code>
                  <small>
                    Asked by {botNames(state, [request.botId]) || "a bot"} · expires{" "}
                    {formatWhen(request.expiresAt)}
                  </small>
                </span>
              </div>
              <div className="secretActions">
                <Button
                  className="pill primary"
                  onPress={() => store.openRoutineChat(request.botId, request.sessionId)}
                >
                  Open the chat
                </Button>
                <Button
                  className="pill"
                  onPress={() => void store.cancelSecretRequest(request.id).then(() => store.loadSecrets())}
                >
                  Cancel request
                </Button>
              </div>
            </section>
          ))}
        </>
      ) : null}
      {state.secrets && secrets.length === 0 ? (
        <MascotMoment
          family
          title="No secrets saved yet."
          body="When a bot needs a key, it shows a secure card in the chat. You can also add connectors and AI providers yourself."
        />
      ) : null}
      {secrets.map((entry) => (
        <SecretEntry key={`${entry.kind}:${entry.id}`} entry={entry} />
      ))}
    </>
  );
}
