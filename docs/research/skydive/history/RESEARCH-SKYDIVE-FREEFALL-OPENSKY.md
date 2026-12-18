# Research report: OpenAI Skydive and open-source alternatives (Freefall, Opensky)

**Prepared for:** tinyBot research, 16 December 2026 (Asia/Shanghai)
**Scope:** Research report only. Locked design v7, the prototype and all decisions are unchanged. Recommendations here are proposals for later discussion, not decisions.

## 1. Executive summary

- **OpenAI Skydive** is OpenAI's real-time, voice-and-screen computer-use interface inside the ChatGPT desktop app for macOS, announced 14 December 2026. OpenAI styles the name **Skydive** (one word, capital S); Chen's "skydive" refers to the same product [S1][S2].
- Skydive is closed-source, runs only inside ChatGPT with OpenAI models, and is gated by ChatGPT Pro/Business Premium plans and regional availability at launch [S1].
- **Freefall** is `walidboulanouar/freefall`, an MIT-licensed, open-source voice-and-screen desktop agent. It is macOS 14+ Apple-silicon first, with Windows/Linux previews, supports many model providers, and is not yet signed with an Apple Developer ID [F1][F2].
- **Opensky** is `saadkamal/opensky`, an MIT-licensed, cross-platform desktop agent (macOS, Windows, Linux) at v0.7.0, with signed Mac/Windows installers, multiple providers including Gemini Live and an offline Ollama + Whisper path, and local built-in commands [O1][O2].
- Both open projects are local desktop agents with their own UI and execution loop. Neither is a reusable library or service that drops into tinyBot's cloud Pi harness + Rust desktop node architecture.
- Skydive's key UX difference is a **continuous live desktop video and audio-token stream** plus on-screen drawing/annotation overlay, instead of a screenshot-per-step loop [S1].
- Freefall and Opensky approximate parts of that experience with change-gated screen frames or periodic screen checks, local fast-path commands, local STT options, and overlay/guide behavior [F1][O1].
- OpenAI's speed figures (over 10x, 17x/26x response time, about 5x on OSWorld 2.1) are **OpenAI self-reported and are not directly comparable** to Freefall's or Opensky's narrower local latency measurements [S1][F1][O1].
- For tinyBot, the main gaps versus Skydive-class UX are continuous live vision, duplex voice with barge-in, a collaborative overlay, and a local fast path for deterministic commands [S1][F1][O1].
- Given the locked architecture, any streaming capture, fast local commands and overlay rendering belong on the **Rust desktop node** (with Tauri in the same process), while planning, memory, multi-machine routing and authority stay in the **TypeScript cloud loop and Hub/Bot DO**.
- Freefall and Opensky are best treated as **reference implementations and UX evidence** (plus MIT-licensed source that could be studied or selectively reused with care), not as dependencies or as same-shape competitors.
- Open questions for Neon/Opus are listed in section 7.

## 2. OpenAI Skydive

### 2.1 Name, launch, platforms, availability and gating

- **Exact product name:** OpenAI's announcement page is titled "Meet Skydive" and uses **Skydive** throughout (capital S, one word). The source index confirms this spelling; the Help Center and Learn URLs also use "skydive" in their slugs [S1][S2].
- **Launch date:** The announcement is dated **December 14, 2026** [S1].
- **Host app:** It is a feature of the **ChatGPT desktop app for macOS**, launched from a new icon in the bottom-left of the app, a dock icon, or a keyboard shortcut [S1]. It is not a standalone app or API.
- **Platforms at launch:** macOS only. OpenAI says it is working to bring Skydive to **Windows "soon"** [S1]. Opensky's README describes the host requirement as "ChatGPT desktop app for macOS 26 or later" [O1]; this is Opensky's characterization, not a claim from the local OpenAI snapshot.
- **Availability/regions at launch:** All **Pro users outside the European Economic Area, United Kingdom and Switzerland**, plus all **Business Premium users globally**. OpenAI says it is working to bring it to Pro users in the excluded regions soon [S1]. Note the announcement's two paragraphs list the regions in slightly different order (EEA/UK/Switzerland vs EEA/Switzerland/UK) but the same three areas [S1].
- **Plan gating and usage:** Skydive draws from existing ChatGPT and Codex usage limits when taking an action or listening. OpenAI's published examples if the entire allowance were spent on Skydive: Pro 100 = 5 hours/week; Pro 200 = 10 hours/week; Pro 500 (Default) = 25 hours/week; Pro 500 (Fastest) = 2.7 hours/week; Business Premium = 5 hours/week [S1]. All users with access get **Default** speed; **Pro 500** also gets **Fastest**, described as faster at more cost [S1].
- **Price context:** Freefall's comparison table lists ChatGPT Pro "from $100 a month" and HeyClicky tiers; this is a project-compiled secondary claim, not an OpenAI price statement in our snapshot [F1].

### 2.2 User experience and capability

- **Input:** Spoken or typed instructions; users can switch between text and voice within the same session. Skydive often starts the first step while the user is still describing the request [S1].
- **What it controls:** It sees the screen and clicks, types and navigates apps on the desktop. The user can watch, give feedback and redirect it as it goes [S1].
- **Live screen and collaboration:** Users watch actions in real time. Skydive can overlay graphics on top of the screen to explain what it is doing, draw simple visuals and annotate apps. For example, it can circle where to click in a photo editor or respond with on-screen text, and users can ask it to change overlay text/background colors [S1].
- **Interrupt and control:** Users can stop/exit immediately with an on-screen stop button, pressing Escape twice, or the same keyboard shortcut used to start a session. Skydive prioritizes user inputs over agent inputs, so moving the mouse takes control. Cursor speed is adjustable [S1].
- **Safety pauses:** It asks for review and pauses for a few seconds before certain actions such as sending a message or permanently deleting files [S1].
- **Tone of capabilities:** "at speeds over 10x faster than ChatGPT's existing computer use capabilities" is OpenAI marketing copy [S1]. The concrete behavioral descriptions (live video, voice switching, overlay, stop controls, review pauses) are product claims from the primary announcement.

### 2.3 How it works at a design-useful level

- **Continuous live video, not a screenshot loop:** OpenAI says past computer-use implementations ran a loop of requesting a screenshot, sending it to the model, acting, then requesting a new screenshot. Skydive instead **sends a live video feed of the entire desktop** so the model can see the screen continuously, including while actions run [S1].
- **Voice as audio tokens:** When speaking, the user's voice "goes straight into the model as a stream of audio tokens" [S1]. OpenAI does not publish the codec, token rate, frame rate, resolution, transport or model API details in the announcement; these should not be assumed.
- **Inference stack:** OpenAI says it rebuilt every part of its computer-use implementation, optimized its inference stack to stream real-time audio and images to the model, and rebuilt the model-to-computer software for speed and real-time control [S1].
- **Model basis:** Skydive is described as enabled by "recent advancements in computer use speed, accuracy, and alignment from the GPT-6 model family" [S1]. The benchmark comparison uses **GPT-6.1 Terra** with existing ChatGPT computer use; the announcement also references a Skydive appendix in the **GPT-6.1 Terra system card** [S1]. The system card itself is not in the local snapshot.
- **Safety architecture:** OpenAI says it redesigned safety systems so safeguards can check what Skydive is about to say or do in real time; if something looks unsafe, a safeguard can block the response or stop the action before it happens [S1]. No internal API or model architecture for this is published.

### 2.4 Speed and benchmark claims, with caveats

- **Headline speed:** "over 10x faster than ChatGPT's existing computer use capabilities" [S1]. This is marketing framing without a named baseline tier in that sentence.
- **Response-time metric:** OpenAI tested "how quickly the model can see new information and click based on what it sees." It reports **17x faster on Default** and **26x faster on Fastest**, compared with the same model using existing ChatGPT computer use (GPT-6.1 Terra on the Fast tier) [S1].
- **OSWorld 2.1:** Skydive's accuracy was "similar to that of the same model (GPT-6.1 Terra) in the existing ChatGPT computer use feature," while taking about **2 minutes per task versus 11 minutes** before, described as over **5x faster**. OpenAI gives the reported median human time as 1.6 hours per task [S1].
- **Caveats:** All figures are OpenAI self-reported on its own chosen benchmark, hardware/network setup, baseline feature and model tier; the announcement does not give run counts, variance, failure handling or task mix. The response-time test measures screen-change-to-click, while OSWorld measures end-to-end task completion including app and network waits. These numbers should not be compared directly with local-agent numbers measured from end of speech to pixel change or action request [S1][O1].

### 2.5 Privacy and retention claims

- OpenAI states that **images, videos and audio from the Skydive app are never stored or retained** ("for any reason") [S1].
- It says it may retain a **transcript of what was prompted or said**, a **text-based summary of what was on screen**, and a **record of Skydive's actions** if safety checks flag a concern [S1].
- These are OpenAI's published claims; no independent audit is included in the snapshot.

### 2.6 Licensing, closed nature and dependencies

- Skydive is a **closed, proprietary feature** of the ChatGPT app; no source license, SDK, API or self-hosting option is published in the announcement [S1].
- It depends on the **ChatGPT desktop app**, an eligible **ChatGPT plan**, OpenAI's hosted models (GPT-6 family) and OpenAI's safety/inference infrastructure. Usage is metered against ChatGPT/Codex limits [S1].
- It cannot be self-hosted or pointed at another model provider based on the published material.

### 2.7 Maturity and limitations OpenAI states

- **Launch-stage constraints:** macOS only; unavailable to Pro users in EEA/UK/Switzerland at launch; Windows "soon"; Fastest restricted to Pro 500 [S1].
- **Stated limitations:** Skydive still has to wait for apps and websites to respond; slow-loading pages or slow app previews limit its speed; some apps put limits on how fast users can operate them. OpenAI says it plans to keep improving the product [S1].
- **Operational maturity:** The product is presented as launched, not beta, but its dependency on a specific desktop OS and plan tier, plus explicit regional exclusions, indicates a staged rollout [S1][S2].

## 3. Freefall

### 3.1 Project identity, license, platforms and maturity signals

- **Repo:** `walidboulanouar/freefall` (confirmed in the README snapshot and source index; not unrelated FreeFall games/projects) [F1][F2].
- **License:** **MIT** (`LICENSE`, README badge and License section) [F1].
- **Positioning:** README header: "The #1 open-source alternative to OpenAI Skydive. Talk, it clicks." This is project marketing [F1].
- **Platforms:** macOS 14 or later on Apple silicon; Intel Macs are not supported in v0.2.0. Windows MSI (not signed yet) and Linux AppImage are previews and "still need more testing on real machines" [F1].
- **Packaging/signing:** Not signed with an Apple Developer ID yet; first DMG open requires System Settings > Privacy & Security > Open Anyway. The one-line installer checks SHA-256 against `SHA256SUMS` then clears quarantine. Ad-hoc builds lose permissions on rebuild; `make app-stable` creates a local self-signed identity for development. Signed/notarized downloads are on the roadmap [F1].
- **Maturity signals (as stated by the project, unverified here):** CI badge; claimed 300+ automated tests in the extracted facts and offline Python/Swift test suites described in the README; scripted offline demo provider; benchmark/replay tooling; roadmap includes signed/notarized downloads and published latency benchmarks. The project site claimed it was built in about 30 minutes on Skydive's launch night using Skydive, and had 1,200+ stars on the first day as of 15 December 2026 [F1][F2]. Treat the build-time and star claims as **marketing/unverified**.
- **Stack:** macOS menu-bar app in Swift (`app/`, macOS 14+), Python brain in `.venv` (Python 3.11+ or uv). The app can start its own local brain over a WebSocket (`ws://127.0.0.1:8765/v1/session` by default) or connect to a user-started/remote brain [F1].

### 3.2 Architecture from the README

- **Capture:** Continuous ScreenCaptureKit capture that sends only changed frames, downscaled and timestamped, Retina and multi-display aware; apps can be excluded from capture with `--exclude-app <bundle id>`. Private mode captures only one chosen app's windows and masks the rest [F1].
- **Voice in / STT:** Push-to-talk (hold Control+Space by default; Control+Shift+Space on multi-layout Macs) or text, or WAV file. Partial transcripts are checked while speaking and the agent starts once the request is complete. STT options include OpenAI (`gpt-4o-mini-transcribe` default), DeepSeek ASR, Gemini, and on-device models (Parakeet v3, Canary, Whisper small/turbo) downloaded from Hugging Face with pinned revisions and SHA-256; "Voice stays on this Mac" uses a literal loopback Whisper server (127.0.0.1/::1, no redirects, no proxy, no key), and Live mode is refused while it is on [F1].
- **Planner/decider split:** A planner model writes **one command per line**, and each line runs as soon as it is complete. Bounded judgments (is this speech for me, is the step done, is this action risky, is the plan stale) go to a **fast decision model** via typed decision backends (OpenAI Decisions, structured output from any provider, TypeSafe/Jev, NVIDIA Nemotron text-only local, or offline heuristics) [F1].
- **Safety gate and executor:** Every command line passes a safety gate (rules, risk, confirmation) before the executor sends mouse/keyboard/accessibility input on the Mac, and fresh frames flow back into the stream [F1].
- **Modes:** **Dry-run** plans and shows the target but posts nothing; **Background** (app default) acts inside the target app through Accessibility or app-targeted input while the user's pointer stays put and the user can keep working; **Drive** uses the real mouse/keyboard (explicit opt-in in Settings) and yields when the user takes over; **Guide** answers "how do I..." by pointing, labeling, circling, highlighting or drawing an arrow and never clicks or types (the app refuses acting commands in Guide) [F1].
- **Companion overlay:** An on-screen companion cursor shows where it is about to act, with states (idle, listening, thinking, working, paused, error, done) and ink tools (point, circle, arrow, highlight, clear). A confirmation pill with countdown, Cancel and Now appears before protected actions [F1].
- **Streaming dispatch:** Commands are dispatched line by line; risk checks overlap with streaming; the planner always has a recent frame without a capture step [F1]. The README says the goal is that "the first click runs while the model is still writing the second line" [F1].
- **Live mode (preview):** One realtime multimodal model hears the user continuously, sees the screen as it changes (about 1 frame/second while talking, fewer when idle), and acts through tools while the user is still speaking. Tools: `act` (command lines), `find` (accessibility tree first, grounding model fallback), `check` (decision model), `say` (text bubble), `task` (hand off to regular planner). Providers: `gemini-live:<model>` (default), `openai-realtime:<model>`, experimental untested `qwen:<model>`, offline `fake:fixture`. README explicitly calls Live a preview: real-model results are still being measured and the OpenAI Realtime backend has not been run against the live API yet [F1].
- **MCP integration:** `freefall mcp` serves MCP over stdio, or HTTP on 127.0.0.1 with a bearer token. Tools include `freefall_observe`, `freefall_run_task`, `freefall_task_status/tasks`, `freefall_act`, `freefall_decide`, `freefall_point`, `freefall_stop`, `freefall_set_mode`. Claude Code, Codex and Cursor can drive the same brain/safety gate [F1].
- **Brain server:** `freefall serve` exposes planner, decision model, safety gate and task list behind a local WebSocket; the macOS app streams frames and audio to it. Keys are stored in the login Keychain and handed to the brain process as environment variables, never over the network or in logs [F1].
- **Local instant commands:** "Scroll down", "next tab", "zoom in", "press cmd+t", "click", "type hello", "open Safari", "again"/"a little more" run in about a millisecond with no model call and no key, through the same safety gate and mode. Anything else goes to the model [F1].
- **Safety gates:** Background mode by default in the app; confirmation only before irreversible actions (send message/email, deleting, purchases/payments, entering credentials); Esc twice within one second stops everything; moving the mouse or typing stops the agent in CLI/Drive/Dry-run (Background keeps working in other apps); password/secure field values are never read or sent; no telemetry; timing logs stay local except for the six-clock JSONL data under `runs/`; MCP binds locally with a bearer token. Settings > Safety can turn confirmations off entirely [F1].
- **Observability/benchmarks:** Six clocks log observation, transport, inference, dispatch, app response and feedback to local JSONL; `freefall replay` prints the table; `freefall bench` measures capture and provider latency; `freefall bench live` compares Live mode with the planner loop on `FixtureApp` [F1].

### 3.3 Model flexibility

- Planner accepts a `vendor:model` string: OpenAI Responses, OpenAI Realtime, Anthropic Messages, Google Gemini, Gemini Live, Gemini Computer Use, OpenRouter, DeepSeek Chat Completions, Ollama, LM Studio, vLLM, any OpenAI-compatible server, or **ChatGPT via the signed-in Codex CLI** with no API key (run locked down to one tool returning command lines). **DeepSeek** is supported with thinking off for commands like `deepseek:deepseek-flash`; the README notes `deepseek-v4-pro` cannot read images [F1].
- Decision models, STT providers, optional pointer lane (Dexter-1 server), and realtime providers are separately configurable, so the project is not tied to one vendor [F1].
- Keys are read from environment variables at call time and not written to disk when the CLI is used; the app keeps keys in the login Keychain and passes them only to its brain process [F1].

### 3.4 Comparison to Skydive

- **Openness:** Freefall is MIT open source and local-first; Skydive is closed and hosted inside ChatGPT [F1][S1].
- **Platforms:** Freefall is macOS Apple-silicon first with Windows/Linux previews and not Apple-signed; Skydive is macOS only at launch, with Windows "soon" [F1][S1].
- **Models/cost:** Freefall supports many providers and local models; Skydive uses OpenAI models under ChatGPT plan limits [F1][S1].
- **UX parity:** Freefall has continuous change-gated frames rather than Skydive's live video, push-to-talk/partial transcripts rather than always-on audio tokens, and a companion/Guide overlay with drawing tools. Freefall also has Dry-run, Background, Drive and Guide modes, which go beyond Skydive's described single acting mode. Freefall's Live mode is explicitly preview [F1][S1].
- **Speed-claim fairness:** Freefall's "Why it feels fast" section gives a single-run comparison on one screenshot: five typed judgments took 736 ms on OpenAI Decisions API versus 2,619 ms to first text on the Responses API, explicitly "not a benchmark" [F1]. Its benchmark pages are generated from committed local runs measuring capture/provider latency and end-of-speech to action/answer; they do **not** replicate OpenAI's screen-change-to-click or OSWorld 2.1 methodology, so Freefall's numbers should not be ranked against Skydive's 17x/26x/5x claims [F1][S1]. The "built in ~30 minutes" and "1,200+ stars first day" claims are marketing and unverified [F2].

## 4. Opensky

### 4.1 Project identity, license, platforms and maturity signals

- **Repo:** `saadkamal/opensky` (confirmed in the README snapshot and source index; not the OpenSky Network ADS-B project) [O1][O2].
- **License:** **MIT**, Copyright 2026 Saad Kamal and Opensky contributors. README says no Opensky account or private backend is needed; third-party tools/models/services have their own terms [O1].
- **Version:** **v0.7.0**, with downloads, SHA-256 checksums, release tags and CI badge [O1].
- **Platforms:** macOS Apple Silicon (DMG/ZIP), Windows x64 (Setup.exe/ZIP), Linux x64 (AppImage/tar.gz). Linux support covers X11 (`xdotool`), Omarchy Hyprland (guide, one active display), GNOME on Wayland (build from source + desktop portal), and experimental reduced-command mode on niri/Sway. macOS/Windows signed; Apple also notarized the Mac app and disk image [O1].
- **Stack signals:** Build from source uses Node.js 24 and npm; README references an offscreen Electron window in latency testing and desktop drivers/tests. This indicates a Node.js/Electron-style desktop app, though the README does not present a formal architecture section [O1].
- **Maturity signals:** v0.7.0 with automatic update checks, signed Mac/Windows builds, notarization, checksums, offline test command (`npm run check`), smoke tests, per-OS installers, 74 language READMEs, documented permission checks and cost/latency pages. README states it was built with GPT-6.3 Astra in Codex, which wrote the app and tests and packaged builds; this is a project claim [O1]. Linux compositor support varies and Windows cannot control elevated windows [O1].

### 4.2 Architecture and behavior from the README

- **Control surface:** A compact always-available bar opened with Ctrl+Space or tray ("Show Opensky"), plus tray controls. Users can type or use voice. In text-only mode, screenshots are sent on demand; in live modes, screen/audio are streamed depending on provider [O1].
- **Capabilities:** Open apps, point to buttons/controls, click, scroll, type across windows. Version 0.7.0 checks the active window locally first and can point to a matching control without sending a new screenshot to the model; for supported buttons it can perform a requested click without moving the mouse [O1].
- **Targeting/review:** Review prompts let the user inspect a proposed action and choose **Allow once** or **Cancel**. Built-in commands can act immediately. Stop via bar/tray, global Esc during a task, or second Esc within a second to hide the bar; on Hyprland there is a stop shortcut or `opensky --stop` [O1].
- **Overlay/guide:** `label` shows a temporary label on screen; "point to the Search button" marks the control on screen. README does not describe freehand annotation/drawing tools like Freefall's circle/arrow or Skydive's overlay graphics [O1].
- **No-account local commands:** Type one command at a time to skip the model, e.g. `open calculator/files/browser`, `scroll down`/`scroll up 400`, `click`, `type Hello`, `press primary+a`, `label Look here`, `screenshot` (copies to clipboard), `record 3` (silent WebM). With local Whisper, the same shortcuts work by voice on several connections. Supports 74 README languages and multilingual built-in scroll commands [O1].
- **Modes/voice:** Has text-only and listening/voice modes; no Dry-run/Background/Drive/Guide mode taxonomy is documented in the README. Voice requires selecting a model marked Voice or Live audio + video, or local Whisper on supported connections. `Ctrl+Space` shows/hides; "Listen automatically on launch" can start sharing as soon as the app opens; README prominently warns that Gemini Live and MiniCPM Live share mic and primary screen even when silent [O1].
- **Safety/privacy controls:** Permission checklist (Accessibility, Screen Recording, Microphone; Linux desktop tools); local targeting before screenshots; action review Allow once/Cancel; Stop in bar/tray; pointer tolerance setting for assistive/controller devices; documented "What leaves your computer" in `SECURITY.md`; custom gateways must forward `message.tool_calls`, and text-only tool-call markup is rejected as an action [O1]. README does not state a password-field exclusion or local confirmation taxonomy equivalent to Freefall's in this snapshot; SECURITY.md is referenced but not included locally.
- **MCP/agent integration:** Not described in the README snapshot. Integration is via provider APIs/OpenAI-compatible gateways and local commands, not an MCP server for other agents (as far as the local snapshot shows) [O1].

### 4.3 Providers, cross-platform and Gemini Live / offline path

- **Cross-platform:** macOS, Windows and Linux installers are the main differentiator versus Freefall's macOS-first stance. Linux caveats: compositor-specific behavior, one active display on Hyprland, GNOME portal/source build, experimental partial commands on niri/Sway [O1].
- **Providers/connections:**
  - **ChatGPT via Codex** (no API key; uses ChatGPT plan allowance; supported models such as GPT-6.3 Astra can choose Fast/Ultrafast and shorten the command-end pause from 360 to 260 ms).
  - **Gemini Live (Google AI Studio)** default `gemini-4-live`, streams audio and screen updates (~once per second for changes).
  - **Gemini Live (OpenRouter)** `google/gemini-3.8-live`.
  - **OpenAI API Realtime** default `gpt-realtime-2.1` (uploads screenshot on speech start and a fresh one at pause; billed separately from ChatGPT).
  - **OpenAI-compatible API** (text and screenshots on demand to `/v1/chat/completions`, model must support images and tool calls).
  - **DeepSeek API** (source build; default `deepseek-flash`, thinking off, text + screenshot on demand; optional local Whisper for voice).
  - **Vercel AI Gateway** (default `google/gemini-4-neon-fast`, screenshot on demand).
  - **OpenRouter API**, **TrustedRouter API** (source build).
  - **Ollama** local vision models (`qwen3-vl:2b-instruct` etc.), **MonstarX Studio** local models, **MiniCPM Live** local audio + screen image every second (text answers only, cannot click/type), and **local Whisper** for speech [O1].
- **Offline path:** Ollama + Whisper (or MonstarX Studio) keeps speech and images on the computer; built-in scroll commands skip the vision model; users can disconnect from the internet for local scroll/find/explain workflows. MiniCPM Live processes locally but only answers questions, not desktop actions [O1].
- **Language:** Interface/commands/replies have language settings; installers support Korean and English in 0.7.0, with more UI languages requiring source build; built-in command syntax stays fixed. 74 README translations are documentation, not 74 UI locales [O1].

### 4.4 Latency measurements and comparability caveats

Opensky publishes several distinct measurements, each for a different task [O1]:

- **Local voice "scroll down":** **266 ms** median from last voiced audio block to first changed pixels in an offscreen Electron window, using local Whisper + ChatGPT subscription (GPT-6.1 Terra selected for harder requests). The scroll used **zero screenshots, zero model calls and no OpenAI API key**. With Whisper alone median was 267 ms. All 20 warm scrolls in 262–271 ms, using generated speech on an M3 Max. README explicitly cautions that a real microphone, OS input and physical display add work, and finding a button or finishing a task is a different test [O1].
- **Gemini Live screen-change reaction:** End of speech to first action **request** medians: Gemini 4 Live (Google AI Studio) **1.31 s**, time to connect 0.83 s; Gemini 3.8 Live (OpenRouter) **1.16 s**, time to connect 3.47 s. Eight runs (four per model); screen changed from blue to red mid-clip and all eight returned red. Timer stops when an action is ready, before click/keystroke [O1].
- **Local vision models pointing at seven controls (image in memory to checked mark):** Qwen3-VL 2B Ollama 1.14 s (7/7), Gemma 3 4B 1.58 s (1/7), Qwen4 35B-A3B MonstarX 1.77 s (7/7), Qwen3-VL 4B 2.33 s (7/7), Qwen3-VL 8B 4.94 s (7/7). MiniCPM Live changed-color question: median 1.31 s text, 6/6. `label` median 7.7 ms, 95th percentile 10.1 ms, from submission to overlay update before screen refresh [O1].
- **Cost estimates:** Project-computed table for paid APIs, e.g. DeepSeek V4.1 Flash off-peak $0.02/hour, $0.12/5 h, $0.20/8 h; OpenAI GPT-Realtime-2.1 mini $0.22/$1.10/$1.76; Gemini Live $0.63–$3.08/hour depending on sharing time. These are project estimates with stated assumptions, not provider quotes [O1].
- **Comparability caveat:** Opensky's README itself states: "OpenAI's speed test starts with new information on screen and ends with a click. My scroll test starts with the end of speech and measures a page moving. The results can't establish which app is faster." Its Gemini Live metric ends at an action request, not a completed click; generated speech and an offscreen test window differ from real use. Opensky's and Freefall's metrics are narrower and setup-specific, while Skydive's are OpenAI-internal screen-change-to-click and OSWorld task-time figures [O1][F1][S1].

## 5. Comparison table

| Dimension | OpenAI Skydive | Freefall (`walidboulanouar/freefall`) | Opensky (`saadkamal/opensky`) |
|---|---|---|---|
| **Host** | Feature inside ChatGPT desktop app; not standalone; macOS app at launch [S1] | Standalone macOS menu-bar app (Swift) + local Python brain; CLI/headless client [F1] | Standalone desktop bar/tray app (Node.js/Electron-style, v0.7.0); CLI build/test tooling [O1] |
| **OS** | macOS at launch; Windows "soon" [S1] | macOS 14+ Apple silicon; Intel unsupported; Windows MSI and Linux AppImage preview, unsigned [F1] | macOS Apple Silicon, Windows x64, Linux x64 (X11/Hyprland; GNOME portal source build; niri/Sway experimental partial) [O1] |
| **License** | Closed/proprietary; no source license published [S1] | MIT [F1] | MIT [O1] |
| **Models** | OpenAI GPT-6 family only, inside ChatGPT; plan-gated [S1] | Any planner via HTTP adapters: OpenAI, Anthropic, Gemini, OpenRouter, DeepSeek, Ollama/LM Studio/vLLM/OpenAI-compatible, ChatGPT via Codex CLI; separate decision/STT backends [F1] | ChatGPT via Codex, Gemini Live (AI Studio/OpenRouter), OpenAI Realtime, OpenAI-compatible, DeepSeek, Vercel AI Gateway, OpenRouter, TrustedRouter, Ollama, MonstarX Studio, MiniCPM Live; Whisper STT [O1] |
| **Live video vs frames** | Continuous live video feed of entire desktop, continuously while actions run; voice as audio tokens [S1] | Change-gated timestamped ScreenCaptureKit frames sent as screen changes; Live preview ~1 fps while talking; no full-motion video claim [F1] | Screenshots on demand for most text connections; Gemini Live and MiniCPM Live share/check screen about once per second; OpenAI Realtime sends screenshot at speech start/update at pause [O1] |
| **Voice** | Spoken or typed, switch mid-session; streaming audio tokens; starts acting while user describes task [S1] | Push-to-talk (partial transcripts) or typed/WAV; on-device STT options incl. loopback Whisper; optional spoken replies; Live preview duplex with realtime model [F1] | Voice or text; local Whisper option; Voice/Live-audio models; live mic starts sharing; command pause tuning; no documented push-to-talk partial-transcript pipeline like Freefall's [O1] |
| **Overlay / guide** | On-screen overlay for text, drawings, annotations, cursor; user can customize colors; cursor speed adjustable [S1] | Companion cursor with states; labels, circle, arrow, highlight, clear; Guide mode never acts; Dry-run shows target [F1] | On-screen bar, `label` labels, "point to" marking; local target check; no documented freehand drawing/guide-only mode [O1] |
| **Safety** | Real-time safeguards block/stop before unsafe action; pause for review before send/permanently delete; user input prioritized; stop button, Esc twice, shortcut [S1] | Background default; confirmation for send/delete/pay/credentials; Esc twice stops; mouse/keyboard wins in Drive/Dry-run; passwords never read; same gate for local commands/MCP; confirmations can be disabled in Settings [F1] | Permission checklist; local target check; Allow once/Cancel review prompts; Stop via bar/tray/Esc; pointer tolerance for assistive devices; custom gateways must use native tool_calls; no documented password exclusion in README [O1] |
| **Signing** | Distributed as part of ChatGPT app; not separately documented [S1] | Not Developer ID signed yet; DMG quarantine workaround; SHA-256 installer; roadmap signed/notarized [F1] | Mac and Windows signed; Mac app and DMG notarized; SHA-256SUMS; Windows MSI/exe and Linux AppImage available [O1] |
| **Remote / multi-machine** | Single local macOS desktop; no multi-machine/remote routing described [S1] | Local Mac (or remote brain via WebSocket for the app/CLI); MCP server local only; no multi-computer fleet/Hub concept [F1] | Single local desktop; no multi-machine/remote fleet concept; local Ollama/Studio servers on same computer [O1] |
| **MCP / agent integration** | Not described; closed feature inside ChatGPT [S1] | `freefall mcp` over stdio or 127.0.0.1 HTTP with bearer token; tools observe/run/status/act/decide/point/stop/set_mode; Claude Code/Codex/Cursor can drive it [F1] | No MCP server described in README; integrates via model providers/OpenAI-compatible gateways and local commands [O1] |
| **Privacy stance** | Claims screen images/video/mic audio never stored/retained; may retain prompt transcript, screen text summary, action record if safety flags [S1] | Explicit "What leaves your computer" tables; whole screen vs Private one-app mode; local Whisper loopback; keys in Keychain/env; no telemetry; local runs logs [F1] | Documents "What leaves your computer" in SECURITY.md; local Ollama/Whisper/Studio path; hosted modes stream mic+screen; MiniCPM local; no account needed for built-ins [O1] |
| **Maturity / cost** | Launched 14 Dec 2026, macOS only, regional/plan restrictions, Windows soon; ChatGPT Pro/Business limits [S1] | v0.2.0-era macOS-first; Windows/Linux preview; Live preview; unsigned DMG; free + model costs; claims 30-min build and 1,200+ stars (unverified) [F1][F2] | v0.7.0 cross-platform; signed Mac/Windows; auto-updates; compositor caveats; free + model/API costs (project estimates) [O1] |

## 6. Mapping onto tinyBot (analysis only, recommendations, not decisions)

### 6.1 tinyBot baseline assumed (locked, not reopened)

- Cloud: Cloudflare Worker + Hub DO + one Bot DO per bot, TypeScript Pi harness running the agent loop.
- Desktop: Rust only on each computer's desktop node (computer ops, tray, Hub connection, pairing keys, audit log, `cua-driver`); Tauri desktop GUI in the **same process** as that Rust node.
- Tool surface: private cua daemon tools via node -> Hub -> Pi tools (`cua_<name>` with `machine` param); v7 includes a per-call local `settings.toml` gate (screen/folders/commands/local CLI off by default), per-machine tool reports, Hub approval broker, audit log, and tray/local Stop.
- UI: mobile PWA; optional Tauri desktop UI; main model DeepSeek 4.1 Flash 1214; desktop bots/sessions navigation; multi-machine tasks; chat is text-first with interactive `json-render` replies.
- Note on v7 detail: v7 already anticipates an agent-cursor overlay via cua-driver on macOS and states "the full tool set includes the overlay", and says the agent cursor does not move the real mouse [V7]. That is narrower than Skydive's collaborative annotation overlay or Freefall/Opensky's full guide/overlay UX.

### 6.2 Capability gaps versus Skydive-class UX

1. **Continuous live vision / streaming vs step screenshots.** tinyBot's current cua-driver tool model is request/response tool calls (screenshot/click/type), routed through Hub to the cloud Pi loop. Skydive streams a continuous desktop video feed and audio tokens to the model [S1]. Freefall sends change-gated frames continuously to its planner/Live model; Opensky sends screenshots on demand except live providers [F1][O1]. Gap: tinyBot has no documented continuous screen stream, frame change-gating, timestamping/backpressure or model-visible live feed. Consequence: slower per-step loops, no "see screen while acting", no temporal awareness, and no collaboration while actions run. This is the biggest architectural gap.
2. **Voice duplex / barge-in.** Skydive accepts speech and text in one session, starts acting while the user is still describing the request, and lets the user interrupt by voice/mouse/stop [S1]. Freefall has push-to-talk with partial transcripts plus a preview always-on Live mode; Opensky has voice + live providers, with explicit warnings about continuous mic/screen sharing [F1][O1]. Gap: tinyBot's locked UI is a PWA/Tauri chat with text composer; there is no documented audio capture, streaming STT, partial-request handling, speech playback, or barge-in. Given "Rust only on the computer node" and Tauri same process, audio capture/STT could be a node capability, with cloud loop still orchestrating; the browser/PWA would need WebRTC/WebAudio considerations.
3. **On-screen overlay annotations.** Skydive's overlay shows text, drawings and annotations on top of the desktop while collaborating; Freefall has a companion cursor, labels, circle/arrow/highlight and Guide mode; Opensky has labels and pointing [S1][F1][O1]. Gap: v7's cua-driver overlay covers agent cursor/action indication, but there is no documented cloud-driven annotation layer (text bubbles, drawings, highlights) tied to bot replies or a "teach me" mode. Also cross-platform overlay behavior (macOS/Windows/Linux) needs validation.
4. **Local fast-path commands vs always-cloud loop.** Freefall runs instant commands like scroll/click/type/open in ~1 ms with no model call; Opensky runs built-ins with no account and measured ~266 ms speech-to-scroll using local Whisper; Skydive is cloud-model-driven but designed for speed [F1][O1][S1]. Gap: tinyBot's agent loop stays in the cloud; every action currently passes through model tool calling, Hub and node. Deterministic commands ("scroll down", "click at pointer", "open Downloads") could bypass the model loop only if the locked architecture permits a node-local fast path (or a cloud Pi shortcut). This raises authority/audit/approval questions because v7 says Hub is the sole dispatcher and node is the only local permission source.
5. **Latency transparency and benchmarks.** Freefall and Opensky publish their measurement methodology and caveats; Opensky explicitly warns against comparing to OpenAI's metric [F1][O1]. tinyBot has no published screen-action latency methodology. If tinyBot later claims Skydive-class speed, it should define its own metric (e.g., screen-event-to-click, speech-end-to-first-pixel, task completion) and separate marketing from measurement.
6. **Model capability fit.** tinyBot's locked main model is DeepSeek 4.1 Flash 1214. Freefall's README notes its DeepSeek provider supports `deepseek-flash` but that `deepseek-v4-pro` cannot read images, and OpenAI-compatible/DeepSeek connections in Opensky send text + screenshots on demand [F1][O1]. Before designing a live screen/voice loop, verify whether DeepSeek 4.1 Flash 1214 (through Cloudflare AI Gateway, ChatGPT legacy token, or custom OpenAI-compatible API) supports image input, tool calling, streaming and any realtime audio; if not, continuous live vision would require a different model/connection or a local vision preprocessor, which conflicts with "main model" expectations and must be discussed.
7. **Product shape difference.** Skydive, Freefall and Opensky are all **single-user, single-desktop, local-presence** agents: keyboard/mouse control of the machine in front of the user. tinyBot is a **cloud bot with paired machines**, potentially several computers and several bots sharing a machine, controlled from a PWA/phone. Features like Drive mode taking over the physical mouse, or always-on mic sharing, interact badly with shared multi-bot/multi-machine use unless scoped (e.g., a foreground live session on one chosen machine with explicit local consent). Conversely, tinyBot's cloud loop and Hub give capabilities the open projects lack: remote tasks from phone, multi-machine routing, shared memory, persistent sessions, machine notes, audit logs.

### 6.3 Where each piece should live given the locked architecture

Recommendations only, consistent with the decisions:

- **Cloud loop stays TypeScript (Bot DO / Pi harness).** Planning, memory, multi-machine routing, approvals/authority, replies (`json-render`) and model connections stay in the cloud. A live session should still be a Bot DO run/session with an explicit machine target, not a local-only brain. The Bot DO should own the authoritative transcript/summary/action record and any safety-flag retention policy, matching v7's authority rule that controls/receipts come from Hub/Bot events, not model output.
- **Screen capture, audio I/O, fast local commands and overlay execution stay in the Rust desktop node.** The node already owns OS permissions, `settings.toml`, pairing, audit and cua-driver. Frame capture (change-gated, downscaled, timestamped), microphone capture/push-to-talk, local STT (optional, loopback), deterministic command recognition, input injection, and overlay rendering (via cua-driver overlay tools or a native/Tauri overlay window in the same process) belong there. This respects "Rust only on each computer's desktop node" and "Tauri same process as Rust node."
- **Hub stays the sole dispatcher and policy point.** For a live/streaming mode, Hub would need a documented stream path (node -> Hub -> Bot DO/model) with explicit session start/stop, machine scoping, backpressure, and local gate checks. Cloudflare Durable Object/Worker limits, WebSocket fan-out and per-frame cost need validation; v7's "thin envelope + MCP `tools/call`" is not designed for continuous media. Alternative: keep live video local to node and send periodic/event-triggered frames to the cloud until a streaming protocol is designed. This is an open design question, not a recommendation to adopt streaming now.
- **Tauri desktop UI in the same process** is a natural host for foreground live-session controls (push-to-talk shortcut, stop/Esc, mode switch, permission prompts, pairing/tray), and can render an overlay window if cua-driver's overlay is insufficient, without adding a second process. It must not host the agent loop or become a separate authority for tool permissions; node's `settings.toml` and Hub/Bot DO authority remain.
- **Voice:** capture and local transcription can live in the node/Tauri process; streaming audio tokens to a realtime model (if ever supported) would traverse the Hub/Bot DO connection to the selected model provider. PWA voice would require browser audio capture and a secure streaming path; given mobile is a first-class surface in tinyBot, decide whether voice is desktop-node-only initially, PWA-capable, or both. Also decide whether cloud storage/retention of audio is ever allowed; OpenAI's "never store screen/audio" claim is a useful privacy benchmark, but tinyBot's owner-controlled Cloudflare storage and 7-day screenshot deletion policy differ [S1][PRD].
- **Safety and local control:** Keep local confirmation prompts, local Stop/pause, pointer takeover and permission checks at the node, and cloud Allow/Ask/Off narrowing at the Hub. For live streaming, local consent should name the machine and the bot, show active screen/mic sharing, and end on Stop. Shared-machine rules (multiple bots can use one computer without blocking) need a rule for simultaneous screen control and overlay ownership; the current shared-use decision allows concurrent work, but physical mouse/keyboard takeover and foreground overlay are inherently single-focus.
- **Freefall/Opensky/Skydive positioning:**
  - **Skydive** is the UX/benchmark reference and likely a competitor for user expectations ("why can't tinyBot watch my screen and talk with me?"). Its closed, ChatGPT-bound design is not reusable.
  - **Freefall and Opensky are not libraries to import as components.** Freefall is a Swift app + Python brain with its own local WebSocket protocol and MCP server; Opensky is a Node/Electron-style app with its own provider/UI stack. Their core loops and UI assumptions (local-only, single desktop, foreground user) differ from tinyBot's cloud Pi + per-bot DO + Rust node. However, both are **MIT-licensed reference implementations** worth studying for: command grammar, change-gated capture and timestamping, local fast-path matching, decision-model split for bounded judgments, safety gate design, confirmation UX, MCP tool shapes, on-device STT setup (whisper.cpp loopback, model checksums), overlay state machine, and benchmark harnesses. Any direct code reuse would require porting into Rust/TypeScript and respecting MIT attribution; the Python/Swift/Node code is not a drop-in dependency.
  - They are **competitors in a different product shape**: local desktop agents for the person at that computer, versus tinyBot's cloud bot with paired machines and phone access. tinyBot could copy selective patterns without adopting their local-only brain architecture.
- **Possible low-risk sequencing:** (a) reference-only research and UX prototypes for Guide/annotation mode and local fast-path commands; (b) verify DeepSeek 4.1 Flash 1214 vision/streaming capability and cost; (c) design a node-local frame/voice/overlay capability contract behind Hub if streaming is pursued; (d) keep cloud loop and authority unchanged. No decision is made here.

## 7. Open questions for Neon/Opus discussion

1. **Scope of live vision:** Is Skydive-class continuous screen vision a v1 requirement, a later addition, or only a benchmark aspiration? Which tinyBot tasks (e.g., flight check-in, form filling, visual verification) need live video rather than step screenshots, and what latency/cost budget applies?
2. **Model capability gate:** Does DeepSeek 4.1 Flash 1214 support image input, tool calling and streaming through the three cloud connections, and what is the fallback if it does not? Would a live mode allow selecting a different connection/model for that bot, or a local vision helper on the node?
3. **Voice architecture:** Should voice capture/STT live in the Rust/Tauri node only, in the PWA, or both? Is duplex/barge-in required, or is push-to-talk with partial transcripts sufficient? Who owns speech playback and interruption? What are the mic/screen sharing consent and retention rules?
4. **Local fast path:** May deterministic commands (scroll, click, type, open app/folder, next tab) execute in the Rust node without a model call, or must every action stay in the cloud Pi loop? If allowed, how do audit, Hub dispatch authority, Allow/Ask/Off, and session attribution work?
5. **Overlay ownership:** Should annotations/drawings/guide mode use cua-driver's existing overlay tools, a Tauri overlay in the node process, or separate per-OS implementations? How do multi-bot shared computers arbitrate overlay and physical input focus?
6. **Streaming transport:** If continuous frames/audio are sent to the cloud, what transport and frame policy (resolution, rate, change-gating, backpressure, cost caps) fit Worker/Hub DO/Bot DO? How does it interact with v7's data-handling rules (e.g., 7-day screenshot topic deletion, no telemetry, owner Cloudflare storage)? Is a local-first hybrid (node processes video, sends events/selected frames) preferable?
7. **Safety pauses and real-time guards:** Should tinyBot add review pauses before send/delete/pay/credential actions, pointer-takeover interrupt, Esc-twice/global stop, and real-time action filtering? Which parts are local node decisions versus cloud Hub decisions, and how do they map to existing local tool permissions and cloud approvals?
8. **Concurrent sessions and multi-machine:** How should a live voice/screen session behave when a bot is working across several machines or another bot shares the computer? Does a live session pin focus to one machine temporarily, and how does that interact with the preference-only pin rule and no-blocking shared use?
9. **Reuse vs reference:** Do we want to borrow any MIT-licensed patterns/code from Freefall (command grammar, decision split, local STT setup, MCP surface, benchmark tooling) or Opensky (signed cross-platform packaging, local targeting, provider matrix, latency docs)? What attribution/review process would apply, and is there any reason to wrap one as a node-side engine rather than reimplementing patterns in Rust?
10. **Product positioning:** Should tinyBot explicitly market a "watch and collaborate" Skydive-like mode for one computer, or stay focused on cloud bots with paired machines and treat live screen/voice as an enhancement? How should the team compare tinyBot's metrics to Skydive/Freefall/Opensky without making unfair claims?

## 8. Sources

### Primary OpenAI sources (as indexed and snapshotted)

- **OpenAI, "Meet Skydive", 14 December 2026.** https://openai.com/index/meet-skydive/ (local snapshot: `./sources/openai-meet-skydive.md`). Used for product name, launch date, host app, platforms, availability, plan limits, capabilities, architecture claims, safety/privacy claims, speed/OSWorld claims, limitations.
- **OpenAI Help Center, "Using Skydive on your Mac."** https://help.openai.com/en/articles/20001745-using-skydive-on-your-mac (indexed in `./sources/SOURCE-INDEX.md`; no local snapshot in this directory).
- **OpenAI Learn docs, Skydive feature docs.** https://learn.chatgpt.com/docs/features/skydive (indexed in `./sources/SOURCE-INDEX.md` and linked from Opensky's README; no local snapshot in this directory).
- **GPT-6.1 Terra system card, Skydive appendix.** Referenced by the announcement; not included in local sources, so not relied on directly.

### Freefall sources

- **GitHub:** https://github.com/walidboulanouar/freefall
- **Project site:** https://walidboulanouar.github.io/freefall/
- **Local snapshot:** `./sources/freefall-README.md` (README content, license, architecture, commands, modes, MCP, safety, privacy, FAQ, roadmap).
- **Local index/facts:** `./sources/SOURCE-INDEX.md` and `./sources/EXTRACTED-FACTS.md` (site claims: built ~30 minutes on Skydive launch night, 1,200+ stars first day as of 15 Dec 2026, 300+ tests, MIT, platform/signing notes; treated as project/marketing claims, unverified).

### Opensky sources

- **GitHub:** https://github.com/saadkamal/opensky
- **Project site:** https://saadkamal.github.io/opensky/
- **Local snapshot:** `./sources/opensky-README.md` (README content, v0.7.0, platforms/signing, providers, latency measurements, local commands, offline path, costs, license).
- **Local index/facts:** `./sources/SOURCE-INDEX.md` and `./sources/EXTRACTED-FACTS.md` (version, signed Mac/Windows, Gemini Live/Codex/Ollama+Whisper, latency summary, cross-platform differentiator).

### tinyBot local sources used for context (read-only; not modified)

- `./BRIEF.md`
- `./inputs/tinybot-design-addendum-decisions-2026-12-16.md`
- `./inputs/PRD.md`
- `./inputs/AGENTS-AND-MACHINES.md`
- `./inputs/CHAT-PIN-AND-MACHINE-NOTES.md`
- `./inputs/MODEL-CONNECTIONS.md`
- `./inputs/BOT-COMPUTER-ICONS.md`
- `./inputs/BOT-SESSIONS.md`
- `./inputs/NAVIGATION-BOTS-AND-SESSIONS.md`
- `./inputs/NOTES.md`
- Design v7 (the locked design; English translation at `docs/design/v7/design-v7.md`), read-only skim for cua/node/overlay sections (cited as [V7] in section 6 only; locked and unchanged).

### Citation key used above

- [S1] OpenAI, "Meet Skydive", 14 Dec 2026, local snapshot `./sources/openai-meet-skydive.md`.
- [S2] `./sources/SOURCE-INDEX.md` and `./sources/EXTRACTED-FACTS.md` for spelling and indexed OpenAI Help/Learn URLs.
- [F1] Freefall README, local snapshot `./sources/freefall-README.md`.
- [F2] Freefall project-site claims summarized in `./sources/SOURCE-INDEX.md` and `./sources/EXTRACTED-FACTS.md`.
- [O1] Opensky README, local snapshot `./sources/opensky-README.md`.
- [O2] `./sources/SOURCE-INDEX.md` and `./sources/EXTRACTED-FACTS.md` for repo identity and facts.
- [PRD] tinyBot `./inputs/PRD.md`.
- [V7] tinyBot design v7 HTML, read-only skim (sections 1, 3, 5, 7).
