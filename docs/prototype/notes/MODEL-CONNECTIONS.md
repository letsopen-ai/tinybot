# tinyBot cloud model connections

**Decision by Chen · 13 December 2026**

This addendum supersedes design v7 §8 for the cloud model only. The locked v7 file remains unchanged. A raw provider key in Workers Secrets is no longer required for cloud setup. ChatGPT sign-in is now an unofficial option.

The first release supports exactly three connections. The owner configures them once in their own Cloudflare account. In **Settings → Model → Cloud connection**, the owner selects one for each bot. Only the custom API asks for a key in tinyBot. Changing a bot’s selection affects its next turn. Changing or disconnecting a shared connection affects every bot using it.

## Credentials and billing

| Connection | Owner configures | Where it lives | Who pays |
| --- | --- | --- | --- |
| Cloudflare AI Gateway | Gateway ID, model ID and either stored provider keys or Cloudflare credits | IDs in settings. Keys in AI Gateway under `default`, or credits in the owner’s Cloudflare account | The owner’s provider account or Cloudflare credit balance |
| ChatGPT (legacy token) | Direct OpenAI sign-in | Subscription OAuth tokens encrypted at rest in the owner’s Cloudflare account | Usage counts against the owner’s ChatGPT plan |
| Custom OpenAI-compatible API | HTTPS base endpoint URL, API key and model ID | URL and model ID in settings. Write-only key in Workers Secrets in the owner’s account | The endpoint operator bills the owner for tokens |

## Cloudflare AI Gateway

tinyBot already runs as a Worker in the gateway’s account. The [Workers AI binding](https://developers.cloudflare.com/ai-gateway/usage/worker-binding-methods/) uses that account identity. The call needs no separate Cloudflare API token.

```js
env.AI.run(model, input, { gateway: { id } })
```

Pick a gateway ID and a model in `provider/model` form. One gateway can serve several providers. The binding checks only the provider key stored in the gateway (BYOK) under the `default` alias. It ignores other aliases. Without a matching key, [Unified Billing](https://developers.cloudflare.com/ai-gateway/features/unified-billing/) draws on Cloudflare credits. Provider token prices pass through unchanged. Cloudflare charges 5% on credit purchases. Show which account pays before the user runs a task.

The demo’s billing choices simulate the gateway’s configuration. No key passes through tinyBot. Disconnecting detaches the gateway and leaves provider keys in Cloudflare.

## ChatGPT (legacy token)

**Connect ChatGPT** represents direct sign-in with OpenAI by browser or device code. The app uses the resulting subscription OAuth tokens to call the ChatGPT Codex backend through the Responses API. Usage counts against the ChatGPT plan. Refresh the tokens as needed. A failed refresh puts the connection in the expired state until the owner reconnects.

This is an **unofficial** route. Terms and availability can change at any time. Amp describes “ChatGPT Subscription (Legacy)” in [Model Routing](https://ampcode.com/docs/customize/model-routing) and distinguishes it from its other subscription option in [Model Selector](https://ampcode.com/docs/model-selector).

OpenAI’s supported [Sign in with ChatGPT for open-source apps](https://developers.openai.com/siwc/token-sharing-open-source) treats remote hosting separately. The [SIWC terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) require persistent token storage to be local and under the user’s control. The owner controls their Cloudflare account, but storage there is remote. The supported local route therefore does not cover tinyBot’s legacy connection.

## Custom OpenAI-compatible API

The Worker sends OpenAI-compatible Chat Completions or Responses-style requests to the configured base URL. The endpoint can be OpenAI, OpenRouter, a self-run proxy or a tunnel to a local model server. Tool calling and vision depend on both the endpoint and the model.

- The Worker must be able to reach the endpoint over HTTPS. It cannot reach the owner’s machine at localhost or a private LAN address. A tunnel or proxy exposes the model server publicly, so require authentication.
- Tell the owner that task content, including screenshots, goes to that endpoint. Choose an operator you trust with that data and check its token prices.
- Store the key as a [Workers secret](https://developers.cloudflare.com/workers/configuration/secrets/). After saving, show only **Key stored** with **Replace** and **Remove**. Keep secrets out of the visible endpoint URL and model ID.

## Dispatch and recovery

The cloud loop handles chat and dispatch. Before starting a turn, check the selected connection. If it is unavailable, keep the draft, explain the problem and offer **Open Model**. Do not call another connection, save a memory, start a task or invoke a tool. After recovery the user sends again. A valid connection on the other bot changes nothing.

**Use a subscription** continues to delegate to Codex or Claude on an online paired computer. The desktop node checks local CLI permission and a writable shared folder, then runs the signed-in CLI with its own quota and sandbox. Its credentials stay on that computer. Delegation still requires a working cloud connection for the main loop.

## UI states and copy

The tick marks the selected connection even if it later expires or is disconnected. Opening details leaves the selection intact. A ready connection offers **Use for Sunny** or **Use for Pip** when unselected. The sidebar and Settings summary show the same label.

| Connection | Status strings | Example summary when ready |
| --- | --- | --- |
| Cloudflare AI Gateway | “Not configured”, “Stored provider keys”, “Cloudflare credits” | “AI Gateway · google/sample” |
| ChatGPT (legacy token) | “Not connected”, “Connected”, “Expired · Reconnect needed” | “ChatGPT plan · legacy token” |
| Custom OpenAI-compatible API | “Not configured”, “Key missing”, “Key stored”, “Endpoint unreachable”, “Key rejected” | “Custom API · sample-model” |

Blocked sends show **Nothing ran** and **Open Model**. Use the following messages.

| Condition | Message |
| --- | --- |
| None connected | No cloud connection is configured. Set one up in Settings → Model, then send again. |
| Missing gateway | Configure Cloudflare AI Gateway in Settings → Model, then send again. |
| Missing ChatGPT connection | Connect ChatGPT in Settings → Model, then send again. |
| Expired ChatGPT connection | Your ChatGPT connection expired. Reconnect ChatGPT in Settings → Model, then send again. |
| Missing custom settings | Configure the custom API in Settings → Model, then send again. |
| Missing custom key | Save a key for the custom API in Settings → Model, then send again. |
| Endpoint unreachable | The custom endpoint is unreachable. Check the endpoint in Settings → Model, then send again. |
| Key rejected | The custom endpoint rejected the key. Replace it in Settings → Model, then send again. |

## Security and simulation

Never return saved keys or tokens to the UI. Exclude them from logs, chat, memory, tool payloads and errors. Report a status and recovery action without echoing upstream credentials.

The prototype displays **Demo only · no real credentials**. It uses fixed IDs, status flags and buttons. **Connect ChatGPT** and **Reconnect ChatGPT** lead to **Simulate sign-in**. **Mark as expired** simulates failed refresh. **Use sample settings** fills only `https://llm.example.com/v1` and `sample-model`. **Simulate saving key** changes the status and displays “API key stored in Workers Secrets · hidden”. **Remove** clears that status. **Disconnect** clears the connection. The demo accepts no credential input and makes no authentication or inference requests.

## Open questions

- Should a later release allow explicit opt-in to automatic fallback between connections?
- Should one account support multiple gateways or provider key aliases beyond `default`?
- How should refresh failures be classified and retried before requiring reconnection?
- Should plain HTTP ever be allowed for tunnels? Which private-address and redirect restrictions should protect against server-side request forgery?
- Should custom headers vary by bot? How should tinyBot select Responses versus Chat Completions?
