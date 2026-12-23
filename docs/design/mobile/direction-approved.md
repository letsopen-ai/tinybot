# direction-approved.md

状态：**已选定：A · Edge strip（修订版：可折叠 slim header）**。

日期：2026-12-23
选择来源：owner 通过 coordinator 下达（task_68bc1f641740）。

owner 原话（英文原文）：
> Owner picked direction A (Edge strip), with one change: during everyday chatting the top bot strip + chat chips must collapse or shrink, so the conversation gets the space. Still design only: no product code, no PR.

## 记录

- 选定方向：**A · Edge strip**（不是混搭；B / C 保留为备选）。
- 唯一变更：日常聊天时顶部 bot strip + chat chips 必须折叠或缩小，把空间还给对话。
- 修订落点：
  - 默认折叠为 56px slim header（键盘打开 48px）：小头像 + bot 名 + 当前 chat 标题 + chat 圆点 + 展开箭头 + 可见的 `Jump to` 按钮。
  - 展开 = 完整 bot strip + chat chips。
  - 展开/折叠行为与取舍见 `REPORT.md` §9；交互原型见 `prototype/tinybots-mobile-prototype.html`（A 面板，含 Light / Dark 切换与 10 个状态 chips）。
  - 左缘滑动抽屉已删除，改为可见 `Jump to` 按钮 + 底部 Sheet；新增 A 的暗色版本。
- 截图：`screens/dir-a/01-collapsed-chat.png` … `12-dark-expanded.png`；展示板 `screens/overview.png`。
- 约束：本轮仍是设计稿与本地原型；**未修改 `packages/web`，未提交、未提 PR、未部署**。
