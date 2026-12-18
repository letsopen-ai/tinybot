# Skydive / Freefall / Opensky — extracted facts for research (16 Dec 2026)

## OpenAI Skydive (verified name: Skydive)

Source: openai.com/index/meet-skydive/ dated December 14, 2026.

What it is:
- A real-time computer-use interface inside the ChatGPT desktop app for macOS.
- Turns spoken or typed instructions into desktop actions (see screen, click, type, navigate apps) at claimed >10× speed vs prior ChatGPT computer use.
- Live video feed of the entire desktop continuously (not screenshot-per-step loop). Voice streams as audio tokens.
- On-screen overlay for text, drawings, annotations while collaborating.
- User can interrupt anytime (stop button, Esc twice, keyboard shortcut); user mouse input prioritised over agent.
- Pauses for review before certain actions (send message, permanently delete files).
- Cursor speed adjustable.
- Safety: real-time safeguards; screen images/video and mic audio not stored/retained; may retain prompt transcript, text summary of screen, and action record if safety flags.
- Built on GPT-6 model family advancements; OSWorld 2.1: similar accuracy to GPT-6.1 Terra computer use but ~2 min/task vs ~11 min (~5× faster). Response time claimed 17× (Default) or 26× (Fastest) vs same model with existing ChatGPT computer use.
- Availability at launch: ChatGPT desktop macOS; Pro users outside EEA/UK/Switzerland; Business Premium globally; Windows "soon".
- Usage draws from ChatGPT/Codex limits (Pro 100 ≈5h/week Skydive-equivalent, etc.). Pro 500 gets Fastest tier.
- Limitation: still waits on slow apps/pages; some apps rate-limit UI automation.

## Freefall (walidboulanouar/freefall)

- Open-source alternative to Skydive; MIT.
- Voice + screen agent for macOS 14+ Apple silicon; Windows MSI (unsigned) and Linux AppImage in preview.
- Any model: OpenAI, Anthropic, Gemini, OpenRouter, Ollama, LM Studio, vLLM, OpenAI-compatible; or ChatGPT via Codex CLI; Demo fake provider.
- Architecture highlights from README: continuous ScreenCaptureKit frames (changed frames only), voice STT (incl. local Whisper on 127.0.0.1), planner model + fast decision model for quick judgments, companion cursor overlay, modes: Dry-run, Background, Drive, Guide.
- Instant local commands (scroll, click, type, open app) without model (~1ms).
- Safety confirmation before send/delete/buy/pay enforced in code on Mac; Esc twice stops.
- MCP server so Claude Code / Codex / Cursor can drive it.
- Claims 300+ automated tests; not Apple Developer ID signed yet (DMG quarantine workaround).
- Project site claimed built in ~30 minutes on Skydive launch night using Skydive itself; 1,200+ stars first day as of 15 Dec 2026.

## Opensky (saadkamal/opensky)

- Open-source alternative; MIT; v0.7.0.
- macOS Apple Silicon, Windows x64, Linux x64 (X11 / Omarchy Hyprland); Mac and Windows signed; Mac notarized.
- Voice or text; open apps, point, click, scroll, type.
- Providers: ChatGPT via Codex, Gemini Live (mic + screen stream, up to ~1 fps video to Google), offline Ollama + Whisper.
- Local commands without account: e.g. `label Hello`, `open downloads`.
- Measured examples on their site: ~266 ms speech-end to first changed pixels for local "scroll down"; median speech-end to first action request ~1.16–1.31 s with Gemini Live variants (not directly comparable to OpenAI's screen-change-to-click metric).
- Cross-platform focus is the main differentiator vs Freefall's macOS-first stance.

## tinyBot context (locked / decided — do not reopen)

From design v7 + addendum 16 Dec 2026:
- Cloud: CF Worker, Hub DO, one Bot DO, TypeScript Pi harness agent loop.
- Rust ONLY on each computer's desktop node (computer ops, tray, Hub connection, pairing, audit, cua-driver).
- Tauri is desktop GUI, SAME PROCESS as Rust node.
- Shell UI: shadcn/ui on React Aria; reply content: Vercel json-render.
- Main model: DeepSeek 4.1 Flash 1214.
- Existing computer control path: private cua daemon tools via node → Hub → Pi tools (`cua_<name>` with machine param).
- Mobile: PWA. Chat should not default to a selected computer; agent chooses; user may pin one computer per chat.
- Design v7 is locked — recommendations only, not Chen decisions.
