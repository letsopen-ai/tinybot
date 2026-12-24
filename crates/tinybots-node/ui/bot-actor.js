// The animated bot character, shared by the desktop window and the web app
// (the web imports this file), so both draw the same layers from one manifest.
//
// A character is a stack of square, pre-aligned images under
// `assets/bots/<bot id>/`: seven files, kept identical here and in
// packages/web/public, plus the measured pivots in the manifest below.

/** Canonical bot ids: the web theme ids, and what the Hub sends as `bot_avatar`. */
export const BOT_IDS = ["mint-deep", "obsidian", "citron", "apricot", "honey", "blossom"];

/** Who stands in the desktop window when no bot is working. */
export const DEFAULT_BOT_ID = "mint-deep";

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

export const BOT_ANIM_MANIFEST = {
  "mint-deep": pack({
    ankleOriginY: "73.05%",
    leftPivot: "45.3% 89.1%",
    rightPivot: "54.3% 89.1%",
    soleOriginY: "89.84%",
  }),
  obsidian: pack({
    ankleOriginY: "78.91%",
    leftPivot: "44.5% 89.1%",
    rightPivot: "53.9% 89.1%",
    soleOriginY: "89.84%",
  }),
  citron: pack({
    ankleOriginY: "73.05%",
    leftPivot: "44.9% 89.1%",
    rightPivot: "54.3% 89.1%",
    soleOriginY: "89.84%",
  }),
  apricot: pack({
    ankleOriginY: "75.20%",
    leftPivot: "45.3% 89.1%",
    rightPivot: "55.1% 89.1%",
    soleOriginY: "89.84%",
  }),
  honey: pack({
    ankleOriginY: "72.66%",
    leftPivot: "44.9% 88.7%",
    rightPivot: "54.3% 89.1%",
    soleOriginY: "89.84%",
  }),
  blossom: pack({
    ankleOriginY: "74.22%",
    leftPivot: "44.5% 89.1%",
    rightPivot: "54.3% 89.1%",
    soleOriginY: "89.84%",
  }),
};

// Starts each bot at a different point in its cycles, so characters side by
// side never blink or tap in lockstep.
const PHASE_STEP_S = 1.7;

export function botAnimation(botId) {
  return BOT_ANIM_MANIFEST[BOT_IDS.includes(botId) ? botId : "obsidian"];
}

/**
 * Builds one decorative character. `mode` is "idle" or "working"; an unknown
 * id gets Obsidian, the app's fallback avatar. `base` ends with "/".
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

  actor.dataset.mode = mode === "working" ? "working" : "idle";
  actor.style.setProperty("--ba-delay", `${(-BOT_IDS.indexOf(id) * PHASE_STEP_S).toFixed(1)}s`);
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
