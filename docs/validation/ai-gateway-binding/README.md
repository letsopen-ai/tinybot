# AI Gateway screenshots (AI binding only)

Captured from the web app with the live transport and a mocked `GET /api/model/connections`
capability, using the real AI Gateway screen components.

- `ai-gateway-with-ai-binding.png` — the Worker AI binding is configured: Gateway ID is
  manual and keeps its saved value, Models load automatically through the binding, and
  `@cf/deepseek-ai/deepseek-v4.1-flash-1214` is marked Recommended.
- `ai-gateway-without-ai-binding.png` — no AI binding: the AI Gateway screen shows the
  notice instead of the Gateway/Model form.
- `ai-gateway-providers-without-ai-binding.png` — no AI binding: the AI providers list
  disables Cloudflare AI Gateway and shows the same notice.
