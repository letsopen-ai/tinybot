export interface BotThemeToken {
  readonly id: "obsidian" | "mint-deep" | "apricot" | "citron" | "honey";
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

export const CARD_STUDIO_TOKENS = {
  obsidian: "#1D2228",
  mintDeep: BRAND_GREEN.vivid,
  apricot: "#F6A35D",
  citron: "#C0D956",
  honey: "#E8BE47",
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
] as const;

export function getBotTheme(id: BotThemeToken["id"]): BotThemeToken {
  return BOT_THEMES.find((theme) => theme.id === id) ?? BOT_THEMES[0]!;
}

export function avatarForTheme(id: BotThemeToken["id"] | undefined): string {
  return BOT_THEMES.find((theme) => theme.id === id)?.avatar ?? DEFAULT_BOT_AVATAR;
}

/** The emerald hero pose set belongs to Mint Deep only. */
export function usesEmeraldPoses(id: BotThemeToken["id"]): boolean {
  return id === "mint-deep";
}

/** Text and icon colour that reads crisply on a filled bot accent. */
export function onAccentForTheme(id: BotThemeToken["id"]): string {
  if (id === "obsidian") return "#FFFFFF";
  if (id === "mint-deep") return BRAND_GREEN.ink;
  return "var(--ink)";
}

/** Accent for text and chrome on the dark activity card. */
export function darkSurfaceAccent(id: BotThemeToken["id"]): string {
  if (id === "obsidian") return "#A7B2BC";
  if (id === "mint-deep") return BRAND_GREEN.bright;
  return getBotTheme(id).hex;
}
