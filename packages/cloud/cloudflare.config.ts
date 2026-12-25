import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig(({ mode }) => {
	const publicHost = process.env.PUBLIC_HOST?.trim();
	const cloudflareAccountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
	const aiGatewayId = process.env.AI_GATEWAY_ID?.trim();
	const localDev = mode === "development" || mode === "rehearsal";
	// Keep the pre-rebrand variable working for existing local scripts; new
	// setup uses TINYBOTS_ENTRY.
	const entrypoint =
		(localDev
			? (process.env.TINYBOTS_ENTRY ?? process.env.TINYBOT_ENTRY)?.trim()
			: undefined) || "src/index.ts";

	return {
		worker: {
			// Fresh Worker for the tinybots rebrand: this name gets its own clean
			// Durable Object namespaces (Option B fresh start). The two DO
			// bindings below use the same name so they resolve to this Worker.
			name: "tinybots-cloud",
			compatibilityDate: "2026-12-01",
			compatibilityFlags: [
				"nodejs_compat",
			],
			entrypoint,
			workersDev: false,
			domains: publicHost ? [publicHost] : undefined,
			observability: {
				logs: {
					enabled: true,
					headSamplingRate: 1,
					invocationLogs: true,
					persist: true,
				},
				traces: { enabled: false },
				issues: { enabled: true },
			},
			assets: {
				notFoundHandling: "single-page-application",
				runWorkerFirst: true,
			},
			env: {
				HUB: bindings.durableObject({
					worker: "tinybots-cloud",
					exportName: "HubDO",
				}),
				BOT: bindings.durableObject({
					worker: "tinybots-cloud",
					exportName: "BotDO",
				}),
				// AI bindings always proxy to the remote service, so local
				// development uses the fake model entry file without AI.
				...(localDev ? {} : { AI: bindings.ai({}) }),
				ASSETS: bindings.assets(),
				SESSION_SIGNING_KEY: bindings.secret(),
				CONNECTOR_MASTER_KEY: bindings.secret(),
				// Optional secrets are declared only for local development so
				// `.dev.vars` supplies them without making them required gates
				// for the first production deploy.
				...(localDev
					? {
							CUSTOM_API_KEY: bindings.secret(),
							BOOTSTRAP_CODE_HASH: bindings.secret(),
							PASSKEY_RESET_CODE: bindings.secret(),
							// Optional local .dev.vars value for AI Gateway name discovery.
							CLOUDFLARE_API_TOKEN: bindings.secret(),
						}
					: {}),
				// Local end-to-end tests can point the Hub at a test release feed.
				...(localDev && process.env.UPDATE_FEED_URL
					? { UPDATE_FEED_URL: bindings.text(process.env.UPDATE_FEED_URL) }
					: {}),
				...(publicHost ? { PUBLIC_HOST: bindings.text(publicHost) } : {}),
				// Optional text variable: declared only when set in the deploy env.
				...(cloudflareAccountId
					? { CLOUDFLARE_ACCOUNT_ID: bindings.text(cloudflareAccountId) }
					: {}),
				// Optional default Gateway ID: declared only when set in the deploy/dev env.
				...(aiGatewayId ? { AI_GATEWAY_ID: bindings.text(aiGatewayId) } : {}),
			},
			exports: {
				HubDO: exports.durableObject({
					storage: "sqlite",
				}),
				BotDO: exports.durableObject({
					storage: "sqlite",
				}),
			},
		},
	};
});
