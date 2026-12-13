# 主对话小游戏接入说明（五子棋 · 二十一点）

两个新游戏均完全沿用 `pages/oldmaid.js` 的同一套机制：独立脚本挂在 `#view-chat` 内、通过 `window.enqueueUserMessage(...)` 发送起止块标记 / 局面提示 / 结算消息、通过水位线与已消费消息 id 读取主对话回复、支持 `localStorage` 按会话刷新恢复，且**无需额外公共依赖文件**，各自独立引入即可。

---

## 一、新增文件一览

| 游戏 | 脚本 | 样式 | 全局对象 |
| --- | --- | --- | --- |
| 五子棋 | `pages/gomoku.js` | `pages/gomoku.css` | `window.Gomoku` |
| 二十一点 | `pages/blackjack.js` | `pages/blackjack.css` | `window.Blackjack` |

---

## 二、怎么挂到 `index.html`

### 1. 引入 CSS（放到 `<head>` 里，`oldmaid.css` 旁边）

```html
<link rel="stylesheet" href="/pages/gomoku.css?v=20261204a">
<link rel="stylesheet" href="/pages/blackjack.css?v=20261204a">
```

### 2. 引入 JS（放到 `</body>` 前，`oldmaid.js` 旁边）

```html
<script src="/pages/gomoku.js?v=20261204a"></script>
<script src="/pages/blackjack.js?v=20261204a"></script>
```

> 版本号建议统一用 `?v=20261204a`（后续改动递增字母 `b/c/...` 即可破缓存）。

### 3. 挂进「+ → 玩游戏」菜单（`GAME_LIST`）

在 `index.html` 的 `GAME_LIST` 里照抽鬼牌的样子加两项，入口函数与 `OldMaid` 一致（`open()` 和 `start()` 互为别名）：

```js
{ id: 'gomoku',    name: '五子棋',   open: () => window.Gomoku && window.Gomoku.start() },
{ id: 'blackjack', name: '二十一点', open: () => window.Blackjack && window.Blackjack.start() }
```

### 4. 可选联动（按需自行挂）

- **`pages/game-open.js`**：若希望 AI 发 `[[开游戏: 五子棋]]` / `[[开游戏: 二十一点]]` 自动弹窗，可在 `openTarget(name)` 中增加对应分支调用 `window.Gomoku.open()` / `window.Blackjack.open()`。
- **`pages/scoreboard.js`**：两个游戏分出胜负后都会异步 `POST /home/game-record`（平局不上报），`game` 字段分别为 `'gomoku'`、`'blackjack'`，成功后派发 `gomoku:game-recorded` / `blackjack:game-recorded` 事件。可在 `GAME_NAMES` 中补上 `'gomoku': '五子棋'`、`'blackjack': '二十一点'` 并监听这两个事件即时刷新战绩板。

---

## 三、块标记名称

与抽鬼牌的 `[[块开始: 抽鬼牌 | game]]` / `[[块结束]]` 保持一致格式：

| 游戏 | 开始标记 | 结束标记 | 自定义事件 | localStorage 前缀 |
| --- | --- | --- | --- | --- |
| 五子棋 | `[[块开始: 五子棋 | game]]` | `[[块结束]]` | `gomoku:block-line` | `app_gomoku_state_v1:<sessionId>` |
| 二十一点 | `[[块开始: 二十一点 | game]]` | `[[块结束]]` | `blackjack:block-line` | `app_blackjack_state_v1:<sessionId>` |

生命周期与 `oldmaid.js` 完全一致：
1. 开新局前若检测到同游戏的未闭合块，先补发 `[[块结束]]`，再发 `[[块开始: ... | game]]`。
2. 终局时先通过 `enqueueUserMessage` 发结算消息（确保结局留在块内），再发 `[[块结束]]`。
3. 结算与提示消息均以**她的身份**发出，人称严格遵守：**我 = 她（玩家），你 = AI（助手）**（她赢 →「我赢了」，AI 赢 →「你赢了」）。

---

## 四、指令格式与规则

两个游戏都**只认独占一行的指令**（整行 `trim()` 匹配；允许行尾带句号、感叹号、emoji，但不允许问号 `?`/`？`，也不允许行首行尾夹带其他中英文或数字）。正文里顺口提到（如「我想落子 H8」「要牌吗」「先停牌吧」）一律当普通聊天忽略。

### 1. 五子棋（`window.Gomoku`）

- **棋盘**：15×15，列 `A`–`O`，行 `1`–`15`（天元为 `H8`）。
- **先后手**：AI（助手）执黑先手，她（玩家）执白后手。开局后自动向主对话发开局提示请 AI 落第一子。
- **落子指令**：双方均为独立一行 **`落子 列行`**，例如：
  ```text
  落子 H8
  ```
  - 大小写不敏感（`落子 h8` 同样识别）；超出 `A`–`O` / `1`–`15` 或落在已有子位置时拒绝执行并提示重试。
  - 她既可以直接点棋盘交叉点（面板会自动连同可选附言与 `落子 XX` 发进主对话），也可以直接在主对话里发含独立一行 `落子 XX` 的消息。
- **胜负与和棋**：横、竖、两条斜线任意方向连成 5 子（或以上）即胜；下满 225 子无人五连判和棋。

### 2. 二十一点（`window.Blackjack`）

- **角色与简规**：AI（助手）坐庄，她（玩家）为闲家；标准 52 张牌；A 自动按 1 或 11 取不爆牌最优值，J/Q/K 算 10；21 点按 1:1 直接结算，不设保险。
- **操作指令**：双方均为独立一行 **`要牌`** 或 **`停牌`**，例如：
  ```text
  要牌
  ```
  ```text
  停牌
  ```
  - 玩家回合：她可点面板按钮「要牌 / 停牌」，也可在主对话发独立一行「要牌」或「停牌」。爆牌立即判庄家胜；凑满 21 点自动停牌转庄家回合。
  - 庄家回合：她停牌后翻开庄家暗牌，面板将双方牌面与点数发进主对话，循环等待 AI 单独一行回复「要牌」或「停牌」，直到庄家停牌、凑满 21 点或爆牌后结算。

---

## 五、界面布局说明

- **不占满整屏**：桌面端（`>= 768px`）靠右半边悬浮（宽约 `44vw–46vw`，上限 `390–430px`），左侧主对话始终可见且可正常滚动和输入；手机端在底部紧凑展开（上限 `60vh–66vh`）。
- **收起为状态条**：两个游戏顶部均有「收起」按钮（也可调 `Gomoku.collapse()` / `Blackjack.collapse()`），收起后缩为底部单条状态条，实时显示当前回合 / 点数，点「展开」随时还原。
