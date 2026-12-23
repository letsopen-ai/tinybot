# tinybots mobile · 事实与验证

## 事实（来自代码 / 本地运行）

- 当前移动端断点：`@media (max-width: 800px)` 隐藏侧栏；`MobileTabs.tsx` 在 `App.tsx` 的 `<footer>` 里渲染 3 个 tab：Chat / Bots / Settings。
- 实测 390×844（`?demo=1` 本地 Vite dev，Chrome headless）：
  - header 74px；footer 132px（composer 54px + nav 45px + padding/间距）；固定 chrome 占 206px / 844px = 24.4%。
  - composer 725→779；nav 789→834；nav label 10.5px；header bot role 11px；machine picker 43px 高。
  - 390×470（键盘弹出模拟）时固定 header + footer 仍占 206px，thread 仅 264px。
- 当前移动端切换 chat：点 header `.bot` 打开 `Bots and sessions` 底部 Sheet（`BotsSheetBody`：BotCard 列表 + Chat settings）；或点底部 `Bots` tab 打开 `BotsPanel`（两栏布局被 `@media max-width 760px` 改成 44% / 56% 上下分栏）。两个入口展示不同的内容。
- 当前 Settings：底部 `Settings` tab 打开 `AppSettingsPanel`，移动端两栏上下分栏（`grid-template-rows: minmax(0, 44%) minmax(0, 1fr)`），上下两个独立滚动区；`ModalHost` 标题取当前页英文名（如 `AI providers`），rail 内再出现 `TINYBOTS HUB / App settings`。
- 当前暗色 bug：`packages/web/src/index.css` 中 `.botSubitem:hover { background: #eef2f5; color: var(--ink); }` 在暗色下 `--ink` 为白色，白字压在浅灰底上；`.selected .session[aria-current="true"]` 硬编码白底黑字；底部 nav 使用 `chrome-light` 图标在暗色底上对比不足。
- 真实素材核对：`poses/idle.webp` 等 246×502 是带深色卡面的透明圆角图，不是透明整身；透明整身只有 `blossom-solo.webp` 与 `obsidian-hero.webp`（已按 alpha 像素统计验证）。
- `deck.webp` / `deck-dark.webp` 为 192×192、约 44% 透明的 liquid chrome 2×2 图标；已从 m2-bot-home-prototype 复用。

## 验证方式

- 当前态截图：Vite dev `http://127.0.0.1:5199/?demo=1`，Playwright 1.64.1（Node，headless shell 1255），390×844 DPR 2，light + dark，见 `current/`。
- 原型截图：`prototype/tinybots-mobile-prototype.html`（单文件，1.46MB，46 个内嵌资产），390×844 DPR 2，3 方向 × 8 状态，见 `screens/dir-a|b|c/`；展示板 `screens/overview.png`。
- 交互检查：`prototype/capture.mjs` 跑通 A 切 bot / 抽屉 / Deck、B Switch Sheet 两页与切 Nox / More → Settings、C 顶栏 Settings/Deck / chat sheet / bot picker / 主题跟随、输入聚焦弹键盘 / Done / 发送消息，`pageerror = 0`，无横向溢出；`prototype` 源码无 `gradient` / `color-mix` / `backdrop-filter`。
- 未验证：真实 iPhone Safari / 主屏 PWA 的 `visualViewport` 键盘高度、真实触觉与边缘手势冲突、A/C 的暗色主题版本、真实后端实时状态（Devices/passkeys、provider 详情等）。

## A 方向 v2（owner 选定后修订）实测

- 默认折叠：slim header 56px；composer 76px；thread **624px**（v1 约 462px，+162px）。
- 展开：slim 56 + 展开区 172（strip 117 + sessions 55）；thread 452px。
- 键盘打开：slim 48px（Jump to 收成 38px 图标按钮）；composer 76px；键盘 211px；thread 421px。
- 过渡动画：`Element.animate` 高度 0 → 展开区 scrollHeight，230ms cubic-bezier(.2,.85,.25,1)，同时 opacity 0→1、translateY -8→0；`mid` 状态以 132px 高度 / opacity .72 / translateY -6px 记录中途帧。
- `capture.mjs` 断言覆盖：默认折叠、点 slim header 展开/折叠、点头像开 bot 条、选 bot 自动折叠、slim header 滑动切 chat、Jump to sheet 5 行、Deck 的 `Let Pip choose`、Settings scope、Bots 的 Shared memory 置顶、聚焦输入框弹键盘并保持折叠、Done 关键盘、发送后折叠、thread 滚动折叠、顶部下拉展开、暗色主题切换与跨预设保持、暗色状态栏；全部通过、0 pageerror、0 横向溢出。
- A 截图：`screens/dir-a/01-collapsed-chat.png`、`02-expanded.png`、`03-mid-transition.png`、`04-switch-chat-collapsed.png`、`05-switch-bot-expanded.png`、`05b-switch-bot-blossom-collapsed.png`、`06-jump-to.png`、`07-deck.png`、`08-bots-settings.png`、`09-settings.png`、`10-keyboard.png`、`11-dark-collapsed.png`、`12-dark-expanded.png`。
