import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useAppState, useAppStore } from "@/lib/AppContext";
import {
  browserPushSupport,
  notificationPermission,
  type BrowserPushSupport,
} from "@/lib/push";
import { ChromeIcon } from "../Art";

const IOS_HINT =
  "On iPhone and iPad, add tinybots to the Home Screen first; notifications work only in the installed app.";

function statusText(input: {
  support: BrowserPushSupport;
  permission: NotificationPermission | "unsupported";
  available: boolean;
  loading: boolean;
  subscribed: boolean;
}): { title: string; detail: string } {
  if (input.loading) {
    return { title: "Checking this device", detail: "Reading the notification settings." };
  }
  if (input.support === "unsupported") {
    return {
      title: "Not supported in this browser",
      detail: "Open tinybots in a browser that supports Web Push.",
    };
  }
  if (input.support === "ios") {
    return { title: "Add tinybots to the Home Screen", detail: IOS_HINT };
  }
  if (!input.available) {
    return {
      title: "Not configured on this server",
      detail: "The Hub could not create its notification key.",
    };
  }
  if (input.permission === "denied") {
    return {
      title: "Blocked in this browser",
      detail: "Allow notifications for tinybots in browser settings, then try again.",
    };
  }
  if (input.subscribed) {
    return {
      title: "On for this device",
      detail: "You get approval alerts, plus routine and long-chat finish alerts when they are on.",
    };
  }
  return {
    title: "Off for this device",
    detail: "Turn on notifications to get approval and finish alerts on this device.",
  };
}

export function NotificationsScreen() {
  const state = useAppState();
  const store = useAppStore();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    store.loadPushConfig();
  }, [store]);

  const support = browserPushSupport();
  const permission = notificationPermission();
  const config = state.push;
  const loading = state.mode === "live" && (config === null || config === undefined);
  const subscribed = config?.deviceSubscribed === true && permission === "granted";
  const available = config?.available === true;
  const status = statusText({
    support,
    permission,
    available,
    loading,
    subscribed,
  });
  const canTurnOn =
    support === "supported" && available && permission !== "denied" && permission !== "unsupported";
  const canTurnOff = support === "supported" && available && subscribed;
  const runNotifications = config?.runNotifications !== false;

  async function enable(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setMessage("");
    const failure = await store.enablePushNotifications();
    setBusy(false);
    setMessage(failure ?? "Notifications are on for this device.");
  }

  async function disable(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setMessage("");
    const failure = await store.disablePushNotifications();
    setBusy(false);
    setMessage(failure ?? "Notifications are off for this device.");
  }

  async function toggleRunNotifications(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setMessage("");
    const failure = await store.setRunNotifications(!runNotifications);
    setBusy(false);
    setMessage(
      failure ??
        (runNotifications
          ? "Routine and long-chat alerts are off."
          : "Routine and long-chat alerts are on."),
    );
  }

  async function sendTest(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setMessage("");
    const failure = await store.sendTestPushNotification();
    setBusy(false);
    setMessage(failure ?? "Test notification sent.");
  }

  return (
    <>
      <div className={`notice notificationState ${subscribed ? "on" : "off"}`} role="status">
        <ChromeIcon name="settings" size={40} />
        <span className="grow">
          <b>{status.title}</b>
          <small>{status.detail}</small>
        </span>
      </div>

      {support === "supported" && available ? (
        <button
          type="button"
          className="row"
          role="switch"
          aria-checked={subscribed}
          aria-label="Notifications for this device"
          onClick={() => void (subscribed ? disable() : enable())}
          disabled={busy || (!subscribed && !canTurnOn) || (subscribed && !canTurnOff)}
        >
          <span className="grow">
            <b>Notifications for this device</b>
            <small>
              {subscribed
                ? "You can turn them off again at any time."
                : "The browser asks for permission after you turn them on."}
            </small>
          </span>
          <span className="switch" />
        </button>
      ) : null}

      {support === "supported" && available ? (
        <button
          type="button"
          className="row"
          role="switch"
          aria-checked={runNotifications}
          aria-label="Routine and long-chat alerts"
          onClick={() => void toggleRunNotifications()}
          disabled={busy}
        >
          <span className="grow">
            <b>Routine and long-chat alerts</b>
            <small>
              {runNotifications
                ? "Notify when a routine finishes, fails, or hits a limit, or when a long chat task finishes while you are away."
                : "Finish and failure alerts are off on all devices."}
            </small>
          </span>
          <span className="switch" />
        </button>
      ) : null}

      {subscribed ? (
        <Button className="pill wide" onPress={() => void sendTest()} isDisabled={busy}>
          Send a test
        </Button>
      ) : null}

      {message ? (
        <p className="notificationMessage" role="status">
          {message}
        </p>
      ) : null}
      <p>
        Approval, finish and failure notifications name the bot and say what happened. They
        never include tool arguments, message text, connector address or chat title.
      </p>
    </>
  );
}
