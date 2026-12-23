# tinybots 移动端体验审阅与三方向提案

审阅基线：`letsopen-ai/tinybots`，本 worktree `0fc99d7`（`niechen/dartfish`，2026-12-23）。
范围：只读代码审阅 + 本地 Vite dev（`?demo=1`）+ 本地设计原型；**未改产品代码、未提 PR、未部署、未对外发布**。所有设计产物在 `docs/design/mobile/`。

> **2026-12-23 更新：owner 已选择 A · Edge strip**，唯一修改是「日常聊天时顶部 bot strip + chat chips 必须折叠或缩小，把空间还给对话」。A 的修订版（默认折叠 slim header、展开/折叠行为、折叠态切换、可见 `Jump to`、暗色版本、新截图）与 `packages/web` 的 PR 拆分见 **§9**。下面 §1–§8 保留第一轮审阅与三方向原始记录。

---

## 1. 结论

- 当前移动端的问题不是「少一个功能」，而是**拇指区被低频导航占住**，而**切 chat / 切 bot 这两个最高频动作被藏在两套互不一致的底部 Sheet 里**；Settings 又在一个 Sheet 里做了 44% / 56% 的上下分栏，导致 rail 和内容区互相挤压、双重滚动。
- 三个方向都去掉了底部 3-tab，并把 **Deck（C · liquid chrome 图标）、Bots 设置、Settings** 作为低频入口处理；Bots 设置一律 **Shared memory 置顶**；Deck 里保留 **Let {{bot name}} choose**；全部真实素材、纯色块、无渐变。
- **推荐 C「Input dock」**：输入区 + chat/bot 两个 44px 切换胶囊一起占住底部拇指区，Deck/Settings 退到顶栏；Settings 变成全屏两段作用域（This bot / Tinybots）。同时吸收 B 的底部 Sheet 切换器与 B 的深色方案作为可选主题。若 owner 更偏「暗色 + 大角色」，**B「Header sheet」**是最接近的备选。

---

## 2. 现状截图与问题清单

截取方式：本 worktree 启动 `pnpm --filter @tinybots/web dev`，打开 `http://127.0.0.1:5199/?demo=1`；Playwright 1.64.1 + headless shell 1255，390×844 DPR 2，light / dark 两套。截图在 `docs/design/mobile/current/`。

### 2.1 关键尺寸（390×844，light）

| 区域 | 实测 |
|---|---|
| header | 74px（top 0 → 74） |
| thread | 638px（top 74 → 712） |
| footer | 132px（top 712 → 844） |
| composer | 54px（top 725 → 779） |
| bottom nav | 45px（top 789 → 834） |
| bottom nav label | 10.5px |
| header 角色副标题 | 11px |
| 固定 chrome 合计 | 206px / 844px = **24.4%** |
| 键盘弹出模拟 390×470 | header 74 + footer 132，thread 只剩 **264px** |

### 2.2 问题清单

1. **底栏把低频目的地放在最容易够到的拇指区，还紧贴输入框。**
   3 个 tab 是 Chat / Bots / Settings：Chat 是当前态，Bots / Settings 都是低频；nav 只有 10px 上间距，和 composer 组成 132px 的 footer。激活的 Chat 还是一个 90×45 的黑色大胶囊，视觉上压过输入框。
   证据：`current/01-chat-light.png`、`current/01-chat-dark.png`、`current/07-keyboard-open-light.png`。

2. **切 chat 与切 bot 的入口分裂成两套，且都不直接。**
   点 header 的 bot 名打开 `Bots and sessions` Sheet：里面同时塞了 bot 卡、session 行、电脑图标、`Chat settings`；切同 bot 的 chat 要展开 `2 more sessions`。点底部 `Bots` tab 打开的是另一套 `BotsPanel`（overview + 设置），但和 header Sheet 长得不一样。两套入口都在问同一个问题，却给出不同答案。
   证据：`current/02-bot-switcher-sheet-light.png`、`current/02-bot-switcher-sheet-dark.png`、`current/03-bots-panel-light.png`。

3. **Bots 面板在移动端是 44% / 56% 的叠饼，不是可用页面。**
   `BotsPanel` 被 `@media (max-width: 760px)` 改成上下两栏：上栏 44% 放 rail，下栏 56% 放 content。上栏出现巨大 `TINYBOTS HUB / Bots` 标题和空白；展开 Sunny 后 6 个子项只能看到 4 个（Routines / Run limits 被裁掉）。下栏又重复显示一遍 bot 卡（overview 的 `Current chat / Settings ›`）。弹窗标题、rail 标题、rail 里的 `BOTS` 标题形成三层重复。
   证据：`current/03-bots-panel-light.png`、`current/04-bots-panel-sunny-light.png`、`current/04-bots-panel-sunny-dark.png`。

4. **Settings 移动端同样被 44% / 56% 分栏，标题和内容对不上，且上下两个独立滚动区。**
   顶部标题是 `AI providers`，rail 里又写 `TINYBOTS HUB / App settings`，再下面才是 `Connections`。rail 只露出 3 个完整项 + `Personal & security` 被裁一半；body 只露出 3–4 个 provider，要滚 rail 选下一个页面，再滚 body 看内容。作用域也混在一起：bot 级（This bot）与 Hub 级（Tinybots）共用同一标题与同一 rail。
   证据：`current/05-settings-panel-light.png`、`current/05-settings-panel-dark.png`；加上 settings 评审的 IA 结论（`docs/design/mobile/` 同级 `settings-design-review/design-review/report.md` 的 Two rooms 方向）作为改进依据。

5. **暗色模式有硬编码对比 bug。**
   - `.botSubitem:hover { background: #eef2f5; color: var(--ink); }`：暗色下 `--ink` 是白色，hover 时白字压在浅灰底上，`Model` 一行几乎不可读；
   - `.selected .session[aria-current="true"] { background: #fff; color: #1d2228; }`：暗色下橙色 bot 卡里嵌一条硬白 session 行；
   - 底部 nav 使用 `chrome-light` 图标，在暗色底上变成低对比灰块。
   证据：`current/04b-bots-panel-sunny-hover-dark.png`、`current/02-bot-switcher-sheet-dark.png`、`current/01-chat-dark.png`。

6. **键盘打开态没有为输入让位。**
   在 390×470（模拟键盘弹起后的可视区）里，固定 header + footer 仍占 206px，thread 只剩 264px；底栏依然坐在键盘/输入框之间。真实 PWA 里这是最需要「输入区独占底部」的时刻。
   证据：`current/07-keyboard-open-light.png`。

7. **可读性与图标尺寸低于自身规范。**
   nav label 10.5px（<12px 标签最小线）；header 角色副标题 11px；nav 里的 chrome 图标只有 18px，而 `Art.tsx` 注释明确写了 chrome 图标只应在 24px 以上使用，18px 在截图里已经糊成色块。
   证据：`current/01-chat-light.png`。

8. **Deck 在移动端完全没有入口。**
   `Deck` 目前只存在于 `m2-bot-home-prototype` 的 Milestone 2 原型里；当前 `packages/web` 移动端没有 Deck 入口。owner 决策要求保留 C · Deck liquid chrome 命名与图标，因此本次把它作为低频目的地统一设计（不放在拇指区），并在三个方向里都给出到达路径与页面。
   证据：m2 原型 `design-review/milestone-2/screens/10-mobile-bot-home.png`、`assets/icons/deck.webp`；当前 `MobileTabs.tsx` / `Header.tsx` 无 Deck。

---

## 3. 三个方向（可点击原型）

主交付：`docs/design/mobile/prototype/tinybots-mobile-prototype.html`（单文件，1.46MB，46 个内嵌资产，双击可开）。
展示板：`docs/design/mobile/screens/overview.png`。
每个方向 8 个状态截图（390×844，DPR 2）：`screens/dir-a|b|c/01-chat` → `08-keyboard`；对应状态：主聊天、切聊天、切 Bot、低频入口、Deck、Bots 设置、Settings、键盘。

### A · Edge strip（light；`screens/dir-a/`）

- **主聊天**：顶部 `tinybots` 品牌行 → 横向 bot 条（Pip / Sunny / Blossom / Nox 四个纯色块，Blossom 与 Nox 用透明整身角色从色块里冒出来）→ 当前 bot 的 chat chips（Project notes / Weekly report / + New chat）→ 对话 → 只有输入框的底部。没有底栏。
- **切聊天**：点 chat chips，或在 thread 上左右滑；截图 `02-chats` 已切到 Weekly report。
- **切 Bot**：点顶部 bot 条；`03-bots` 切到 Blossom，角色变粉、chips 变 Launch poster / Color pass、输入框 placeholder 变 Message Blossom…。
- **低频入口**：点左上 app icon 或从屏幕左缘右滑打开 `Jump to` 抽屉；Deck / Bots / Settings / Routines / Computers 全部 62px 大行。
- **Deck / Bots / Settings**：Deck 用 `deck.webp` + `Pip's Deck`，Computers 卡里是 `Let Pip choose` / MacBook Pro；Bots 设置 Shared memory 置顶 + 展开 bot 的 2×3 设置子项；Settings 全屏、This bot / Tinybots 两段作用域。
- **键盘**：顶栏压缩为 50px（Pip · Project notes），chips 隐藏，输入框 + 键盘占底部，无底栏。
- **取舍**：最贴近 plush 资产的玩味气质，顶部 bot 条一眼可见；但顶部条 + chips 占 214px（28% 内容高），顶部条不在拇指区，左缘手势会和 iOS 返回手势打架，滑动切 chat 可发现性弱。`direction-approved.md` 未选定前不建议直接作为唯一方案。

### B · Header sheet（dark first；`screens/dir-b/`）

- **主聊天**：整块 Blossom 粉色顶栏（透明整身 Blossom + `Blossom` + `Launch poster ▾` 白色胶囊 + `⋯`）→ 深色对话 → 输入框。没有底栏。
- **切聊天 / 切 Bot**：点顶栏任意位置打开 `Switch` 底部 Sheet，顶部两段 `Chats` / `Bots`；`02-chats` 是 Chats 页，`03-bots` 是 Bots 页（2×2 纯色角色卡，透明 Blossom 与 Nox，当前项白描边 + 勾）。点击即切并关闭 Sheet。
- **低频入口**：点 `⋯` 打开 `More` Sheet：Deck（`deck-dark.webp`）/ Bots / Settings / Routines / Computers。
- **Deck / Bots / Settings**：`Blossom's Deck`（粉色 hero + 透明 Blossom 整身）+ `Let Blossom choose`；Bots 设置 Shared memory 置顶；Settings 全屏深色、This bot / Tinybots 两段作用域。
- **键盘**：顶栏压到 68px，输入框紧贴深色键盘上方。
- **取舍**：信息架构最直接（一个 Sheet 解决两层切换），深色 + 粉/黄角色冲击力最强；但切 chat/bot 需要 2 次点击，顶栏触发器不在拇指最舒适区，Sheet 会遮住当前对话；深色优先需要补浅色主题配色。

### C · Input dock（light paper + honey；`screens/dir-c/`）

- **主聊天**：蜂蜜色 masthead（app icon 入口 + `Nox / Night helper` + `Deck` 按钮 + Settings 齿轮 + 透明整身 Nox 站在右侧）→ 白底对话 → 底部 dock：`Tomorrow's plan ▾` chat chip + `Nox ▾` bot chip（都在拇指区，44px 高）→ 56px 大输入 + 52px 黄色发送钮。无底栏。
- **切聊天**：点 chat chip 弹出底部 `Chats` Sheet（大行 + 当前项蜂蜜色 + New chat）。
- **切 Bot**：点 bot chip 弹出 `Bots` 2×2 角色 grid；`03-bots` 展示 Nox 选中；点 Sunny/Blossom/Pip 后 masthead 色块、角色、对话与主题色一起换。
- **低频入口**：Deck 与 Settings 直接在 masthead 右上（44px 触控，低频但一时找不到时也在）；app icon 打开 `Jump to` Sheet 收纳 Deck / Bots / Settings / Routines / Computers。
- **Deck / Bots / Settings**：`Nox's Deck`（蜂蜜色 hero + 透明整身 Nox + `Let Nox choose`）；Bots 设置 Shared memory 置顶（蜂蜜色卡）；Settings 全屏、This bot / Tinybots 两段作用域、粗描边卡片。
- **键盘**：masthead 压到 64px 并隐藏角色，chips + 输入框固定在键盘上方，无底栏；`08-keyboard` 里仍能一眼切 chat / bot。
- **取舍**：最直接回应两条 owner 痛点——底栏没了，最高频的切 chat / 切 bot 就在拇指区；Settings 变全屏；角色大而透明。代价是 masthead 144px + dock 138px 比旧版更吃垂直空间（thread 约 474px），硬边框/偏移阴影需要新增一组设计 token；顶部 Deck/Settings 故意不在拇指区（低频，可接受）。

---

## 4. 推荐（第一轮记录；owner 已选 A，见 §9）

**第一轮推荐 C · Input dock 作为主方向，并吸收 B 的 Sheet 切换器与深色主题方案。**

理由：
1. 直接解决 owner 的三条投诉：没有底栏；切 chat / 切 bot 在输入框上方、拇指够得到；Settings 变成全屏两段作用域。
2. 与 B 的差异在「触发位置」而不只是换皮：B 的入口在顶栏（需要先够到顶部再点 Sheet），C 的入口在底部拇指区（点击后同样用 B 式底部 Sheet）。C 更适合单手高频使用。
3. 保留 Deck / Settings 作为低频目的地：在顶栏有直接入口，也收纳在 `Jump to` 里；Deck 使用 owner 指定的 liquid chrome 图标与 `Deck` 命名。
4. 视觉上 C 的硬边框 + 纯色块 + 透明整身 Nox/Blossom 最接近「playful + solid color blocks」，且不依赖深色模式；后续可以加一套暗色 token（B 的深色视觉可以复用）。
5. 如果 owner 更偏好深色、或者更希望「顶栏只负责身份、切换是显式弹层」，B 是最接近的备选。

不推荐 A 作为唯一主方向：顶部 bot 条虽然好看，但不在拇指区，且头尾占用最多（214px），滑动与左缘手势的发现成本高；可以保留作 C 的二级手势（在 thread 上左右滑切 chat）而不作为主入口。

---

## 5. 约束核对

| 约束 | 落点 |
|---|---|
| playful copy & UI | Blossom / Nox / Pip 角色、`Jump to`、`Let Pip choose`、`On it.`、`Start fresh with Nox`、硬偏移阴影、大胶囊 |
| solid color blocks, no gradients | 全部纯色；源码 grep `gradient` / `backdrop-filter` / `color-mix` = 0；无毛玻璃 |
| concise functional UI copy | 界面无解释句；说明只在 `REPORT.md` / `directions.md` |
| bot characters large & vivid（repo 真素材、透明背景） | `blossom-solo.webp` 与 `obsidian-hero.webp` 透明整身；其余用 repo `avatars/*.webp`；未画新角色 |
| Deck 命名/图标（C · Deck liquid chrome） | `deck.webp` / `deck-dark.webp`（来自 m2 Milestone 2）；界面标签 `Deck`、`Pip's Deck` / `Blossom's Deck` / `Nox's Deck` |
| “Let {{bot name}} choose” | A：`Let Pip choose`；B：`Let Blossom choose`；C：`Let Nox choose`（Deck → Computers） |
| Shared memory at top of Bots settings | A/B/C 的 Bots 设置顶部第一行均为 `Shared memory`（含数量 1） |
| reuse existing app icons | `app-icon.png`、`chrome-light/dark` 全套、`deck.webp`、`Icon.tsx` 线性 SVG；没有新增图标风格 |
| 拇指区 / safe areas / 键盘打开态 | 见三方向；使用 IosFrame 状态栏 54 + Home Indicator 34，输入区与按钮避开 Home Indicator；键盘弹起时保留输入 + 切换，不保留底栏 |
| 视觉检查每个状态 | 24 张状态截图全部打开看过；`capture.mjs` 点击测试通过、0 pageerror、0 横向溢出 |

### 与 huashu-design 流程的对应

- 开工三件事：已运行 `learn.py` / `design_lint.py ledger` / `capabilities.py`（本机无 Python Playwright & 生图，素材走 T0 + repo 真实资产）。
- 三方向门：六张候选缩略图（`thumbs.html` → `screens/thumbs.png`）→ 选 A/B/C 做三张完整可点击原型 → 方向卡写入 `directions.md`；`direction-approved.md` 明确标记「待 owner 选择」。
- `design_lint.py check / compare / ledger` 因本机缺 Python 版 playwright 自动跳过，已在 `product-facts.md` 记录；改用 Node Playwright 完成截图、点击测试与人工逐张检查。
- 三方向展示板：`screens/overview.png`。

---

## 6. 产出路径

```
docs/design/mobile/
├─ REPORT.md                          ← 本报告（中文）
├─ directions.md                      ← 6 候选 + 3 方向卡 + 取舍
├─ brand-spec.md                      ← 真实素材/tokens/图标/文案规范
├─ product-facts.md                   ← 代码/实测事实 + 验证记录
├─ direction-approved.md              ← 待 owner 选择（Gate）
├─ thumbs.html                        ← 六张候选缩略图
├─ current/                           ← 当前状态真实截图（light + dark）
│  ├─ 01-chat-light.png / 01-chat-dark.png
│  ├─ 02-bot-switcher-sheet-light.png / -dark.png
│  ├─ 03-bots-panel-light.png / -dark.png
│  ├─ 04-bots-panel-sunny-light.png / -dark.png
│  ├─ 04b-bots-panel-sunny-hover-dark.png
│  ├─ 05-settings-panel-light.png / -dark.png
│  └─ 07-keyboard-open-light.png
├─ prototype/
│  ├─ tinybots-mobile-prototype.html  ← 单文件可点击原型（双击打开）
│  ├─ src.html / app.js / build.mjs   ← 可编辑源码与构建脚本
│  ├─ capture.mjs                     ← 截图 + 点击测试脚本
│  └─ assets/                         ← repo 素材拷贝（构建时内嵌）
└─ screens/
   ├─ overview.png                    ← 三方向展示板（phone frames side by side）
   ├─ thumbs.png                      ← 六候选缩略图
   ├─ dir-a/01-collapsed-chat.png … 12-dark-expanded.png（v2，见 §9）
   ├─ dir-b/01-chat.png … 08-keyboard.png
   └─ dir-c/01-chat.png … 08-keyboard.png
```

打开原型：直接双击 `prototype/tinybots-mobile-prototype.html`，或在浏览器打开；每台手机下方有 8 个状态切换按钮，手机内部也可点击交互（切 bot / 切 chat / 抽屉 / Sheet / Deck / Settings / 键盘 / 发送）。

---

## 7. 局限与未验证

- 原型里 Blossom / Nox 的示例 chat 与角色身份是为演示补的样例数据（真实 demo 快照里只有 Sunny / Pip）；Sunny / Pip 的真实 demo 内容仍保留在切换后的聊天里。真实实现应接现有 API 数据。
- 键盘是用纯 CSS/DOM 在 390×844 内模拟的，未在真实 iPhone Safari / 主屏 PWA 上测试 `visualViewport`、`interactive-widget` 与安全区 inset。
- A / C 只做了 light 主题；B 为 dark-first；三方向都未做完整暗色 token 对。
- 未做屏幕阅读器、真实后端状态（Devices/passkeys、provider 配置、OAuth 等）与真机触觉验证。
- 底栏移除后，Routines / Computers 等次级入口被收进 `Jump to` / `More`（低频，符合 owner 的优先级判断）；若后续这些入口频率上升，需要重新评估是否进入主界面。

## 8. 下一步

1. Owner 在 `A / B / C` 中选择或混搭（例如「C 的布局 + B 的深色」），把原话写入 `direction-approved.md`。
2. 选定后按方向落地：先做 `MobileTabs` 移除 + 新切换器 / Sheet + Settings 全屏两段作用域 + Bots 设置 Shared memory 置顶 + Deck 入口；补暗色 token；在真机 Safari 上验证键盘与安全区。
3. 实现时沿用现有 `tokens.css`、`ChromeIcon`、`AppIcon`、`deck.webp`，不引入新的图标风格或渐变。


---

## 9. Owner 选定 A · Edge strip 后的修订（v2）

### 9.1 owner 决定

> Owner picked direction A (Edge strip), with one change: during everyday chatting the top bot strip + chat chips must collapse or shrink, so the conversation gets the space. Still design only: no product code, no PR.

已写入 `direction-approved.md`；B / C 保留为备选。

### 9.2 选定的折叠 / 展开行为

**默认折叠：56px slim header。** 从左到右：44px bot 头像（点击直接展开 bot 条）、两行文字（bot 名 + 当前 chat 标题，标题后跟 chat 圆点，显示当前是第几个 chat）、26px 展开箭头、44px 可见的 `Jump to` 按钮（三个点 + 文字）。对话区直接从 slim header 下面开始；底部只有输入框，无底栏。

**展开状态**：slim header 保留，下面展开 `a-expand-region`（完整 bot 条 117px + chat chips 55px，合计 172px）；箭头旋转 180°。

**触发规则（已选并落地在原型）**

| 动作 | 结果 | 理由 |
|---|---|---|
| 默认 / 进入聊天 | 折叠 | 日常聊天 90% 时间只需要读和写；v2 折叠后 thread 从 v1 的约 462px 增至 **624px**（+162px，+35%） |
| 聚焦输入框 / 键盘打开 | 折叠为 48px 键盘态；不显示 strip/chips；`Jump to` 收成 38px 图标按钮 | 键盘已经占掉底部，顶部再展开只会把 thread 挤没；48px 仍保留 bot 名 + chat 标题 |
| 发送消息 | 折叠回日常聊天态 | 发送后焦点回到对话；不把切换器留在屏幕上 |
| thread 向下滚动（离开顶部 >28px） | 折叠（保留 scrollTop） | 「开始读长对话」就是最强的折叠意图；滚动时把空间让给内容 |
| 点 slim header 主区域 | 折叠 ↔ 展开切换 | 最直接的显式控制；箭头方向 + `aria-expanded` 表达状态 |
| 点头像 | 展开 bot 条（同时保留 chat chips 作为完整展开态） | 头像就是 bot 身份；点击它的人目标是换 bot，一次点击即可看到全部 4 个 bot |
| thread 顶部下拉 ≥44px（scrollTop ≤2） | 展开 | 在对话顶部下拉是自然的「拉出顶部内容」手势；仅在顶部生效，不与滚动阅读打架 |
| thread 向上滚回顶部 | **不自动展开** | 若自动展开，内容会在手指下突然位移；回到顶部后用下拉或点 header 显式展开更稳 |
| 选中某个 bot / chat | 切换后自动折叠 | 用户已经回到聊天；切换结果立刻在 slim header 的 bot 名 / chat 标题 / 主题色 / 圆点体现 |
| 点 `Jump to` | 打开底部 Sheet（Deck / Bots / Settings / Routines / Computers） | 低频入口始终可见、一击可达，不再依赖边缘手势 |

**过渡动效**：展开用 `Element.animate`：高度 0 → 展开区 scrollHeight、opacity 0 → 1、translateY -8px → 0，230ms `cubic-bezier(.2,.85,.25,1)`；配色和圆点即时切换。`screens/dir-a/03-mid-transition.png` 以 132px 高度（约 77% 展开进度）、opacity .72 记录中途帧：bot 条已完整出现、chat chips 只露出上沿。

**折叠态仍然快**

- **切 chat**：slim header 上左右滑 ≥36px 切换（首尾循环）；标题与圆点即时更新；折叠态不动、不展开。thread 上左右滑也可以切 chat（≥44px，作为次要手势）。
- **切 bot**：点头像一次展开 bot 条，4 个 bot 全在屏内，再点一次选中；选中自动折叠。
- **低频入口**：`Jump to` 44px 按钮常驻 slim header；一次点击打开底部 Sheet，5 行均为 60px 大行。
- 「一次点击到达任意 bot / chat」的实现方式：折叠态没有隐藏抽屉或边缘手势；头像 → 全部 bot（1 次点击打开），header → 全部 chat chips（1 次点击打开），chat 还可 1 次滑动直接切换；选择本身是第 2 次点击。

### 9.3 对比第一版 A 改了什么

| 项 | 第一版 A | v2 |
|---|---|---|
| 顶部结构 | 固定 42px 品牌行 + 92px bot 条 + 50px chat chips（约 218px） | 默认 56px slim header；展开时才出现 172px 的 bot 条 + chips |
| 默认 thread 高度 | 约 462px | **624px**（+162px） |
| 切 chat | 只能点 chips 或滑动 thread | 折叠态直接滑 slim header；标题 + 圆点即时反馈 |
| 切 bot | 顶部 bot 条常驻 | 头像触发展开 bot 条；选中自动折叠 |
| 低频入口 | 左缘右滑抽屉（与 iOS 返回手势冲突） | 删除边缘手势；`Jump to` 44px 可见按钮 → 底部 Sheet |
| 键盘态 | 50px 紧凑 head，无切换 | 48px slim header（保留 bot 名 + chat 标题，Jump to 收成图标）；无 strip/chips；thread 421px |
| 暗色 | 无 | 完整暗色 token：页面 `#12171C`、header/卡片/输入/sheet/bubbles；`chrome-dark` + `deck-dark`；状态栏切白字；主题切换可跨预设保持 |
| 原型状态 | 8 个，仅 light | A 面板 10 个状态 chips + Light/Dark 切换；新增过渡中帧、折叠滑切、暗色折叠/展开 |
| B / C | 保留 | 保留不变（仍可点击） |

### 9.4 新截图路径

全部在 `docs/design/mobile/screens/dir-a/`（390×844，DPR 2）：

- `01-collapsed-chat.png` — 折叠主聊天（默认）
- `02-expanded.png` — 展开（完整 bot 条 + chat chips）
- `03-mid-transition.png` — 展开中途帧
- `04-switch-chat-collapsed.png` — 折叠态滑动切到 Weekly report（圆点第 2 个激活）
- `05-switch-bot-expanded.png` — 点头像展开 bot 条
- `05b-switch-bot-blossom-collapsed.png` — 选中 Blossom 后自动折叠（粉色主题 + 标题更新）
- `06-jump-to.png` — 可见 Jump to 按钮打开的底部 Sheet
- `07-deck.png` — Deck（`Let Pip choose`）
- `08-bots-settings.png` — Bots 设置（Shared memory 置顶）
- `09-settings.png` — Settings（This bot / Tinybots）
- `10-keyboard.png` — 键盘打开态（48px slim header，无展开区）
- `11-dark-collapsed.png` — 暗色折叠
- `12-dark-expanded.png` — 暗色展开
- 展示板：`docs/design/mobile/screens/overview.png`（A 默认折叠，右上角有 Light / Dark 切换）

已逐张打开检查；`prototype/capture.mjs` 同时断言：默认折叠、header 展开/折叠、头像开 bot 条、选 bot 自动折叠、header 滑动切 chat、Jump to 5 行、Deck 的 `Let Pip choose`、Sets scope、Bots 的 Shared memory 置顶、聚焦输入弹键盘并保持折叠、Done 关、发送后折叠、thread 滚动折叠、顶部下拉展开、暗色切换与状态栏，0 pageerror / 0 横向溢出。

### 9.5 给 `packages/web` 的 PR 拆分（仅提案，未实现）

目标：在现有 React 19 + `react-aria-components` + Tailwind v4 代码里增量实现 A v2，**保留桌面侧栏与桌面 Header 不变**，只在 `max-width: 800px` 生效。建议按以下 6 个 PR 顺序合入（每个都可独立回滚/截图验收；PR 1–5 必需，PR 6 取决于 Deck 是否已在 main）。

**PR 1 — 移动端 slim header 与折叠状态机（壳层）**
- 范围：`App.tsx`、`Header.tsx`、`Composer.tsx`、`index.css`、新增 `components/mobile/MobileChatHeader.tsx`（或 `MobileSlimHeader.tsx`）；`MobileTabs` 在 `<=800px` 从 `<footer>` 移除（保留组件与桌面侧栏不变，后续 PR 可删旧代码）。
- 内容：56px（键盘 48px）slim header，44px 头像按钮 + bot 名/当前 chat 标题 + chat 圆点 + `aria-expanded` 箭头 + 可见 `Jump to` 按钮；折叠/展开状态、过渡动画（CSS transition 或 WAAPI，尊重 `prefers-reduced-motion`）；聚焦输入框、发送后、thread 滚动 >28px 自动折叠；顶部下拉 ≥44px 展开；恢复 scrollTop；使用 `visualViewport` / `interactive-widget` + `env(safe-area-inset-*)` 处理真实 iOS 键盘与安全区。
- 测试：`vitest` 组件状态机（折叠/展开/键盘/滚动）；Playwright 390×844 截图对比；真实 iPhone Safari/PWA 手测键盘与下拉。
- 注意：不要用 `scrollIntoView`（iOS 键盘会顶飞页面）；用显式 scrollTop 恢复。

**PR 2 — 折叠态切换：header 滑动、头像展开 bot 条、chat chips**
- 范围：`MobileChatHeader.tsx`、新增 `MobileBotStrip.tsx` / `MobileChatChips.tsx`（或独立子组件）；`lib/store.ts` 复用现有 `selectSession` / bot 选择动作，不新增业务状态。
- 内容：slim header 横向 pointer 手势 ≥36px 循环切 chat（`touch-action: pan-y`，带 350ms click 抑制）；thread 横向滑动切 chat（≥44px，次要）；头像点击展开 bot 条；bot 条 4 个纯色块（透明整身 Blossom/Nox + 头像 Pip/Sunny）；chat chips + `New chat`（live 模式保留现有创建 session 行为）；选中自动折叠；`aria-label` / `aria-current` / 键盘可达（header 用真实 button）。
- 测试：滑动切 chat、点 bot 切换、选中折叠、键盘 focus 顺序；Playwright 移动端用例；不引入边缘手势。

**PR 3 — 可见 `Jump to` 与底部 Sheet**
- 范围：`MobileChatHeader.tsx`、`ModalHost.tsx`、`packages/web/public/assets/icons/`（加入 `deck.webp` / `deck-dark.webp` 或从 m2 移植），新增 `screens/JumpToSheet.tsx`（或复用 `Sheet` 的 mobile screen）。
- 内容：`Jump to` 44px 按钮 → 底部 Sheet，5 行：Deck（liquid chrome 图标）、Bots（Shared memory 顶部）、Settings、Routines、Computers；复用现有 `openBots` / `openAppSettings` / `openScreen` 动作；关闭后回到原 chat；不实现任何左缘抽屉/边缘手势。
- 测试：从折叠态一键打开 5 行、Deck/Settings/Bots 路由、Esc/点击遮罩/drag 关闭、焦点归位。
- 依赖：Deck 页面若尚未在 web 中存在，先接路由占位或排在 PR 6 之后。

**PR 4 — Settings 与 Bots 设置的移动端全屏两段作用域**
- 范围：`AppSettingsPanel.tsx`、`BotsPanel.tsx`、`ModalHost.tsx`、`index.css`（移除/覆盖 `@media (max-width:760px)` 的 44%/56% 上下分栏）。
- 内容：移动端全屏（而非 90dvh 分栏底层 Sheet）；顶部两段 `This bot` / `Tinybots`；Bots 设置第一行固定 `Shared memory`（含数量）再列 bot；Expanded bot 用 2×3 子项 grid；Settings 全屏列表带 chrome 图标与作用域计数；保留桌面两栏/rail 布局；处理 `aria-current`、返回按钮与 `openScreen` 栈。
- 测试：从 Jump to 进入 Bots/Settings、切换 scope、展开 bot、Shared memory 置顶、返回保留 chat；用 settings-design-review 的验收项迁移测试。

**PR 5 — A 的暗色主题与现有暗色对比修复**
- 范围：`styles/tokens.css`、`index.css`（暗色媒体查询）、`Art.tsx` / `ChromeIcon` 增加 surface tone 选择（浅色 surface 用 chrome-light，深色用 chrome-dark）；`index.html` theme-color/status bar 适配（PWA）；顺带修 `.botSubitem:hover` 与 `.selected .session[aria-current]` 的硬编码浅色。
- 内容：A 暗色 surfaces/bubbles/composer/sheet/subpage 全部走 token；`deck-dark.webp`；暗色下 `Jump to` 为白底深字，bot 条选中为白色内描边；若产品不做手动主题切换，则跟随 `prefers-color-scheme`；若需要手动 Light/Dark，再单独加设置项（本设计方向不新增 app-wide 主题设置）。
- 测试：390×844 暗色截图对照 `11-dark-collapsed.png` / `12-dark-expanded.png`；对比度检查 ≥4.5:1；暗色 hover/selected 回归测试。

**PR 6（依赖项）— Deck 移动端表面与 `Let {{bot name}} choose`**
- 范围：仅当 Milestone 2 Deck 尚未进入 `packages/web` 时：引入 Deck 屏/数据接口占位、`deck.webp`/`deck-dark.webp`、移动端 Deck 布局；Computer 选择器复用当前 `MachinePicker` 的行为，文案保持 `Let {{bot name}} choose`。
- 内容：Jump to → Deck；Deck hero 用真实透明角色（Blossom/Nox）或头像；`Let <bot> choose` 为自动选择的默认项；Bots 设置 Shared memory 入口保持顶部。
- 测试：Jump to → Deck → back；`Let Pip/Blossom/Nox choose` 文案；透明素材与暗色下 `deck-dark.webp`。

**实施顺序与验收**
1. PR 1 → PR 2（先让日常折叠态可用）→ PR 3（低频入口）→ PR 4（Settings 修复）→ PR 5（暗色）→ PR 6（Deck）。
2. 每个 PR 都跑 `pnpm --filter @tinybots/web test` + `typecheck` + Playwright 390×844 截图（含 keyboard 态）；保留桌面 1440×900 回归截图。
3. 建议 PR 1 先用一个仅本地的开关/`?mobileHeader=1` 验证，再默认开启；旧 `MobileTabs` 在 PR 4 之后删除，避免两套移动导航并存。

### 9.6 仍需确认

- 真实 iOS Safari / 主屏 PWA 上的 `visualViewport` 键盘高度、`interactive-widget=resizes-content` 行为、下拉手势与页面滚动/下拉刷新冲突，需要真机 spike。
- Deck 在 `packages/web` 的落地时间与数据接口；Jump to 的 Deck 行依赖它。
- 暗色是否仅跟随系统，还是之后新增手动切换（本方向默认跟随系统，不新增 app-wide 设置）。
- 选中 bot 后是否要短暂显示一个 toast（当前直接折叠 + 主题/标题变化，无 toast）。

### 9.7 实现备注（PR #128：桌面暗色图标对比度）

PR 5（#128）除移动端暗色外，**有意**改动了桌面端 `prefers-color-scheme: dark` 下的两处，作为对比度修复，不是移动端范围外的顺带改动：

- 侧栏 chrome 图标在暗色下使用 chrome-dark 版本（之前是浅色调图标，落在浅色 hover 底上几乎看不清）。
- `.botSubitem:hover` 使用 `var(--frost)`（之前 hover 的子项文字在浅色 hover 底上不可读）。

浅色模式与桌面布局不受影响。PR #128 描述里有桌面暗色的前后对比截图（Bots、Settings 各一组）。

触摸手势实现备注（PR #124）：Chromium 在竖向 pan 的第一个 `touchmove` 之后就会触发 `pointercancel`，所以触摸拖拽只由 `touchend` / `touchcancel` 结束；`pointercancel` 只重置鼠标/笔拖拽（`src/lib/gestures.ts`）。已用 CDP 真实触摸事件验证下拉展开。
