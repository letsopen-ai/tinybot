# tinybots mobile · brand-spec

来源：`letsopen-ai/tinybots` 仓库真实资产与 tokens（本 worktree `0fc99d7`），未新画角色。

## 色彩（来自 `packages/web/src/styles/tokens.css` 与 `lib/theme.ts`）

- Paper `#FFFFFF`
- Frost `#F3F5F7`
- Ink `#1D2228`
- Line `#E5E9ED`
- Tiny Grey `#6E7781`
- Mint Deep `#05CA47`（on `#0A110C`；deep `#00822B`）
- Apricot `#F6A35D`（on `#1D2228`）
- Citron `#C0D956`
- Honey `#E8BE47`
- Blossom `#FF5FA2`（on `#1B0D14`；light surface `#FFD1E4` 用于角色底）
- Obsidian `#1D2228`（on `#FFFFFF`；角色底用 Honey `#E8BE47` 以便黑毛绒可见）
- Dark surfaces（B）：`#12171C` 页面、`#1D2228` sheet、`#202830` 卡片、`#26323C` 浮起、`#33404A` 线、`#94A1AD` 次要文字。

## 字体

- Plus Jakarta Sans（repo `public/fonts/jakarta.woff2`，OFL），单字族；粗体 700–800 做标题与按钮，550–650 做正文。

## 图标

- 应用图标：`packages/web/public/assets/app-icon.png`（256×256）。
- 分区图标：`packages/web/public/assets/icons/chrome-light/*.webp` 与 `chrome-dark/*.webp`（192×192 alpha，含 `bots/chat/computers/connectors/files/memory/model/notes/permissions/plus/routines/screen/settings/theme/usage/ai-agents/commands`）。
- Deck 图标：`m2-bot-home-prototype/design-review/milestone-2/assets/icons/deck.webp` 与 `deck-dark.webp`（owner 选定的 C · Deck liquid chrome，192×192 alpha，已复制到 `prototype/assets/`）。
- 内联小图标仅用 `Icon.tsx` 的线性 SVG（chevron/check/plus/x/send/more/chat）。

## 角色素材

- 透明整身：`packages/web/public/assets/poses/blossom-solo.webp`（1086×1448，47% 透明）；`crates/tinybots-node/ui/assets/obsidian-hero.webp`（607×696，56% 透明）。
- 方形 plush 头像：`packages/web/public/assets/avatars/*.webp`（apricot-orange / emerald-green / citron-lime / honey-gold / obsidian-black / blossom-pink）。
- 角色展示原则：透明整身直接放在纯色块上，不套白卡、不做渐变遮罩；方形头像只用作小尺寸身份标记或放进纯色方块。

## 文案

- 短、口语、功能性：`Jump to`、`Let Pip choose`、`Pip's Deck`、`Move the draft to Shared?`、`On it.`、`New chat`、`Shared memory`、`All bots · 1 note`。
- 不放原型/示意/说明文字；所有解释留在 `REPORT.md`。

## A 方向暗色补丁（v2）

- 页面/对话 `#12171C`；slim header `#1D2228`；展开区 `#12171C`；卡片/输入 `#202830`；浮起/sheet 行 `#26323C`；线 `#33404A`；文字 `#F2F5F7`；次要 `#A7B2BC`。
- slim header 的 `Jump to` 在暗色为白底深字（`#F2F5F7` / `#1D2228`）；展开区 chat chip 选中用 bot accent（`--accent` / `--on-accent`）；bot 条选中用白色 3px 内描边。
- 图标切 `chrome-dark` 与 `deck-dark.webp`；状态栏切白字（`ios-wrapper.is-dark`）。
