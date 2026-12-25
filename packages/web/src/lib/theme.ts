export interface BotThemeToken {
  readonly id: "obsidian" | "mint-deep" | "apricot" | "citron" | "honey" | "blossom";
  readonly label: string;
  readonly hex: string;
  readonly avatar: string;
}

/** Unified brand green family matched to the Obsidian app icon background. */
export const BRAND_GREEN = {
  vivid: "#05CA47",
  bright: "#00E04B",
  deep: "#00822B",
  ink: "#0A110C",
} as const;

/**
 * Blossom's pink plush palette. The vivid fill pairs with deep plum ink
 * (6.65:1), the deep pink clears WCAG AA on white (6.30:1) and frost (5.76:1)
 * for light-surface text/links, and the bright pink clears AA on the dark
 * activity surface #1D2228 (7.10:1).
 */
export const BLOSSOM_TOKENS = {
  fill: "#FF5FA2",
  onAccent: "#1B0D14",
  lightInk: "#B8185F",
  darkAccent: "#FF85BA",
} as const;

export const CARD_STUDIO_TOKENS = {
  obsidian: "#1D2228",
  mintDeep: BRAND_GREEN.vivid,
  apricot: "#F6A35D",
  citron: "#C0D956",
  honey: "#E8BE47",
  blossom: BLOSSOM_TOKENS.fill,
  ink: "#1D2228",
  paper: "#FFFFFF",
  frost: "#F3F5F7",
  tinyGrey: "#6E7781",
} as const;

// Each bot theme owns one approved shaggy-plush portrait. The neutral
// Obsidian Black plush is both a selectable theme and the fallback for bots
// without a recognised theme.
export const DEFAULT_BOT_AVATAR = "/assets/avatars/obsidian-black.webp";

export const BOT_THEMES: readonly BotThemeToken[] = [
  {
    id: "mint-deep",
    label: "Mint Deep",
    hex: CARD_STUDIO_TOKENS.mintDeep,
    avatar: "/assets/avatars/emerald-green.webp",
  },
  {
    id: "apricot",
    label: "Apricot",
    hex: CARD_STUDIO_TOKENS.apricot,
    avatar: "/assets/avatars/apricot-orange.webp",
  },
  {
    id: "citron",
    label: "Citron",
    hex: CARD_STUDIO_TOKENS.citron,
    avatar: "/assets/avatars/citron-lime.webp",
  },
  {
    id: "honey",
    label: "Honey",
    hex: CARD_STUDIO_TOKENS.honey,
    avatar: "/assets/avatars/honey-gold.webp",
  },
  {
    id: "obsidian",
    label: "Obsidian",
    hex: CARD_STUDIO_TOKENS.obsidian,
    avatar: DEFAULT_BOT_AVATAR,
  },
  {
    id: "blossom",
    label: "Blossom",
    hex: CARD_STUDIO_TOKENS.blossom,
    avatar: "/assets/avatars/blossom-pink.webp",
  },
] as const;

export function getBotTheme(id: BotThemeToken["id"]): BotThemeToken {
  return BOT_THEMES.find((theme) => theme.id === id) ?? BOT_THEMES[0]!;
}

export function avatarForTheme(id: BotThemeToken["id"] | undefined): string {
  return BOT_THEMES.find((theme) => theme.id === id)?.avatar ?? DEFAULT_BOT_AVATAR;
}

/** Text and icon colour that reads crisply on a filled bot accent. */
export function onAccentForTheme(id: BotThemeToken["id"]): string {
  if (id === "obsidian") return "#FFFFFF";
  if (id === "mint-deep") return BRAND_GREEN.ink;
  if (id === "blossom") return BLOSSOM_TOKENS.onAccent;
  return CARD_STUDIO_TOKENS.ink;
}

/** Accent for text, links and ink on light surfaces. */
export function lightSurfaceAccent(id: BotThemeToken["id"]): string {
  if (id === "mint-deep") return BRAND_GREEN.deep;
  if (id === "obsidian") return CARD_STUDIO_TOKENS.ink;
  if (id === "blossom") return BLOSSOM_TOKENS.lightInk;
  return getBotTheme(id).hex;
}

/** Accent for text and chrome on the dark activity card. */
export function darkSurfaceAccent(id: BotThemeToken["id"]): string {
  if (id === "obsidian") return "#A7B2BC";
  if (id === "mint-deep") return BRAND_GREEN.bright;
  if (id === "blossom") return BLOSSOM_TOKENS.darkAccent;
  return getBotTheme(id).hex;
}

/**
 * Fill and text for a bot's Deck. Obsidian's ink would vanish into the dark
 * page, so it uses its slate there.
 */
export function deckAccent(
  id: BotThemeToken["id"],
  scheme: "light" | "dark",
): { fill: string; on: string } {
  if (id === "obsidian" && scheme === "dark") {
    return { fill: darkSurfaceAccent(id), on: CARD_STUDIO_TOKENS.ink };
  }
  return { fill: getBotTheme(id).hex, on: onAccentForTheme(id) };
}
