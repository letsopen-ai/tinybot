# Passkey-verified approvals

**25 December 2026 (Asia/Shanghai).**

Before this change, a signed-in device cookie was enough to allow anything a bot
asked for, and to add a passkey. Now the Hub allows an action only with
cryptographic proof that the owner used a passkey. The server checks it on every
approval.

## Decisions

- A passkey is part of onboarding. There is no skip.
- Each device chooses how often approving asks: every time, once per 5 minutes
  (default) or once per 15 minutes.
- Allowing needs proof: allow once and always allow, from a chat card, the
  Deck's Inbox or anywhere else. Denying never does.
- A bot's change to its own soul is not an approval. It applies at once and the
  owner can undo it. See [deck-data.md](deck-data.md).
- Everything that touches passkeys needs a fresh passkey check, except creating
  the very first one and recovery through a setup link.
- Signing out any other device needs a fresh passkey check too. Signing out the
  device you are on is free.
- The last passkey cannot be removed. Add a replacement first.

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

### Once per 5 or 15 minutes

1. The page makes a P-256 key pair in WebCrypto. The private key is not
   extractable and lives in one variable in page memory.
2. The Hub creates a challenge for {public key, window length} with the purpose
   `approval-delegation`, for this device. It refuses a length that is not the
   device's saved setting.
3. The passkey answers. The Hub stores a delegation: public key, device,
   passkey, issue time and expiry by the Hub's clock, never above 15 minutes.
4. Each approval in the window is signed with ECDSA P-256 and SHA-256 over this
   JSON array:

   ```json
   ["tinybots/approval-decision/v1", approvalId, decision, argumentsDigest, delegationId, deviceId]
   ```

The page forgets the key when the window ends, on sign-out, when a passkey is
removed and when the setting changes. The Hub tells each page which of its
windows are still open, so another tab drops its key too. A reload loses it as
well. Nothing breaks: the next approval asks for the passkey.

### The decision

One Hub transaction checks everything again and writes the result: the approval
is pending, not expired and its arguments are the ones that were checked; the
device is signed in; and the passkey or delegation still exists, is unexpired
and belongs to that device. Any failure changes nothing. An approval is decided
once, so a repeated request cannot allow a second thing.

The Hub records the device, the type of proof and the credential id.
Receipts say "Allowed once, from this Mac".

### Passkey changes

`HubStore.applyPasskeyChange` is the one guard. The challenge covers the exact
change: which new credential and key, which passkeys to remove and with which
device, which devices to sign out, or which window length. An approval window never counts as this check.

| Case | What it needs |
| --- | --- |
| First passkey | A signed-in device. The Hub counts and inserts in one transaction, so two "first" passkeys cannot both get in |
| Another passkey | An existing passkey answers a challenge that names the new credential |
| Remove, alone or with a device | An existing passkey; at least one must remain |
| Sign out other devices | An existing passkey answers for exactly that list of devices |
| Change how often this device asks | An existing passkey, in either direction |
| Setup-link recovery | The one-time link. That device session may add one passkey within 15 minutes |

Reading the list and signing out this device are free. Signing out another
device is not, although it only takes access away: with it, one stolen session
could keep the owner out. "This device has no passkeys" is checked again when it
is removed, so one added meanwhile is never left behind unseen.

### Approvals from before passkeys

An allow given before this change has no proof, so it never runs. The Hub's
upgrade closes an "Allow once" only when it surely did not run: its connector has
not been used since, and it was allowed after the Hub began to record that (schema
v22). The others may have run, so their record stays as it is, and is closed only
if the bot still comes back for it. A closed card says
**Allowed before passkeys, so it didn’t run**, and the bot is told to ask again.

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
| Stolen device cookie | Can read, chat and deny. Cannot answer a card with Allow, change passkeys or sign out other devices. It can still widen access in settings; see below. If the owner has no passkey yet, it can add the first one |
| Replayed or altered request | Refused: single-use challenges, one decision per approval, and signatures tied to the approval, decision and arguments |
| Arguments changed after the owner looked | Refused with "This changed while you were looking" |
| Browser storage copied from disk | Holds no approval key |
| Lost device | Removing it ends its session and its windows at once. Remove its passkeys too |
| Tampered page settings | No effect. The window length is saved in the Hub and tied to the passkey challenge |

### What this does not stop

- **An open window is trust in that page.** Until it ends, someone using that
  unlocked page, or a script injected into it, can approve. A non-extractable
  key cannot be copied, but it can be used where it is. "Every time" removes the
  window.
- **An injected script can also lie.** It could show one action and ask for the
  passkey on another. The system prompt names only the site. The content
  security policy and the sandbox for artifacts are the defence here.
- **Whoever controls the Cloudflare account controls the Hub.** They can deploy
  other code or make a setup link. A setup link adds a passkey.
- **A bot with command access on a computer that can deploy** could run the
  recovery command itself. There are no default deny rules for deploy or
  recovery commands; the owner declined them. Add your own on that computer if
  this matters to you.
- **A stolen cookie can get in the way on its own device.** Each device keeps
  ten open passkey prompts. A thief using the same cookie can ask for ten more,
  so the owner's prompt on that one device fails. Other devices are not
  affected. Sign that device out from another one.
- **Settings that widen access** still need only a signed-in device. Setting a
  connector tool to Allow has the same effect as "Always allow" on a card, but
  asks for no passkey. This is a known gap, left for a separate decision.
