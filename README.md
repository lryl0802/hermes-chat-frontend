# Hermes Agent 自用聊天前端（脱敏参考版）

## 这是什么

这是一套与 [Hermes Agent](https://github.com/NousResearch/hermes-agent) 后端网关对接的纯静态 Web 聊天前端（单页入口 `index.html` + `pages/` 模块化脚本与样式），采用原生 HTML / CSS / JavaScript + Tailwind CDN 构建，无需打包即可由 Nginx 等静态文件服务器托管。


## 声明

- **这是一个人深度定制的自用前端，不是通用产品。**它长成现在这样，是因为某个人每天用它、想要什么就加什么，不是为了给别人用而设计的。
- **不保证维护。**接口路径、反代规则、配套的小服务都跟作者自己的环境绑着，直接拿去开箱即用的概率很低。但结构是清楚的，当参考、当二次修改的起点都行。
- **不可商用**：不许拿它去做收费产品、收费服务，或者包装进商业产品里卖。
- 用得上就拿去改，出了问题自己修。作者按自己的习惯改，不承诺回复 issue。
- **许可证**：PolyForm Noncommercial 1.0.0，见 [LICENSE](LICENSE)。可以自己用、自己改、给别人看，**不能拿去商用**。

## 跑起来大概要改哪几处

本项目本身是纯静态文件，但需要配合 **Hermes 网关 + Nginx 反向代理（以及可选的配套辅助服务）** 才能完整运行。部署前通常需要检查并修改以下几处：

1. **反向代理与接口映射（Nginx 配置，需自行编写）**
   - `/api/`、`/v1/` → 反代到本机 Hermes 网关（默认 `127.0.0.1:8642`），并在代理层注入 `Authorization: Bearer <your-gateway-key>`。
   - `/upload/` → 配置文件上传目录（如 `alias /var/lib/app-uploads/; dav_methods PUT;`），用于图片、文件、语音消息落盘。
   - `/auth`、`/login`（可选）→ 若启用了登录鉴权，前端拦截 401/302 并跳转登录页；若不启用可删去 `index.html` 顶部登录检查脚本。

2. **入口配置（`index.html` 顶部）**
   - `window.APP_PINNED_SESSION`：位于 `index.html` 顶部 `<script>` 中，默认留空 `''`；如需将前端默认固定到某条 Hermes 会话 ID，可填入对应会话 ID（也可通过 URL 参数 `?session=<id>` 或 `?session=new` 覆盖）。
   - `<title>` 与默认展示文案：按需修改站点标题与占位提示文字。

3. **上传目录与写请求头（`pages/` 下相关脚本）**
   - 防跨站写请求头：默认使用 `X-App-Home: 1` 与 `X-App-Stickers: 1`，需与自建辅助服务校验逻辑保持一致。
   - 可选全局变量覆盖：
     - `window.APP_PICKER_ENDPOINT`（默认 `/picker`，用于 `pages/picker.js`、`pages/game-open.js`）
     - `window.APP_REMINDERS_API`（默认 `/home/reminders`，用于 `pages/reminders/reminders.js`）
     - `window.APP_TRANSLATE_ENDPOINT`（默认 `/translate`，用于 `pages/thinking-translate.js`）

4. **静态资源与个性化内容**
   - 头像与音乐页黑胶封面：`pages/music/music.css` 引用了 `/music/img/assistant.jpg`，需自行准备静态图片或替换路径。
   - 手写字体：`pages/lovebook.css` 注释中提到的字体目录默认位于 `/var/www/app/fonts/lxgw/`，可按需自托管或回退系统字体。
   - 卡片示例与小剧场路径：`pages/lovebook.js` 中为示例占位数据；`pages/theater/theater.js` 中的故事目录默认为 `/path/to/stories/<sid>`，需按实际后端目录调整。

## 主要文件说明

| 路径 | 作用说明 |
|---|---|
| `index.html` | 主单页入口：全局登录检查、Tailwind 主题变量、底部导航、主页/对话/设置/日记/状态/待办等视图骨架及脚本加载 |
| `pages/shared.js` | 公共组件：线性 SVG 图标库、头像/气泡构建、Markdown 渲染、时间格式化等 |
| `pages/chat/gateway.js` | Hermes 网关通信层：会话初始化/校验、分页拉历史、本地与网关记录对账、SSE 流解析 |
| `pages/chat/send.js` | 消息发送队列：支持连续排队发送、多模态图片/文件打包、流式收尾与错误兜底 |
| `pages/chat/render.js` | 聊天记录渲染引擎：虚拟列表/高度估算、思考链与工具调用折叠栏、媒体气泡与滚底控制 |
| `pages/chat/sessions.js` | 会话侧栏与管理：拉取网关会话列表、新建/切换/重命名/删除会话 |
| `pages/chat/menus.js` | 设置弹窗与生成参数菜单：模型列表拉取、温度/Token/思考预算等参数项 |
| `pages/chat/attachments.js` | 图片与文件上传模块：通过同源 `PUT /upload/` 上传并生成后端可识别的路径占位 |
| `pages/chat/stickers.js` | 自定义表情包与表情柜：渲染 `[表情:名称]` 标记并将表情图片附带发送给模型 |
| `pages/chat/voice-bar.js` | 语音消息播放条：解析 `[语音: ...]` 占位行并绘制可拖动波形播放器 |
| `pages/chat/voice-msg.js` | 语音消息录制与发送：前端录音上传并对接后端转写 |
| `pages/chat/archive-search.js` | 聊天历史留底与搜索：IndexedDB 本地索引、服务端全文搜索（`/home/search`）与上下文跳转（`/home/around`） |
| `pages/chat/lightbox.js` | 图片大图灯箱预览与收藏入口 |
| `pages/approval.js` | 工具调用审批卡片（通过/记住/拒绝）与指令小窗（如手动触发上下文压缩） |
| `pages/thinking-translate.js` | 英文思考链沉浸式翻译模块（对接 `/translate`） |
| `pages/voice-call.js` | 全双工语音通话视图与音频采集/播放逻辑 |
| `pages/home.js` | 主页看板逻辑：天气、纪念日、当前状态摘要、头像更换与快捷入口 |
| `pages/diary.js` / `diary.css` | 翻页日记本与月历视图（纪念日、随笔、只读来信列表） |
| `pages/xinchao.js` / `xinchao.css` | 状态详情页：展示实时状态摘要与 24 小时变化趋势 |
| `pages/todo.js` / `todo.css` | 待办/文件目录只读浏览器（桌面两栏 / 移动端两层） |
| `pages/picker.js` / `picker.css` | 轮询式问答选择弹窗（对接 `/picker`） |
| `pages/game-open.js` | 通过轮询 `/picker/game-pending` 远程唤起互动游戏或小剧场 |
| `pages/blocks.js` | 对话块（`[[块开始: ...]]` / `[[块结束]]`）折叠与自动摘要模块 |
| `pages/gomoku.*` / `blackjack.*` / `oldmaid.*` / `scoreboard.*` / `GAMES-README.md` | 内嵌在主对话中的互动小游戏（五子棋、二十一点、抽鬼牌）及战绩统计 |
| `pages/lovebook.js` / `lovebook.css` | 翻页留言卡片本组件 |
| `pages/theater/` | 小剧场互动故事阅读与续写面板 |
| `pages/cat/` | 电子养猫小屋子页面与像素/手绘素材 |
| `pages/music/` | 黑胶风格本地音乐播放器子页面 |
| `pages/moments/` | 动态/朋友圈式展示子页面 |
| `pages/reminders/` | 提醒单管理子页面 |
| `pages/trip/` | 旅行地图与游记子页面 |
