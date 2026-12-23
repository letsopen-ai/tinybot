# tinybots mobile · 方向卡（huashu-design 三方向门）

基线：`letsopen-ai/tinybots`，本 worktree HEAD `0fc99d7`（`niechen/dartfish`）。
范围：只读审阅 + 本地设计产物；未改产品代码、未提交/推送/部署、未对外发布。
用户原话约束：顶部/底部导航问题见任务描述；owner 决策：playful copy and UI、solid color blocks、no gradients、concise functional UI copy（解释写在报告里）、bot characters large and vivid（repo 真素材、透明背景）、Deck naming/icon = C · Deck liquid chrome、`Let {{bot name}} choose`、Shared memory at top of Bots settings、reuse existing app icons、visually inspect every state。

## 共同 spec（三方向同一输入）

- 产品：tinybots PWA，多 bot 聊天 + 每 bot 多 chat + Deck（bot 主页）+ Bots 设置 + App Settings。
- 受众与场景：单手拿手机、通勤/沙发上快速看消息和切换 chat；一只手拇指自然覆盖屏幕下半部。
- 核心信息：当前 bot 与当前 chat 永远可读；切 chat、切 bot 是最高频动作；Deck / Settings / Routines / Computers 是低频目的地。
- 情感基调：玩味、直接、有毛绒角色感；不装可爱、不解释。
- 输出格式与尺寸：单文件可点击 HTML，三个方向各一台 390×844（iPhone 15 Pro 逻辑尺寸，沿用 huashu `ios_frame.jsx` 的边框、灵动岛、状态栏、Home Indicator）；每个方向 8 个状态截图（390×844，DPR 2）。展示板 1440 宽。
- 设计系统（来自 repo）：Plus Jakarta Sans；Paper `#FFFFFF`、Frost `#F3F5F7`、Ink `#1D2228`、Line `#E5E9ED`、Grey `#6E7781`；Bot accents Mint Deep `#05CA47` / Apricot `#F6A35D` / Citron `#C0D956` / Honey `#E8BE47` / Blossom `#FF5FA2` / Obsidian `#1D2228`。
- 真实素材：`avatars/*.webp`（六个 plush 头像）；`poses/blossom-solo.webp` 与 `crates/tinybots-node/ui/assets/obsidian-hero.webp` 两张透明整身角色；`icons/chrome-light|dark/*.webp`；`app-icon.png`；`deck.webp` / `deck-dark.webp`（m2 Milestone 2 的 C · Deck liquid chrome 192×192 alpha 图）。
- 已知约束：无渐变、无 `color-mix`、无毛玻璃；文本可读性（正文 ≥14px，标签 ≥11–12px，对比度 ≥4.5:1）；触控目标 ≥44px（顶部/底部按钮与切换项按 44px 处理）；safe area 用 `env(safe-area-inset-*)`；键盘打开时保留对话区与输入区，不让低频导航挤占键盘上方。

## Phase 4 · 六个候选 → 六张缩略图 → 选三张

缩略图：`thumbs.html` → `screens/thumbs.png`。

| # | 逻辑与来源 | 借的是什么 | 主角素材 | 骨架 | 胆量花在哪 | form 来自内容的哪里 |
|---|---|---|---|---|---|---|
| 1 | 最佳设计师 · **Collins**（品牌系统，纯色大色块 + 超大字重） | 大色块分区、字体对比、把每个 bot 当一张唱片封面；无衬线粗体压住小信息 | 六个 plush 头像 + 两张透明整身角色 + liquid chrome 图标 | **A · Sticker Strip**：顶部横向 bot 条，下面 chat chips，底部只留输入 | 顶部 bot 条：角色半身/整身从纯色块里冒出来，像贴纸板 | 每个 bot 都有自己的 plush 角色和主题色，切换 bot 就该像翻贴纸 |
| 2 | 最佳设计师 · **Instrument**（克制、编辑式网格、强排版层级） | 网格与留白、左对齐大标题、细边框与硬偏移阴影、少量高饱和色块 | 透明整身 Nox + 透明 Blossom，白色/蜂蜜色块 | **C · Input Dock**：去掉底栏，输入区 + chat/bot 切换 chips 独占拇指区，Deck/Settings 留在顶栏 | 输入框上方两个 44px 大胶囊，把「切 chat / 切 bot」做成像键盘一样常驻的拇指控件 | 聊天是最高频动作，输入框就是主界面；把「下一句」和「换对象」放在同一只手里 |
| 3 | 现实参照 · **Partiful**（大胆纯色块、超大字号、贴纸感角色、口语化文案） | 纯色满版头部、角色压在色块上、胶囊标签、俏皮短句 | 透明 Blossom 整身 + 六个 plush 头像 | **B · Header Sheet**：顶栏整块 bot 色 + 角色 + 「Bot 名 / 当前 chat ▾」触发底部切换 Sheet | 顶栏把当前 bot 和当前 chat 合成一个 44px 高的切换触发器，点开是一个 Sheet 里 Chats / Bots 两栏 | 同一 bot 的多个 chat + 多个 bot 是两层切换，一个 Sheet 两层分页正好对应 |
| 4 | 现实参照 · **Things 3**（Cultured Code，原生精修、底部大输入、克制卡片） | 底部输入、缩进分隔线、极少量强调色、干净的空状态 | plush 头像 + 透明角色 | Quiet Deck：无顶部 bot 条，顶部细标题，底部大输入，切换靠下拉 | 极静 | 聊天工具的功能密度可以靠留白撑住 |
| 5 | 秒数轮盘 · App #1 **Hardware Panel**（S=12 → 12%12+1=1） | 方格阵列、丝印标签、单一信号橙、按键厚度 | 头像贴进方形键帽 | Panel Grid：2×2 方格 bot 切换 + 参数式控制 | 把 chat 切换做成硬件按键阵列 | 多 bot 是多个通道，像调音台通道 |
| 6 | 秒数轮盘 · East #1 **吕敬人书籍设计**（S=12 → #1） | 天头小、地脚大、版心偏移、朱砂只点一处 | 透明角色 + 纯文字 | Book Margin：大留白、竖排题签、底部大输入 | 书页式留白 | 对话像一页页翻过去的札记 |

**选三张**（标准：单看够好、三张彼此不同、不撞最近项目、不迁移用力过猛）：
- 选 **1 → A Edge strip**：纯色块 + 角色贴纸板，最贴近 tinybots 的 plush 资产。
- 选 **3 → B Header sheet**：同一媒介（iOS 消费级 App）的强参考；直接解决「两层切换」的信息架构。
- 选 **2 → C Input dock**：与 A/B 的骨架和温度都不同；正面回应「底栏占拇指区」和「高频动作不突出」。
- 落选 4/5/6 留作备选：Quiet Deck 太静、和现有 Card Studio 区分不足；Panel Grid 是万能隐喻，去掉后信息更清楚；Book Margin 对英文聊天 UI 的排印支撑不足。

## 三张方向卡（完整版）

### A · Edge strip（owner 已选；v2 可折叠 slim header）
- 逻辑与来源：最佳设计师 Collins；`thumbs.html` #1。owner 于 2026-12-23 选定，唯一修改：日常聊天时顶部 bot 条 + chat chips 必须折叠/缩小，把空间还给对话。
- 借的是什么：纯色块、超大名字、角色从色块里冒出来；不用渐变，不用装饰线。
- 主角素材：`avatar` 六个 plush 头像；`blossom-solo.webp`、`obsidian-hero.webp` 透明整身角色在展开的 bot 条里占满色块。
- 骨架（v2）：默认 56px slim header（小头像 + bot 名 + 当前 chat 标题 + chat 圆点 + 展开箭头 + 可见 `Jump to` 按钮）→ 对话 → 底部只有输入框。展开时 slim header 保留，下面展开完整 bot 条 + chat chips；键盘打开时 slim header 压到 48px，不展开。
- 展开/折叠：默认折叠；聚焦输入框、发送、thread 向下滚过 28px、选中 bot/chat 后自动折叠；点 slim header 切换展开，点头像直接展开 bot 条，thread 顶部下拉（≥44px）展开；展开用 230ms 高度 + 淡入 + 上移过渡（`screens/dir-a/03-mid-transition.png` 记录中途帧）。
- 折叠时切换：slim header 上左右滑切换 chat（≥36px，标题 + 圆点即时更新）；点头像一次展开全部 4 个 bot；`Jump to` 44px 按钮一次打开 Deck / Bots / Settings / Routines / Computers 底部 Sheet。无左缘抽屉。
- 状态覆盖：折叠主聊天 / 展开 / 过渡 / 折叠态滑动切 chat / 切 Bot（展开 + 选定 Blossom 后折叠）/ Jump to / Deck / Bots 设置（Shared memory 顶部）/ Settings / 键盘 / 暗色折叠 / 暗色展开。
- 代价：展开时仍占 228px（56 slim + 172 展开区）；顶部 slim header 不在拇指最舒适区，因此把切 chat 做成 header 滑动、把可见 Jump to 放在 header 右侧；暗色需补一套 A 专用 token；展开态布局与 v1 相近，但日常默认折叠后 thread 从约 462px 增至 624px（+162px）。

### B · Header sheet
- 逻辑与来源：现实参照 Partiful（纯色头部、大角色、俏皮胶囊）；`thumbs.html` #3。
- 借的是什么：整块 bot 色头部、角色压边、黑色/彩色胶囊、口语化短文案；深色底（Obsidian / `#12171C`）+ 实色卡片。
- 主角素材：`blossom-solo.webp` 透明整身（默认 bot Blossom）；`obsidian-hero.webp`（切到 Nox 时）；其他 bot 头像；`deck-dark.webp` 在深色面上。
- 骨架：顶栏色块（角色 + `Blossom` + `Launch poster ▾` + `⋯`）→ 对话 → 底部输入；点顶栏打开 Switch Sheet（Chats / Bots 两页），点 `⋯` 打开 More Sheet（Deck / Bots / Settings / Routines / Computers）。
- 胆量花在哪：整个顶栏就是一个 44px 高的切换触发器；Switch Sheet 里 Bots 用 2×2 纯色角色卡。
- form 来自内容的哪里：同 bot 多 chat 与多 bot 是两层列表，正好用 Sheet 的两个 tab 表达；色块头部就是这个 bot 的「封面」。
- 状态覆盖：主聊天 / 切聊天（Switch → Chats）/ 切 Bot（Switch → Bots，切到 Nox 色块变蜂蜜色）/ 低频入口（More Sheet）/ Deck（Blossom's Deck）/ Bots 设置（Shared memory 顶部）/ Settings / 键盘。
- 代价：切 chat/bot 需要 2 次点击（顶栏 → Sheet 选项）；顶部触发器不在拇指最舒适区；深色优先，浅色主题需要二次配色；Sheet 打开时遮住当前对话上下文。

### C · Input dock
- 逻辑与来源：最佳设计师 Instrument + 编辑式海报；`thumbs.html` #2。
- 借的是什么：硬边框 + 硬偏移实色阴影、左对齐大标题、高对比色块（Honey + Ink + Paper）、方形/圆角 12–16px 的纸面感、不用渐变。
- 主角素材：`obsidian-hero.webp` 透明整身 Nox（默认 bot，站在蜂蜜色 masthead 上）；`blossom-solo.webp` 在 bot picker 和 Blossom 主题里；头像；`deck.webp`。
- 骨架：masthead 色块（app icon 入口、bot 名/角色、Deck + Settings 两个 44px 图标、角色）→ 对话 → 底部 dock：chat chip + bot chip（都在拇指区，点击弹出底部 picker sheet）→ 56px 大输入 + 52px 发送；无底栏。
- 胆量花在哪：底栏彻底删除，输入区和两个 44px 切换 chips 一起占据底部拇指区；Deck/Settings 退到顶栏。
- form 来自内容的哪里：聊天应用的主要手势是「打字」和「换对话对象」；把这两件事放在同一只手里。
- 状态覆盖：主聊天 / 切聊天（chat chip → Chats sheet）/ 切 Bot（bot chip → Bots 2×2 角色 grid，主题色跟 bot 变）/ 低频入口（左上 app icon → Jump to sheet；Deck/Settings 同时在顶栏）/ Deck（Nox's Deck）/ Bots 设置（Shared memory 顶部）/ Settings（This bot / Tinybots 两段）/ 键盘（masthead 收缩，chips + 输入固定在键盘上方）。
- 代价：masthead 144px + dock 138px，比旧版更占垂直空间；硬阴影和粗边框需要设计系统里新增一套 token；顶部 Deck/Settings 图标故意不在拇指区（低频）；键盘打开时 chips 仍在键盘上方，占 52px。

## 方向选择
**owner 已选：A · Edge strip（v2 可折叠 slim header）**，见 `direction-approved.md`。第一轮推荐 C 的记录保留在 `REPORT.md` §4；A 的修订细节与 `packages/web` PR 拆分见 `REPORT.md` §9。
