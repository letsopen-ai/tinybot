# Self-host tinybots and use it with a Mac

This is one complete path from an empty setup to a bot doing useful work on your
Mac. tinybots runs in your own Cloudflare account. The project runs no service,
receives no data, and has no subscription.

## 1. What you need and what costs money

You need:

- A Cloudflare account with **Workers Paid**. Workers Free now allows
  SQLite-backed Durable Objects, but it caps CPU time at 10 ms per invocation
  and has daily Durable Object request and duration limits (100,000 requests
  and 13,000 GB-s per day). tinybots runs its agent loop and other work in
  Workers and Durable Objects and needs more: Workers Paid gives a 30-second
  default CPU limit per invocation (up to 5 minutes), 10,000 subrequests per
  request, and the paid monthly allocations. Cloudflare documents these limits
  at <https://developers.cloudflare.com/workers/platform/limits/> and
  <https://developers.cloudflare.com/durable-objects/platform/pricing/>.
- A domain that you own and that is hosted on Cloudflare, for example
  `hub.example.com`. Do not use `*.workers.dev`: it is turned off and is blocked
  in some regions.
- An account or key with at least one model provider (Cloudflare AI Gateway,
  Cloudflare Workers AI or a custom OpenAI-compatible API), or a ChatGPT legacy
  token.
- A computer for the deploy steps with Node.js 22 or newer and pnpm 10 or
  newer.
- For the Mac app: an Apple silicon Mac with macOS 13 or newer, Rust (`cargo`
  and `rustc`), Node.js 22 or newer and pnpm 10 or newer. The Mac app is built
  from source today and signed ad-hoc, which is enough for your own Mac. A
  signed and notarized build needs an Apple Developer ID and a paid Apple
  Developer Program membership, but that is optional for self-hosting.

What costs money:

- Cloudflare bills your account for the Worker, Durable Objects and any AI
  usage on your plan. Set a spending limit in the Cloudflare dashboard under
  **Billing → Limits**.
- Your domain registrar bills you for the domain.
- Your model provider bills you for your chosen connection: Cloudflare AI
  Gateway or Workers AI uses your Cloudflare credits or provider keys; a
  custom API is billed by its operator; the ChatGPT legacy token uses your
  ChatGPT plan.
- tinybots itself is free and open source under the MIT License. The project
  receives no payment and operates no service.

### If you use a proxy such as Clash

The PWA and every Mac need to reach your own domain, not `*.workers.dev`. Add
your domain to the proxy rules. For example, in a Clash rule list:

```text
DOMAIN-SUFFIX,<domain>,PROXY
```

For `hub.example.com` that is:

```text
DOMAIN-SUFFIX,hub.example.com,PROXY
```

Use either a system proxy or TUN. Only TCP 443 is needed. tinybots only gives
this example; it does not change Clash or any other proxy for you.

## 2. Deploy the cloud Worker

Follow **[deploy.md](deploy.md)** for the deploy details. In short, it signs in
with `pnpm exec cf auth login`, asks for a hostname such as `hub.example.com`,
builds the web app, stores the generated secrets, binds that custom domain,
disables `workers.dev`, and checks the account. It prints a one-time setup link like this:

```text
https://hub.example.com/setup#<one-time-code>
```

Finish the deploy guide, set the spending limit it reminds you about, and keep
that setup link. It works once.

## 3. First sign-in

1. Open the setup link on the phone or computer you want to use first.
2. On the **Sign in to tinybots** page, enter a **Device name** (for example
   `My phone`) and check that the **One-time code** field is filled in. If it is
   empty, paste the part after `#` from the link.
3. Click **Sign in this device**. The browser is signed in and opens tinybots.
   A device invite can be made later from **Settings → Devices**.

### Add your passkey

The next screen is **Add your passkey**. Your bots ask before they spend, send
or delete, and your passkey is how you say yes. This step cannot be skipped.

1. Click **Add passkey** and approve the screen lock, passkey manager or
   security key prompt.
2. When it says **Passkey added**, click **Create your first bot**.

If you already used tinybots before this step existed and have no passkey, you
see it the next time you open the app.

If the browser cannot use passkeys, the screen says so. Click **Get a link for
another device** and open the link on your phone or in another browser. A
security key works there too. When you have added the passkey, click **I added
it, check again**.

### Create your first bot

1. Enter a **Bot name**, for example `Sunny`.
2. Choose a **Colour**: Mint Deep, Apricot, Citron or Honey.
3. Under **Model connection**, choose the connection you want to set up. You
   can change it later.
4. Click **Create bot**.

### How approving works

- **Allow once** and **Always allow** need your passkey. Saying
  no never does.
- After one passkey check, this device can approve for five minutes without
  asking again. The card counts it down: **No passkey needed on this Mac for
  4:32**. Reloading the page ends it early.
- Change this for each device under **Settings → Sign-in & security → Ask for
  my passkey on this Mac**: **Every time**, **Once every 5 minutes** or **Once
  every 15 minutes**. Changing it asks for your passkey.
- During those minutes, anyone using that unlocked page can approve. Choose
  **Every time** on a shared computer.
- If you close the passkey prompt, nothing is allowed and the card keeps
  waiting.

### Manage your passkeys

A passkey also signs you in, so you do not need a new setup or invite link every
time. tinybots has one owner; a passkey is not an account, username or email.
On the signed-out screen, **Sign in with passkey** is the main button.

Open **Settings → Sign-in & security**.

- **Add another passkey:** name it, click **Add passkey**, then click **Confirm
  with a passkey you have**. Nobody can add one with only a signed-in browser.
- **Remove a passkey:** click **Remove** and check with a passkey. The
  confirmation names the other devices known to use it. They stay signed in but
  cannot sign in or approve with it again.
- **Your only passkey cannot be removed.** Add another one first.
- **Remove a device:** this needs your passkey. tinybots asks whether to remove
  the passkeys it added too. **Remove device only** leaves them able to sign in
  and approve, so choose **Remove device and passkeys** for a lost device. It
  also says when a passkey may be on devices that never signed in here. Signing
  out the device you are holding needs no passkey.

A device you invite asks you to check a passkey you already have, for example
from your passkey manager or by scanning the QR code with your phone. After that
you can add one on that device too.

### When a passkey changes

Every signed-in device tells you when a passkey is added, removed or restored,
and when someone signs in with a setup link or an invite. A device that was off shows it the
next time you open tinybots. With notifications on, you get one of those too.

- **Undo** reverses it, after a check with a different passkey than the one in
  the notice. Undoing an added passkey also removes every passkey it let in, and
  signs out the devices behind them. You see the full list first. The passkey you
  use to confirm stays. A removed passkey can come back for seven days.
- **Check devices and passkeys** opens the list, for a device you do not know.
- **Sign out this Mac** signs out only the device you are holding.
- **Dismiss** hides the notice on this device.

If Undo has no other passkey to ask, [reset your passkeys](#if-someone-else-may-have-a-passkey).

### If you lose every passkey

The private part of a passkey is stored on your devices or in your passkey
manager. tinybots stores only its public key. If you lose all of them, or every
signed-in device, run:

```sh
pnpm run deploy -- --new-bootstrap
```

That prints a fresh one-time setup link. Open it on the device you want to use
and click **Add passkey**. The link works once, and gives only that device 15
minutes to add one passkey without checking an old one. If the time runs out,
print another link. Your other devices are told about it.

Your old passkeys stay in the list. For the first 24 hours the new passkey
cannot remove them or sign out other devices, so a stolen link cannot lock you
out. After that, remove the ones you lost under **Settings → Sign-in &
security**. If you cannot wait, or are not sure who has them, reset instead.

Treat the setup link like a master key: whoever opens it first can add a passkey
and approve things. Someone who can deploy to your Cloudflare account can make
one.

### If someone else may have a passkey

You see a passkey you do not know, or someone used a setup link before you. On
the computer you deploy from, run:

```sh
pnpm run deploy -- --reset-passkeys
```

1. Type `reset passkeys` when it asks.
2. Open the link it prints within 15 minutes, on the device you want to use. The
   page says what will happen. Nothing changes until you press **Reset passkeys
   and sign in here**.
3. Add your new passkey. Then invite your other devices again.

If the page says the link was not accepted, wait a few seconds and reload. A new
link can take a moment to work.

This removes every passkey, signs out every device and cancels open invites,
setup links, computer pairing codes and unfinished sign-ins. Anything you allowed
that did not run yet is cancelled too, and the bot asks again. Your bots, chats, settings, memories and computers stay, so also
look through **Computers** and your connectors for anything you did not add.

The command does not change the version you are running. It needs a version that
knows this command; if yours is older, it says so and changes nothing.

### Changing the domain

Passkeys are bound to the hostname, for example `hub.example.com`. If you move
tinybots to a different domain, existing passkeys stop working, and so does
approving. Run `pnpm run deploy -- --new-bootstrap` after the move, open the new
link and add a passkey for the new address. Then remove the old ones. Device
cookies also do not carry across domains, so invite your other devices again.

## 4. Choose a model connection and send a message

Open **Settings → Model**. You have three choices. tinybots does not fall back
from one connection to another automatically, so choose the one you configured
and select it for your bot with **Use for \<bot\>** or the tick next to the
connection.

### Option A: Cloudflare AI Gateway

1. In the Cloudflare dashboard, create an AI Gateway. Add a provider key under
   its **default** alias, or enable Unified Billing so Cloudflare credits pay
   for usage.
2. In tinybots open **Settings → Model → Cloudflare AI Gateway**.
3. Leave **Gateway ID** empty to use the effective default gateway (the saved
   connection ID, else the optional Worker `AI_GATEWAY_ID`, else `default`,
   which Cloudflare creates on first use), or enter another Gateway ID / pick a
   live gateway name when optional discovery is configured. Pick a model from
   the searchable list that loads automatically, or type a **Model ID** (for
   example `@cf/deepseek-ai/deepseek-v4.1-flash-1017` or `provider/model`)
   manually.
4. Click **Save gateway**. A ready connection shows **Ready**.

The Worker uses its Cloudflare AI binding for model calls and for listing
models; you do not need a separate Cloudflare API token or account ID for that.
The model list combines the Workers AI models available to the account through
the binding with the live public Cloudflare model catalog, sorted Workers AI
first and marking `@cf/deepseek-ai/deepseek-v4.1-flash-1214` as Recommended
when it is present. Failed model fetches show an error with **Retry** instead
of a built-in list. If the deployment has no AI binding, the AI Gateway option
is disabled with a clear notice; deploy with the default config to get the
binding. Optionally, set the Worker variable `CLOUDFLARE_ACCOUNT_ID` and
secret `CLOUDFLARE_API_TOKEN` with **AI Gateway Metadata Read** to list live
gateway names in the form (see [Deploy](deploy.md)). Without them, named
discovery shows a short hint and the `default` gateway or manual Gateway ID
still works. The optional plain text Worker variable `AI_GATEWAY_ID` can set
the default Gateway ID used when a connection has none saved (for example
`AI_GATEWAY_ID=tinybot`); no API token is needed for that.

`@cf/...` models need no provider key and are billed as Workers AI usage on
your Cloudflare account. The pinned Pi package
knows `@cf/deepseek-ai/deepseek-v4.1-flash-1017` as a model that accepts both
text and images; a model ID it does not recognise is treated as text only, and
**Screen** needs a model that accepts images so the bot can see screenshots.

### Option B: Custom OpenAI-compatible API

The API key is a Worker secret, not a field in the web app. Do not put it in a
command-line flag: flags appear in shell history and the process list. Fill
`CUSTOM_API_KEY` from a hidden prompt, export it for the deploy, then clear it.
These commands work in both bash and zsh:

```sh
read -rs CUSTOM_API_KEY
export CUSTOM_API_KEY
pnpm run deploy -- --host hub.example.com
unset CUSTOM_API_KEY
```

Replace `hub.example.com` with your hostname. `read -rs` does not echo the key,
and the deploy script passes it to the Cloudflare CLI through standard input or
a private temporary secrets file, never in command arguments. From the
repository root you can also run `pnpm exec cf workers secrets update
CUSTOM_API_KEY --worker tinybots-cloud` to update the Worker secret directly.

1. The endpoint must be a public HTTPS address reachable from Cloudflare.
   Localhost and private LAN addresses need a public tunnel or proxy.
2. In tinybots open **Settings → Model → Custom OpenAI-compatible API**.
3. Enter **Base endpoint URL** (for example `https://llm.example.com/v1`) and
   **Model ID**, then click **Save custom API**.
4. A successful save shows **Saved. Settings stored and CUSTOM_API_KEY is
   present in Workers Secrets.** with status **Key stored**.

To replace an existing key later, use the same hidden-prompt commands with
`--replace-custom-api-key` added to `pnpm run deploy` (or update the Worker
secret as above), then reload the page.

A bot can also ask for this key in chat. The request appears as a card that
shows the destination address, and the key you enter there goes straight to the
Hub, which stores it encrypted instead of using `CUSTOM_API_KEY`. Bots and the
chat never see it. Review, replace or delete keys saved this way in **Settings →
Secrets**. Changing the endpoint address later needs the key again.

### Option C: ChatGPT (legacy token)

This is marked **Unofficial connection** in the app: terms and availability can
change, usage counts against your ChatGPT plan, and this remote setup is
outside OpenAI's supported local sign-in route.

1. In tinybots open **Settings → Model → ChatGPT (legacy token)**.
2. Fill in **Access token** (required), and optionally **Refresh token**,
   **Account ID** and **Model ID**.
3. Click **Connect ChatGPT**.
4. A connected connection shows **Connected** and says **Connected. The
   ChatGPT token is saved encrypted and never shown again.**

Use **Refresh token** to refresh it, **Replace token** to enter a new one, or
**Reconnect ChatGPT** when it shows **Expired**.

### Send your first message

1. Open your bot's chat. The message box says **Message \<bot\>…**.
2. Type a short request, such as `Say hello in one short sentence.` and press
   Enter, or click the round send button (its label is **Send message**).
   Shift+Enter adds a new line. A message can be up to 20,000 characters.
3. While the bot works you see **Working**, with **Pause** and **Stop** buttons.
   If a message cannot run, a **Nothing ran** notice explains why and keeps
   your text; its button takes you to the place to fix it.

## 5. Install the Mac app

Follow **[install-macos.md](install-macos.md)**. It covers the Apple silicon
build, installing `tinybots.app` in `Applications`, the ad-hoc macOS warning,
Full Disk Access, Accessibility and Screen Recording, and uninstall. The pinned `cua-driver` is
built into the app; do not install it separately.

## 6. Pair your Mac

1. In the tinybots web app, click **Computers** in the sidebar and then
   **Add computer**.
2. The **Add computer** sheet shows one **Pairing link** with **Copy pairing
   link** in its field. The link carries the Hub address and a 12-character
   one-time code. It is valid for 10 minutes and can be used once. If it says
   **Code expired**, click **Create a new code**.
3. On the Mac, open tinybots. On first launch before pairing it shows the
   **Allow Full Disk Access** first step. Click **Open System Settings**, switch
   on **tinybots** under **Privacy & Security → Full Disk Access** (if tinybots
   is not listed, click **+** and choose it from Applications), then return to
   the tinybots window. It checks again when the window comes to the front and
   continues by itself. If macOS still says **Missing**, click **Reopen
   tinybots**. Choose **Not now** to continue to pairing without it; you can
   grant it later from the **Full Disk Access** row.
4. The **Pair this Mac** form appears. Paste the **Pairing link** you copied and
   click **Pair this Mac**. To enter the pieces separately instead, open
   **Enter a Hub address and code instead** and fill in the **Hub address** (for
   example `https://hub.example.com`) and the 12-character **Pairing code**
   (spaces and hyphens are optional).

The pairing form is in the tinybots window on the Mac. The tray menu has
**Stop**, **Resume**, **Open tinybots**, **Open settings** and **Quit**, not a
separate pairing entry. **Open tinybots** opens this computer's Hub address in
your default browser; it stays disabled until the computer is paired and the
saved address is a valid `http(s)` URL.

When pairing succeeds the Mac shows **Paired. tinybots is connecting now.** and
its status becomes **Online**. Back in the web app the computer appears under
**Computers** after it pairs; there is no separate approval click in this
version. Every bot can use every paired computer by default.

Open the computer in the web app to rename it (**Computer name**, then **Save
name**) or **Remove computer**. A computer name must start with a lowercase
letter and use at most 16 lowercase letters, numbers or hyphens. If you remove
it in the web app, also click **Unpair…** on the Mac to clear the local
credentials.

## 7. Choose what the Mac may do

All local permissions live only on the Mac. Opening the web app or having a
Cloudflare account cannot change them. **Files** and **Commands** start on;
**Screen**, **Codex** and **Claude** start off. Everything the user has not
explicitly forbidden is allowed. From the tray choose **Open settings** (or
double-click the tray icon) to change the rules. Each change saves
automatically on that Mac.

A fresh install writes `settings.toml` with these defaults. If the file is
broken or unreadable, or disappears while the app runs, everything turns off
with a clear message in the window. Fix the file and click **Reload**, or
change a control and confirm replacing it. An old-format file is backed up
beside the new one as `settings.toml.v1.bak` and converted once: Screen, Codex,
Claude, limits and timeouts are kept, the old folder and command lists are
dropped, and Files and Commands are turned on. The window shows a one-time
notice saying what changed.

### Full Disk Access on macOS

tinybots is not sandboxed: bots can open everything on the Mac except the
folders you block. Without Full Disk Access, macOS blocks bots from some
folders, such as Desktop, Documents and Mail. macOS has no permission prompt
for this, so tinybots shows a short three-step first step before pairing: click
**Open System Settings**, switch on **tinybots** under **System Settings →
Privacy & Security → Full Disk Access** (if tinybots is not in the list, click
**+** and choose it from Applications), then return to the window. tinybots
checks the state again when the window comes to the front and continues by
itself once granted. If macOS still says **Missing** after you opened System
Settings from that step, click **Reopen tinybots**; macOS may need a fresh
process before a change takes effect. **Not now** continues to pairing and the
app still works.

A **Full Disk Access** row with its state stays at the top of the **Files**
detail, including for already paired computers. Without Full Disk Access, a
file macOS refuses returns a message naming Full Disk Access to the bot and the
user.

### Screen

Choose the **Screen** tile and turn on its switch. When Screen is on, a bot can
do anything on this computer that you can, so turn it on only when you need
it.

On macOS the **Accessibility** and **Screen Recording** rows in the Screen
detail show **Allowed** or **Off**. A missing row has an **Allow…** button;
click it and follow the prompt. You can also open **System Settings → Privacy &
Security** and turn on `tinybots` under both lists. Return to the tinybots
window; it checks again when it comes to the front. The status line shows one
of:

- **Screen is ready.**
- **Screen is starting…**
- **Screen needs macOS permission.**
- **Screen couldn’t start.**
- **Screen is off.**
- **Screen is off while paused. Press Resume to start it again.**

Only `tinybots` should appear in those macOS lists. After rebuilding the ad-hoc
app you may need to grant the permissions again.

### Files

**Files** is on by default, so bots can open any file on the Mac unless its
folder is on the denied list. In the **Files** detail, the **Blocked places**
list starts with the usual credential folders (`~/.ssh`, `~/.codex`,
`~/.claude`, `~/.aws`, Keychains and others). Click the remove button to allow
one again, or **Add folder…** to deny another folder. **Show all** opens the
full list. The list is an ordinary deny list, not a hard-coded credential
reject.

Paths are checked after resolving symlinks, `..`, letter case and files that do
not exist yet. Listing a parent such as your home folder is allowed; a denied
folder can appear in that listing by name but cannot be opened. **tinybots
always blocks its own data folder**, which holds its key and these settings.

File reads, writes and listings return at most 1 MiB per call, and binary files
are not returned as text. There is no delete tool. When a path is refused the
message says the user has forbidden it on this computer and not to look for
another way around it.

### Shown images

Screenshots and connector images are working steps unless you ask to see one.
Ask for a screenshot or picture in the chat when you want it in the reply: the
bot calls `show_image` with the image id from its tool result and an optional
short caption. The image appears in the bot's message, opens full size on click
or tap, and reloads with the chat on any signed-in device. Bots do not show
every screenshot automatically.

A model that cannot view images still gets the image id and can pass it to
`show_image`; only the picture is withheld from the model, not from you. If the
image was already evicted from memory or the bot restarted, the bot must take a
new screenshot.

Shown images are stored only in that bot's Cloudflare Durable Object SQLite
database, not in R2, KV, the event stream, logs or tool-call records. Each image
is at most 1 MiB and must be PNG, JPEG, WebP or GIF. At most four images are
kept per reply and 100 MB per bot; when the bot is full the oldest images are
removed first and show **This image is no longer available**. Deleting a chat or
bot deletes its images. Image data is served only to a signed-in device through
an authenticated same-origin endpoint.

### Commands

**Commands** is on by default. Bots can run any command found on PATH or given
as an absolute path. Under **Commands**, **Commands bots can't run** starts
empty; type a command name in **Command name, e.g. git** and click **Add** to
refuse it, or **Remove** to allow it again. Command names, the executable's
file name and the resolved target are all checked, so an absolute path or
symlink cannot get around the list. An argument that is a path inside a denied
folder is refused, and a shell or `env`-style wrapper is refused when its
script or arguments mention a denied command word or denied folder path.

Commands run directly without a shell. The working folder is optional, defaults
to your home folder, and may be any folder that is not denied. Commands stop
after 10 minutes by default and output is capped at 64 KiB. If a name is not
found, the result says **command '\<name\>' was not found on PATH. Check that
it is installed on this computer.**

The two lists prevent ordinary use, not a lock: a program a bot runs can still
reach a denied folder or start a denied command by itself. The Files and
Commands details say this plainly.

### Codex and Claude

**Codex** and **Claude** are separate switches, off by default. Each detail
says **Found on this Mac** or **Not found on this Mac** for the `codex` or
`claude` command on your PATH. tinybots never reads or stores their login;
install and sign in to the CLI yourself. Both use your own subscription and
quota. Codex and Claude may work in any folder that is not on the denied
folder list and keep their own sandbox options. A local agent stops after 30
minutes by default; its output text is capped at 64 KiB.

### Start at login, activity, and Settings

- **Start at login** is off by default. It is in **Settings**, opened with the
  gear at the top of the window.
- **What they did today** is newest-first from this computer's local audit log,
  grouped by day, and never uploaded. It reloads while the window is visible.
  A failed action says why it did not run; **Show details** opens the full
  local error.
- **Settings** also shows the connected address, this computer's name and
  machine id, the version, the MIT License line, and **Unpair…**. Click
  **Third-party notices** to load this platform's full notices and license
  texts in a scrollable, selectable box.

### Keep the app up to date

**Settings → Computers** in the web app shows each computer's tinybots version
and, when a newer release exists, an **Update** button. See
[upgrade.md](upgrade.md#update-a-paired-computer-from-the-web-app).

### Stop, Resume and Unpair

The tray status is **Not paired**, **Offline**, **Online**, **Working**, or
**Paused**. The tray menu has **Stop**, **Resume**, **Open tinybots**, **Open
settings** and **Quit**. **Stop** kills running work on this Mac at once and
pauses it until you click **Resume** on the same Mac; the web app cannot resume
it. **Quit** stops the node and the embedded driver. **Unpair…** in Settings
stops the node, removes the local key and credentials, and leaves the rest of
the local settings file in place; also remove the computer in the web app.

When a bot starts using this Mac after more than ten quiet minutes, macOS shows
one notification: **tinybots** — “*bot name* is using this computer”. There is
one per quiet period, the first bot action after launch counts, and calls that
are refused or arrive while tinybots is paused raise none. The notification names
the bot only; it never includes commands, arguments, paths or file contents.
Clicking it shows the tinybots window. macOS asks once for notification
permission when tinybots runs paired; if you deny it, nothing else changes and
calls still run. There is no setting for this.

## 8. Try one useful task

1. Files and Commands are on by default. Add any folder you want the bot to
   leave alone under **Files → Folders bots can't open**, and any command you
   want to refuse under **Commands → Commands bots can't run**.
2. In the web app, open your bot and make sure it uses your configured model
   connection and that the Mac shows **Online** under **Computers**.
3. Send a request such as `List the files in my project folder and summarize
   what this project is.` or `Create a notes.txt file in my project folder with
   three next steps.`

For a task that needs more, turn on the matching switch on the Mac first:
**Files**, **Commands**, **Codex** or **Claude**, and **Screen** for clicking
and typing in apps. The model chooses which paired computer to use. If a pinned
computer is offline the app says `\<computer\> is offline. It stays pinned for
\<bot\>.` Every tool call is still checked against the Mac's local settings; a
rejected call is recorded in **What they did today**.

## 9. Add a routine

Open **Routines** from the sidebar, from the **Routines** button in the header,
or from **Settings → Routines**. If you have more than one bot, choose its tab.

1. Click **New routine for \<bot\>**.
2. Enter **Routine name** and **Prompt**.
3. Choose a schedule: **Once**, **Every day**, **Chosen weekdays**, **Day of
   month**, or **Every N minutes or hours**. Fill in the date/time, weekday
   buttons or interval. The shortest interval is 15 minutes.
4. **Time zone** defaults to this browser's time zone. Keep it or enter an IANA
   name such as `Europe/Berlin`.
5. Click **Create routine**. Use **Edit** and **Save routine** to change it.

Each routine has its own chat. The list shows **Active**, **Paused**, or
**Done** (for a finished one-off), its schedule in words, its next run, and
**Last result** with a reason when one exists. Use **Open chat**, **Run now**,
**Pause**/**Resume**, **Edit**, or **Delete** (then **Delete routine**; its
chat stays in the Hub).

Limits and behaviour:

- A bot can have up to 50 routines. A one-off time must be in the future.
- A routine runs without you present. If the Hub was down, an occurrence less
  than an hour late runs once; an older one is skipped and shown with a reason.
- If the bot is busy, the occurrence retries about every 30 seconds for up to
  30 minutes, then is skipped.
- Routine runs cannot create or change routines, and they refuse connector
  tools that are set to **Ask**.

If **Run now** finds the bot busy, the app says **This bot is busy, so the
routine did not run. Try again when the bot is free.**

## 10. Add a connector

Remote HTTP MCP connectors are available from **Settings → Connectors**.

1. Under **Add connector**, enter **Connector name** (1–80 characters) and
   **Connector address** (a public HTTPS address such as
   `https://mcp.example.com/mcp`).
2. Choose **No auth**, **Access token**, or **Custom header**. For **Access
   token**, enter the token. For **Custom header**, enter **Header name** and
   **Header value**. Secrets are encrypted in the Hub and never shown again.
   Leave **No auth** selected when the service should offer its own sign-in.
3. Click **Add connector**. tinybots checks the address once. If the service
   needs sign-in, the connector shows one button, **Sign in to <host>**, and,
   when the service uses a different sign-in host, a line saying **You'll sign
   in at <auth host>**. Click it; the same tab opens the service's sign-in page,
   and you return to the same connector, Ready with its tools listed. No client
   IDs, scopes or protocol settings are needed. **Edit connection** holds the
   name, address and authentication kind when you need to change them; the
   normal page stays focused on the sign-in state, tools and bots.
4. If the service does not need sign-in, it lists up to 100 tools; descriptions
   are shortened to 1 KB. You can still use **Test and refresh tools** at any
   time. If the test fails, a plain message appears at the top of the connector.
   When access can no longer be refreshed, the connector shows **Sign in
   again**, and the bot tells you in the chat that it needs you to sign in. If
   one tool needs more access, the connection keeps working for the other
   tools and offers sign-in for that tool. **Sign out** and **Remove
   connector** delete the stored tokens and ask the service to revoke them when
   it offers that.
5. Under **Bots and tools**, switch the connector **On** for the bot you want.
   Each tool has three choices: **Off**, **Ask**, or **Allow**. Every tool,
   including read-only tools, starts at **Ask**. If the tool list has not been
   tested yet, the app asks you to test and refresh first.
6. When a bot calls an **Ask** tool, the chat shows an **Approval needed** card
   with **Allow once**, **Always allow**, and **Deny**. Always allow changes
   that bot's tool setting to **Allow**. Pending approvals expire after 24
   hours or when the run is stopped. Connector results return at most 64 KB of
   text, and a request has a 60-second deadline. While a decision is pending,
   the chat's task card says **Waiting for you**, and the bot and its waiting
   session are marked **Approval needed** in the sidebar (or under the bot name
   on a phone). Opening that session shows the card. The marks clear when you
   answer, stop the run, or the approval expires.

Click **Remove connector** (then **Remove connector** again to confirm) to
delete its stored secret, tools, and per-bot switches.

## 11. Notifications on your phone and computer

Open **Settings → Notifications** to turn approval alerts on or off for the
browser or installed app you are using. The screen shows the current state for
this device, a switch, and **Send a test** once notifications are on. The
browser asks for permission only after you press the switch, never when the
page opens.

On iPhone and iPad, notifications work only after you add tinybots to the Home
Screen; an ordinary Safari tab cannot receive them. If the browser has blocked
notifications, allow them for the tinybots address in browser settings and try
again.

The Hub creates its own Web Push (VAPID) key pair the first time a device asks
for notifications. The private key is encrypted with `CONNECTOR_MASTER_KEY` in
the Hub's storage, like connector tokens, and is never sent to the browser or
written to logs. Self-hosting needs no extra key, account or service for push.

Each subscription belongs to the device that signed in. Turning notifications
off, signing out, or removing the device in **Settings → Devices** deletes its
subscriptions. A push service that answers 404 or 410 is dropped. tinybots sends
with a short timeout, retries a small bounded number of times, and keeps at most
10 subscriptions for the owner. A subscription endpoint must be a public HTTPS
URL; tinybots does not follow redirects.

A bot waiting for approval sends one notification to each subscribed device,
including approvals created by a routine. The notification names the bot and
says it needs approval. It never includes tool arguments, message text, a
connector address or a session title. Tapping it focuses an open tinybots window
or opens a new one, goes to that chat and shows the approval; if the approval was
already answered, the card shows the result. A signed-out device signs in first,
then lands there. When you answer, stop the run, or the approval expires while
the app is open, the app closes that notification. tinybots does not send a
second push just to clear it.

## 12. Troubleshooting

These are messages the app really shows. Check the page or the Mac window
named in the message first.

**Sign-in and connection**

- **That setup code is invalid or already used.** The setup link is one-time.
  Run `pnpm run deploy -- --new-bootstrap` to print a fresh one-time link.
- **This link was used or is more than 15 minutes old.** Run
  `pnpm run deploy -- --reset-passkeys` again.
- **That invite is invalid, expired or already used.** Invites last 10 minutes
  and work once. Create a new one in **Settings → Devices → Create invite
  link**.
- **No passkey has been added yet.** Sign in with your setup or invite link.
  Adding a passkey is the next step.
- **Could not check for passkeys. Check your connection and try again.** The
  sign-in screen could not reach the Hub. Check your connection, then click
  **Retry**.
- **This browser can’t use passkeys.** Use your setup or invite link, or open
  tinybots in a browser that supports passkeys or a security key.
- **The passkey check was closed or timed out.** Nothing was allowed or changed.
  Press the button again.
- **This changed while you were looking.** The action is not the one you were
  shown any more. Read the card again before you answer.
- **That’s your only passkey.** Add another one first, then remove this one.
- **A passkey from a setup link can’t remove older ones or sign out other devices
  on its first day.** Use an older passkey, or wait. If the older ones are not
  yours, [reset your passkeys](#if-someone-else-may-have-a-passkey).
- **That passkey was removed less than 7 days ago.** Bring it back with **Undo**
  in the notice, or add a different one.
- **Passkeys don’t work on this address.** Open tinybots on your own domain.
- **That passkey didn’t work.** Try again. If it still fails, the passkey may
  have been removed or the domain may have changed. Use the setup or invite
  link and add a new passkey.
- **Passkey sign-in was cancelled or timed out.** Nothing changed. Try again,
  or use your setup or invite link.
- **Passkey setup was cancelled or timed out.** Nothing changed. Click **Add
  passkey** and approve the prompt when you are ready.
- **No Android passkey prompt appears.** Third-party Android passkey providers
  require Android 14 or later and must be enabled under Android
  **Settings → Passwords & accounts → Passwords, passkeys and data services**.
  On Chrome 141 or later, also choose **Settings → Autofill services → Autofill
  using another service**, select your provider, and restart Chrome. A passkey
  is also bound to the exact hostname it was created for: if tinybots moved
  from an old domain (for example `tinybot.example.com` to
  `tinybots.example.com`), follow
  [Changing the domain](#changing-the-domain).
- **Too many attempts. Try again shortly.** Wait a minute, then try the sign-in
  again.
- **Open this page on the tinybots address.** Open the page on your custom
  domain (`https://hub.example.com`), not another host or `workers.dev`.
- **Network error. Try again.** or **Can’t reach tinybots** / **Network error.
  Check your connection.** Check your internet, your proxy rule and the custom
  domain, then click **Reload** or **Try again**.
- **Offline — reconnecting when your connection returns.** or **Reconnecting to
  the live stream…** The chat reconnects by itself; check your proxy or network
  if it stays there.

**Pairing the Mac**

- **Enter the Hub address, for example https://tinybots.example.com.** or **The
  Hub address must start with http:// or https://.** or **The Hub address must
  not include a query string or fragment.** Paste the full pairing link or
  enter only the base address, for example `https://hub.example.com`.
- **Paste the pairing link from the tinybots web app, or enter its 12-character
  code.** or **Enter the 12-character pairing code from the tinybots web app.**
  Copy the whole pairing link, or enter the 12-character code with the Hub
  address.
- **The pairing link does not contain a valid 12-character pairing code.** Copy
  a fresh link from **Computers → Add computer**; do not shorten it.
- **That pairing code is wrong or has already been used. Create a new code in
  the tinybots web app and try again.** Codes are one-time. Create a new code.
- **That pairing code has expired. Create a new code in the tinybots web app
  and try again.** Codes last 10 minutes. Create a new code.
- **Too many pairing attempts. Wait a minute and try again.** Wait a minute.
- **Could not reach the Hub at \<address\>. Check the address and your
  connection, then try again.** Check the address, proxy rule and that the site
  opens in a browser on the same Mac.
- **This computer is already paired. Unpair it first to pair again.** Click
  **Unpair…** in the Mac window, then pair again.
- **The Hub at \<address\> did not accept pairing. Check the Hub address and
  try again.** Check that you are using the same address as the web app.

**Model connections and sending**

- **No cloud connection is configured. Set one up in Settings → Model, then
  send again.** or **No cloud connection is ready. Open one below to configure
  it, then choose it for \<bot\>.** Configure one of the three connections and
  select it for the bot.
- **Configure Cloudflare AI Gateway in Settings → Model, then send again.**
  Enter a Gateway ID and Model ID, then click **Save gateway**.
- **Cloudflare AI Gateway is unreachable. Check the gateway ID in Settings →
  Model, then send again.** Check that the Worker has its `AI` binding and that
  the Gateway ID exists in your Cloudflare account.
- **Cloudflare AI Gateway rejected the request. Check the gateway model and
  provider keys, then send again.** Check that the model ID is allowed and the
  provider key is stored under the Gateway's `default` alias (or credits are
  available).
- **Connect ChatGPT in Settings → Model, then send again.** Enter a token and
  click **Connect ChatGPT**.
- **Your ChatGPT connection expired. Reconnect ChatGPT in Settings → Model,
  then send again.** Enter a fresh token with **Replace token** / **Reconnect
  ChatGPT**, or click **Refresh token**.
- **Configure the custom API in Settings → Model, then send again.** Enter both
  a public HTTPS **Base endpoint URL** and **Model ID**.
- **Save a key for the custom API in Settings → Model, then send again.** or
  **Saved. CUSTOM_API_KEY is missing. Set it as a Worker secret: fill
  CUSTOM_API_KEY from a hidden prompt and run
  `pnpm run deploy -- --host hub.example.com`, or run
  `pnpm exec cf workers secrets update CUSTOM_API_KEY --worker tinybots-cloud`,
  then reload.** Store the secret with the hidden-prompt recipe above, then
  reload the page.
- **The custom endpoint is unreachable. Check the endpoint in Settings →
  Model, then send again.** or **Saved, but the endpoint is unreachable from
  Cloudflare.** Check that the URL is public HTTPS and reachable from
  Cloudflare.
- **The custom endpoint rejected the key. Replace it in Settings → Model, then
  send again.** or **Saved, but the endpoint rejected the key. Replace the
  Worker secret.** Replace `CUSTOM_API_KEY`.
- **This bot is already running a task. Stop it or wait for it to finish.**
  Click **Open the running session**, then wait or press **Stop**.

**Mac permissions and local tools**

- **Screen needs macOS permission.** Grant **Accessibility** and
  **Screen Recording** as in step 7. If a row still says **Off**, click
  **Allow…** again.
- **Full Disk Access is off**, or a file error says **Without Full Disk
  Access, macOS blocks tinybots from some folders, such as Desktop, Documents
  and Mail. Grant tinybots Full Disk Access in System Settings → Privacy &
  Security → Full Disk Access**. Open System Settings from the first step or
  from the Files detail, switch on **tinybots** (click **+** and choose it from
  Applications if it is not listed), then return. If it still says off, click
  **Reopen tinybots**. The app works without it, but macOS blocks some folders.
- **cua-driver needs permission: Accessibility, Screen Recording** or
  **cua-driver is starting or restarting; retry shortly**. Grant the missing
  permission or wait a few seconds for the driver to start.
- **cua-driver binary not found next to the app** means the app was built
  without the bundled helper. Rebuild with `pnpm run package:macos` as described
  in [install-macos.md](install-macos.md).
- **settings.toml could not be read.** Everything is off until the file is
  fixed. Fix the file, click **Reload**, or change a control and confirm
  **Overwrite settings.toml** (which replaces the broken file with your
  changes).
- **The user has forbidden this on this computer … Do not look for another way
  around it.** The path is inside a folder in **Files → Folders bots can't
  open**, the command is in **Commands → Commands bots can't run**, or the
  path is tinybots' own data folder. Remove the entry from the denied list to
  allow it again; tinybots' own data folder always stays closed to the file
  tools.
- **Files are turned off on this computer** or **Commands are turned off on
  this computer**. Turn on the matching switch in the tinybots window.
- **alias:/path is no longer supported. Use an absolute path or a ~/ path
  instead…** Use an absolute path such as `/Users/you/notes.txt` or a home path
  such as `~/notes.txt`.
- **command '\<name\>' was not found on PATH. Check that it is installed on
  this computer.** Install it, or open a new terminal and check the name.
- **command timed out after 10 minute(s) and was killed**. The command hit the
  default timeout; split the work or run a shorter command.
- **codex is not installed on this computer or not found on PATH. Install
  Codex CLI on this computer, then try again.** or **claude is not installed on
  this computer or not found on PATH. Install Claude Code on this computer,
  then try again.** Install the CLI on the Mac and make sure it is on PATH; the
  Codex and Claude cards must say **Found on this computer**.
- **codex is not signed in on this computer. Open a terminal and run `codex
  login`, then try again.** or **claude is not signed in on this computer.
  Open a terminal and run `claude` and sign in, then try again.** Sign in to
  that CLI yourself, then retry.

**Routines and connectors**

- **The shortest interval is 15 minutes.** or **every schedule must be at
  least 15 minutes**. Choose an interval of 15 minutes or more.
- **once schedule must be in the future**. Pick a later date and time.
- **bot already has 50 routines**. Delete or finish an active routine first.
  Finished one-off routines do not count.
- **This service is not supported yet.** The service asks for sign-in but
  offers neither the current client metadata method nor dynamic client
  registration. Choose **Access token** or **Custom header** if the service
  gives you one.
- **Sign in again to <host>.** The stored access can no longer be refreshed.
  Open the connector and press **Sign in again**.
- **The connector server refused the saved access token or header.** Check or
  replace the connector's token or header value.
- **The connector server could not be reached.** Check the public HTTPS
  address and that the server is online.
- **Connector call timed out after 60s.** The connector server took longer
  than the 60-second deadline.
- **connector address: address must be a public HTTPS address, not localhost or
  a private network**. Use a public HTTPS address.
- **Test and refresh tools before choosing an Off, Ask, or Allow policy.** Run
  **Test and refresh tools** first; the tool list appears after that.

For local problems, open **What they did today** on the Mac to see the latest
tool result. The full local log is
`~/Library/Application Support/tinybots/audit.jsonl`.
