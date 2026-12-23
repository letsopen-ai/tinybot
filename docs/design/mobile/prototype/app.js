(() => {
  const A = window.ASSETS;
  const asset = (p) => A[p];

  const SVG = {
    down: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
    right: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
    back: '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>',
    x: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    plus: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    up: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12l5 5L20 6"/></svg>',
    more: '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01"/></svg>',
    chat: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.6 11.6A9.6 9.6 0 0 1 8.4 20.5L3 22l1.4-5A9.6 9.6 0 1 1 21.6 11.6ZM8 10h8m-8 4h5"/></svg>',
  };

  const icon = (name, tone = "light", cls = "") =>
    `<img class="cicon ${cls}" src="${asset(`icons/chrome-${tone}/${name}.webp`)}" alt="" aria-hidden="true">`;
  const deckSrc = (tone = "light") => asset(tone === "dark" ? "deck-dark.webp" : "deck.webp");
  const esc = (value) =>
    String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  const BOTS = {
    pip: {
      id: "pip", name: "Pip", role: "Project helper",
      accent: "#05CA47", on: "#0A110C",
      avatar: "avatars/emerald-green.webp", cutout: null,
      tile: "#05CA47", mast: "#05CA47", mastInk: "#0A110C",
    },
    sunny: {
      id: "sunny", name: "Sunny", role: "Travel helper",
      accent: "#F6A35D", on: "#1D2228",
      avatar: "avatars/apricot-orange.webp", cutout: null,
      tile: "#F6A35D", mast: "#F6A35D", mastInk: "#1D2228",
    },
    blossom: {
      id: "blossom", name: "Blossom", role: "Design buddy",
      accent: "#FF5FA2", on: "#1B0D14",
      avatar: "avatars/blossom-pink.webp", cutout: "blossom-solo.webp",
      tile: "#FFD1E4", mast: "#FFD1E4", mastInk: "#1B0D14",
    },
    nox: {
      id: "nox", name: "Nox", role: "Night helper",
      accent: "#1D2228", on: "#FFFFFF",
      avatar: "avatars/obsidian-black.webp", cutout: "obsidian-hero.webp",
      tile: "#E8BE47", mast: "#E8BE47", mastInk: "#1D2228",
    },
  };
  const BOT_ORDER = ["pip", "sunny", "blossom", "nox"];

  const BASE_CHATS = {
    pip: [
      {
        id: "project", title: "Project notes", preview: "Shared work folder",
        messages: [
          { role: "user", text: "Where did I leave the project notes?" },
          {
            role: "assistant",
            text: "You keep your project notes in the shared work folder. I can look for the latest draft.",
            card: {
              title: "Shared work folder",
              body: "The latest drafts and design assets live in the shared Projects folder.",
              action: "Open shared folder",
            },
          },
        ],
        memory: "Remembered: Use Markdown for project notes.",
      },
      {
        id: "weekly", title: "Weekly report", preview: "Next week’s milestones",
        messages: [
          { role: "user", text: "What still needs to go in my weekly report?" },
          { role: "assistant", text: "You’ve covered the launch and the design review. Add next week’s milestones before you share it." },
        ],
      },
    ],
    sunny: [
      {
        id: "tokyo", title: "Tokyo flight", preview: "Check-in is open",
        messages: [
          { role: "user", text: "Can you find my flight to Tokyo tomorrow?" },
          { role: "assistant", text: "You’re flying nonstop to Haneda. Check-in is open." },
        ],
      },
      {
        id: "kyoto", title: "Hotel in Kyoto", preview: "Ten-minute walk",
        messages: [
          { role: "user", text: "How far is my hotel from Kyoto Station?" },
          { role: "assistant", text: "It’s a ten-minute walk from the central exit. The hotel can hold your bags until check-in at 3 PM." },
        ],
      },
      {
        id: "passport", title: "Passport renewal", preview: "Travel folder",
        messages: [
          { role: "user", text: "Where did I save my passport renewal receipt?" },
          { role: "assistant", text: "It’s in the Travel folder on your MacBook Pro, under Receipts." },
        ],
      },
    ],
    blossom: [
      {
        id: "poster", title: "Launch poster", preview: "Bold type, bigger plush",
        messages: [
          { role: "user", text: "Make the launch poster louder." },
          {
            role: "assistant",
            text: "Bold type, bigger plush, one pink block. Want three options?",
            card: {
              title: "Shared work folder",
              body: "Drafts and exports live in the shared Projects folder.",
              action: "Open shared folder",
            },
          },
        ],
        memory: "Remembered: One bold block per layout.",
      },
      {
        id: "palette", title: "Color pass", preview: "Pink on Ink",
        messages: [
          { role: "user", text: "Which pink for the buttons?" },
          { role: "assistant", text: "Blossom pink on Ink. It pops and stays readable." },
        ],
      },
    ],
    nox: [
      {
        id: "tonight", title: "Tomorrow’s plan", preview: "Two things, then quiet",
        messages: [
          { role: "user", text: "What’s on for tomorrow?" },
          {
            role: "assistant",
            text: "Two things: the 9:00 review and the afternoon deep work block. I’ll keep the rest quiet.",
            card: {
              title: "Shared work folder",
              body: "The review notes are in the shared Projects folder.",
              action: "Open shared folder",
            },
          },
        ],
        memory: "Remembered: Keep mornings light.",
      },
      {
        id: "reading", title: "Reading list", preview: "Three unread",
        messages: [
          { role: "user", text: "Add one more to my reading list." },
          { role: "assistant", text: "Added The Design of Everyday Things. You have three unread." },
        ],
      },
    ],
  };
  const DATA = JSON.parse(JSON.stringify(BASE_CHATS));

  const DEFAULTS = {
    a: { bot: "pip", chat: "project" },
    b: { bot: "blossom", chat: "poster" },
    c: { bot: "nox", chat: "tonight" },
  };
  const CHIPS_BY_DIR = {
    a: [
      ["collapsed", "折叠"], ["expanded", "展开"], ["mid", "过渡"], ["switchchat", "滑切"],
      ["switchbot", "切 Bot"], ["jump", "Jump to"], ["deck", "Deck"], ["botsettings", "Bots"],
      ["settings", "Settings"], ["keyboard", "键盘"],
    ],
    b: [
      ["chat", "主聊天"], ["chats", "切聊天"], ["bots", "切 Bot"], ["more", "入口"],
      ["deck", "Deck"], ["botsettings", "Bots"], ["settings", "Settings"], ["keyboard", "键盘"],
    ],
    c: [
      ["chat", "主聊天"], ["chats", "切聊天"], ["bots", "切 Bot"], ["more", "入口"],
      ["deck", "Deck"], ["botsettings", "Bots"], ["settings", "Settings"], ["keyboard", "键盘"],
    ],
  };
  const CHIP_LABELS = CHIPS_BY_DIR.b.map(([, label]) => label);
  const CHIP_KEYS = CHIPS_BY_DIR.b.map(([key]) => key);

  function baseState(dir) {
    const d = DEFAULTS[dir];
    return {
      dir,
      chip: "chat",
      screen: "chat",
      overlay: null,
      switchTab: "chats",
      activeBot: d.bot,
      activeChat: d.chat,
      keyboard: false,
      settingsScope: "hub",
      expandedBot: d.bot,
      machineAuto: true,
      draft: "",
      toast: null,
      pendingFocus: false,
      scrollBottom: false,
      theme: dir === "a" ? "light" : dir === "b" ? "dark" : "light",
      headerExpanded: false,
      mid: false,
      expandFocus: null,
      animate: null,
      suppressClickUntil: 0,
    };
  }

  function presetState(dir, key) {
    const d = DEFAULTS[dir];
    const s = baseState(dir);
    s.chip = key;
    if (dir === "a") {
      const chats = DATA[d.bot];
      if (key === "collapsed" || key === "chat") {
        s.headerExpanded = false;
      } else if (key === "expanded") {
        s.headerExpanded = true;
      } else if (key === "mid") {
        s.headerExpanded = true;
        s.mid = true;
      } else if (key === "switchchat" || key === "chats") {
        s.activeChat = (chats[1] ?? chats[0]).id;
      } else if (key === "switchbot" || key === "bots") {
        s.headerExpanded = true;
      } else if (key === "jump" || key === "more") {
        s.overlay = "more";
      } else if (key === "deck") {
        s.screen = "deck";
      } else if (key === "botsettings") {
        s.screen = "bots";
        s.expandedBot = d.bot;
      } else if (key === "settings") {
        s.screen = "settings";
      } else if (key === "keyboard") {
        s.keyboard = true;
        s.pendingFocus = true;
      }
      return s;
    }
    if (key === "chats") {
      s.overlay = dir === "b" ? "switcher" : "chats";
      s.switchTab = "chats";
    } else if (key === "bots") {
      if (dir === "b") {
        s.overlay = "switcher";
        s.switchTab = "bots";
      } else {
        s.overlay = "bots";
      }
    } else if (key === "more") {
      s.overlay = "more";
    } else if (key === "deck") {
      s.screen = "deck";
    } else if (key === "botsettings") {
      s.screen = "bots";
      s.expandedBot = d.bot;
    } else if (key === "settings") {
      s.screen = "settings";
    } else if (key === "keyboard") {
      s.keyboard = true;
      s.pendingFocus = true;
    }
    return s;
  }

  const states = {};
  const pendingTimers = {};

  function activeChatObj(s) {
    const list = DATA[s.activeBot];
    return list.find((c) => c.id === s.activeChat) ?? list[0];
  }

  function toastMarkup(s) {
    return s.toast ? `<div class="toast">${esc(s.toast)}</div>` : "";
  }

  function statusBar() {
    return `<div class="ios-status">
      <span>9:41</span>
      <div class="ios-status-icons">
        <div class="ios-signal"><i style="height:4px"></i><i style="height:6px"></i><i style="height:9px"></i><i style="height:11px"></i></div>
        <svg width="16" height="12" viewBox="0 0 16 12" fill="none"><path d="M8 11.5a1 1 0 100-2 1 1 0 000 2z" fill="currentColor"/><path d="M3 7.5a7 7 0 0110 0" stroke="currentColor" stroke-width="1.3" fill="none" stroke-linecap="round"/><path d="M1 4.5a11 11 0 0114 0" stroke="currentColor" stroke-width="1.3" fill="none" stroke-linecap="round" opacity=".7"/></svg>
        <div class="ios-battery"><i></i></div>
      </div>
    </div>`;
  }

  function keyboardMarkup() {
    const rows = [
      ["q","w","e","r","t","y","u","i","o","p"],
      ["a","s","d","f","g","h","j","k","l"],
      ["z","x","c","v","b","n","m"],
    ];
    return `<div class="kb" aria-hidden="true">
      ${rows.map((row) => `<div class="kb-row">${row.map((k) => `<span class="kb-key">${k}</span>`).join("")}</div>`).join("")}
      <div class="kb-row">
        <span class="kb-key wide">123</span>
        <span class="kb-key space">space</span>
        <button class="kb-key go" data-action="done-keyboard" aria-label="Close keyboard">Done</button>
      </div>
    </div>`;
  }

  function readyChips(bot, extra = "") {
    return `<div class="a-hero-chips"><span class="chip">Ready</span><span class="chip">${extra || `${DATA[bot.id].length} chats`}</span></div>`;
  }

  function headerKicker(tone, label) {
    return `<div class="kicker"><img src="${deckSrc(tone)}" alt="">${esc(label)}</div>`;
  }

  /* ---------------------------------------------------------------
     Message block
  --------------------------------------------------------------- */
  function messageMarkup(dir, bot, chat, opts = {}) {
    const tone = opts.tone || (dir === "b" ? "dark" : "light");
    const msgs = chat.messages;
    const items = msgs.map((m) => {
      if (m.role === "user") {
        return `<div class="msg user"><div class="bubble user">${esc(m.text)}</div></div>`;
      }
      const card = m.card
        ? `<div class="rich-card">
            <div class="rc-head">${icon("files", tone)}<b>${esc(m.card.title)}</b></div>
            <p>${esc(m.card.body)}</p>
            <button type="button" data-action="toast" data-toast="Opening shared folder">${esc(m.card.action)} ${SVG.right}</button>
          </div>`
        : "";
      return `<div class="msg"><div class="bubble bot">${esc(m.text)}${card}</div></div>`;
    }).join("");
    const memory = chat.memory && !opts.hideMemory
      ? `<div class="memory-pill">${icon("memory", tone)}<span>${esc(chat.memory)}</span><button type="button" data-action="toast" data-toast="Memory undone">Undo</button></div>`
      : "";
    return `<div class="msg-date">Today</div><div class="msgs">${items}${memory}</div>`;
  }

  /* ---------------------------------------------------------------
     DIRECTION A
  --------------------------------------------------------------- */
  function aSlimHeader(s, bot, chats, chat, opts = {}) {
    const kb = !!opts.kb;
    const expanded = !kb && s.headerExpanded;
    const dots = chats.length <= 4
      ? `<span class="a-slim-dots" aria-hidden="true">${chats.map((c) => `<i class="a-slim-dot ${c.id === chat.id ? "active" : ""}"></i>`).join("")}</span>`
      : "";
    return `<header class="a-slim ${kb ? "is-kb" : ""} ${expanded ? "is-expanded" : ""}">
      <button class="a-slim-avatar" data-action="expand-bots" aria-label="Switch bot — open bot strip" style="background:${bot.tile}">
        <img src="${asset(bot.avatar)}" alt="">
      </button>
      <button class="a-slim-main" data-action="toggle-expand" aria-label="${expanded ? "Collapse header" : "Expand header"}" aria-expanded="${expanded}">
        <span class="a-slim-names">
          <span class="a-slim-bot">${esc(bot.name)}</span>
          <span class="a-slim-chat">${esc(chat.title)}${dots}</span>
        </span>
        <span class="a-slim-chev ${expanded ? "up" : ""}">${SVG.down}</span>
      </button>
      <button class="a-slim-jump" data-action="open-more" aria-label="Jump to Deck, Bots, Settings">
        ${SVG.more}<span>Jump to</span>
      </button>
    </header>`;
  }

  function aStrip(s, bot) {
    return `<div class="a-strip">${BOT_ORDER.map((id) => {
      const b = BOTS[id];
      const art = b.cutout
        ? `<img class="cut" src="${asset(b.cutout)}" alt="" aria-hidden="true">`
        : `<img class="avatar" src="${asset(b.avatar)}" alt="" aria-hidden="true">`;
      return `<button class="a-bot-wrap ${id === bot.id ? "active" : ""}" data-action="pick-bot" data-bot="${id}" aria-label="Switch to ${b.name}">
        <span class="a-bot-tile ${id === bot.id ? "active" : ""}" style="background:${b.tile}">${art}</span>
        <span class="a-bot-name">${b.name}</span>
      </button>`;
    }).join("")}</div>`;
  }

  function aSessions(s, chats, chat) {
    return `<div class="a-sessions">
      ${chats.map((c) => `<button class="a-session-chip ${c.id === chat.id ? "active" : ""}" data-action="pick-chat" data-chat="${c.id}">${esc(c.title)}${c.id === chat.id ? SVG.check : ""}</button>`).join("")}
      <button class="a-session-chip new" data-action="new-chat">${SVG.plus} New chat</button>
    </div>`;
  }

  function aExpandRegion(s, bot, chats, chat) {
    return `<div class="a-expand-region ${s.mid ? "is-mid" : ""}">
      ${aStrip(s, bot)}
      ${aSessions(s, chats, chat)}
    </div>`;
  }

  function compose(dir, bot, s, kb = false) {
    if (dir === "a") {
      return `<div class="a-compose ${kb ? "kb-open" : ""}">
        <input data-dir="a" aria-label="Message ${esc(bot.name)}" placeholder="Message ${esc(bot.name)}…" value="${esc(s.draft)}" autocomplete="off">
        <button class="a-send" data-action="send" aria-label="Send">${SVG.up}</button>
      </div>`;
    }
    if (dir === "b") {
      return `<div class="b-compose">
        <input data-dir="b" aria-label="Message ${esc(bot.name)}" placeholder="Message ${esc(bot.name)}…" value="${esc(s.draft)}" autocomplete="off">
        <button class="b-send" data-action="send" aria-label="Send">${SVG.up}</button>
      </div>`;
    }
    return `<div class="c-compose">
      <input data-dir="c" aria-label="Message ${esc(bot.name)}" placeholder="Message ${esc(bot.name)}…" value="${esc(s.draft)}" autocomplete="off">
      <button class="c-send" data-action="send" aria-label="Send">${SVG.up}</button>
    </div>`;
  }

  function aChat(s, bot, chats, chat) {
    const tone = s.theme === "dark" ? "dark" : "light";
    return `${aSlimHeader(s, bot, chats, chat)}
      ${s.headerExpanded ? aExpandRegion(s, bot, chats, chat) : ""}
      <div class="a-thread scroll swipe-area" data-thread="a">${messageMarkup("a", bot, chat, { tone })}</div>
      ${compose("a", bot, s)}`;
  }

  function aChatKB(s, bot, chats, chat) {
    const tone = s.theme === "dark" ? "dark" : "light";
    return `${aSlimHeader(s, bot, chats, chat, { kb: true })}
      <div class="a-thread scroll" data-thread="a">${messageMarkup("a", bot, chat, { tone, hideMemory: true })}</div>
      ${compose("a", bot, s, true)}
      ${keyboardMarkup()}`;
  }

  function aJumpSheet(s, bot) {
    const tone = s.theme === "dark" ? "dark" : "light";
    return `<div class="scrim" data-action="close-overlay"></div>
      <section class="a-sheet" aria-label="Jump to">
        <div class="a-sheet-handle"></div>
        <div class="a-sheet-head"><h2>Jump to</h2><button class="a-sheet-close" data-action="close-overlay" aria-label="Close">${SVG.x}</button></div>
        <div class="a-sheet-scroll">
          <button class="a-sheet-row hot" data-action="go-deck"><img class="cicon" src="${deckSrc(tone)}" alt=""><span class="grow">Deck<small>${esc(bot.name)}’s home</small></span>${SVG.right}</button>
          <button class="a-sheet-row" data-action="go-bots">${icon("bots", tone)}<span class="grow">Bots<small>Shared memory & settings</small></span>${SVG.right}</button>
          <button class="a-sheet-row" data-action="go-settings">${icon("settings", tone)}<span class="grow">Settings<small>Providers & devices</small></span>${SVG.right}</button>
          <button class="a-sheet-row" data-action="toast" data-toast="Routines">${icon("routines", tone)}<span class="grow">Routines</span>${SVG.right}</button>
          <button class="a-sheet-row" data-action="toast" data-toast="Computers">${icon("computers", tone)}<span class="grow">Computers</span>${SVG.right}</button>
        </div>
      </section>`;
  }

  function aSubbar(title, opts = {}) {
    const tone = opts.tone || "light";
    return `<div class="a-subbar">
      <button class="back" data-action="go-chat" aria-label="Back">${SVG.back}</button>
      <div class="a-subbar-title">${opts.deck ? `<img src="${deckSrc(tone)}" alt="">` : opts.icon ? icon(opts.icon, tone) : ""}${esc(title)}</div>
    </div>`;
  }

  function aDeck(s, bot) {
    const tone = s.theme === "dark" ? "dark" : "light";
    const chats = DATA[bot.id];
    const heroBg = bot.id === "blossom" ? "#FFD1E4" : bot.id === "nox" ? "#E8BE47" : bot.accent;
    const heroInk = bot.id === "sunny" ? "#1D2228" : bot.id === "mint" ? "#0A110C" : bot.id === "pip" ? "#0A110C" : "#1B0D14";
    const art = bot.cutout
      ? `<img class="cut" src="${asset(bot.cutout)}" alt="">`
      : `<img src="${asset(bot.avatar)}" alt="">`;
    return `<div class="a-subpage">
      ${aSubbar("Deck", { deck: true, tone })}
      <div class="scroll a-subscroll">
        <section class="a-hero" style="background:${heroBg};color:${heroInk}">
          ${headerKicker("light", `${bot.name}’s Deck`)}
          <div class="a-hero-main">
            <div class="a-hero-art">${art}</div>
            <div><h1>${esc(bot.name)}</h1><p>${esc(bot.role)}</p></div>
          </div>
          <div class="a-hero-chips"><span class="chip">Ready</span><span class="chip">${chats.length} chats</span><span class="chip">${s.machineAuto ? "Auto" : "MacBook Pro"}</span></div>
        </section>
        <section class="a-card">
          <h3>Inbox <small>1 waiting</small></h3>
          <div class="a-inbox-item">
            <span class="kicker">Approval</span>
            <b>Move the draft to Shared?</b>
            <div class="a-inbox-actions"><button class="primary" data-action="toast" data-toast="Approved">Approve</button><button data-action="toast" data-toast="Opening chat">View</button></div>
          </div>
        </section>
        <section class="a-card">
          <h3>Computers</h3>
          <button class="a-radio-row ${s.machineAuto ? "selected" : ""}" data-action="pick-machine" data-auto="1"><span class="a-radio-dot"></span><span class="grow">Let ${esc(bot.name)} choose</span></button>
          <button class="a-radio-row ${!s.machineAuto ? "selected" : ""}" data-action="pick-machine" data-auto="0"><span class="a-radio-dot"></span><span class="grow">MacBook Pro</span><small>Online</small></button>
        </section>
        <section class="a-card">
          <h3>Chats</h3>
          ${chats.map((c) => `<button class="a-chat-row ${c.id === s.activeChat ? "active" : ""}" data-action="open-chat" data-chat="${c.id}">${icon("chat", tone)}<span class="grow">${esc(c.title)}<small>${esc(c.preview)}</small></span>${SVG.right}</button>`).join("")}
        </section>
        <button class="a-settings-cta" data-action="go-bots">${icon("settings", tone)}<span class="grow"><b>Bot settings</b><small>${esc(bot.name)} · Identity, Model, Access</small></span>${SVG.right}</button>
      </div>
    </div>`;
  }

  function aBots(s) {
    const tone = s.theme === "dark" ? "dark" : "light";
    const items = [
      ["chat", "Identity"], ["model", "Model"], ["memory", "Memory"],
      ["permissions", "Access"], ["routines", "Routines"], ["usage", "Run limits"],
    ];
    return `<div class="a-subpage">
      ${aSubbar("Bots", { icon: "bots", tone })}
      <div class="scroll a-subscroll">
        <button class="a-shared" data-action="toast" data-toast="Shared memory">
          ${icon("memory", tone)}
          <span class="grow"><b>Shared memory</b><small>All bots · 1 note</small></span>
          <span class="a-count">1</span>${SVG.right}
        </button>
        <div class="a-section-label">Your bots</div>
        ${BOT_ORDER.map((id) => {
          const b = BOTS[id];
          const expanded = s.expandedBot === id;
          return `<div class="a-botcard ${expanded ? "expanded" : ""}">
            <button class="a-botcard-head" data-action="toggle-bot" data-bot="${id}">
              <img class="avatar" src="${asset(b.avatar)}" alt="">
              <span class="grow"><b>${esc(b.name)}</b><small>${esc(b.role)}</small></span>
              ${SVG.down}
            </button>
            ${expanded ? `<div class="a-subgrid">${items.map(([ic, label], i) => `<button class="a-subitem ${i === 0 ? "active" : ""}" style="${i === 0 ? `background:${b.accent};color:${b.on}` : ""}" data-action="toast" data-toast="${label}">${icon(ic, tone)}<span>${label}</span></button>`).join("")}</div>` : ""}
          </div>`;
        }).join("")}
      </div>
    </div>`;
  }

  function aSettings(s, bot) {
    const tone = s.theme === "dark" ? "dark" : "light";
    const scope = s.settingsScope;
    const botRows = [
      ["chat", "Identity", `${bot.name} & plush`], ["model", "Model", "AI Gateway"], ["memory", "Memory", "Automatic"],
      ["permissions", "Access", "Computers & connectors"], ["routines", "Routines", "0 live"], ["usage", "Run limits", "Default caps"],
    ];
    const hubRows = [
      ["connectors", "Connectors", "2 ready"], ["computers", "Computers", "3 online"],
      ["permissions", "Sign-in & security", "1 device"], ["settings", "Notifications", "On"],
      ["usage", "Usage & budget", "Today 18%"], ["files", "Data & export", "Download a copy"],
    ];
    return `<div class="a-subpage">
      ${aSubbar("Settings", { icon: "settings", tone })}
      <div class="scroll a-subscroll">
        <div class="a-scope">
          <button class="${scope === "bot" ? "on" : ""}" data-action="scope" data-scope="bot"><img src="${asset(bot.avatar)}" alt="">This bot</button>
          <button class="${scope === "hub" ? "on" : ""}" data-action="scope" data-scope="hub">Tinybots</button>
        </div>
        ${scope === "bot" ? `
          <div class="a-section-label">${esc(bot.name)}</div>
          ${botRows.map(([ic, label, meta]) => `<button class="a-set-row" data-action="toast" data-toast="${label}">${icon(ic, tone)}<span class="grow"><b>${label}</b><small>${esc(meta)}</small></span>${SVG.right}</button>`).join("")}
        ` : `
          <div class="a-section-label">Connections</div>
          <button class="a-provider" data-action="toast" data-toast="AI providers">
            ${icon("model", tone)}<span class="grow"><b>Cloudflare AI Gateway</b><small>Used by ${esc(bot.name)}</small></span>${SVG.right}
          </button>
          <button class="a-provider" data-action="toast" data-toast="Connectors">
            ${icon("connectors", tone)}<span class="grow"><b>ChatGPT (Codex)</b><small>Connected · Used by Sunny</small></span>${SVG.right}
          </button>
          ${hubRows.map(([ic, label, meta]) => `<button class="a-set-row" data-action="toast" data-toast="${label}">${icon(ic, tone)}<span class="grow"><b>${label}</b><small>${esc(meta)}</small></span>${SVG.right}</button>`).join("")}
        `}
      </div>
    </div>`;
  }

  /* ---------------------------------------------------------------
     DIRECTION B
  --------------------------------------------------------------- */
  function bHeader(s, bot, chat) {
    const bg = bot.id === "nox" ? "#E8BE47" : bot.accent;
    const ink = bot.id === "nox" ? "#1D2228" : bot.on;
    const art = bot.cutout
      ? `<img class="cut" src="${asset(bot.cutout)}" alt="" aria-hidden="true">`
      : `<img class="avatar" src="${asset(bot.avatar)}" alt="" aria-hidden="true">`;
    return `<header class="b-header ${s.keyboard ? "is-kb" : ""}" style="background:${bg};color:${ink}">
      <div class="b-char">${art}</div>
      <button class="b-title-btn" data-action="open-switcher" aria-label="Switch chat or bot">
        <span class="b-name">${esc(bot.name)}</span>
        <span class="b-chat-pill"><span>${esc(chat.title)}</span>${SVG.down}</span>
      </button>
      <button class="b-more" data-action="open-more" aria-label="More">${SVG.more}</button>
    </header>`;
  }

  function bChat(s, bot, chat) {
    return `${bHeader(s, bot, chat)}
      <div class="b-thread scroll">${messageMarkup("b", bot, chat)}</div>
      ${compose("b", bot, s)}`;
  }

  function bChatKB(s, bot, chat) {
    return `${bHeader(s, bot, chat)}
      <div class="b-thread scroll">${messageMarkup("b", bot, chat, { hideMemory: true })}</div>
      ${compose("b", bot, s)}
      ${keyboardMarkup()}`;
  }

  function bSwitcher(s, bot) {
    const chats = DATA[bot.id];
    const tab = s.switchTab;
    const chatsBody = `
      <div class="b-sheet-botline">
        <img src="${asset(bot.avatar)}" alt="">
        <div><b>${esc(bot.name)}</b><small>${esc(bot.role)} · ${chats.length} chats</small></div>
      </div>
      ${chats.map((c) => `<button class="b-chat-row ${c.id === s.activeChat ? "active" : ""}" data-action="pick-chat" data-chat="${c.id}">
        ${icon("chat", "dark")}
        <span class="grow"><b>${esc(c.title)}</b><small>${esc(c.preview)}</small></span>
        ${c.id === s.activeChat ? `<span class="b-check">${SVG.check}</span>` : ""}
      </button>`).join("")}
      <button class="b-chat-row new" data-action="new-chat">${icon("plus", "dark")}<span class="grow"><b>New chat</b></span></button>`;
    const botsBody = `<div class="b-bot-grid">${BOT_ORDER.map((id) => {
      const b = BOTS[id];
      const art = b.cutout
        ? `<img class="cut" src="${asset(b.cutout)}" alt="" aria-hidden="true">`
        : `<img class="avatar" src="${asset(b.avatar)}" alt="" aria-hidden="true">`;
      return `<button class="b-bot-tile ${id === bot.id ? "active" : ""}" style="background:${b.tile};color:#1D2228" data-action="pick-bot" data-bot="${id}">
        ${art}
        <span class="b-tile-role">${esc(b.role)}</span>
        <span class="b-tile-name">${esc(b.name)}</span>
        ${id === bot.id ? `<span class="b-tile-check">${SVG.check}</span>` : ""}
      </button>`;
    }).join("")}</div>`;
    return `<div class="scrim" data-action="close-overlay"></div>
      <section class="b-sheet" aria-label="Switch">
        <div class="b-handle"></div>
        <div class="b-sheet-head"><h2>Switch</h2><button class="close" data-action="close-overlay" aria-label="Close">${SVG.x}</button></div>
        <div class="b-tabs">
          <button class="${tab === "chats" ? "on" : ""}" data-action="switch-tab" data-tab="chats">Chats</button>
          <button class="${tab === "bots" ? "on" : ""}" data-action="switch-tab" data-tab="bots">Bots</button>
        </div>
        <div class="b-sheet-scroll">${tab === "chats" ? chatsBody : botsBody}</div>
      </section>`;
  }

  function bMoreSheet(bot) {
    return `<div class="scrim" data-action="close-overlay"></div>
      <section class="b-sheet b-more-sheet" aria-label="More">
        <div class="b-handle"></div>
        <div class="b-sheet-head"><h2>More</h2><button class="close" data-action="close-overlay" aria-label="Close">${SVG.x}</button></div>
        <div class="b-sheet-scroll">
          <button class="b-more-row hot" data-action="go-deck"><img class="cicon" src="${deckSrc("dark")}" alt=""><span class="grow">Deck<small>${esc(bot.name)}’s home</small></span>${SVG.right}</button>
          <button class="b-more-row" data-action="go-bots">${icon("bots", "dark")}<span class="grow">Bots<small>Shared memory & settings</small></span>${SVG.right}</button>
          <button class="b-more-row" data-action="go-settings">${icon("settings", "dark")}<span class="grow">Settings<small>Providers & devices</small></span>${SVG.right}</button>
          <button class="b-more-row" data-action="toast" data-toast="Routines">${icon("routines", "dark")}<span class="grow">Routines</span>${SVG.right}</button>
          <button class="b-more-row" data-action="toast" data-toast="Computers">${icon("computers", "dark")}<span class="grow">Computers</span>${SVG.right}</button>
        </div>
      </section>`;
  }

  function bSubbar(title, opts = {}) {
    return `<div class="b-subbar">
      <button class="back" data-action="go-chat" aria-label="Back">${SVG.back}</button>
      <div class="b-subbar-title">${opts.deck ? `<img src="${deckSrc("dark")}" alt="">` : opts.icon ? icon(opts.icon, "dark") : ""}${esc(title)}</div>
    </div>`;
  }

  function bDeck(s, bot) {
    const chats = DATA[bot.id];
    const heroBg = bot.id === "nox" ? "#E8BE47" : bot.id === "blossom" ? "#FFD1E4" : bot.accent;
    const heroInk = bot.id === "pip" ? "#0A110C" : "#1D2228";
    const art = bot.cutout
      ? `<img class="cut" src="${asset(bot.cutout)}" alt="">`
      : `<img class="avatar" src="${asset(bot.avatar)}" alt="">`;
    return `<div class="b-sub">
      ${bSubbar("Deck", { deck: true })}
      <div class="scroll b-subscroll">
        <section class="b-hero" style="background:${heroBg};color:${heroInk}">
          ${headerKicker("light", `${bot.name}’s Deck`)}
          <div class="b-hero-copy"><h1>${esc(bot.name)}</h1><p>${esc(bot.role)}</p></div>
          <div class="b-hero-art">${art}</div>
          <div class="b-hero-chips"><span class="chip">Ready</span><span class="chip">${chats.length} chats</span></div>
        </section>
        <section class="b-card">
          <h3>Inbox <small>1 waiting</small></h3>
          <div class="b-inbox-item">
            <span class="kicker">Approval</span>
            <b>Move the draft to Shared?</b>
            <div class="b-inbox-actions"><button class="primary" data-action="toast" data-toast="Approved">Approve</button><button data-action="toast" data-toast="Opening chat">View</button></div>
          </div>
        </section>
        <section class="b-card">
          <h3>Computers</h3>
          <button class="b-radio-row ${s.machineAuto ? "selected" : ""}" data-action="pick-machine" data-auto="1"><span class="b-radio-dot"></span><span class="grow">Let ${esc(bot.name)} choose</span></button>
          <button class="b-radio-row ${!s.machineAuto ? "selected" : ""}" data-action="pick-machine" data-auto="0"><span class="b-radio-dot"></span><span class="grow">MacBook Pro</span><small>Online</small></button>
        </section>
        <section class="b-card">
          <h3>Chats</h3>
          ${chats.map((c) => `<button class="b-chat-link" data-action="open-chat" data-chat="${c.id}">${icon("chat", "dark")}<span class="grow">${esc(c.title)}<small>${esc(c.preview)}</small></span>${SVG.right}</button>`).join("")}
        </section>
        <button class="b-settings-cta" data-action="go-bots">${icon("settings", "dark")}<span class="grow"><b>Bot settings</b><small>${esc(bot.name)} · Identity, Model, Access</small></span>${SVG.right}</button>
      </div>
    </div>`;
  }

  function bBots(s) {
    const items = [
      ["chat", "Identity"], ["model", "Model"], ["memory", "Memory"],
      ["permissions", "Access"], ["routines", "Routines"], ["usage", "Run limits"],
    ];
    return `<div class="b-sub">
      ${bSubbar("Bots", { icon: "bots" })}
      <div class="scroll b-subscroll">
        <button class="b-shared" data-action="toast" data-toast="Shared memory">
          ${icon("memory", "dark")}
          <span class="grow"><b>Shared memory</b><small>All bots · 1 note</small></span>
          <span class="b-count">1</span>${SVG.right}
        </button>
        <div class="b-section-label">Your bots</div>
        ${BOT_ORDER.map((id) => {
          const b = BOTS[id];
          const expanded = s.expandedBot === id;
          const accent = b.id === "blossom" ? "#FF5FA2" : b.id === "nox" ? "#E8BE47" : b.accent;
          const onAccent = b.id === "blossom" ? "#1B0D14" : "#1D2228";
          return `<div class="b-botcard ${expanded ? "expanded" : ""}">
            <button class="b-botcard-head" data-action="toggle-bot" data-bot="${id}">
              <img class="avatar" src="${asset(b.avatar)}" alt="">
              <span class="grow"><b>${esc(b.name)}</b><small>${esc(b.role)}</small></span>
              ${SVG.down}
            </button>
            ${expanded ? `<div class="b-subgrid">${items.map(([ic, label], i) => `<button class="b-subitem ${i === 0 ? "active" : ""}" style="${i === 0 ? `background:${accent};color:${onAccent}` : ""}" data-action="toast" data-toast="${label}">${icon(ic, "dark")}<span>${label}</span></button>`).join("")}</div>` : ""}
          </div>`;
        }).join("")}
      </div>
    </div>`;
  }

  function bSettings(s, bot) {
    const scope = s.settingsScope;
    const botRows = [
      ["chat", "Identity", `${bot.name} & plush`], ["model", "Model", "AI Gateway"], ["memory", "Memory", "Automatic"],
      ["permissions", "Access", "Computers & connectors"], ["routines", "Routines", "0 live"], ["usage", "Run limits", "Default caps"],
    ];
    const hubRows = [
      ["connectors", "Connectors", "2 ready"], ["computers", "Computers", "3 online"],
      ["permissions", "Sign-in & security", "1 device"], ["settings", "Notifications", "On"],
      ["usage", "Usage & budget", "Today 18%"], ["files", "Data & export", "Download a copy"],
    ];
    return `<div class="b-sub">
      ${bSubbar("Settings", { icon: "settings" })}
      <div class="scroll b-subscroll">
        <div class="b-scope">
          <button class="${scope === "bot" ? "on" : ""}" data-action="scope" data-scope="bot"><img src="${asset(bot.avatar)}" alt="">This bot</button>
          <button class="${scope === "hub" ? "on" : ""}" data-action="scope" data-scope="hub">Tinybots</button>
        </div>
        ${scope === "bot" ? `
          <div class="b-section-label">${esc(bot.name)}</div>
          ${botRows.map(([ic, label, meta]) => `<button class="b-set-row" data-action="toast" data-toast="${label}">${icon(ic, "dark")}<span class="grow"><b>${label}</b><small>${esc(meta)}</small></span>${SVG.right}</button>`).join("")}
        ` : `
          <div class="b-section-label">Connections</div>
          <button class="b-provider" data-action="toast" data-toast="AI providers">
            ${icon("model", "dark")}<span class="grow"><b>Cloudflare AI Gateway</b><small>Used by ${esc(bot.name)}</small></span>${SVG.right}
          </button>
          <button class="b-provider" data-action="toast" data-toast="Connectors">
            ${icon("connectors", "dark")}<span class="grow"><b>ChatGPT (Codex)</b><small>Connected · Used by Sunny</small></span>${SVG.right}
          </button>
          ${hubRows.map(([ic, label, meta]) => `<button class="b-set-row" data-action="toast" data-toast="${label}">${icon(ic, "dark")}<span class="grow"><b>${label}</b><small>${esc(meta)}</small></span>${SVG.right}</button>`).join("")}
        `}
      </div>
    </div>`;
  }

  /* ---------------------------------------------------------------
     DIRECTION C
  --------------------------------------------------------------- */
  function cMasthead(s, bot, chat) {
    const bg = bot.mast;
    const ink = bot.mastInk;
    const art = bot.cutout
      ? `<img class="c-mast-char" src="${asset(bot.cutout)}" alt="" aria-hidden="true">`
      : `<img class="c-mast-char avatar" src="${asset(bot.avatar)}" alt="" aria-hidden="true">`;
    return `<header class="c-masthead ${s.keyboard ? "is-kb" : ""}" style="background:${bg};color:${ink}">
      <div class="c-mast-top">
        <div class="c-mast-left">
          <button class="c-appbtn" data-action="open-more" aria-label="Jump to"><img src="${asset("app-icon.png")}" alt=""></button>
          <div class="c-mast-name"><b>${esc(bot.name)}</b><small>${esc(bot.role)}</small></div>
        </div>
        <div class="c-mast-actions">
          <button class="c-deckbtn" data-action="go-deck" aria-label="Deck"><img src="${deckSrc("light")}" alt=""><span>Deck</span></button>
          <button class="c-gear" data-action="go-settings" aria-label="Settings">${icon("settings", "light")}</button>
        </div>
      </div>
      ${art}
    </header>`;
  }

  function cDock(s, bot, chats, chat) {
    return `<div class="c-dock">
      <div class="c-switchrow">
        <button class="c-chip c-chat-chip" data-action="open-chats">
          ${SVG.chat}<span class="grow">${esc(chat.title)}</span>${SVG.down}
        </button>
        <button class="c-chip c-bot-chip" data-action="open-bots" style="background:${bot.id === "nox" ? "#1D2228" : bot.accent};color:${bot.id === "nox" ? "#fff" : bot.on}">
          <img class="avatar" src="${asset(bot.avatar)}" alt=""><span>${esc(bot.name)}</span>${SVG.down}
        </button>
      </div>
      ${compose("c", bot, s)}
    </div>`;
  }

  function cChat(s, bot, chat, chats) {
    return `${cMasthead(s, bot, chat)}
      <div class="c-thread scroll">${messageMarkup("c", bot, chat)}</div>
      ${cDock(s, bot, chats, chat)}`;
  }

  function cChatKB(s, bot, chat, chats) {
    return `${cMasthead(s, bot, chat)}
      <div class="c-thread scroll">${messageMarkup("c", bot, chat, { hideMemory: true })}</div>
      ${cDock(s, bot, chats, chat)}
      ${keyboardMarkup()}`;
  }

  function cChatsSheet(s, bot, chats) {
    return `<div class="scrim" data-action="close-overlay"></div>
      <section class="c-sheet" aria-label="Chats">
        <div class="c-sheet-handle"></div>
        <div class="c-sheet-head"><h2>Chats</h2><button class="close" data-action="close-overlay" aria-label="Close">${SVG.x}</button></div>
        <div class="c-sheet-scroll">
          ${chats.map((c) => `<button class="c-pick-row ${c.id === s.activeChat ? "active" : ""}" data-action="pick-chat" data-chat="${c.id}">
            ${icon("chat", "light")}<span class="grow"><b>${esc(c.title)}</b><small>${esc(c.preview)}</small></span>${c.id === s.activeChat ? `<span class="check">${SVG.check}</span>` : ""}
          </button>`).join("")}
          <button class="c-pick-row new" data-action="new-chat">${icon("plus", "dark")}<span class="grow"><b>New chat</b><small>Start fresh with ${esc(bot.name)}</small></span></button>
        </div>
      </section>`;
  }

  function cBotsSheet(s, bot) {
    return `<div class="scrim" data-action="close-overlay"></div>
      <section class="c-sheet" aria-label="Bots">
        <div class="c-sheet-handle"></div>
        <div class="c-sheet-head"><h2>Bots</h2><button class="close" data-action="close-overlay" aria-label="Close">${SVG.x}</button></div>
        <div class="c-sheet-scroll">
          <div class="c-bot-grid">${BOT_ORDER.map((id) => {
            const b = BOTS[id];
            const art = b.cutout
              ? `<img class="cut" src="${asset(b.cutout)}" alt="" aria-hidden="true">`
              : `<img class="avatar" src="${asset(b.avatar)}" alt="" aria-hidden="true">`;
            return `<button class="c-bot-tile ${id === bot.id ? "active" : ""}" style="background:${b.tile}" data-action="pick-bot" data-bot="${id}">
              ${art}
              <span class="tile-role">${esc(b.role)}</span>
              <span class="tile-name">${esc(b.name)}</span>
              ${id === bot.id ? `<span class="tile-check">${SVG.check}</span>` : ""}
            </button>`;
          }).join("")}</div>
        </div>
      </section>`;
  }

  function cMoreSheet(bot) {
    return `<div class="scrim" data-action="close-overlay"></div>
      <section class="c-sheet" aria-label="Jump to">
        <div class="c-sheet-handle"></div>
        <div class="c-sheet-head"><h2>Jump to</h2><button class="close" data-action="close-overlay" aria-label="Close">${SVG.x}</button></div>
        <div class="c-sheet-scroll">
          <button class="c-nav-row hot" data-action="go-deck"><img class="cicon" src="${deckSrc("light")}" alt=""><span class="grow">Deck<small>${esc(bot.name)}’s home</small></span>${SVG.right}</button>
          <button class="c-nav-row" data-action="go-bots">${icon("bots", "light")}<span class="grow">Bots<small>Shared memory & settings</small></span>${SVG.right}</button>
          <button class="c-nav-row" data-action="go-settings">${icon("settings", "light")}<span class="grow">Settings<small>Providers & devices</small></span>${SVG.right}</button>
          <button class="c-nav-row" data-action="toast" data-toast="Routines">${icon("routines", "light")}<span class="grow">Routines</span>${SVG.right}</button>
          <button class="c-nav-row" data-action="toast" data-toast="Computers">${icon("computers", "light")}<span class="grow">Computers</span>${SVG.right}</button>
        </div>
      </section>`;
  }

  function cSubbar(title, opts = {}) {
    return `<div class="c-subbar">
      <button class="back" data-action="go-chat" aria-label="Back">${SVG.back}</button>
      <div class="c-subbar-title">${opts.deck ? `<img src="${deckSrc("light")}" alt="">` : opts.icon ? icon(opts.icon, "light") : ""}${esc(title)}</div>
    </div>`;
  }

  function cDeck(s, bot) {
    const chats = DATA[bot.id];
    const heroBg = bot.id === "nox" ? "#E8BE47" : bot.id === "blossom" ? "#FFD1E4" : bot.accent;
    const heroInk = bot.id === "pip" ? "#0A110C" : "#1D2228";
    const art = bot.cutout
      ? `<img class="cut" src="${asset(bot.cutout)}" alt="">`
      : `<img class="avatar" src="${asset(bot.avatar)}" alt="">`;
    return `<div class="c-sub">
      ${cSubbar("Deck", { deck: true })}
      <div class="scroll c-subscroll">
        <section class="c-hero" style="background:${heroBg};color:${heroInk}">
          ${headerKicker("light", `${bot.name}’s Deck`)}
          <div class="c-hero-copy"><h1>${esc(bot.name)}</h1><p>${esc(bot.role)}</p></div>
          <div class="c-hero-art">${art}</div>
          <div class="c-hero-chips"><span class="chip">Ready</span><span class="chip">${chats.length} chats</span></div>
        </section>
        <section class="c-card">
          <h3>Inbox <small>1 waiting</small></h3>
          <div class="c-inbox-item">
            <span class="kicker">Approval</span>
            <b>Move the draft to Shared?</b>
            <div class="c-inbox-actions"><button class="primary" data-action="toast" data-toast="Approved">Approve</button><button data-action="toast" data-toast="Opening chat">View</button></div>
          </div>
        </section>
        <section class="c-card">
          <h3>Computers</h3>
          <button class="c-radio-row ${s.machineAuto ? "selected" : ""}" data-action="pick-machine" data-auto="1"><span class="c-radio-dot"></span><span class="grow">Let ${esc(bot.name)} choose</span></button>
          <button class="c-radio-row ${!s.machineAuto ? "selected" : ""}" data-action="pick-machine" data-auto="0"><span class="c-radio-dot"></span><span class="grow">MacBook Pro</span><small>Online</small></button>
        </section>
        <section class="c-card">
          <h3>Chats</h3>
          ${chats.map((c) => `<button class="c-chat-link" data-action="open-chat" data-chat="${c.id}">${icon("chat", "light")}<span class="grow">${esc(c.title)}<small>${esc(c.preview)}</small></span>${SVG.right}</button>`).join("")}
        </section>
        <button class="c-settings-cta" data-action="go-bots">${icon("settings", "light")}<span class="grow"><b>Bot settings</b><small>${esc(bot.name)} · Identity, Model, Access</small></span>${SVG.right}</button>
      </div>
    </div>`;
  }

  function cBots(s) {
    const items = [
      ["chat", "Identity"], ["model", "Model"], ["memory", "Memory"],
      ["permissions", "Access"], ["routines", "Routines"], ["usage", "Run limits"],
    ];
    return `<div class="c-sub">
      ${cSubbar("Bots", { icon: "bots" })}
      <div class="scroll c-subscroll">
        <button class="c-shared" data-action="toast" data-toast="Shared memory">
          ${icon("memory", "light")}
          <span class="grow"><b>Shared memory</b><small>All bots · 1 note</small></span>
          <span class="c-count">1</span>${SVG.right}
        </button>
        <div class="c-section-label">Your bots</div>
        ${BOT_ORDER.map((id) => {
          const b = BOTS[id];
          const expanded = s.expandedBot === id;
          return `<div class="c-botcard ${expanded ? "expanded" : ""}">
            <button class="c-botcard-head" data-action="toggle-bot" data-bot="${id}">
              <img class="avatar" src="${asset(b.avatar)}" alt="">
              <span class="grow"><b>${esc(b.name)}</b><small>${esc(b.role)}</small></span>
              ${SVG.down}
            </button>
            ${expanded ? `<div class="c-subgrid">${items.map(([ic, label], i) => `<button class="c-subitem ${i === 0 ? "active" : ""}" data-action="toast" data-toast="${label}">${icon(ic, "light")}<span>${label}</span></button>`).join("")}</div>` : ""}
          </div>`;
        }).join("")}
      </div>
    </div>`;
  }

  function cSettings(s, bot) {
    const scope = s.settingsScope;
    const botRows = [
      ["chat", "Identity", `${bot.name} & plush`], ["model", "Model", "AI Gateway"], ["memory", "Memory", "Automatic"],
      ["permissions", "Access", "Computers & connectors"], ["routines", "Routines", "0 live"], ["usage", "Run limits", "Default caps"],
    ];
    const hubRows = [
      ["connectors", "Connectors", "2 ready"], ["computers", "Computers", "3 online"],
      ["permissions", "Sign-in & security", "1 device"], ["settings", "Notifications", "On"],
      ["usage", "Usage & budget", "Today 18%"], ["files", "Data & export", "Download a copy"],
    ];
    return `<div class="c-sub">
      ${cSubbar("Settings", { icon: "settings" })}
      <div class="scroll c-subscroll">
        <div class="c-scope">
          <button class="${scope === "bot" ? "on" : ""}" data-action="scope" data-scope="bot"><img src="${asset(bot.avatar)}" alt="">This bot</button>
          <button class="${scope === "hub" ? "on" : ""}" data-action="scope" data-scope="hub">Tinybots</button>
        </div>
        ${scope === "bot" ? `
          <div class="c-section-label">${esc(bot.name)}</div>
          ${botRows.map(([ic, label, meta]) => `<button class="c-set-row" data-action="toast" data-toast="${label}">${icon(ic, "light")}<span class="grow"><b>${label}</b><small>${esc(meta)}</small></span>${SVG.right}</button>`).join("")}
        ` : `
          <div class="c-section-label">Connections</div>
          <button class="c-provider" data-action="toast" data-toast="AI providers">
            ${icon("model", "light")}<span class="grow"><b>Cloudflare AI Gateway</b><small>Used by ${esc(bot.name)}</small></span>${SVG.right}
          </button>
          <button class="c-provider" data-action="toast" data-toast="Connectors">
            ${icon("connectors", "light")}<span class="grow"><b>ChatGPT (Codex)</b><small>Connected · Used by Sunny</small></span>${SVG.right}
          </button>
          ${hubRows.map(([ic, label, meta]) => `<button class="c-set-row" data-action="toast" data-toast="${label}">${icon(ic, "light")}<span class="grow"><b>${label}</b><small>${esc(meta)}</small></span>${SVG.right}</button>`).join("")}
        `}
      </div>
    </div>`;
  }

  /* ---------------------------------------------------------------
     Render dispatch
  --------------------------------------------------------------- */
  function render(dir) {
    const s = states[dir];
    const bot = BOTS[s.activeBot];
    const chats = DATA[bot.id];
    const chat = activeChatObj(s);
    let inner = "";
    let overlay = "";
    let style = "";

    if (dir === "a") {
      if (s.screen === "deck") inner = aDeck(s, bot);
      else if (s.screen === "bots") inner = aBots(s);
      else if (s.screen === "settings") inner = aSettings(s, bot);
      else if (s.keyboard) inner = aChatKB(s, bot, chats, chat);
      else {
        inner = aChat(s, bot, chats, chat);
        if (s.overlay === "more") overlay = aJumpSheet(s, bot);
      }
      style = `--accent:${bot.accent};--on-accent:${bot.on};`;
    } else if (dir === "b") {
      if (s.screen === "deck") inner = bDeck(s, bot);
      else if (s.screen === "bots") inner = bBots(s);
      else if (s.screen === "settings") inner = bSettings(s, bot);
      else if (s.keyboard) inner = bChatKB(s, bot, chat);
      else {
        inner = bChat(s, bot, chat);
        if (s.overlay === "switcher") overlay = bSwitcher(s, bot);
        if (s.overlay === "more") overlay = bMoreSheet(bot);
      }
      style = `--accent:${bot.accent};--on-accent:${bot.on};`;
    } else {
      if (s.screen === "deck") inner = cDeck(s, bot);
      else if (s.screen === "bots") inner = cBots(s);
      else if (s.screen === "settings") inner = cSettings(s, bot);
      else if (s.keyboard) inner = cChatKB(s, bot, chat, chats);
      else {
        inner = cChat(s, bot, chat, chats);
        if (s.overlay === "chats") overlay = cChatsSheet(s, bot, chats);
        if (s.overlay === "bots") overlay = cBotsSheet(s, bot);
        if (s.overlay === "more") overlay = cMoreSheet(bot);
      }
      style = `--accent:${bot.accent};--on-accent:${bot.on};`;
    }

    const root = document.getElementById(`content-${dir}`);
    const appClass = dir === "a" && s.theme === "dark" ? "app app-a is-dark" : `app app-${dir}`;
    root.innerHTML = `<div class="${appClass}" style="${style}">${inner}${overlay}${toastMarkup(s)}</div>`;

    if (dir === "a") {
      const wrapper = root.closest(".ios-wrapper");
      if (wrapper) {
        wrapper.classList.toggle("is-dark", s.theme === "dark");
        const screen = wrapper.querySelector(".ios-screen");
        if (screen) screen.style.background = s.theme === "dark" ? "#000" : "#fff";
      }
    }

    if (s.pendingFocus) {
      s.pendingFocus = false;
      const input = root.querySelector("input");
      if (input) {
        input.focus({ preventScroll: true });
        const len = input.value.length;
        try { input.setSelectionRange(len, len); } catch (_) {}
      }
    }
    if (s.scrollBottom) {
      s.scrollBottom = false;
      const thread = root.querySelector(".a-thread, .b-thread, .c-thread");
      if (thread) thread.scrollTop = thread.scrollHeight;
    }
    if (dir === "a" && s.animate === "expand") {
      s.animate = null;
      const region = root.querySelector(".a-expand-region");
      if (region && region.animate) {
        const height = region.scrollHeight;
        region.animate(
          [
            { height: "0px", opacity: 0, transform: "translateY(-8px)", overflow: "hidden" },
            { height: `${height}px`, opacity: 1, transform: "translateY(0)", overflow: "hidden" },
          ],
          { duration: 230, easing: "cubic-bezier(.2,.85,.25,1)" }
        );
      }
    }
    syncChips(dir);
  }

  function syncChips(dir) {
    document.querySelectorAll(`[data-chips="${dir}"] button`).forEach((button) => {
      button.classList.toggle("active", button.dataset.key === states[dir].chip);
    });
    if (dir === "a") {
      document.querySelectorAll("[data-a-theme]").forEach((button) => {
        button.classList.toggle("on", button.dataset.aTheme === (states.a.theme || "light"));
      });
    }
  }

  function setToast(dir, text) {
    const s = states[dir];
    s.toast = text;
    clearTimeout(pendingTimers[dir]);
    render(dir);
    pendingTimers[dir] = setTimeout(() => {
      states[dir].toast = null;
      render(dir);
    }, 1700);
  }

  function applyPreset(dir, key) {
    clearTimeout(pendingTimers[dir]);
    const prevTheme = dir === "a" ? states[dir]?.theme : undefined;
    states[dir] = presetState(dir, key);
    if (dir === "a" && prevTheme) states[dir].theme = prevTheme;
    render(dir);
  }

  function switchChat(dir, chatId, s) {
    const list = DATA[s.activeBot];
    if (!list.some((c) => c.id === chatId)) return;
    s.activeChat = chatId;
    s.screen = "chat";
    s.overlay = null;
    s.keyboard = false;
    s.headerExpanded = false;
    s.mid = false;
    s.animate = null;
    s.chip = "";
    render(dir);
  }

  function shiftChat(dir, delta, s) {
    const chats = DATA[s.activeBot];
    if (chats.length < 2) return false;
    const current = activeChatObj(s).id;
    const index = chats.findIndex((c) => c.id === current);
    const nextIndex = (index + delta + chats.length) % chats.length;
    if (nextIndex === index) return false;
    s.activeChat = chats[nextIndex].id;
    s.screen = "chat";
    s.overlay = null;
    s.keyboard = false;
    s.headerExpanded = false;
    s.mid = false;
    s.animate = null;
    s.chip = "";
    render(dir);
    return true;
  }

  function switchBot(dir, botId, s) {
    if (!BOTS[botId]) return;
    s.activeBot = botId;
    s.activeChat = DATA[botId][0].id;
    s.screen = "chat";
    s.overlay = null;
    s.keyboard = false;
    s.headerExpanded = false;
    s.mid = false;
    s.animate = null;
    s.expandedBot = botId;
    s.chip = "";
    render(dir);
  }

  function handleAction(dir, action, el) {
    const s = states[dir];
    const bot = BOTS[s.activeBot];
    switch (action) {
      case "toggle-expand": {
        if (Date.now() < (s.suppressClickUntil || 0)) {
          s.suppressClickUntil = 0;
          return;
        }
        if (s.keyboard) {
          s.keyboard = false;
          s.headerExpanded = true;
        } else {
          s.headerExpanded = !s.headerExpanded;
        }
        s.mid = false;
        s.overlay = null;
        s.animate = s.headerExpanded ? "expand" : null;
        s.chip = s.headerExpanded ? "expanded" : "collapsed";
        render(dir);
        break;
      }
      case "expand-bots":
        s.keyboard = false;
        s.overlay = null;
        s.headerExpanded = true;
        s.mid = false;
        s.expandFocus = "bots";
        s.animate = "expand";
        s.chip = "switchbot";
        render(dir);
        break;
      case "open-more":
        s.overlay = "more";
        s.keyboard = false;
        s.headerExpanded = false;
        s.mid = false;
        s.chip = dir === "a" ? "jump" : "";
        render(dir);
        break;
      case "open-switcher":
        s.overlay = "switcher";
        s.switchTab = "chats";
        s.keyboard = false;
        s.chip = "";
        render(dir);
        break;
      case "open-chats":
        s.overlay = "chats";
        s.keyboard = false;
        s.chip = "";
        render(dir);
        break;
      case "open-bots":
        s.overlay = "bots";
        s.keyboard = false;
        s.chip = "";
        render(dir);
        break;
      case "close-overlay":
        s.overlay = null;
        render(dir);
        break;
      case "switch-tab":
        s.switchTab = el.dataset.tab || "chats";
        render(dir);
        break;
      case "pick-bot":
        switchBot(dir, el.dataset.bot, s);
        break;
      case "pick-chat":
        switchChat(dir, el.dataset.chat, s);
        break;
      case "open-chat":
        switchChat(dir, el.dataset.chat, s);
        break;
      case "go-chat":
        s.screen = "chat";
        s.overlay = null;
        s.keyboard = false;
        s.headerExpanded = false;
        s.mid = false;
        s.chip = dir === "a" ? "collapsed" : "chat";
        render(dir);
        break;
      case "go-deck":
        s.screen = "deck";
        s.overlay = null;
        s.keyboard = false;
        s.headerExpanded = false;
        s.mid = false;
        s.chip = "deck";
        render(dir);
        break;
      case "go-bots":
        s.screen = "bots";
        s.overlay = null;
        s.keyboard = false;
        s.headerExpanded = false;
        s.mid = false;
        s.expandedBot = s.activeBot;
        s.chip = "botsettings";
        render(dir);
        break;
      case "go-settings":
        s.screen = "settings";
        s.overlay = null;
        s.keyboard = false;
        s.headerExpanded = false;
        s.mid = false;
        s.chip = "settings";
        render(dir);
        break;
      case "toggle-bot":
        s.expandedBot = s.expandedBot === el.dataset.bot ? null : el.dataset.bot;
        render(dir);
        break;
      case "scope":
        s.settingsScope = el.dataset.scope || "tinybots";
        render(dir);
        break;
      case "pick-machine":
        s.machineAuto = el.dataset.auto === "1";
        render(dir);
        break;
      case "new-chat":
        s.overlay = null;
        setToast(dir, "New chat ready");
        break;
      case "focus-composer":
        if (!s.keyboard) {
          s.keyboard = true;
          s.pendingFocus = true;
          s.overlay = null;
          s.headerExpanded = false;
          s.mid = false;
          render(dir);
        }
        break;
      case "done-keyboard":
        s.keyboard = false;
        render(dir);
        break;
      case "send":
        sendDraft(dir);
        break;
      case "toast":
        setToast(dir, el.dataset.toast || "Done");
        break;
      default:
        break;
    }
  }

  function sendDraft(dir) {
    const s = states[dir];
    const text = s.draft.trim();
    if (!text) return;
    const chat = activeChatObj(s);
    chat.messages.push({ role: "user", text });
    chat.messages.push({ role: "assistant", text: "On it." });
    s.draft = "";
    s.scrollBottom = true;
    s.headerExpanded = false;
    s.mid = false;
    s.keyboard = false;
    s.animate = null;
    render(dir);
  }

  function findThread(target) {
    if (!target || !target.closest) return null;
    return target.closest(".a-thread");
  }

  function bindPhone(dir) {
    const root = document.getElementById(`content-${dir}`);
    let gesture = null;

    root.addEventListener("click", (event) => {
      const target = event.target.closest("[data-action]");
      if (!target) return;
      if (target.matches("input")) return;
      event.preventDefault();
      handleAction(dir, target.dataset.action, target);
    });

    root.addEventListener("input", (event) => {
      const input = event.target.closest("input");
      if (!input) return;
      states[dir].draft = input.value;
    });

    root.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && event.target.matches("input")) {
        event.preventDefault();
        sendDraft(dir);
      }
    });

    root.addEventListener("focusin", (event) => {
      if (!event.target.matches("input")) return;
      const s = states[dir];
      if (!s.keyboard) {
        s.keyboard = true;
        s.pendingFocus = true;
        s.overlay = null;
        s.headerExpanded = false;
        s.mid = false;
        render(dir);
      }
    });

    // A: a scrolling thread collapses the header once the reader moves past
    // the top; the slim header stays available at every scroll position.
    root.addEventListener("scroll", (event) => {
      if (dir !== "a") return;
      const s = states[dir];
      if (s.screen !== "chat" || s.overlay || s.keyboard || !s.headerExpanded || s.mid) return;
      const thread = findThread(event.target);
      if (!thread || thread !== event.target) return;
      if (thread.scrollTop > 28) {
        const top = thread.scrollTop;
        s.headerExpanded = false;
        s.animate = null;
        s.chip = "collapsed";
        render(dir);
        const nextThread = root.querySelector(".a-thread");
        if (nextThread) nextThread.scrollTop = top;
      }
    }, true);

    root.addEventListener("pointerdown", (event) => {
      if (dir !== "a") return;
      const s = states[dir];
      if (s.screen !== "chat" || s.overlay || s.keyboard) return;
      if (event.target.closest(".a-slim-avatar, .a-slim-jump, .a-session-chip, .a-bot-wrap")) return;
      if (event.target.closest(".a-slim-main")) {
        gesture = { type: "header", x: event.clientX, y: event.clientY };
        return;
      }
      const thread = event.target.closest(".a-thread");
      if (thread) {
        gesture = { type: "thread", x: event.clientX, y: event.clientY, scrollTop: thread.scrollTop };
      }
    });

    root.addEventListener("pointerup", (event) => {
      if (dir !== "a" || !gesture) return;
      const g = gesture;
      gesture = null;
      const s = states[dir];
      const dx = event.clientX - g.x;
      const dy = event.clientY - g.y;
      if (g.type === "header") {
        if (Math.abs(dx) >= 36 && Math.abs(dx) > Math.abs(dy)) {
          s.suppressClickUntil = Date.now() + 350;
          shiftChat(dir, dx < 0 ? 1 : -1, s);
        }
        return;
      }
      if (g.type === "thread") {
        if (g.scrollTop <= 2 && dy > 44 && Math.abs(dy) > Math.abs(dx) && !s.headerExpanded) {
          s.headerExpanded = true;
          s.mid = false;
          s.animate = "expand";
          s.chip = "expanded";
          render(dir);
          return;
        }
        if (Math.abs(dx) >= 44 && Math.abs(dx) > Math.abs(dy)) {
          shiftChat(dir, dx < 0 ? 1 : -1, s);
        }
      }
    });

    root.addEventListener("pointercancel", () => { gesture = null; });
  }

  function mountPhone(dir, dark) {
    const host = document.getElementById(`phone-${dir}`);
    host.innerHTML = `<div class="ios-wrapper ${dark ? "is-dark" : ""}">
      <div class="ios-screen" style="width:390px;height:844px;background:${dark ? "#000" : "#fff"}">
        ${statusBar()}
        <div class="ios-island"></div>
        <div class="ios-content" id="content-${dir}"></div>
        <div class="ios-home"></div>
      </div>
    </div>`;
    const chips = document.querySelector(`[data-chips="${dir}"]`);
    const defs = CHIPS_BY_DIR[dir];
    chips.innerHTML = defs.map(([key, label]) => `<button type="button" data-key="${key}">${label}</button>`).join("");
    chips.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-key]");
      if (!button) return;
      applyPreset(dir, button.dataset.key);
    });
    bindPhone(dir);
  }

  mountPhone("a", false);
  mountPhone("b", true);
  mountPhone("c", false);
  states.a = baseState("a");
  states.b = baseState("b");
  states.c = baseState("c");
  document.querySelectorAll("[data-a-theme]").forEach((button) => {
    button.addEventListener("click", () => {
      states.a.theme = button.dataset.aTheme === "dark" ? "dark" : "light";
      render("a");
    });
  });
  render("a");
  render("b");
  render("c");

  // small hook for verification / screenshot automation
  window.__tinybots = { applyPreset, handleAction, states, render };
})();
