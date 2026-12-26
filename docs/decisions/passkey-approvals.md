# Passkey-verified approvals

**25 December 2026 (Asia/Shanghai).**

Before this change, a signed-in device cookie was enough to allow anything a bot
asked for, and to add a passkey. Now the Hub allows an action only with
cryptographic proof that the owner used a passkey. The server checks it on every
approval.

## Decisions

- A passkey is part of onboarding. There is no skip.
- One account-wide **Require passkey** switch is stored in the Hub (default ON
  for new and migrated installs). When OFF, approvals and access-widening
  settings need only a signed-in active device and record `not_required`; ask
  cards, single-use grants, expiry, screen lock and deny lists stay unchanged.
  Adding/removing passkeys, signing out other devices, undoing a passkey change
  and turning the switch OFF always require a fresh passkey check (never a
  window or trusted key). Turning ON is free from any signed-in device if a
  passkey exists. `pnpm run deploy -- --reset-passkeys` sets it back to ON.
- Each device chooses how often approving asks: every time, once per 5 minutes
  (default), once per 15 minutes, or until restart or sign-out (trusted device).
- Allowing needs proof: allow once and always allow, from a chat card, the
  Deck's Inbox or anywhere else. Denying never does.
- Settings that widen access need the same proof (using the same per-device
  setting): setting a connector tool to Allow, adding a connector, turning a
  connector on for a bot, changing its address, sign-in kind, token or header,
  beginning OAuth sign-in, and making a computer pairing code. Tightening,
  renaming, testing, refreshing, signing out, deleting and model provider keys
  stay free. Secret cards that create, update or enable a connector prove the
  whole action in one prompt.
- A bot's change to its own soul is not an approval. It applies at once and the
  owner can undo it. See [deck-data.md](deck-data.md).
- Everything that touches passkeys needs a fresh passkey check, except creating
  the very first one and recovery through a setup link.
- Signing out any other device needs a fresh passkey check too. Signing out the
  device you are on is free.
- The last passkey cannot be removed. Add a replacement first.
- Every passkey change is shown on every signed-in device, with Undo.
- Whoever can deploy is the final authority. A separate deploy command removes
  every passkey and every sign-in, and lets one device start again.

## Protocol

All challenges are random (32 bytes), stored in the Hub, valid for two minutes
and deleted when first used, even when the answer is wrong. Each row also holds
the device that asked, the purpose, and the exact subject. The subject is always
read back from that row, never from the answer.

### Every time

1. The page hashes the arguments it is showing: SHA-256 over JSON with sorted
   keys. It sends that digest and the decision.
2. The Hub compares the digest with its stored arguments and creates a challenge
   for {approval id, decision, digest, device id}.
3. The passkey answers. The Hub verifies it and records the decision.

No temporary key exists in this mode.

### Once per 5 or 15 minutes, or until restart or sign-out

1. The page makes a P-256 key pair in WebCrypto. The private key is not
   extractable and lives in one variable in page memory. It is never stored, so
   a reload, closed tab or app restart ends it.
2. The Hub creates a challenge for {public key, window} with the purpose
   `approval-delegation`, for this device. It refuses a window that is not the
   device's saved setting.
3. The passkey answers. The Hub stores a delegation: public key, device,
   passkey, issue time, and expiry by the Hub's clock (at most 15 minutes for
   timed windows, or `NULL` for `"session"` / until restart or sign-out). To
   keep dead rows from reloads from piling up, each device keeps only its 10
   newest delegations.
4. Each approval in the window is signed with ECDSA P-256 and SHA-256 over this
   JSON array:

   ```json
   ["tinybots/approval-decision/v1", approvalId, decision, argumentsDigest, delegationId, deviceId]
   ```

   Access-widening setting changes in the same window use their own domain and
   a single-use Hub challenge (nonce), so neither signature can stand in for the
   other and each works once:

   ```json
   ["tinybots/access-change/v1", changeDigest, challenge, delegationId, deviceId]
   ```

   Secrets (tokens and header values) are never stored in clear or as a plain
   hash in the challenge row or logs; they are bound into `changeDigest` with
   an HMAC-SHA256 under a derived server key.

The setting is stored as `approval_window_mode` (`'timed'` or `'session'`)
alongside the numeric `approval_window_minutes`. When a device is set to
`"session"`, the legacy numeric column stays `0` so older clients that only read
minutes fail closed and ask every time. Old clients sending only numeric values
keep working.

A delegation ends at once on: sign-out or removal of the device, removal or undo
of the passkey that made it, changing the setting (including moving from
`"session"` to a timed choice), or a passkey reset. The Hub checks every one of
those in the deciding transaction, not only in the page. A Hub restart does
not end a trusted-device delegation.

The page forgets the key when a timed window ends, on sign-out, when a passkey
is removed and when the setting changes. The Hub tells each page which of its
windows are still open, so another tab drops its key too. A reload loses it as
well. Nothing breaks: the next approval asks for the passkey. Devices shows
**Trusted** on any device currently set to until restart or sign-out.

### The decision

One Hub transaction checks everything again and writes the result: the approval
is pending, not expired and its arguments are the ones that were checked; the
device is signed in; and the passkey or delegation still exists, is unexpired
and belongs to that device. Any failure changes nothing. An approval is decided
once, so a repeated request cannot allow a second thing.

The Hub records the device, the type of proof and the credential id.
Receipts say "Allowed once, from this Mac".

### Settings that widen access

The Hub guards every widening action inside the committing transaction,
comparing against its own stored state. Setting a value it already has needs no
proof; a PATCH that mixes a rename with a widening field needs proof as a whole.
Supplying a token or header value always needs proof so the endpoint cannot be
used as a secret-guessing oracle.

| Needs proof | Stays free |
| --- | --- |
| Set a connector tool to Allow | Set to Ask or Off |
| Add a connector | Delete it, rename it, test/refresh it (a free refresh can discover OAuth on a `none`-auth connector, but acquires no tokens and grants nothing) |
| Turn a connector on for a bot | Turn it off |
| Change its address, sign-in kind, token or header; begin OAuth sign-in | Sign out |
| Make a computer pairing code | Remove or rename a computer |
| Save or replace a connector secret via a secret card or Settings | Model provider keys, cancelling a request, deleting a secret |

Routines, soul, model providers and their keys, memory and a bot's computer
choice stay unchanged.

### Passkey changes

`HubStore.applyPasskeyChange` is the one guard. The challenge covers the exact
change: which new credential and key, which passkeys to remove and with which
device, which devices to sign out, or which window length. An approval window
never counts as this check.

| Case | What it needs |
| --- | --- |
| First passkey | A signed-in device. The Hub counts and inserts in one transaction, so two "first" passkeys cannot both get in |
| Another passkey | An existing passkey answers a challenge that names the new credential |
| Remove, alone or with a device | An existing passkey; at least one must remain |
| Sign out other devices | An existing passkey, not in its first day after a setup link, answers for exactly that list of devices |
| Change how often this device asks | An existing passkey, in either direction (including to or from until restart or sign-out) |
| Undo a change, which includes restoring a removed passkey | Another passkey than the one in question |
| Setup-link recovery | The one-time link. That device session may add one passkey within 15 minutes |
| Reset from the deploy computer | The one-time reset link, within 15 minutes of making it |

Reading the list, dismissing a notice and signing out this device are free. Signing out another
device is not, although it only takes access away: with it, one stolen session
could keep the owner out. "This device has no passkeys" is checked again when it
is removed, so one added meanwhile is never left behind unseen.

A credential id that is still in the removed list cannot be registered again.
Otherwise someone could take the id and block the Undo.

### Approvals from before passkeys

An allow given before this change has no proof, so it never runs. The Hub's
upgrade closes an "Allow once" only when it surely did not run: its connector has
not been used since, and it was allowed after the Hub began to record that (schema
v22). The others may have run, so their record stays as it is, and is closed only
if the bot still comes back for it. A closed card says
**Allowed before passkeys, so it didn’t run**, and the bot is told to ask again.

### Notices and undo

The Hub writes an event in the same transaction as the change: a passkey added,
removed or restored, or a sign-in with a setup link or an invite. It keeps the
time, the device and its label, the passkey name and whether a setup link was
used.

- Open pages hear `passkeys.changed` on the app socket and read the notices.
  Other devices see them on their next open. Each device dismisses its own.
- Web Push goes to every subscribed device. It names no device or passkey and
  only opens the app. Events are marked as announced in the Hub, so a restart
  does not skip one. Delivery is best effort; the notice in the app is the
  record.
- A device that signs in later sees the last seven days. Signing every device
  out does not hide what happened.
- Setting up an empty tinybots with no other device stays quiet.
- Setup-link sign-ins and the passkeys they added, the upgrade notice, and every
  removal that can still be undone always come first, however many changes came
  later. The rest may be cut short.
- Changes fold into one line only where no Undo is lost, for example "12 passkeys
  were added and removed again". That covers passkeys a device added and removed
  within a day. One that was kept longer has its own line when it is removed.
- A sign-in by invite has no Undo, only a way to **Sign-in & security**.
- If passkeys exist when the Hub is upgraded to this version, the owner sees one
  notice that lists them and says they can now approve. Before, they could only
  sign in, so an unknown one deserves a second look now.

Undo is a passkey change of its own, tied to one event.

| Undo of | Does |
| --- | --- |
| Added | Removes the passkey and every passkey it vouched for since, however far down, ends their approval windows, and signs out the devices that added them or signed in with them |
| Removed | Restores the same credential and public key, for up to seven days. A device removed with it stays signed out |
| Restored | Removes it again, with every passkey it vouched for and every device it signed in since it came back |
| Setup-link sign-in | Signs out that device |

Signing out a device this way also signs out every device it invited, directly
or through others, and cancels their unused invites. The Hub records who
invited whom, and which passkey vouched for which.

- The app first names every passkey that goes and every device that is signed
  out. The request carries that list. What was added since and hangs from
  something on it goes too, without a new look: vouched for by a listed passkey,
  signed in with one, or invited by a listed device. So nobody can hold up an
  undo by adding more. The Hub answers `passkey_undo_changed` when a listed item
  is gone, when something else appeared, or when this device would be signed out
  and the list did not say so.
- The passkey that confirms an undo always stays, even when it is in the chain,
  and so do the devices only it let in. Passkeys from before the undone one are
  never touched.
- The passkey in question can never confirm its own undo. If no other passkey
  exists, the app says so and points to the reset command.
- An undo happens once. If two devices press it together, the second changes
  nothing and also gets a success.
- A removed passkey moves to a separate table, so no sign-in or approval check
  can find it.
- Undoing the last usable passkey is refused like removing it.

**The first day after a setup link.** For 24 hours, a passkey added through
recovery cannot remove passkeys from before that recovery, undo their arrival or
return, or sign out any other device. Passkeys it vouches for or restores carry
the same hold. It can sign in and approve as normal.

### Require passkey switch

The Hub alone decides via `HubStore.isPasskeyRequired()`, reading
`hub_settings.require_passkey` (missing = ON) inside the committing transaction
of every approval and access-widening change. A flip to ON between `begin` and
`commit` is refused with `passkey_proof_required` / `approval_proof_required`
and changes nothing.

Turning the switch OFF uses its own single-use challenge purpose
(`passkey-setting`) bound to `{ setting: "require-passkey", newValue: false }`,
the device and expiry. A proof for any other purpose or a delegation/window key
is refused. Turning OFF ends all open approval delegations and hides lock lines
and the per-device frequency picker (keeping its saved value). Every toggle
records a `passkey_events` notice (`require-passkey-off` / `require-passkey-on`)
and broadcasts `passkeys.changed` so every open device updates live.

### Reset from the deploy computer

The hold protects whichever passkey is older. When the older one is the thief's,
no passkey can settle it, so the owner needs a way that does not depend on one:

```sh
pnpm run deploy -- --reset-passkeys
```

1. The command asks the owner to type `reset passkeys`. It stores one Worker
   secret, `PASSKEY_RESET_CODE`: the hash of a new code and the time it expires,
   15 minutes later by the server's clock. It prints the link. It builds and
   deploys nothing.
2. Opening the link shows what it will do. The code is after the `#`, so it is
   not in any request or log until the owner presses the button. Loading or
   previewing the page changes nothing.
3. The button spends the code. One Hub transaction removes every passkey,
   approval window and restorable passkey, signs out every device, deletes
   unused invites and open challenges, spends the current setup link, and signs
   in this device. The next screen is **Add your passkey**, with no hold.
4. The same transaction ends what a thief may have left half done: unused
   computer pairing codes (which now also need a passkey to create), unfinished
   connector and ChatGPT sign-ins, and actions that were allowed but did not run
   yet. The card says **Passkeys were reset, so it didn’t run**, and the bot is
   told to ask again. An "Always allow" among them goes back to Ask, unless the
   tool was turned off since. A connector that was renewing its sign-in at that
   moment may ask to sign in again.

Bots, chats, settings, memories, connectors and paired computers stay. So do
approvals that still wait: they need a new passkey anyway.

The Hub checks the expiry itself and refuses a time further away than 15 minutes
plus a minute for clock differences. It remembers the expiry of the last used
code and refuses any code that ends no later, so a server that still has an older
secret cannot take an old link. A wrong, used or expired code gets the same
answer, and tries are rate limited. A new secret can take a few seconds to reach
every server, so the page says that and offers to reload. A reset code is not a
setup code, and the other way around.

A setup link made with `--new-bootstrap` still carries the 24-hour hold. Two
resets at once cannot both keep someone in: the later one removes everything the
earlier one let in.

## Checked against WebAuthn

Compared with [Web Authentication Level 3](https://www.w3.org/TR/webauthn-3/)
§7.2 (verifying an assertion) and §13.4.3 (challenges):

- Challenges are random, made by the server and single use.
- `type`, `challenge`, `origin` and the RP ID hash must match. RP ID and origin
  come from `PUBLIC_HOST`, never from request headers. `crossOrigin: true` is
  refused, when adding a passkey too.
- User presence and user verification are both required.
- A returned user handle must be the owner's.
- The signature counter must grow when either side is not zero. It is compared
  again and saved in the transaction that uses the assertion, sign-in included.
- The backup flags are checked for consistency by the server library.
- Attestation is `none`, so the Hub cannot tell a hardware authenticator from
  software. This is why a new passkey needs an existing one to vouch for it.

The delegated key is not part of WebAuthn. The passkey signs a random challenge
which the Hub has tied to that key.

## Threat model

| Threat | Result |
| --- | --- |
| Stolen device cookie | Can read, chat, deny and tighten settings. Cannot answer a card with Allow, widen access in settings (connectors, tool Allow, OAuth sign-in, pairing codes), change passkeys or sign out other devices. If the owner has no passkey yet, it can add the first one |
| Replayed or altered request | Refused: single-use challenges, one decision per approval, and signatures tied to the approval, decision and arguments |
| Arguments changed after the owner looked | Refused with "This changed while you were looking" |
| Browser storage copied from disk | Holds no approval key |
| Lost device | Removing it ends its session and its windows at once. Remove its passkeys too |
| Stolen setup link | It can sign in, add one passkey and approve. Every other device is told, and has a day in which its older passkeys cannot be removed and no device can be signed out by the new one. Undo removes the new passkey and all it vouched for, and signs out the devices behind them and all they invited |
| A thief's passkey vouches for more passkeys | Undoing the first one takes them all, down the chain, and names them before the owner agrees |
| Something half done before a reset: a pairing code, a connector sign-in, an allowed action | Ended by the reset |
| A thief adds the first passkey, or recovers before the owner does | The owner's newer passkey is the one on hold, so passkeys cannot settle it. The reset command does |
| Stolen reset link | Useful for 15 minutes and once. Whoever confirms it is the only one signed in. The owner notices, being signed out, and makes another |
| Notices buried under many changes | Setup-link notices, the upgrade notice and removals that can be undone stay first, and changes with nothing left to undo fold into one line |
| Passkey added or removed behind the owner's back | Shown on every signed-in device, with Undo |
| Tampered page settings | No effect. The window setting is saved in the Hub and tied to the passkey challenge |

### What this does not stop

- **An open window is trust in that page.** Until it ends, someone using that
  unlocked page, or a script injected into it, can approve and make access
  changes. With **Until restart or sign-out**, that trust has no time limit until
  the tab reloads, closes, signs out or the setting/passkey changes. A
  non-extractable key cannot be copied, but it can be used where it is. "Every
  time" removes the window.
- **An injected script can also lie.** It could show one action and ask for the
  passkey on another. The system prompt names only the site. The content
  security policy and the sandbox for artifacts are the defence here.
- **Whoever controls the Cloudflare account controls the Hub.** They can deploy
  other code, make a setup link or make a reset link. Protect that account and
  the computers that can deploy to it.
- **A bot with command access on a computer that can deploy** could run the
  recovery or reset command itself. There are no default deny rules for deploy or
  recovery commands; the owner declined them. Add your own on that computer if
  this matters to you.
- **A notice nobody reads.** After 24 hours a passkey from a stolen setup link
  can remove the older ones. After seven days a removed passkey cannot come
  back.
- **Undo needs another passkey.** With only one, or after a domain change that
  broke the older ones, the way back is the reset command.
- **A reset leaves paired computers and settings as they are.** After a thief had
  access, look through **Computers**, connectors and "Always allow" choices too.
- **A passkey removed on its first day, by the device that added it,** folds into
  one line with others like it. That line can sign the device out, but not bring
  the passkey back.
- **Undo does not take back approvals.** What a bot was allowed to do in the
  meantime is done. "Always allow" choices stay until you change them.
- **A stolen cookie can get in the way on its own device.** Each device keeps
  ten open passkey prompts. A thief using the same cookie can ask for ten more,
  so the owner's prompt on that one device fails. Other devices are not
  affected. Sign that device out from another one.
