export interface BotThemeToken {
  readonly id: "mint-deep" | "apricot" | "citron" | "honey";
  readonly label: string;
  readonly hex: string;
  readonly avatar: string;
}

export const CARD_STUDIO_TOKENS = {
  mintDeep: "#17A673",
  apricot: "#F6A35D",
  citron: "#C0D956",
  honey: "#E8BE47",
  ink: "#1D2228",
  paper: "#FFFFFF",
  frost: "#F3F5F7",
  tinyGrey: "#6E7781",
} as const;

// Each bot theme owns one approved shaggy-plush portrait. The neutral
// Obsidian Black plush stands in for bots without a recognised theme.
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
] as const;

export function getBotTheme(id: BotThemeToken["id"]): BotThemeToken {
  return BOT_THEMES.find((theme) => theme.id === id) ?? BOT_THEMES[0]!;
}

export function avatarForTheme(id: BotThemeToken["id"] | undefined): string {
  return BOT_THEMES.find((theme) => theme.id === id)?.avatar ?? DEFAULT_BOT_AVATAR;
}
