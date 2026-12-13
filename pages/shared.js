        // ╔══ 块：P0 · 图标 ═══════════════════════════════════════════════════════════════
        // ║ 管什么：页面上所有「图标」—— 统一一套线描 SVG（24 格、2px 线、圆头，Lucide 那个画法；
        // ║         原来就在用的那套，没装新东西）。颜色跟着文字走（currentColor），换肤不用动图标。
        // ║ 入口：HTML 里写 <span data-icon="名字"></span>，启动时 mountIcons() 统一填；JS 里用 iconSvg('名字', 边长)。
        // ║ 依赖：无。
        // ╚══════════════════════════════════════════════════════════════════════════════════
        const Icons = {
          Home: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-5 h-5"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>',
          Diary: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-5 h-5"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1-2.5-2.5Z"/><path d="M8 7h6"/><path d="M8 11h8"/></svg>',
          Todo: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-5 h-5"><path d="m9 11 3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>',
          Xinchao: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-5 h-5"><path d="M2 6c.6.5 1.2 1 2.5 1C7 7 7 5 9.5 5c2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/><path d="M2 12c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/><path d="M2 18c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/></svg>',
          More: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-5 h-5"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>',
          Settings: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-5 h-5"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.72V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>'
        };
        // 其余图标：只存 24 格里的笔画（跟上面同一套、同一个画法），由 iconSvg() 包成一颗。
        // 起页面上原来的 emoji 图标都换成这里的；对话流水账那三个（思考 / 调用工具 / 我说的话）也换了（Brain / Wrench / MessageCircle）。
        const ICON_PATHS = {
            X: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
            ArrowLeft: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
            ArrowUp: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
            Plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
            MessageCircle: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
            // （Signal / Battery 两颗跟着假状态栏一起拿掉了，）
            Phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/>',   // 主页「打电话」，跟通话键 VC_PHONE_SVG 同一笔
            Music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
            Heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
            // 猫猫入口用的爪印
            CalendarCheck: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/><path d="m9 16 2 2 4-4"/>',
            PawPrint: '<circle cx="11" cy="4" r="2"/><circle cx="18" cy="8" r="2"/><circle cx="20" cy="16" r="2"/><path d="M9 10a5 5 0 0 1 5 5v3.5a3.5 3.5 0 0 1-6.84 1.045Q6.52 17.48 4.46 16.84A3.5 3.5 0 0 1 5.5 10Z"/>',
            PenLine: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
            CloudRain: '<path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"/><path d="M16 14v6"/><path d="M8 14v6"/><path d="M12 16v6"/>',
            Gamepad: '<line x1="6" x2="10" y1="11" y2="11"/><line x1="8" x2="8" y1="9" y2="13"/><line x1="15" x2="15.01" y1="12" y2="12"/><line x1="18" x2="18.01" y1="10" y2="10"/><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z"/>',
            MapPin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
            User: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
            History: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
            Eraser: '<path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/>',
            Image: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
            Folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
            FolderOpen: '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>',
            Smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" x2="9.01" y1="9" y2="9"/><line x1="15" x2="15.01" y1="9" y2="9"/>',
            FileText: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
            Alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
            Pencil: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/>',
            Trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/>',
            Send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
            Brain: '<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"/><path d="M17.599 6.5a3 3 0 0 0 .399-1.375"/><path d="M6.003 5.125A3 3 0 0 0 6.401 6.5"/><path d="M3.477 10.896a4 4 0 0 1 .585-.396"/><path d="M19.938 10.5a4 4 0 0 1 .585.396"/><path d="M6 18a4 4 0 0 1-1.967-.516"/><path d="M19.967 17.484A4 4 0 0 1 18 18"/>',   // 流水账「思考」
            Wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',   // 流水账「调用工具」
            // 状态页与日记页图标
            Cabin: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9v11h14V9"/><path d="M10 20v-5h4v5"/><path d="M17 6V3.5h2V8"/>',
            Mail: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
            StickyNote: '<path d="M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h9l7-7V5a2 2 0 0 0-2-2Z"/><path d="M14 21v-5a2 2 0 0 1 2-2h5"/>',
            Lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
            Activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
            Archive: '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
            Sliders: '<line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/>',
        };

        // 一颗图标：size = 边长 px；cls = 加在 <svg> 上的 class（20px 的默认带 w-5 h-5，跟 Icons 那几颗一模一样）
        function iconSvg(name, size = 20, cls) {
            const full = Icons[name];
            const inner = ICON_PATHS[name] || (full ? full.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '') : '');
            if (cls === undefined) cls = size === 20 ? 'w-5 h-5' : '';
            return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"${cls ? ` class="${cls}"` : ''}>${inner}</svg>`;
        }

        // HTML 里的 <span data-icon="名字" data-icon-size="14"> 统一填上（启动时调一次；新画出来的一块也可以对它调）
        function mountIcons(root) {
            (root || document).querySelectorAll('[data-icon]').forEach(el => {
                const size = Number(el.dataset.iconSize) || 20;
                el.innerHTML = iconSvg(el.dataset.icon, size, el.dataset.iconClass);
            });
        }

        // ╔══ 块：P1 · 公共件（气泡 / 名牌 / 头像 / 按钮样式）═══════════════════════════════════
        // ║ 管什么：所有房间共用的「长相」。气泡的 class、说话人登记（头像字 / 名字）、头像怎么画、
        // ║         底部导航按钮的亮 / 灭两种样子。别处只挑「用哪一种」，不许自己再拼一遍 class。
        // ║ 入口：buildMessageRow（主房间画每条消息）、switchView（底部导航）调这里。
        // ║ 依赖：:root 主题变量（颜色 / 圆角 / 字号）、themeVar()。
        // ║ 同属公共件、但体量大留在原地的：正文排版（块 P2）、时间戳与日期线（块 P3）、语音条（块 P4）、
        // ║         表情包图稿（块 P5）、图片格 / 附件卡（R7 buildMessageRow 里 BUBBLE.image / BUBBLE.file 两支 + 块 R12 附件）。
        // ╚══════════════════════════════════════════════════════════════════════════════════

        // 读 :root 里的主题变量（JS 里要颜色时用它，别写死 #xxxxxx）。读不到（没样式的环境）就退 currentColor。
        function themeVar(name) {
            try {
                return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || 'currentColor';
            } catch (e) {
                return 'currentColor';
            }
        }

        // 气泡：每一种长相只写这一处（换肤 / 改样子改这儿）。text 是正文气泡，用户消息深色靠右，助手回复白底靠左。
        const BUBBLE = {
            me: 'bg-stone-800 text-white rounded-tr-none shadow-sm',
            ai: 'bg-white shadow-sm border border-gray-100 text-gray-800 rounded-tl-none',
            text: (isUser) => `px-4 py-3 rounded-2xl text-sm leading-relaxed ${isUser ? BUBBLE.me : BUBBLE.ai}`,
            sticker: 'p-0 bg-transparent shadow-none border-none flex flex-col items-center select-none',   // 表情包：只出图
            image: 'p-1 bg-white shadow-md border border-stone-100 rounded-2xl overflow-hidden',          // 图片格外框
            imageGrid: 'grid grid-cols-2 gap-1 w-[220px] max-w-full',                                     // 多张图时的格子
            imageCell: 'max-w-[200px] max-h-[200px] object-cover rounded-xl',                              // 每一张
            file: (isUser) => `p-3.5 rounded-2xl text-sm leading-relaxed border ${isUser ? 'bg-stone-700 border-stone-600 text-white' : 'bg-white border-stone-100 text-gray-800'}`,   // 附件卡
            stampRow: (isUser) => `flex items-center gap-3 px-1 text-tiny text-gray-400 select-none ${isUser ? 'justify-end' : 'justify-start'}`,   // 时间戳那一行
        };

        // 说话人登记：头像上那个字 + 读屏念的名字。头像的颜色在 :root 的 --avatar-<谁>-bg / -fg。
        const SPEAKERS = {
            user: { char: '我', label: '用户' },
            assistant: { char: '助', label: '助手' },
        };

        // ── 消息头像（第十七轮；头像跟自己的气泡同侧，微信那样，并排、顶对齐）──
        // 这一轮只做「版式和渲染」——头像图片先写死在本地（内联 SVG 的 data URI，离线也能用），
        // 不接服务器。⚠️ 以后要换成「从服务器取」，**只改 avatarSrcFor 这一个函数**：
        // 别处只认它返回的那个 URL（拿去当 background-image），谁都不许自己拼图。
        const AVATAR_SIZE = 40;       // 头像直径（px）
        const AVATAR_GUTTER = 8;      // 头像跟气泡之间的间距（px）
        // 圆底 / 字的颜色在 :root（--avatar-user-bg / --avatar-user-fg / --avatar-assistant-*）。
        // data URI 里的 SVG 读不到 CSS 变量，所以画图那一刻用 themeVar() 取出实际的数填进去。
        // （换肤后要重画头像：清掉 AVATAR_SRC_CACHE 再 renderMessages。）
        const AVATAR_SRC_CACHE = Object.create(null);
        // 服务器上有她换过的图就用图，没有才画那颗字。AVATAR_REMOTE 由块 V1 填（GET /home/avatars，
        // 图真加载成功了才填）；这儿只读。
        const AVATAR_REMOTE = { user: null, assistant: null };
        function avatarSrcFor(role) {
            const key = SPEAKERS[role] ? role : 'assistant';
            if (AVATAR_REMOTE[key]) return AVATAR_REMOTE[key];
            if (AVATAR_SRC_CACHE[key]) return AVATAR_SRC_CACHE[key];
            const svg =
                '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40">'
                + '<circle cx="20" cy="20" r="19" fill="' + themeVar(`--avatar-${key}-bg`) + '"/>'
                + '<text x="20" y="21" text-anchor="middle" dominant-baseline="middle" '
                + 'font-family="Noto Serif SC, PingFang SC, sans-serif" font-size="19" fill="'
                + themeVar(`--avatar-${key}-fg`) + '">' + SPEAKERS[key].char + '</text>'
                + '</svg>';
            const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
            AVATAR_SRC_CACHE[key] = url;
            return url;
        }

        // 那颗圆头像本身：40×40 的圆形，装的图就是 avatarSrcFor 给的那张。
        // ⚠️ 特意做成 <div> 的 background-image、不用 <img>：buildMessageRow 末尾那段
        //    watchImageLoad 会把行里所有 <img> 接上「解码后重排 / 贴底」那条路 —— 头像本来
        //    就是固定尺寸、不靠图撑高，走那条路既没必要、头像一多还会反复打扰滚动。
        function buildAvatarEl(role) {
            const key = SPEAKERS[role] ? role : 'assistant';
            const el = document.createElement('div');
            el.className = 'rounded-full shrink-0 overflow-hidden select-none';
            el.dataset.avatar = key;
            el.setAttribute('role', 'img');
            el.setAttribute('aria-label', SPEAKERS[key].label);
            // 关键几何写成内联样式：即便某个环境没把 Tailwind 挂上，头像也还是 40px 的圆。
            el.style.width = AVATAR_SIZE + 'px';
            el.style.height = AVATAR_SIZE + 'px';
            el.style.borderRadius = '50%';
            el.style.flexShrink = '0';
            el.style.backgroundImage = 'url("' + avatarSrcFor(key) + '")';
            el.style.backgroundSize = 'cover';
            el.style.backgroundPosition = 'center';
            return el;
        }

        // 底部导航每一格的两种样子（亮 = 现在在这一格）。switchView 只挑用哪个。
        const NAV_BTN_ACTIVE = "flex flex-col items-center gap-1 px-3 py-1 rounded-xl transition-colors text-gray-800";
        const NAV_BTN_IDLE = "flex flex-col items-center gap-1 px-3 py-1 rounded-xl transition-colors text-gray-300";

        // ╔══ 块：P2 · 公共件 · 正文排版 ═══════════════════════════════════════════════════
        // ║ 管什么：气泡里的字怎么排 —— 极简 markdown、按空行分条（一段一个气泡）、链接 / 代码块的「复制」。
        // ║ 入口：R7 画气泡时 renderBubbleContent / paintParagraphBubbles。
        // ║ 依赖：公共件 P1 BUBBLE（拆出来的气泡照抄主气泡的 class）；CSS .msg-copy-btn / .code-block。
        // ╚══════════════════════════════════════════════════════════════════════════════════
        // ── 极简 markdown 渲染（自己写的，不引库）──
        // 为什么必须有：助手的回复里 **粗体**、`代码`、```代码块```、列表都是常规写法，
        // 前端不解析的话，星号会原样露出来，看着就是一坨。
        function escapeHtml(s) {
            return String(s).replace(/[&<>"']/g, c => ({
                '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
            }[c]));
        }

        function renderMarkdown(src) {
            if (!src) return '';
            let s = escapeHtml(src);

            // 代码块先抠出来，免得里面的符号被后面的规则误伤
            const blocks = [];
            s = s.replace(/```[a-zA-Z]*\n?([\s\S]*?)```/g, (m, code) => {
                blocks.push(code.replace(/\n$/, ''));
                return `\u0000B${blocks.length - 1}\u0000`;
            });

            // 行内代码也先抠出来（第七轮第 2 条）：不然下面「裸网址自动变链接」的规则会把
            // `代码里写的网址` 也变成链接、还给它挂个复制按钮，那就乱套了。
            const inlines = [];
            s = s.replace(/`([^`\n]+)`/g, (m, code) => {
                inlines.push(code);
                return `\u0000C${inlines.length - 1}\u0000`;
            });
            // 粗体 / 斜体 / 删除线
            s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
            s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
            s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');

            // 链接：markdown 写法的和裸网址的，都收成同一个占位符，最后一起放回来
            // （放回来时每个链接旁边挂一个「复制」按钮——第七轮第 2 条）。
            const links = [];
            const pushLink = (text, url) => {
                links.push({ text: text, url: url });
                return `\u0000L${links.length - 1}\u0000`;
            };
            s = s.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, (m, text, url) => pushLink(text, url));
            // 裸网址：https://… 直接变可点链接。
            // 只吃 ASCII 的网址字符 —— 这样「见 https://x。就这么着」不会把中文一起吞进链接；
            // 结尾的标点（句号 / 逗号 / 右括号那些）不算网址的一部分，留在链接外面。
            // （`;` 不trim：正文里的 `&` 早被 escapeHtml 转成了 `&amp;`，trim 掉尾巴那个 `;` 会把链接弄坏。）
            s = s.replace(/(https?:\/\/[A-Za-z0-9\-._~:\/?#\[\]@!$&()*+,;=%]+)/g, (m) => {
                const trailing = (m.match(/[.,:!?)\]}'"」’]+$/) || [''])[0];
                const url = trailing ? m.slice(0, m.length - trailing.length) : m;
                return pushLink(url, url) + trailing;
            });

            // 标题 / 引用 / 列表
            s = s.replace(/^#{1,6}\s*(.+)$/gm, '<div class="font-semibold mt-1">$1</div>');
            s = s.replace(/^&gt;\s?(.*)$/gm,
                '<div class="border-l-2 border-stone-300 pl-2 text-stone-500">$1</div>');
            s = s.replace(/^[-*・]\s+(.+)$/gm, '<div class="pl-3">• $1</div>');
            s = s.replace(/^(\d+)\.\s+(.+)$/gm, '<div class="pl-3">$1. $2</div>');

            // 换行先换：这时候链接 / 行内代码 / 代码块还是占位符，里面的换行不会被误伤
            // （代码块里的换行必须留给 <pre> 的 whitespace-pre —— 不然复制出来是一串 <br>）。
            s = s.replace(/\n/g, '<br>');

            // 链接放回来：可点 + 旁边一个「复制」（data-copy 存原文，点一下进剪贴板）
            s = s.replace(/\u0000L(\d+)\u0000/g, (m, i) => {
                const link = links[+i];
                return `<a href="${link.url}" target="_blank" rel="noopener" class="underline break-all">${link.text}</a>`
                    + `<button type="button" class="msg-copy-btn" data-copy="${link.url}">复制</button>`;
            });

            // 行内代码放回来
            s = s.replace(/\u0000C(\d+)\u0000/g, (m, i) =>
                `<code class="px-1 py-0.5 rounded bg-stone-100 text-note font-mono">${inlines[+i]}</code>`);

            // 代码块放回来
            s = s.replace(/\u0000B(\d+)\u0000/g, (m, i) =>
                `<div class="code-block my-1">`
                + `<button type="button" class="msg-copy-btn" data-copy="${blocks[+i]}">复制</button>`
                + `<pre class="p-2 pr-12 rounded-lg bg-stone-900 text-stone-200 text-mini font-mono overflow-x-auto whitespace-pre">${blocks[+i]}</pre>`
                + `</div>`);

            // 块级元素（列表行 / 引用 / 代码块）前面那个 <br> 是多余的，去掉
            return s.replace(/<br>(<pre|<div)/g, '$1');
        }

        function renderBubbleContent(el, text) {
            el.innerHTML = renderMarkdown(text);
        }

        // ── 正文按空行分条──
        // 空行是刀，只切正文；段内换行不动（还在同一个气泡里）。一条消息仍是 vlist 的**一行**，
        // 行里摆多个气泡（跟第 21 轮「正文 + 播放条」同一个路数，不动行数 / 下标）。
        // ``` 围栏里的空行不切（切了代码块就碎了）；流式时围栏还没闭合，同样当作还在围栏里。
        function splitBodyParagraphs(text) {
            const src = String(text == null ? '' : text);
            if (!src.trim()) return [src];
            const paras = [];
            let cur = [];
            let inFence = false;
            const flush = () => {
                if (cur.length) paras.push(cur.join('\n'));
                cur = [];
            };
            src.split('\n').forEach(line => {
                if (/^\s*```/.test(line)) inFence = !inFence;
                if (!inFence && !line.trim()) { flush(); return; }
                cur.push(line);
            });
            flush();
            return paras.length ? paras : [src];
        }

        // 往 primary 里画第一段，其余每段新开一个同样式的气泡（data-split-of 标明归哪条消息）。
        // 返回多出来的气泡；primary 已经在 DOM 里就顺手插在它后面（并先清掉上一次的），
        // 还没挂上去就交给调用方 append。流式时光标（cursor-blink）跟着最后一个气泡走。
        function paintParagraphBubbles(primary, text, splitId) {
            const paras = splitBodyParagraphs(text);
            const parent = primary.parentNode;
            let blink = primary.classList.contains('cursor-blink');
            if (parent) {
                Array.prototype.slice.call(parent.children).forEach(ch => {
                    if (ch.dataset && ch.dataset.splitOf === String(splitId)) {
                        if (ch.classList.contains('cursor-blink')) blink = true;   // 上一次光标挪到了它身上
                        parent.removeChild(ch);
                    }
                });
            }
            renderBubbleContent(primary, paras[0]);
            const extras = [];
            for (let i = 1; i < paras.length; i++) {
                const b = document.createElement('div');
                b.className = primary.className.replace(/\s*cursor-blink/g, '');
                b.dataset.splitOf = String(splitId);
                renderBubbleContent(b, paras[i]);
                extras.push(b);
            }
            if (blink) {
                primary.classList.toggle('cursor-blink', !extras.length);
                if (extras.length) extras[extras.length - 1].classList.add('cursor-blink');
            }
            if (parent) {
                let ref = primary;
                extras.forEach(b => { parent.insertBefore(b, ref.nextSibling); ref = b; });
            }
            return extras;
        }

        // 正文里的表情包标记（[表情:名字]）就地出图：文字 / 图 / 文字按原顺序摆进同一个气泡。
        // 名字在库里就出图；找不到的那一段已经在 normalizeMessageForDisplay 里整段去掉了，
        // 所以这儿拿到的段要么是图、要么是干净的文字。
        function renderStickerSegments(el, node) {
            // 文字段里的空行同样是刀：新开一个同样式的气泡接着摆（图跟着当前气泡走）。
            const extras = [];
            let cur = el;
            const nextBubble = () => {
                const b = document.createElement('div');
                b.className = el.className.replace(/\s*cursor-blink/g, '');
                b.dataset.splitOf = String(node.id);
                extras.push(b);
                cur = b;
            };
            const hasContent = b => b.childNodes.length > 0;
            (node.displaySegments || []).forEach(seg => {
                if (!seg) return;
                if (seg.type === 'sticker') {
                    const img = document.createElement('img');
                    img.src = seg.url;
                    img.className = 'inline-block w-20 h-20 align-middle object-contain rounded-xl bg-white/40 p-1 my-0.5 shadow-sm border border-stone-100/40';
                    img.alt = seg.name || 'sticker';
                    // 解码完要重排的高度由 buildMessageRow 收尾那一下统一接（watchImageLoad）——
                    // 这里不再单独挂一条，免得同一张图被算两次。
                    cur.appendChild(img);
                } else if (seg.text) {
                    if (/^[ \t]*\n[ \t]*\n/.test(seg.text) && hasContent(cur)) nextBubble();
                    const paras = splitBodyParagraphs(seg.text).filter(p => p.trim());
                    paras.forEach((para, i) => {
                        if (i > 0) nextBubble();
                        const span = document.createElement('span');
                        span.className = 'align-middle';
                        renderBubbleContent(span, para);
                        cur.appendChild(span);
                    });
                    if (paras.length && /\n[ \t]*\n[ \t]*$/.test(seg.text)) nextBubble();
                }
            });
            // 末尾那个空气泡（段尾空行后面没东西了）不留
            while (extras.length && !hasContent(extras[extras.length - 1])) extras.pop();
            return extras;
        }

        // ── 复制（第七轮第 2 条）──
        // 消息里的代码块 / 链接旁边那个「复制」按钮：手机上点一下就复制走，不用拖选。
        // 优先用异步剪贴板（https + 用户手势，iOS Safari 13.4+ 认），不行退回老办法。
        async function copyTextToClipboard(text) {
            const value = String(text == null ? '' : text);
            if (!value) return false;
            try {
                if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                    await navigator.clipboard.writeText(value);
                    return true;
                }
            } catch (e) { /* 落到下面兜底那条路 */ }
            try {
                const ta = document.createElement('textarea');
                ta.value = value;
                ta.setAttribute('readonly', '');
                ta.style.position = 'fixed';
                ta.style.top = '-1000px';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                ta.setSelectionRange(0, value.length);   // iOS 上不写这句选不中
                const ok = document.execCommand && document.execCommand('copy');
                document.body.removeChild(ta);
                return !!ok;
            } catch (e) {
                return false;
            }
        }

        // 点「复制」→ 复制 + 给个字的反馈（「已复制」），别静默
        async function handleCopyButton(btn) {
            const text = btn.getAttribute('data-copy') || '';
            const ok = await copyTextToClipboard(text);
            if (btn.dataset.copyLabel === undefined) btn.dataset.copyLabel = btn.textContent || '复制';
            btn.textContent = ok ? '已复制' : '复制失败';
            btn.classList.toggle('copied', ok);
            if (btn._copyTimer) clearTimeout(btn._copyTimer);
            btn._copyTimer = setTimeout(() => {
                btn.textContent = btn.dataset.copyLabel || '复制';
                btn.classList.remove('copied');
                btn._copyTimer = null;
            }, 1300);
        }

        // 复制按钮是用 innerHTML 现画的，整屏重绘 / 流式重画都会把它换掉，
        // 所以不在每个按钮上绑事件，走一次委托（挂一次，永远有效）。
        function initCopyButtons() {
            document.addEventListener('click', (e) => {
                const target = e.target;
                const btn = target && target.closest ? target.closest('[data-copy]') : null;
                if (!btn) return;
                e.preventDefault();
                e.stopPropagation();
                handleCopyButton(btn);
            }, true);
        }
