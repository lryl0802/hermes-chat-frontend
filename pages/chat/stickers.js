        // ╔══ 块：P5 · 公共件 · 表情包图稿（上半：内置四张）═══════════════════════════════════
        // ║ 管什么：内置的四张表情（SVG 图稿 + 预转好的 PNG）。⚠️ 这是图片内容，不是主题色——
        // ║         里面的 #xxxxxx 故意不收进 :root（PNG 是照这份 SVG 预转的，改一边就对不上）。
        // ║ 入口：表情包面板（R9）、发表情（R9 sendSticker）。下半（取图 / 光栅）在后面「块：P5（续）」。
        // ║ 依赖：无。
        // ╚══════════════════════════════════════════════════════════════════════════════════
        // 默认表情包：内置内联 SVG（data URI），不依赖任何外部 CDN。
        // 原来这四张走的是 api.iconify.design 外链，其中 line-md:emoji-grateful-twotone
        // 会 404（控制台一条 error），所以全部换成页面自带的矢量图。
        function stickerSvg(inner) {
            return 'data:image/svg+xml,' + encodeURIComponent(
                '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" ' +
                'fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
                inner + '</svg>'
            );
        }
        // 模拟表情包库数据 (默认给几个萌萌的表情，支持持久化)
        // id 要和 files-server.py 的 BUILTIN_STICKERS 对上（内置这几张的改名 / 删除记在服务端）。
        let stickerLibrary = [
            { id: "builtin-tietie", name: "贴贴", url: stickerSvg(
                '<circle cx="12" cy="12" r="9.2" fill="#57534e" fill-opacity="0.08" stroke="#57534e"/>' +
                '<circle cx="9" cy="10.4" r="1.05" fill="#57534e" stroke="none"/>' +
                '<path d="M14.3 9.6l1.7 1.2-1.7 1.2" stroke="#57534e"/>' +
                '<path d="M8.4 14.1a4.5 4.5 0 0 0 7.2 0" stroke="#57534e"/>'
            ) },
            { id: "builtin-baobao", name: "抱抱", url: stickerSvg(
                '<circle cx="12" cy="12" r="9.2" fill="#57534e" fill-opacity="0.08" stroke="#57534e"/>' +
                '<path d="M7.4 12a1.8 1.05 0 0 1 3.2 0" stroke="#57534e" stroke-width="1.3"/>' +
                '<path d="M13.4 12a1.8 1.05 0 0 1 3.2 0" stroke="#57534e" stroke-width="1.3"/>' +
                '<path d="M8.6 14.1a4.5 4.5 0 0 0 6.8 0" stroke="#57534e"/>' +
                '<circle cx="7" cy="13.9" r="1.1" fill="#e8846b" fill-opacity="0.45" stroke="none"/>' +
                '<circle cx="17" cy="13.9" r="1.1" fill="#e8846b" fill-opacity="0.45" stroke="none"/>'
            ) },
            { id: "builtin-shoudao", name: "收到啦", url: stickerSvg(
                '<circle cx="12" cy="12" r="9.2" fill="#10b981" fill-opacity="0.10" stroke="#10b981"/>' +
                '<path d="M8.3 12.3l2.6 2.6 4.9-5.6" stroke="#10b981" stroke-width="1.8"/>'
            ) },
            { id: "builtin-dianzan", name: "点赞", url: stickerSvg(
                '<path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3z" ' +
                    'fill="#f59e0b" fill-opacity="0.10" stroke="#f59e0b"/>' +
                '<path d="M7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3" stroke="#f59e0b"/>'
            ) }
        ];
        // ── 内置表情的 PNG 预生成（第十六轮）────────────────────────────────────
        // 她发表情包时，正文照旧写 `[表情:名字]`（她那边就地出图），另把这张图当附件发给
        // 模型（模型那边也看得见）。附件必须是真文件（PNG），而内置那几张是 SVG 的
        // data URL —— 真机上把它画进 canvas 再 toDataURL() 有的浏览器（iOS Safari）会直接
        // 抛安全错。所以这里提前把 PNG 转好带上，发的时候直接拿来当附件，不在真机上现转。
        // 这四张是 `tools/sticker-png.py` 用 librsvg 转出来的；形状对不上就重跑那个脚本。
        // BEGIN BUILTIN_STICKER_PNG
// 内置表情的 PNG 预生成（tools/sticker-png.py 用 librsvg 转出来的，别手改）。
// 她发表情包时正文照旧写 [表情:名字]，另把这行当附件发给模型 —— 真机 canvas 转 SVG
// 会抛安全错，内置那几张的形状又不固定不下来，所以提前把 PNG 带上。
const BUILTIN_STICKER_PNG = {
    "贴贴": 'data:image/png;base64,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',
    "抱抱": 'data:image/png;base64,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',
    "收到啦": 'data:image/png;base64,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',
    "点赞": 'data:image/png;base64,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',
};
        // END BUILTIN_STICKER_PNG
        // 老数据里的外链图 → 本地内置图（localStorage 里存过的旧表情库/旧消息也能正常显示，不再去打 CDN）
        const LEGACY_STICKER_URLS = {
            "https://api.iconify.design/line-md:emoji-smile-wink-twotone.svg?color=%2357534e": stickerLibrary[0].url,
            "https://api.iconify.design/line-md:emoji-grateful-twotone.svg?color=%2357534e": stickerLibrary[1].url,
            "https://api.iconify.design/line-md:confirm-circle-twotone.svg?color=%2310b981": stickerLibrary[2].url,
            "https://api.iconify.design/line-md:thumbs-up-twotone.svg?color=%23f59e0b": stickerLibrary[3].url
        };
        function resolveStickerUrl(url) {
            return LEGACY_STICKER_URLS[url] || url;
        }
        // 内置那几张的出厂样子（改名后按名字就查不到预生成 PNG 了，所以 png 直接挂在条目上）
        const BUILTIN_STICKERS = stickerLibrary.map(s => ({ ...s, png: BUILTIN_STICKER_PNG[s.name] || '' }));

        // ── 块：P5（续）· 表情包取图 / 光栅成 PNG ──
        // ── 表情包取图 / 光栅（第十一轮留下，第十六轮接着用）────────────────────
        //
        // 这一轮她把话说清楚了：**表情包在她那边出图不算完，图还得送到模型**。所以
        //   · 正文照旧写 `[表情:名字]` —— 她那边就地出图（第十五轮那条不动）；
        //   · 同时把这张图当**附件**发出去（原生 vision 的 content 数组，模型看得见）。
        // 附件必须是真文件（PNG）：内置那几张是 SVG 的 data URL，真机上画进 canvas 再
        // toDataURL() 有的浏览器（iOS Safari）会直接抛安全错。所以内置的 PNG 提前转好
        // （BUILTIN_STICKER_PNG），只有她自己传进来的 SVG 才现转；现转那一路失败分三种报。

        function dataUrlMime(url) {
            const m = /^data:([^;,]*)[;,]/.exec(String(url || ''));
            return m ? m[1].trim().toLowerCase() : '';
        }

        function looksLikeSvg(url, mime) {
            if (String(mime || '').toLowerCase().indexOf('svg') >= 0) return true;
            const bare = String(url || '').split(/[?#]/)[0];
            return /^data:image\/svg\+xml/i.test(bare) || /\.svg$/i.test(bare);
        }

        // 预生成的 PNG 取一张：内置那几张贴了 png；老库 / 老数据里只有 name+url 的，
        // 名字对得上、图又确实是 SVG，就用内置那份（名字唯一，重名会被上传口挡掉）。
        function precomputedStickerPng(entry) {
            if (!entry) return '';
            if (typeof entry.png === 'string' && entry.png) return entry.png;
            const byName = BUILTIN_STICKER_PNG[entry.name];
            if (byName && (!entry.url || looksLikeSvg(entry.url, dataUrlMime(entry.url)))) return byName;
            return '';
        }

        // SVG 光栅成 PNG：canvas 画一下导出来。返回
        //   { ok:true, dataUrl } 或 { ok:false, kind, reason }
        // kind 分两种：'canvas-error' = 画 / 导出那一步抛了（reason 是异常原文）；
        // 'convert-failed' = 图没解出来 / 给不出 canvas / 导出的不是 PNG。
        function svgToPngDataUrl(svgUrl, maxSide) {
            return new Promise(resolve => {
                let settled = false;
                const done = v => { if (!settled) { settled = true; resolve(v); } };
                const failed = (kind, reason) => done({ ok: false, kind: kind, reason: reason });
                if (typeof Image !== 'function' || typeof document.createElement !== 'function') {
                    return failed('convert-failed', '这个环境没有 Image / canvas，SVG 解不开');
                }
                const timer = setTimeout(() => failed('convert-failed', '取图超时（2 秒没解出来）'), 2000);
                const img = new Image();
                img.onerror = () => { clearTimeout(timer); failed('convert-failed', 'SVG 图解不开（onerror）'); };
                img.onload = () => {
                    clearTimeout(timer);
                    const target = Number(maxSide) || 256;
                    const w0 = img.naturalWidth || img.width || 0;
                    const h0 = img.naturalHeight || img.height || 0;
                    // 内置表情包是没有 width/height 的 SVG（只有 viewBox），naturalWidth 会是 0，
                    // 那就按正方形画——那几个本来就是方的。
                    const aspect = (w0 > 0 && h0 > 0) ? (w0 / h0) : 1;
                    const cw = Math.max(1, Math.round(aspect >= 1 ? target : target * aspect));
                    const ch = Math.max(1, Math.round(aspect >= 1 ? target / aspect : target));
                    let out = '';
                    try {
                        const canvas = document.createElement('canvas');
                        canvas.width = cw;
                        canvas.height = ch;
                        const ctx = canvas.getContext && canvas.getContext('2d');
                        if (!ctx) return failed('convert-failed', '这个浏览器给不出 canvas 的 2d 上下文');
                        ctx.drawImage(img, 0, 0, cw, ch);
                        out = canvas.toDataURL('image/png');
                    } catch (e) {
                        const why = (e && e.message) ? e.message : String(e);
                        return failed('canvas-error', why);   // 异常原文带上，别吞
                    }
                    if (!out || out.indexOf('data:image/png') !== 0) {
                        return failed('convert-failed', 'canvas 导出来的不是 PNG');
                    }
                    done({ ok: true, dataUrl: out });
                };
                img.src = svgUrl;
            });
        }

        // 把一张表情包弄成「能当附件发的位图 data URL」。返回
        //   { ok:true, dataUrl, from } 或 { ok:false, kind:'convert-failed'|'canvas-error', reason }
        async function stickerSendableDataUrl(entry, fallbackUrl) {
            const raw = String((entry && entry.url) || fallbackUrl || '').trim();
            const src = resolveStickerUrl(raw);

            // 1) 内置那几张：用预生成的 PNG，不现转
            const pre = precomputedStickerPng(entry);
            if (pre) return { ok: true, dataUrl: pre, from: 'builtin' };
            if (!src) return { ok: false, kind: 'convert-failed', reason: '这张表情包没有图（本地库里只剩个名字）' };

            // 2) 位图 data URL：原样拿来当附件
            if (/^data:/i.test(src) && !looksLikeSvg(src, dataUrlMime(src))) {
                return { ok: true, dataUrl: src, from: 'bitmap' };
            }

            // 3) SVG data URL：现转
            if (/^data:/i.test(src)) {
                const r = await svgToPngDataUrl(src, 256);
                return r.ok ? { ok: true, dataUrl: r.dataUrl, from: 'raster' } : r;
            }

            // 4) blob: / http(s)：抓成字节。同源直接 fetch；跨域没有 CORS 头就会抛，
            //    那就明说「取不到」——不许装作发出去了。
            try {
                const res = await fetch(src, { mode: 'cors' });
                if (!res || !res.ok) {
                    return { ok: false, kind: 'convert-failed', reason: `取图失败（HTTP ${res && res.status}）` };
                }
                const blob = await res.blob();
                const dataUrl = await readFileAsDataUrl(blob);
                if (!dataUrl) return { ok: false, kind: 'convert-failed', reason: '取回来的字节是空的' };
                if (looksLikeSvg(src, blob && blob.type)) {
                    const r = await svgToPngDataUrl(dataUrl, 256);
                    return r.ok ? { ok: true, dataUrl: r.dataUrl, from: 'fetched' } : r;
                }
                return { ok: true, dataUrl: dataUrl, from: 'fetched' };
            } catch (err) {
                const why = (err && err.message) ? err.message : String(err);
                return { ok: false, kind: 'convert-failed', reason: `取不到图（多半是跨域被挡）：${why}` };
            }
        }

        // 发失败三种分开报（她原话：别只报「只把名字发过去了」，得一眼看出断在哪条腿）。
        function reportStickerSendFailure(failure, name) {
            const tail = '这条只发了正文标记，图没跟过去。';
            let text;
            if (failure && failure.kind === 'not-found') {
                text = `表情包「${name}」没在库里匹配上（失败1：名字没匹配）。${tail}`;
            } else if (failure && failure.kind === 'canvas-error') {
                text = `表情包的图卡在 canvas 那一步抛错了（失败3）：${failure.reason}。${tail}`;
            } else {
                text = `表情包的图没转出来（失败2：SVG→PNG 那步没成）：${(failure && failure.reason) || '原因不明'}。${tail}`;
            }
            showAttachmentNotice(text);
        }

        // 她发表情包（第十六轮）：正文写内部统一的标记 `[表情:名字]`（她那边就地出图，
        // 第十五轮那条不动），**同时**把这张图当附件发出去（模型那边看得见）——两个都要。
        // 名字先在库里找；找到就把图弄成 PNG（内置的用预生成那份，其余现转）。失败时按
        // 「名字没匹配 / 图没转出来 / canvas 抛错」三种分开报，别混成一句话。
        async function sendSticker(stickerName, stickerUrl) {
            const name = String(stickerName == null ? '' : stickerName).trim();
            const entry = stickerLibrary.find(s => s.name === name) || null;
            const src = resolveStickerUrl(stickerUrl || (entry && entry.url) || '');
            const extras = { stickerName: name, stickerUrl: src };

            let sendable;
            if (!entry && !src) {
                sendable = { ok: false, kind: 'not-found', reason: `库里没有叫「${name}」的表情包` };
            } else {
                sendable = await stickerSendableDataUrl(entry || { name: name, url: src });
            }

            if (sendable && sendable.ok && sendable.dataUrl) {
                // 这张图只是**给模型看的附件**，上屏还是走正文标记那条（见 normalizeMessageForDisplay）。
                if (sendable.dataUrl.length > ATTACH.imageMaxDataUrlBytes) {
                    // 太大就别硬塞：网关单条 10MB 那道闸一旦顶炸，连她那句话都发不出去。
                    sendable = { ok: false, kind: 'convert-failed', reason: '这张表情包太大，超过网关单条上限' };
                } else {
                    extras.attachments = [{
                        kind: 'image',
                        dataUrl: sendable.dataUrl,
                        name: `${name || '表情'}.png`,
                        mime: 'image/png'
                    }];
                }
            }
            if (sendable && !sendable.ok) {
                reportStickerSendFailure(sendable, name);
            }

            enqueueUserMessage(`[表情: ${name}]`, extras);
            closePlusMenus();
        }

        // 表情包库渲染
        function renderStickers() {
            const grid = document.getElementById('sticker-grid');
            if (!grid) return;
            grid.innerHTML = '';

            if (!stickerLibrary.length) {
                const empty = document.createElement('div');
                empty.className = 'col-span-4 text-center text-tiny text-stone-400 py-3 select-none';
                empty.textContent = '库里还没有表情包，下面「添加图片」放一个进来吧';
                grid.appendChild(empty);
                return;
            }

            stickerLibrary.forEach(sticker => {
                const item = document.createElement('div');
                item.className = "flex flex-col items-center gap-1 p-2 bg-stone-50 hover:bg-stone-100 rounded-xl cursor-pointer border border-stone-100 transition-colors select-none";
                // 名字是用户填的，走 dataset 传，避免拼进 innerHTML 里被引号/标签带跑。
                item.dataset.sticker = sticker.name;
                item.dataset.stickerId = sticker.id || '';

                // 缩略图：懒加载 + 异步解码（多了不卡），宽高先占住（不跳）；
                // 图取不到就换成一个「图没了」的灰格子，不露破图标。
                const img = document.createElement('img');
                img.className = 'w-10 h-10 object-contain';
                img.width = 40;
                img.height = 40;
                img.setAttribute('loading', 'lazy');
                img.setAttribute('decoding', 'async');
                img.draggable = false;
                img.alt = sticker.name;
                img.addEventListener('error', () => {
                    const broken = document.createElement('div');
                    broken.className = 'w-10 h-10 rounded-lg bg-stone-200/70 text-stone-400 text-micro flex items-center justify-center';
                    broken.textContent = '图没了';
                    broken.title = '这张图取不到了，可以删掉重传';
                    img.replaceWith(broken);
                }, { once: true });
                img.src = resolveStickerUrl(sticker.url);
                item.appendChild(img);

                const nameEl = document.createElement('span');
                nameEl.className = 'text-micro text-stone-500 truncate w-full text-center font-medium';
                nameEl.textContent = sticker.name;
                item.appendChild(nameEl);

                // 第十二轮第 3 条：每格下面常驻两个小按钮（改名 / 删除）。
                // 不靠 hover——手机上摸不到；删除前 confirm 会报出名字。
                const tools = document.createElement('div');
                tools.className = 'w-full flex gap-1';
                const mkTool = (act, label, title, cls) => {
                    const b = document.createElement('button');
                    b.type = 'button';
                    b.dataset.act = act;
                    b.title = title;
                    b.setAttribute('aria-label', title);
                    b.className = cls;
                    b.textContent = label;
                    return b;
                };
                tools.appendChild(mkTool('rename', '✎', '改名',
                    'flex-1 h-5 rounded-md bg-white border border-stone-200 text-stone-500 text-mini leading-none flex items-center justify-center hover:bg-stone-100 transition-colors'));
                tools.appendChild(mkTool('delete', '✕', '删除',
                    'flex-1 h-5 rounded-md bg-white border border-rose-200 text-rose-500 text-mini leading-none flex items-center justify-center hover:bg-rose-50 transition-colors'));
                item.appendChild(tools);

                grid.appendChild(item);
            });
        }

        // 表情包格子上的点击：点到 ✎/✕ 就改名/删除，点到格子本身就把这张带图发出去。
        // 用事件委托（网格元素常驻，innerHTML 重画也不掉绑定），别一格一个 onclick。
        function onStickerGridClick(e) {
            const cell = e.target.closest('[data-sticker]');
            if (!cell) return;
            const name = cell.dataset.sticker;
            const btn = e.target.closest('button[data-act]');
            if (btn) {
                // 改名 / 删除按 id 认（名字会变）；本地老库里的条目没有 id，就按名字
                const sticker = stickerLibrary.find(s => cell.dataset.stickerId
                    ? s.id === cell.dataset.stickerId : s.name === name);
                if (btn.dataset.act === 'rename') renameSticker(sticker);
                else if (btn.dataset.act === 'delete') deleteSticker(sticker);
                return;
            }
            sendSticker(name);
        }

        // ── 块：R9（续）· 表情柜（服务端那份）──
        // ── 表情柜──────────────────────────────────
        // 名字 / 列表 / 图都存在服务端（files-server.py 的 /stickers/，落盘在 STICKERS_DIR），
        // 换设备、刷新、服务重启都还在。localStorage 里那份 sticker_library_v6 是老库：
        //   · 第一次连上服务端时，把里面她自己传的图搬上去（搬完记一笔，不重复搬；老数据不删，留底）；
        //   · 连不上服务端时拿它顶着显示 / 发送，但改名 / 删除 / 添加不做——存不住的改动不假装成功。
        const STICKERS_API = '/stickers/';
        const STICKER_WRITE_HEADERS = { 'X-App-Stickers': '1' };   // 服务端认这个头才收写（挡跨站）
        const STICKER_LEGACY_KEY = 'sticker_library_v6';
        const STICKER_MIGRATED_KEY = 'sticker_library_migrated_v7';
        const STICKER_MAX_BYTES = 5 * 1024 * 1024;                     // 跟服务端 STICKER_MAX_BYTES 一致
        let stickerLibraryRev = 0;          // 库一变就 +1（改名不改条数，渲染缓存靠它失效）
        let stickerServerOk = false;        // 这次拉到过服务端那份没有
        let stickerRefreshing = null;

        function stickersChanged() {
            stickerLibraryRev++;
            renderStickers();
            // 聊天里的 [表情:名字] 按库里的名字出图：库变了，已经画出来的那几条也得重认一遍
            if (typeof messages !== 'undefined' && messages.length) renderMessages();
        }

        function setStickerStatus(text) {
            const el = document.getElementById('sticker-status');
            if (!el) return;
            el.textContent = text || '';
            el.classList.toggle('hidden', !text);
        }

        // 名字的规矩跟服务端 clean_sticker_name 一样：不空、≤40 字、不带方括号和换行
        // （聊天里的标记是 `[表情:名字]`，名字里有 ] 就切不出来了）。返回问题描述，没问题返回 ''。
        function stickerNameProblem(name) {
            if (!name) return '名字不能是空的';
            if (name.length > 40) return '名字太长了（最多 40 个字）';
            if (/[\[\]［］\r\n\t]/.test(name)) return '名字里不能有方括号或换行';
            return '';
        }

        // 打一次表情柜的口。成功回服务端的 JSON（ok:true），失败回 { ok:false, status, error }——不抛。
        async function stickerApi(method, path, body, headers) {
            const init = { method: method, headers: method === 'GET' ? {} : { ...STICKER_WRITE_HEADERS, ...(headers || {}) } };
            if (body !== undefined) init.body = body;
            let res;
            try {
                res = await fetch(STICKERS_API + path, init);
            } catch (err) {
                return { ok: false, status: 0, error: '连不上表情柜（服务没起来？）' };
            }
            let data = null;
            try { data = await res.json(); } catch (e) { data = null; }
            if (!res.ok || !data || data.ok === false) {
                return { ok: false, status: res.status, error: (data && data.error) || `表情柜回了 HTTP ${res.status}` };
            }
            return data;
        }

        function loadLegacyStickers() {
            try {
                const raw = localStorage.getItem(STICKER_LEGACY_KEY);
                const arr = raw ? JSON.parse(raw) : null;
                if (!Array.isArray(arr)) return null;
                return arr.filter(s => s && typeof s.name === 'string')
                    .map(s => ({ ...s, url: resolveStickerUrl(s.url) }));
            } catch (e) {
                console.error('加载表情包失败', e);
                return null;
            }
        }

        // 服务端那份 → 前端的库：内置（按服务端的覆盖改名 / 去掉删了的）+ 她传的
        function composeStickerLibrary(data) {
            const over = (data && data.builtins) || {};
            const builtins = BUILTIN_STICKERS
                .filter(b => !(over[b.id] && over[b.id].deleted))
                .map(b => ({ ...b, name: (over[b.id] && over[b.id].name) || b.name }));
            const uploaded = ((data && data.stickers) || [])
                .map(s => ({ id: s.id, name: s.name, url: s.url, mime: s.mime }));
            return builtins.concat(uploaded);
        }

        function dataUrlToBlob(dataUrl) {
            const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(dataUrl || '');
            if (!m) return null;
            const bin = m[2] ? atob(m[3]) : decodeURIComponent(m[3]);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            return new Blob([bytes], { type: m[1] || 'application/octet-stream' });
        }

        // 老库（localStorage）里她自己传的图搬到服务端。只搬一次；有一张没搬成就下次再试。
        // 服务端已经有同名的就不搬（多半是别的设备先搬过了）。返回搬没搬过东西。
        async function migrateLegacyStickers(serverData) {
            if (localStorage.getItem(STICKER_MIGRATED_KEY)) return false;
            const legacy = loadLegacyStickers() || [];
            const builtinUrls = new Set(BUILTIN_STICKERS.map(b => b.url));
            const taken = new Set(composeStickerLibrary(serverData).map(s => s.name));
            let moved = false;
            let failed = 0;
            for (const s of legacy) {
                const url = String(s.url || '');
                if (!/^data:image\//i.test(url) || builtinUrls.has(url) || looksLikeSvg(url, dataUrlMime(url))) continue;
                if (taken.has(s.name) || stickerNameProblem(s.name)) continue;
                const blob = dataUrlToBlob(url);
                if (!blob) continue;
                const r = await stickerApi('POST', '?name=' + encodeURIComponent(s.name), blob,
                    { 'Content-Type': blob.type });
                if (r.ok) { moved = true; taken.add(s.name); }
                else if (r.status === 409 || r.status === 415 || r.status === 413) continue;   // 搬不了的就算了，别年年重试
                else failed++;
            }
            if (!failed) {
                try { localStorage.setItem(STICKER_MIGRATED_KEY, String(Date.now())); } catch (e) {}
            }
            return moved;
        }

        // 页面一打开：先把本地有的摆出来（连不上服务端时发送那条路照样能用），再去拉服务端那份。
        function initStickerLibrary() {
            const legacy = loadLegacyStickers();
            stickerLibrary = legacy || BUILTIN_STICKERS.map(b => ({ ...b }));
            stickersChanged();
            refreshStickersFromServer();
        }

        // 拉服务端那份换上。同一时刻只跑一趟（面板连开几下不重复打）。
        function refreshStickersFromServer() {
            if (stickerRefreshing) return stickerRefreshing;
            stickerRefreshing = (async () => {
                let data = await stickerApi('GET', '');
                if (!data.ok) {
                    stickerServerOk = false;
                    setStickerStatus(`表情柜连不上服务端（${data.error}）——现在显示的是这台设备上的老库，改名 / 删除 / 添加先用不了。`);
                    return false;
                }
                if (await migrateLegacyStickers(data)) {
                    const again = await stickerApi('GET', '');
                    if (again.ok) data = again;
                }
                stickerServerOk = true;
                setStickerStatus('');
                stickerLibrary = composeStickerLibrary(data);
                stickersChanged();
                return true;
            })().finally(() => { stickerRefreshing = null; });
            return stickerRefreshing;
        }

        // 能不能写：还没连上就先再连一次（刚打开页面那一下请求可能还在路上）；真连不上就明说。
        async function stickerWritable() {
            if (!stickerServerOk) await refreshStickersFromServer();
            if (stickerServerOk) return true;
            alert('表情柜现在连不上服务端，这一下存不住——等连上了再弄。');
            return false;
        }

        // 连上服务端后库会整份换掉：手上那个条目按 id（没有就按名字）在新库里重新认一下
        function currentSticker(sticker) {
            if (!sticker) return null;
            return stickerLibrary.find(s => sticker.id && s.id === sticker.id)
                || stickerLibrary.find(s => s.id && s.name === sticker.name) || null;
        }

        // 改名：名字得唯一，重名当场说清楚，不闷着不吭声。服务端存成了才算改了。
        async function renameSticker(target) {
            if (!target || !(await stickerWritable())) return;
            const sticker = currentSticker(target);
            if (!sticker) return;
            const name = sticker.name;
            const next = window.prompt(`给表情包「${name}」改个名字：`, name);
            if (next === null) return;                     // 点了取消
            const trimmed = next.trim();
            if (trimmed === name) return;                  // 没变，什么都不用做
            const problem = stickerNameProblem(trimmed);
            if (problem) { alert(`${problem}，这次没改。`); return; }
            if (stickerLibrary.some(s => s.name === trimmed)) {
                alert(`库里已经有一个叫「${trimmed}」的表情包了，名字得唯一——换个别的吧。`);
                return;
            }
            const r = await stickerApi('PATCH', encodeURIComponent(sticker.id),
                JSON.stringify({ name: trimmed }), { 'Content-Type': 'application/json' });
            if (!r.ok) { alert(`没改成：${r.error}`); return; }
            sticker.name = trimmed;
            stickersChanged();
            showAttachmentNotice(`表情包「${name}」改叫「${trimmed}」了。`);
        }

        // 删除：先问一句（说清删的是哪一个），确认了再让服务端删（连图片文件一起），删成了才从列表拿掉。
        async function deleteSticker(target) {
            if (!target || !(await stickerWritable())) return;
            const sticker = currentSticker(target);
            if (!sticker) return;
            const name = sticker.name;
            if (!window.confirm(`要删掉表情包「${name}」吗？删了就从库里没了，收不回来。`)) return;
            const r = await stickerApi('DELETE', encodeURIComponent(sticker.id));
            if (!r.ok && r.status !== 404) { alert(`没删成：${r.error}`); return; }   // 404 = 别处已经删了，照样拿掉
            stickerLibrary = stickerLibrary.filter(s => s.id !== sticker.id);
            stickersChanged();
            showAttachmentNotice(`已删掉表情包「${name}」。`);
        }

        // 上传新表情包并命名：名字取「给表情包命名」那一格，空着就用文件名。
        // 图原样 POST 给表情柜（服务端按文件头认类型、落盘），存成了才进列表。
        async function handleStickerUpload(event) {
            const input = event.target;
            const fileObj = input.files && input.files[0];
            input.value = '';                              // 同一张图再选一次也要能触发
            if (!fileObj) return;
            if (!(await stickerWritable())) return;

            const nameInput = document.getElementById('sticker-name-input');
            const stickerName = (nameInput.value.trim() || fileObj.name.split('.')[0] || "未命名表情").trim();

            const problem = stickerNameProblem(stickerName);
            if (problem) { alert(`${problem}——在「给表情包命名」那格改一下再传。`); return; }
            // 名字得唯一：重名当场说清楚，别让库里冒出两个同名的（改名/删除都会认不出是哪一个）。
            if (stickerLibrary.some(s => s.name === stickerName)) {
                alert(`库里已经有一个叫「${stickerName}」的表情包了，名字得唯一——换个名字再传，或者先把旧的改名 / 删掉。`);
                return;
            }
            if (fileObj.size > STICKER_MAX_BYTES) {
                alert(`这张图 ${formatBytes(fileObj.size)}，表情包最多 5 MB——换张小点的吧。`);
                return;
            }

            const r = await stickerApi('POST', '?name=' + encodeURIComponent(stickerName), fileObj,
                { 'Content-Type': fileObj.type || 'application/octet-stream' });
            if (!r.ok) { alert(`表情包「${stickerName}」没加进去：${r.error}`); return; }
            stickerLibrary.push({ id: r.sticker.id, name: r.sticker.name, url: r.sticker.url, mime: r.sticker.mime });
            nameInput.value = '';
            stickersChanged();
            alert(`表情包「${stickerName}」已成功添加至库！`);
        }
