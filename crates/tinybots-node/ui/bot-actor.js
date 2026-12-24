// The animated bot character, shared by the desktop window and the web app
// (the web imports this file), so both draw the same layers from one manifest.
//
// A character is a stack of square, pre-aligned images under
// `assets/bots/<bot id>/`. To add one, copy its seven files there (in this
// folder and in packages/web/public) and replace its `null` below with `pack()`.

/** Canonical bot ids: the web theme ids, and what the Hub sends as `bot_avatar`. */
export const BOT_IDS = ["mint-deep", "obsidian", "citron", "apricot", "honey", "blossom"];

/** Who stands in the desktop window when no bot is working. */
export const DEFAULT_BOT_ID = "mint-deep";

/** At this size and below an avatar stays a still picture. */
export const MAX_STILL_SIZE = 36;

function pack({ ankleOriginY, leftPivot, rightPivot, soleOriginY }) {
  return {
    idle: {
      bootLeft: "idle-boot-left.webp",
      bootRight: "idle-boot-right.webp",
      upperOpen: "idle-upper-open.webp",
      upperBlink: "idle-upper-blink.webp",
      upperGlance: "idle-upper-glance.webp",
      ankleOriginY,
      leftPivot,
      rightPivot,
    },
    working: { animWebp: "work.webp", staticWebp: "work-static.webp", soleOriginY },
  };
}

/** `null` means the pack has not landed yet, so the still picture is shown. */
export const BOT_ANIM_MANIFEST = {
  "mint-deep": pack({
    ankleOriginY: "73.05%",
    leftPivot: "45.3% 89.1%",
    rightPivot: "54.3% 89.1%",
    soleOriginY: "89.84%",
  }),
  obsidian: null,
  citron: null,
  apricot: null,
  honey: null,
  blossom: null,
};

export function botAnimation(botId) {
  return Object.hasOwn(BOT_ANIM_MANIFEST, botId) ? BOT_ANIM_MANIFEST[botId] : null;
}

/**
 * Builds one decorative character. `mode` is "idle" or "working". Without a
 * pack it shows `still.webp` from the same folder. `base` ends with "/".
 */
export function buildBotActor(doc, { botId, mode = "idle", base = "assets/bots/" }) {
  const id = BOT_IDS.includes(botId) ? botId : "obsidian";
  const animation = botAnimation(id);
  const folder = `${base}${id}/`;
  const make = (tag, className) => {
    const el = doc.createElement(tag);
    el.className = className;
    return el;
  };
  const image = (file, className) => {
    const el = make("img", className);
    el.src = folder + file;
    el.alt = "";
    el.draggable = false;
    el.decoding = "async";
    return el;
  };

  const actor = make("span", "botActor");
  actor.setAttribute("aria-hidden", "true");
  actor.dataset.bot = id;

  if (!animation) {
    actor.dataset.mode = "still";
    actor.append(image("still.webp", "baStill"));
    return actor;
  }

  actor.dataset.mode = mode === "working" ? "working" : "idle";
  if (mode === "working") {
    const { animWebp, staticWebp, soleOriginY } = animation.working;
    actor.style.setProperty("--ba-sole", soleOriginY);
    const picture = doc.createElement("picture");
    const still = doc.createElement("source");
    still.setAttribute("media", "(prefers-reduced-motion: reduce)");
    still.setAttribute("srcset", folder + staticWebp);
    picture.append(still, image(animWebp, "baLayer"));
    const work = make("span", "baLayer baWork");
    work.append(picture);
    actor.append(make("span", "baShadow baShadowSeat"), work);
    return actor;
  }

  const idle = animation.idle;
  const [leftX, leftY] = idle.leftPivot.split(" ");
  const [rightX, rightY] = idle.rightPivot.split(" ");
  actor.style.setProperty("--ba-ankle", idle.ankleOriginY);
  actor.style.setProperty("--ba-left-x", leftX);
  actor.style.setProperty("--ba-left-y", leftY);
  actor.style.setProperty("--ba-right-x", rightX);
  actor.style.setProperty("--ba-right-y", rightY);

  const breath = make("span", "baLayer baBreath");
  breath.append(
    image(idle.upperOpen, "baLayer"),
    image(idle.upperGlance, "baLayer baGlance"),
    image(idle.upperBlink, "baLayer baBlink"),
  );
  const sway = make("span", "baLayer baSway");
  sway.append(breath);
  actor.append(
    make("span", "baShadow baShadowLeft"),
    make("span", "baShadow baShadowRight"),
    image(idle.bootLeft, "baLayer baBootLeft"),
    image(idle.bootRight, "baLayer baBootRight"),
    sway,
  );
  return actor;
}
