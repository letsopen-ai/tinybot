// tinybots service worker: Web Push and notification clicks only.
// It has no fetch handler, no offline cache and no background sync, so web
// updates and the /oauth/callback route keep working exactly as before.

self.addEventListener("push", (event) => {
  let payload = {
    title: "tinybots",
    body: "Open tinybots to review this notification.",
    tag: "tinybot",
    data: {},
  };
  try {
    if (event.data) {
      const parsed = event.data.json();
      if (parsed && typeof parsed === "object") {
        payload = {
          title: typeof parsed.title === "string" ? parsed.title : payload.title,
          body: typeof parsed.body === "string" ? parsed.body : payload.body,
          tag: typeof parsed.tag === "string" ? parsed.tag : payload.tag,
          data: parsed.data && typeof parsed.data === "object" ? parsed.data : {},
        };
      }
    }
  } catch {
    // Keep the generic wording when the payload is not JSON.
  }
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      tag: payload.tag,
      data: payload.data,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      renotify: true,
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const target =
    data && typeof data === "object" && data.type === "approval"
      ? {
          botId: typeof data.botId === "string" ? data.botId : "",
          sessionId: typeof data.sessionId === "string" ? data.sessionId : "",
          approvalId: typeof data.approvalId === "string" ? data.approvalId : "",
        }
      : null;
  const url = new URL("/", self.location.origin);
  if (target && target.botId && target.sessionId && target.approvalId) {
    url.searchParams.set("bot", target.botId);
    url.searchParams.set("session", target.sessionId);
    url.searchParams.set("approval", target.approvalId);
  }

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      for (const client of windows) {
        let sameOrigin = false;
        try {
          sameOrigin = new URL(client.url).origin === self.location.origin;
        } catch {
          sameOrigin = false;
        }
        if (!sameOrigin) continue;
        try {
          await client.focus();
          if (target && target.botId && target.sessionId && target.approvalId) {
            client.postMessage({ type: "tinybot:open-approval", target });
          }
          return;
        } catch {
          // Try another window, then open a new one.
        }
      }
      await self.clients.openWindow(url.toString());
    })(),
  );
});
