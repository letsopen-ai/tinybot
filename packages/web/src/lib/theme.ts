export interface BotThemeToken {
  readonly id: "mint-deep" | "apricot" | "citron" | "honey";
  readonly label: string;
  readonly hex: string;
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

export const BOT_THEMES: readonly BotThemeToken[] = [
  { id: "mint-deep", label: "Mint Deep", hex: CARD_STUDIO_TOKENS.mintDeep },
  { id: "apricot", label: "Apricot", hex: CARD_STUDIO_TOKENS.apricot },
  { id: "citron", label: "Citron", hex: CARD_STUDIO_TOKENS.citron },
  { id: "honey", label: "Honey", hex: CARD_STUDIO_TOKENS.honey },
] as const;

export function getBotTheme(id: BotThemeToken["id"]): BotThemeToken {
  return BOT_THEMES.find((theme) => theme.id === id) ?? BOT_THEMES[0]!;
}
