# 猫猫电子宠物贴图资源包 (`cat-pet-assets`)

按温馨水彩手绘暖色调目标界面全套制作，所有角色、道具与图标均已抠好透明底（PNG）、去除边缘杂色并统一锚点对齐，可直接放入前端项目使用。

## 目录结构

- `room/room_bg.png` (`1200×896`)：空房间等距底图（无猫、无碗、无界面文字）
- `cat/*.png` (`512×512`, 透明底 PNG，默认朝左，脚底基线对齐 `y = 462`，即 `90.2%`)：
  - `cat_idle.png`：乖巧坐姿待机
  - `cat_walk_1.png` / `cat_walk_2.png` / `cat_walk_3.png`：走路循环帧（推荐 `1 → 2 → 3 → 2`，每帧 `180ms`）
  - `cat_eat.png`：低头开心干饭
  - `cat_happy.png`：被摸摸眯眼微笑 + 小爱心
  - `cat_play.png`：抬爪欢快扑闹
  - `cat_sleep.png`：蜷成毛球熟睡 + zZ
  - `cat_hungry.png`：耷耳委屈巴巴（饱食/心情偏低时展示）
- `props/*.png` (`256×256`, 透明底 PNG，底部基线对齐 `y = 232`，即 `90.6%`)：
  - `prop_bowl_full.png`：满猫粮碗
  - `prop_bowl_empty.png`：空猫粮碗
  - `prop_yarn_ball.png`：珊瑚粉毛线球
- `icons/*.png` (`128×128`, 透明底 PNG)：
  - 状态条：`icon_bread.png`（饱食）、`icon_star.png`（精神）、`icon_smile.png`（心情）
  - 底部按钮：`icon_feed.png`（喂饭）、`icon_paw.png`（摸摸）、`icon_play.png`（陪玩）
  - 拓展状态：`icon_heart.png`（亲密度/更黏）、`icon_calendar.png`（长大天数）

## 给 CLI 的快速接入提示

1. 详细尺寸、推荐坐标、动画帧顺序和图二配色的 CSS 色值均已写在同目录的 `manifest.json` 里。
2. 所有小猫贴图默认朝左；向右移动时直接加 `transform: scaleX(-1)` 即可。
3. 小猫定位建议以脚底锚点 `(50%, 90.2%)` 为基准（`transform: translate(-50%, -90.2%)`），并约束在 `manifest.json` 里的 `walkableAreaNormalized.polygon` 多边形范围内走动。
4. 底部三个互动按钮可将 `icon_feed.png` / `icon_paw.png` / `icon_play.png` 绝对定位在按钮顶边居中偏上位置（如 `top: -16px`），还原图二的立体凸起图标效果。
