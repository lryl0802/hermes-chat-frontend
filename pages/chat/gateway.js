        // ╔══ 块：R4 · 主房间 · 网关与历史 ═══════════════════════════════════════════════════
        // ║ 管什么：跟 Hermes 网关打交道的全部 —— 建 / 定会话、拉历史（分页、对账）、切会话、流式收回复。
        // ║ 入口：启动时 bootstrapHermes → loadGatewayHistory；切会话 switchSession；发送时 R5 调 fetchAIResponse。
        // ║ 依赖：R1 状态、R2 消息模型；只打同源 /api、/v1（key 由 nginx 补）。
        // ╚══════════════════════════════════════════════════════════════════════════════════
        // --- Hermes 网关（任务 1：只有这一条路） ---
        // 页面只请求同源相对路径；反向代理将 /api、/v1 转发至本地后端 API 服务（默认 127.0.0.1:8642）并注入鉴权头。
        // 不再有 isProxy 双路（VPS 自建代理 / 直连模型服务）。
        const HERMES = {
            // 助手调工具时回复常态几分钟：这里只留一个很长的兜底上限，不是 8 秒
            streamTimeoutMs: 10 * 60 * 1000,
            sessionStorageKey: 'hermes_session_id'
        };
        let hermesSessionId = localStorage.getItem(HERMES.sessionStorageKey) || '';
        let hermesModels = [];

        function hermesHeaders(extra) {
            const headers = Object.assign({ 'Content-Type': 'application/json' }, extra || {});
            const key = (currentConfig.apiKey || '').trim();
            // 浏览器不持有 key：留空时由 nginx 反代注入；填了也只存在 localStorage
            if (key) headers['Authorization'] = `Bearer ${key}`;
            return headers;
        }

        // ── 会话历史（任务 3：只从网关拉，前端不再自己存一份）──
        // 会话归网关管：历史走 GET /api/sessions/{id}/messages，本地不留历史。
        // localStorage 里只允许存 id / 设置 / 表情库这类「不是历史」的东西。
        const HISTORY_PAGE_SIZE = 500;    // 网关单次上限就是 500（limit ≤ 500）——本地留底回填 / 搜整个会话还按这个拉
        // 聊天区自己翻历史用的一页：首屏只拉最近 50 行，往上翻也一次 50 行。
        // 她那条会话两万多行，一次 500 行回来是 703 KB，手机上就是那几秒卡。
        const HISTORY_VIEW_PAGE = 50;
        const HISTORY_TAIL_MAX_PAGES = 20; // 收尾对齐时往回补着去接手里那段，最多补这么多页（1000 行）
        const HISTORY_MAX_ROWS = 20000;   // 「拉全历史」时的护栏（一年约 12k 行）
        let historyState = {
            rawRowsLoaded: 0,  // 已经从最新那头拉下来的「原始行数」（含 tool/system 等不显示的行，翻页 offset 用它）
                               // ——从手里最新那条（newestId）往回数；手里最新那条之后网关又进来的行不算在里面
            aheadRows: 0,      // 上次往上翻时量出来的：网关那头比手里最新那条还新的行数（下次翻页 offset 先加上它）
            oldestId: 0,       // 手里最早那条网关行的 id（往上翻时拿它对「接没接上」）
            newestId: 0,       // 手里最新那条网关行的 id（收尾对齐时拿它对「接没接上」）
            exhausted: false,  // 网关那头没有更早的了
            loadingOlder: false,
            loading: false
        };
        // 搜索点库里那条跳过来的一段（任务 56，见 jumpToServerHit）：
        // {session, oldestId, newestId, pos(它最早那行从最新往回数第几行), exhausted}；
        // 点「压缩前」从库里取来的那段（任务 57，见 jumpToCompactedHit）另带 source:'db' / reachedStart / joined
        let jumpIsland = null;
        // ⚠️ 这里原来有一个 reasoningCache（直播时收的「思考」存一份，收尾对齐时回填到
        // 网关那条记录上）。删掉了，因为它的内容不是思考：
        // 网关 `tool.progress{tool_name:"_thinking"}` 推的 delta 实测**就是正文**
        // （抓到的帧里 `assistant.delta.delta` 与 `_thinking.delta` 逐字相同），
        // 于是「刷新前显示正文冒充思考、刷新后显示网关那份真思考」。
        // 现在思考链只有一个来源：网关消息行自己的 `reasoning_content`（见 gatewayRowToMessage）。
        // 直播期间宁可先不显示，也不拿正文顶上。

        function resetHistoryState() {
            historyState.rawRowsLoaded = 0;
            historyState.aheadRows = 0;
            historyState.oldestId = 0;
            historyState.newestId = 0;
            historyState.exhausted = false;
            historyState.loadingOlder = false;
            historyState.tailIds = new Set();
            jumpIsland = null;   // 搜索跳过来的那段（任务 56）跟着清
        }

        function setHistoryStatus(text, isError) {
            const el = document.getElementById('chat-history-status');
            if (!el) return;
            if (!text) {
                el.classList.add('hidden');
                el.textContent = '';
                return;
            }
            el.classList.remove('hidden');
            el.textContent = text;
            el.className = `absolute left-0 right-0 z-10 px-6 py-1.5 text-tiny border-b border-gray-50 bg-white/70 ${isError ? 'text-amber-700' : 'text-stone-400'}`;
            placeHistoryStatus();
        }

        // 状态行浮在消息区上沿：顶栏 / 搜索条高度一变，消息区的 offsetTop 跟着变，这里跟着挪
        function placeHistoryStatus() {
            const el = document.getElementById('chat-history-status');
            const container = document.getElementById('chat-messages');
            if (!el || !container) return;
            el.style.top = container.offsetTop + 'px';
        }
        if (typeof ResizeObserver === 'function') {
            const chatBox = document.getElementById('chat-messages');
            if (chatBox) new ResizeObserver(placeHistoryStatus).observe(chatBox);
        }

        // 拉一页网关历史。order=latest 时 offset 是「从最新那条往回数」，返回的这一页仍是时间顺序。
        async function fetchSessionMessages(options = {}) {
            const limit = options.limit || HISTORY_PAGE_SIZE;
            const offset = options.offset || 0;
            const order = options.order || 'latest';
            const sessionId = options.sessionId || hermesSessionId || await ensureHermesSession();
            const res = await fetch(
                `/api/sessions/${encodeURIComponent(sessionId)}/messages?limit=${limit}&offset=${offset}&order=${order}`,
                { headers: hermesHeaders() }
            );
            if (res.status === 404) {
                const err = new Error('这条会话在网关上不存在');
                err.notFound = true;
                throw err;
            }
            if (!res.ok) throw new Error(`拉会话历史失败：HTTP ${res.status}`);
            const data = await res.json();
            return {
                rows: Array.isArray(data && data.data) ? data.data : [],
                sessionId: (data && data.session_id) || sessionId
            };
        }

        function historyRowIds(rows) {
            return (rows || []).map(r => Number(r && r.id)).filter(n => Number.isFinite(n) && n > 0);
        }

        // 拉「最新那一段」：先拉 50 行。手里要是已经有一段（knownNewest = 手里最新那条的 id），
        // 就一页页往回补，补到这一页里出现 ≤ knownNewest 的行（= 跟手里那段接上了）为止——
        // 一轮工具调用就能写几十行，只拉 50 行的话「刚说完那一轮」和「原来那段」中间会断。
        // 补到 HISTORY_TAIL_MAX_PAGES 页还没接上，就回 joined:false，由 applyTailPage 把手里更早那几页收起来（宁可少，不留断口）。
        async function fetchHistoryTail(options = {}) {
            const knownNewest = Number(options.knownNewest) || 0;
            const seen = new Set();
            let rows = [];
            let offset = 0;
            let reachedStart = false;
            let joined = !knownNewest;
            let sessionId = options.sessionId;
            for (let guard = 0; guard < HISTORY_TAIL_MAX_PAGES; guard++) {
                const page = await fetchSessionMessages({
                    limit: HISTORY_VIEW_PAGE, offset: offset, order: 'latest', sessionId: options.sessionId
                });
                sessionId = page.sessionId;
                // 两页之间正好有新消息进来，后一页会跟前一页叠几行：按 id 去重
                const fresh = page.rows.filter(r => !seen.has(String(r && r.id)));
                fresh.forEach(r => seen.add(String(r && r.id)));
                rows = fresh.concat(rows);
                offset += page.rows.length;
                if (page.rows.length < HISTORY_VIEW_PAGE) { reachedStart = true; break; }
                if (!knownNewest) break;
                if (historyRowIds(page.rows).some(id => id <= knownNewest)) { joined = true; break; }
            }
            if (reachedStart) joined = true;
            return { rows: rows, sessionId: sessionId, reachedStart: reachedStart, joined: joined, offset: offset };
        }

        // 往上翻一页（50 行）：从「手里最早那条」那一行起往回拉，多拉 1 行压住它。
        // 拉回来的这页里**必须见到手里最早那条**才算接上——见不到说明 offset 跟网关对不上了
        // （中间又有人说了话 / 有行没了）：全比它新 → offset 往后挪；全比它旧 → offset 往前退，再拉。
        // 挪几次还接不上就报错、不贴：宁可这次不补，也不贴一页中间断开的。
        async function fetchOlderHistoryPage() {
            const oldest = Number(historyState.oldestId) || 0;
            if (!oldest) {
                const page = await fetchSessionMessages({
                    limit: HISTORY_VIEW_PAGE, offset: historyState.rawRowsLoaded, order: 'latest'
                });
                return {
                    rows: page.rows,
                    rawOffset: historyState.rawRowsLoaded + page.rows.length,
                    reachedStart: page.rows.length < HISTORY_VIEW_PAGE
                };
            }
            const limit = HISTORY_VIEW_PAGE + 1;
            const expectedPos = historyState.rawRowsLoaded - 1;   // 手里最早那条：从手里最新那条往回数第几行
            let offset = Math.max(0, expectedPos + (historyState.aheadRows || 0));
            for (let tries = 0; tries < 6; tries++) {
                const page = await fetchSessionMessages({ limit: limit, offset: offset, order: 'latest' });
                const ids = historyRowIds(page.rows);
                if (ids.indexOf(oldest) !== -1) {
                    // 量一下网关那头比手里最新那条多出几行（这期间别处又说了话），
                    // offset 记成「从手里最新那条往回数」，多出来的那几行另记，等收尾对齐时再算进去——不然会算两遍
                    const ahead = offset + ids.filter(id => id > oldest).length - expectedPos;
                    return {
                        rows: page.rows.filter(r => Number(r && r.id) < oldest),
                        rawOffset: offset + page.rows.length - ahead,
                        ahead: ahead,
                        reachedStart: page.rows.length < limit
                    };
                }
                if (ids.length && Math.min.apply(null, ids) > oldest) {
                    offset += page.rows.length;
                } else {
                    if (offset === 0) break;
                    offset = Math.max(0, offset - HISTORY_VIEW_PAGE);
                }
            }
            throw new Error('更早那一页跟手里这段没接上');
        }

        // tool_calls 归一化：名字 + **参数原文**（arguments 原样留着，弹面板要按原文显示）。
        // 网关 API 给的是解析好的数组；万一给的是 JSON 字符串也认。
        function normalizeToolCalls(raw) {
            let list = raw;
            if (typeof list === 'string' && list.trim()) {
                try { list = JSON.parse(list); } catch (e) { list = null; }
            }
            if (!Array.isArray(list)) return [];
            const out = [];
            list.forEach(tc => {
                if (!tc || typeof tc !== 'object') return;
                const fn = (tc.function && typeof tc.function === 'object') ? tc.function : tc;
                const name = fn.name || tc.name || '';
                let args = fn.arguments;
                if (args !== undefined && args !== null && typeof args !== 'string') {
                    try { args = JSON.stringify(args); } catch (e) { args = String(args); }
                }
                out.push({
                    id: String(tc.id || tc.call_id || ''),
                    name: String(name || ''),
                    arguments: (args === undefined || args === null) ? '' : String(args)
                });
            });
            return out;
        }

        // 一条网关消息 → 前端手里的消息。返回 null 表示网关不认的角色（system 之类）。
        //
        // 第八轮数据层：**tool 行**和**空正文的 assistant 行**不再在门口丢掉——
        // 照样收进 `messages`，打上 `hidden: true`（不单独上屏），
        // 让它们参与「一轮」的合并（见 computeRounds / buildRoundSteps），
        // 这样一轮里四样东西都在：思考（reasoning_content）、工具调用（tool_calls 名字+参数原文）、
        // 工具结果（tool 行正文）、正文（content 非空）。
        // 以前在这里丢，挂在被丢掉那几行上的 reasoning / tool_calls 就一起没了，
        // 一轮里只剩带正文那一两条（13007 那种纯工具行就是这么丢的）。
        function gatewayRowToMessage(row) {
            if (!row || row.id === undefined || row.id === null) return null;
            const role = String(row.role || '').toLowerCase();
            if (role !== 'user' && role !== 'assistant' && role !== 'tool') return null;

            // 带图的那一轮，网关存下来的 content 是**原生 vision 数组**
            // （`_encode_content` 写库时 JSON 编码，读出来还原成数组）：
            //   [{type:'text',text:'…'}, {type:'image_url',image_url:{url:'data:image/…'}}]
            // 文字段当正文、图段还原成气泡里的图——**渲染仍然只认服务端这一份**，
            // 本地留底那份（IndexedDB）不参与渲染（第九轮第四条）。
            let content = row.content;
            const imageParts = [];
            if (Array.isArray(content)) {
                const texts = [];
                content.forEach(part => {
                    if (!part || typeof part !== 'object') {
                        if (part != null) texts.push(String(part));
                        return;
                    }
                    const partType = String(part.type || '').toLowerCase();
                    if (partType === 'image_url' || partType === 'input_image') {
                        const ref = part.image_url;
                        const url = (ref && typeof ref === 'object') ? ref.url : ref;
                        if (typeof url === 'string' && url) imageParts.push({ kind: 'image', dataUrl: url });
                        return;
                    }
                    texts.push(part.text || part.content || '');
                });
                content = texts.join('');
            } else if (content && typeof content === 'object') {
                content = content.text || '';
            }
            content = typeof content === 'string' ? content : '';

            const ts = Number(row.timestamp);
            const msg = {
                id: `gw-${row.id}`,
                gwId: row.id,
                origin: 'gateway',
                role: role,
                content: content,
                ts: Number.isFinite(ts) && ts > 0 ? ts * 1000 : Date.now()
            };

            // 思考链：**只认网关存下来的那一份**（reasoning_content）。
            // 直播时 `_thinking` 推的是正文，不能拿来盖网关这份真的（见文件上面那一段注释）。
            const fromRow = (typeof row.reasoning_content === 'string' && row.reasoning_content.trim())
                ? row.reasoning_content
                : (typeof row.reasoning === 'string' ? row.reasoning : '');
            if (fromRow.trim()) msg.reasoning = fromRow;

            // 工具调用（名字 + 参数原文）与工具行的配对信息
            const calls = normalizeToolCalls(row.tool_calls);
            if (calls.length) msg.toolCalls = calls;
            if (row.tool_call_id) msg.toolCallId = String(row.tool_call_id);
            if (row.tool_name) msg.toolName = String(row.tool_name);

            // 图：网关那份数组里的图段。显示成气泡里的图，跟本地刚发出去时长得一样。
            if (imageParts.length) {
                msg.isImage = true;
                msg.imageUrl = imageParts[0].dataUrl;
                msg.attachments = imageParts;
                if (!msg.fileName) msg.fileName = '图片';
            }

            if (role === 'tool') {
                // 工具结果：正文就是结果原文。不单独上屏，挂在那一轮的流水账里。
                msg.kind = 'tool';
                msg.hidden = true;
                return msg;
            }
            // 空正文的行（assistant 的空壳——只有 tool_calls / 只有思考；display_kind='hidden'
            // 的空壳；投影成空正文的 user 隐藏行）收下来、标 hidden：当轮次的合并素材，不上屏。
            if (!content.trim()) msg.hidden = true;
            return decorateHistoryMessage(msg);
        }

        // ⚠️ 跟 voice-call/llm.js 的 CALL_NOTE 对着，改一边要改另一边：那行只占第一行、开头「[通话中：」，
        // 摘到这一行**最后一个** ]（行里会带 [挂断] 这种方括号，不能停在第一个 ] 上）。
        const CALL_NOTE_RE = /^\s*\[通话中[:：][^\n]*\][ \t]*\n/;
        // 通话里他想挂就在回复最后单独一行写 [挂断]（voice-call/llm.js HANGUP_LINE_RE）：聊天记录里摘掉
        const HANGUP_LINE_RE = /^[ \t]*\[挂断\][ \t]*$\n?/gm;

        // 历史里存的是文字（比如 [表情包: 贴贴]），显示时还原成表情气泡；
        // 文件那一轮存的是「她说的话 + 一行 [发送了文件: <路径>]」（统一文件路径格式），
        // 显示时还原成文件卡，路径留在卡片上。
        function decorateHistoryMessage(msg) {
            const m = /^\[表情包[:：]\s*([^\]]+)\]\s*$/.exec((msg.content || '').trim());
            if (m) {
                const name = m[1].trim();
                const sticker = stickerLibrary.find(s => s.name === name);
                if (sticker) {
                    msg.isSticker = true;
                    msg.stickerName = sticker.name;
                    msg.stickerUrl = sticker.url;
                    return msg;
                }
            }
            // ⚠️ 只认 **user** 行：那一行是前端自己写进去的。助手在回复里引用这串标记
            // （比如它把这句话原样复述回来）不能被当成本地在发文件——不然气泡会变成一张假文件卡。
            if (msg.role === 'user') {
                // 通话里她那句：语音服务在前面加了一行「[通话中：…别调工具、别长篇]」给模型看
                // （voice-call/llm.js CALL_NOTE），聊天记录里摘掉，只留她的话。
                const c = CALL_NOTE_RE.exec(msg.content || '');
                if (c) msg.content = (msg.content || '').slice(c[0].length);
                const f = /(^|\n)\s*\[发送了文件[:：]\s*([^\]\n]+)\]\s*$/.exec(msg.content || '');
                if (f) {
                    msg.isFile = true;
                    msg.filePath = f[2].trim();
                    msg.fileName = msg.filePath.split('/').filter(Boolean).pop() || msg.filePath;
                    msg.content = (msg.content || '').slice(0, f.index).trim();
                }
            } else if (msg.role === 'assistant' && /\[挂断\]/.test(msg.content || '')) {
                msg.content = (msg.content || '').replace(HANGUP_LINE_RE, '').replace(/\s+$/, '');
            }
            return msg;
        }

        // 把网关的一页原始行映射成显示消息（丢掉的内部行不占显示位）
        function mapHistoryRows(rows) {
            const mapped = [];
            rows.forEach(row => {
                const msg = gatewayRowToMessage(row);
                if (msg) mapped.push(msg);
            });
            return mapped;
        }

        // 刷新「最新一页」时，把本地才有的东西搬回网关那条新记录上。
        // 只有「同角色 + 正文对得上」才搬（正文可能是发出去时转换过的形态），对不上就算了——
        // 宁可丢一层装饰，也不乱配到别的消息上去。
        const CARRY_FIELDS = [
            'isImage', 'imageUrl', 'fileName', 'fileSize', 'filePath', 'attachments',
            // 注意：**没有 `reasoning`**。思考链只从网关记录里长出来；
            // 本地那份不是思考（见上面 reasoningCache 那段注释），搬过去就是把假的盖成真的。
            // `flowOpen`：她手动点开的流水账状态，收尾对齐时搬到网关那条上（不丢）。
            'isSticker', 'stickerUrl', 'stickerName', 'flowOpen', 'tools'
        ];

        // 「本地这条」和「网关这条」是不是同一条？
        // 按正文比，但只比「发这条时还没出现的行」——网关行 id 是自增的，
        // 比 watermark 老的行肯定是历史里的另一条
        // （不然同一句话连发两次，第二条会被第一条的记录顶掉、在屏幕上消失）。
        // 网关把她发的图存成占位符（图没落盘）——把这两样摘掉才能跟本地那条对上。
        const SCREENSHOT_PLACEHOLDER_RE = /\[screenshot\]/gi;
        const IMAGE_ATTACHED_LINE_RE = /\[Image attached at:[^\]]*\]/gi;
        // 前端发图改成「上传落盘 + 正文里留一行 [图片: /var/lib/app-uploads/…]」，
        // 跟 [screenshot] 是同一类占位行 —— 比对时也得摘掉，不然本地那条认不出网关那条，
        // 屏幕上会并排两条：一条是缩略图，一条是光秃秃的地址。
        const LOCAL_IMAGE_LINE_RE = /\[图片:[^\]]*\]/gi;
        // 语音同理 —— 正文里留一行 `[语音: /var/lib/app-uploads/…]`
        // （后端 ElevenLabs 生成的 mp3，音色 ly）。比对网关那条和本地那条时也得摘掉，
        // 不然本地那条认不出网关那条（跟图那条一样的毛病）。
        const LOCAL_AUDIO_LINE_RE = /\[语音:[^\]]*\]/gi;
        function localMatchesRow(local, gw) {
            if (!local || !gw || gw.role !== local.role) return false;
            if (Number(gw.gwId) <= Number(local.gwWatermark || 0)) return false;
            const expect = messageToGatewayText(local);
            // 纯文字这条老规矩照旧（空的本地消息不认）；但**只有图、没配字**的那条也是真消息，
            // 它的正文在网关那边就是空字符串——不能因为「本地正文是空的」就把自己认丢
            // （认丢的后果：屏幕上会并排出现「本地那条」和「网关那条」两条一样的）。
            const hasAttachment = Array.isArray(local.attachments) && local.attachments.length > 0;
            if (!expect && !hasAttachment) return false;
            // 带图那条别认到「文件那条」头上：文件行在网关那边正文也是空的（`[发送了文件: 路径]`
            // 那一行被 decorateHistoryMessage 摘掉了，只剩路径挂在 filePath 上），
            // 两条空正文就撞上了——撞上等于把 isImage / attachments 搬到文件行，
            // 屏幕上文件卡会变成一张假图。第十一轮一次能带多张图之后这条更容易踩。
            if (hasAttachment && gw.isFile) return false;
            // 第十四轮：网关把她发的图存成 `[screenshot]` 占位符（图没落盘），正文会长成
            // 「她配的那句话 + 每张图一行 [screenshot]」。把占位符摘掉再比，才算同一条
            // （认得到的用处：本地那张图能跟着搬到网关那行上，收尾对齐后不丢、也不并排两条）。
            if (hasAttachment) {
                const gwStripped = String(gw.content || '')
                    .replace(SCREENSHOT_PLACEHOLDER_RE, '')
                    .replace(IMAGE_ATTACHED_LINE_RE, '')
                    .replace(LOCAL_IMAGE_LINE_RE, '')
                    .replace(LOCAL_AUDIO_LINE_RE, '')
                    .replace(/[ \t]+\n/g, '\n')
                    .replace(/\n{3,}/g, '\n\n')
                    .trim();
                if (gwStripped === String(expect || '').trim()) return true;
            }
            return gw.content === local.content || gw.content === expect;
        }

        // 发这条的时候，已经见过的最新网关行 id（给上面那个 watermark 用）
        function newestGatewayRowId() {
            let max = 0;
            messages.forEach(m => {
                if (m.origin === 'gateway' && Number(m.gwId) > max) max = Number(m.gwId);
            });
            return max;
        }

        // 把一条本地记录上「网关那份还没有的装饰字段」搬到网关那条上；
        // 带图的话（且网关那条已经在了，即 gw.gwId 是网关行 id）顺手把她发的那份图
        // 按网关行 id 存进本地 IndexedDB。顺序是铁律：**网关确认之后才写**。
        // 两处调用（carryLocalExtras / keepUnmatchedLocals）进来的都已经是网关行。
        function carryLocalIntoGw(local, gw) {
            CARRY_FIELDS.forEach(field => {
                if (local[field] !== undefined && gw[field] === undefined) gw[field] = local[field];
            });
            // 第十四轮 2.4：本地刚发出去的图，网关那条（gw.gwId）已经在了 —— 这时候
            // 才把她发的那份图按网关行 id 存进本地 IndexedDB。
            if (gw.gwId && Array.isArray(local.attachments) && local.attachments.length) {
                const storeSession = local.sendSessionId || hermesSessionId;
                archivePutImages(storeSession, gw.gwId, local.attachments).catch(() => {});
            }
        }

        // 刷新「最新一页」时，把本地才有的东西搬回网关那条新记录上。
        // ⚠️ 匹配**不靠位置、靠内容 / 身份**（第十四轮补丁①）：对每条 `mapped` 里的行，
        //   · 先看本地那几条有没有它对应的那条（`localMatchesRow`，配过的标记一下、不重复用）；
        //   · 再按 `gwId` 找回上一份里的**同一条网关行**（身份），把只在内存里的字段搬回来
        //     ——`flowOpen`（她点开的流水账）/ `tools`（工具流水）这些网关不存，跨刷新靠这一步。
        // 以前是「两个指针从末尾一起往回走」，`j` 只减不增——一旦某条 local 没配上、
        // 或者 user 行后面夹了工具行 / 空 assistant 壳行，指针就错位、退过头再也回不来，
        // 后面那几条 local（尤其她发的图）就跟着丢（真机实测 4 个图片轮丢 2 轮）。
        // 性能：本地候选通常个位数；网关那份按 gwId 建了索引，每条 mapped 行 O(1) 找回——
        // 不是对几百条 mapped 各扫几百条。
        function carryLocalExtras(mapped, previous) {
            const prev = previous || [];
            if (!prev.length) return mapped;
            const prevByGwId = new Map();   // 上一份里的网关行：gwId -> 消息
            const locals = [];              // 上一份里本地那几条（还没送到的 / 正在流的 / 刚发的）
            prev.forEach(m => {
                if (!m) return;
                if (m.origin === 'gateway' && m.gwId !== undefined && m.gwId !== null) {
                    prevByGwId.set(String(m.gwId), m);
                } else if (m.origin === 'local') {
                    locals.push(m);
                }
            });
            const usedLocal = new Set();   // 已经配过对的本地那条（下标），不重复用
            // 倒着走 mapped：越新的网关行越可能对上本地那几条（最近的先配）。
            for (let i = mapped.length - 1; i >= 0; i--) {
                const gw = mapped[i];
                const gwId = Number(gw.gwId) || 0;
                // ① 本地那条优先（本地比上一份里的旧网关副本新）：按内容 / 身份配，不靠位置。
                for (let k = locals.length - 1; k >= 0; k--) {
                    if (usedLocal.has(k)) continue;
                    const local = locals[k];
                    // watermark 缩范围：这条网关行得比「本地那条发出去时的水位」新，
                    // 否则是历史里的另一条（同一句话连发两次时防顶掉）。
                    if (!(gwId > Number(local.gwWatermark || 0))) continue;
                    if (localMatchesRow(local, gw)) {
                        usedLocal.add(k);
                        carryLocalIntoGw(local, gw);
                        break;
                    }
                }
                // ② 同一条网关行（身份）：把上一份里内存才有的字段搬回来。
                const same = gw.gwId !== undefined && gw.gwId !== null ? prevByGwId.get(String(gw.gwId)) : null;
                if (same && same !== gw) carryLocalIntoGw(same, gw);
            }
            return mapped;
        }

        // 本地那几条（还没送到的 / 正在流的）里，哪些该留着。
        // 只要网关这一页里已经出现了对应的记录，本地就不要再留一份 ——
        // 不然「刚送出去」和「网关那条」会并排显示两条一样的（实测踩过）。
        // ⚠️ 第十四轮补丁②：光「网关里有了」还不够，得确认**该搬的搬过去了**——
        // 本地这条带着图、而网关那条对应的还没图（carry 没配上 / archivePutImages 还没成功 /
        // 这一轮还没结束）时，**先把图搬到网关那条上再丢本地**。
        // 选的是这条路（而不是「留着本地那条」）：留着本地就等于本地 + 网关两条并排上屏，
        // 正是要避免的坑；搬过去则一边不丢图、一边只留网关那一条。
        function keepUnmatchedLocals(locals, mapped) {
            const used = new Set();
            const kept = [];
            for (let i = locals.length - 1; i >= 0; i--) {
                const local = locals[i];
                // 出错时写的本地提示（localOnly）：网关那边后来要是答完了（同角色、比它发出去时
                // 的水位线新），就把这条本地提示丢掉，让网关那份真的顶回来——不然「假的盖住真的」
                // 会一直在（第七轮第 3 条：localOnly 那个「拒绝跟网关对账」的标记要在下一次成功
                // 对齐时能清掉，就是这个道理）。
                if (local.localOnly && mapped.some(gw =>
                    gw.role === local.role && Number(gw.gwId) > Number(local.gwWatermark || 0))) {
                    continue;
                }
                let matched = -1;
                for (let j = mapped.length - 1; j >= 0; j--) {
                    if (used.has(j)) continue;
                    if (localMatchesRow(local, mapped[j])) { matched = j; break; }
                }
                if (matched >= 0) {
                    used.add(matched);
                    // 兜底：本地这条有图、网关那条还没有 → 在这儿把图补搬过去
                    // （carryLocalExtras 万一没配上，靠这一手保证图不丢，也不用留本地那条）。
                    const gw = mapped[matched];
                    if (Array.isArray(local.attachments) && local.attachments.length
                        && !(Array.isArray(gw.attachments) && gw.attachments.length)) {
                        carryLocalIntoGw(local, gw);
                    }
                } else {
                    kept.unshift(local);
                }
            }
            return kept;
        }

        // 把「最新一页」贴到显示列表尾部：
        //   [之前翻上来的更早几页] + [这一页网关记录] + [本地还没送到的 / 正在流的]
        // tail = fetchHistoryTail 的回包（rows / reachedStart / joined / offset）。
        function applyTailPage(rows, tail = {}) {
            const ids = historyRowIds(rows);
            const prevNewest = Number(historyState.newestId) || 0;
            // 接不上（手里那段和这一段中间隔着一截没拉回来）：把更早翻上来的几页先收起来，别留断口
            const joined = tail.joined !== false;
            const mapped = carryLocalExtras(mapHistoryRows(rows), messages);
            const tailIds = new Set(mapped.map(m => String(m.gwId)));
            const older = joined ? messages.filter(m => m.origin === 'gateway' && !tailIds.has(String(m.gwId))) : [];
            const locals = messages.filter(m => m.origin === 'local' && (m.pending || m.isStreaming || m.localOnly));
            const localKept = keepUnmatchedLocals(locals, mapped);
            messages = older.concat(mapped, localKept);
            const pageOldest = ids.length ? Math.min.apply(null, ids) : 0;
            if (!prevNewest || !joined) {
                historyState.rawRowsLoaded = tail.offset || rows.length;
                historyState.oldestId = pageOldest;
                historyState.exhausted = !!tail.reachedStart;
            } else {
                // 接上了：网关那头新长了几行，更早那几页的 offset 就往后挪几行
                const grown = ids.filter(id => id > prevNewest).length;
                historyState.rawRowsLoaded = Math.max(historyState.rawRowsLoaded + grown, tail.offset || rows.length);
                if (pageOldest && (!historyState.oldestId || pageOldest < historyState.oldestId)) historyState.oldestId = pageOldest;
                if (tail.reachedStart) historyState.exhausted = true;
            }
            if (ids.length) historyState.newestId = Math.max(prevNewest, Math.max.apply(null, ids));
            historyState.aheadRows = 0;   // 比手里最新那条还新的，这一下都收进来了
            historyState.tailIds = tailIds;
        }

        // 更早的一页：插到最前面（按网关 id 去重，免得翻页时正好有新消息进来造成重复）
        // options.rawOffset / reachedStart：聊天区往上翻（fetchOlderHistoryPage）那条路给的；
        // 不给就照老口径（offset 累加、不满 500 行算到头）——「搜整个会话」走的是老口径。
        function applyOlderPage(rows, options = {}) {
            const known = new Set(messages.filter(m => m.origin === 'gateway').map(m => String(m.gwId)));
            const fresh = mapHistoryRows(rows).filter(m => !known.has(String(m.gwId)));
            // 往上翻插入的新页不经过 renderMessages()（调用方只重排虚拟列表），
            // 这里必须先补显示归一化，否则 [图片:] / [语音:] 会原样当文字露出来。
            fresh.forEach(normalizeMessageForDisplay);
            messages = fresh.concat(messages);
            if (options.rawOffset !== undefined) historyState.rawRowsLoaded = options.rawOffset;
            else historyState.rawRowsLoaded += rows.length;
            if (options.ahead !== undefined) historyState.aheadRows = options.ahead;
            const ids = historyRowIds(rows);
            if (ids.length) {
                const pageOldest = Math.min.apply(null, ids);
                if (!historyState.oldestId || pageOldest < historyState.oldestId) historyState.oldestId = pageOldest;
                if (!historyState.newestId) historyState.newestId = Math.max.apply(null, ids);
            }
            const reachedStart = options.reachedStart !== undefined ? options.reachedStart : rows.length < HISTORY_PAGE_SIZE;
            if (reachedStart) historyState.exhausted = true;
            return fresh.length;
        }

        // 网关那头「最新一段」拉回来之后统一走这里铺到屏幕上（loadGatewayHistory / switchSession 共用）
        function applyLoadedTailPage(page, options = {}) {
            applyTailPage(page.rows, page);
            setHistoryStatus('');
            renderMessages({ toBottom: options.toBottom !== false });
            fillScreenWithOlderHistory();
        }

        // 进页面 / 重拉当前会话：拉最新一页铺满屏（历史只认网关这一份）
        async function loadGatewayHistory(options = {}) {
            if (historyState.loading) return;
            historyState.loading = true;
            // 重拉历史 = 刷新这一屏：「刚结束、先别塌」那条随刷新收起来（第六轮第 1 条）。
            justFinishedThinkingId = '';
            setHistoryStatus('正在从网关拉历史…');
            try {
                const page = await fetchHistoryTail({ knownNewest: historyState.newestId });
                hideMissingSessionNotice();
                applyLoadedTailPage(page, options);
                // 第九轮第四条：把这一页并进本地留底（只给搜索用，不参与渲染）；
                // 并完之后看看这份底是不是空了 / 落下一大截——是就从能拿到的最大范围重拉。
                archiveIngest(hermesSessionId, page.rows, { reachedStart: page.reachedStart, tail: true })
                    .then(() => archiveEnsureCoverage())
                    .then(() => updateSearchArchiveLine())
                    .catch(() => {});
            } catch (err) {
                // 「这条会话在网关上不存在」是正常情况（列表里可能还留着早期只存在本地的旧会话），
                // 不当错误刷控制台；真拉不动了（网络/鉴权）才报 error。
                if (err.notFound) console.warn('[助手] 这条会话网关上没有:', err.message);
                else console.error('[助手] 拉会话历史失败:', err);
                messages = [];
                resetHistoryState();   // 屏上清空了，翻页的 offset / 两头 id 也得跟着清，不然下次接到一段不存在的上面
                renderMessages({ toBottom: true });
                // 第五轮做 1a：这种情况在消息区画张卡片（不是顶上留一行灰字）
                if (err.notFound) {
                    // 卡片会把话说清楚，别让状态行卡在「正在从网关拉历史…」（第六轮第 3 条）。
                    setHistoryStatus('');
                    showMissingSessionNotice(hermesSessionId);
                } else {
                    setHistoryStatus(`历史这会儿取不到：${err.message}（刷新页面试一次）`, true);
                }
            } finally {
                historyState.loading = false;
            }
        }

        function updateGatewaySessionDisplay() {
            const el = document.getElementById('gateway-session-display');
            if (el) el.textContent = hermesSessionId || '初始化中…';
            // 任务 9 第二半：换到哪条会话，就在列表里登记一条，列表和顶栏才是同一套名字
            if (ensureSessionRecord(hermesSessionId)) saveSessions();
            updateChatTitle();
        }

        // 任务 9 第一半：顶栏显示当前会话的名字。
        // 顶栏优先显示用户自定义会话名，未命名则默认显示「助手」。
        // 不显示时间、不显示 id——那个「未命名 · 09-27 14:32」里的时间是「这条记录什么时候建的」，
        // 记录每次刷新可能被重建，时间就成了「刚才」，于是每刷新一次名字变一次（她就是这么发现的）。
        // 列表要区分哪条是哪条，可以多显示一点（走 sessionDisplayTitle），顶栏不行。
        function currentSessionDisplayName() {
            const id = String(hermesSessionId || '').trim();
            if (!id) return '助手';
            const rec = sessions && sessions[id];
            const name = (rec && typeof rec.title === 'string') ? rec.title.trim() : '';
            return name || '助手';
        }

        function updateChatTitle() {
            const el = document.getElementById('chat-session-title');
            if (el) el.textContent = currentSessionDisplayName();
        }

        // 第一次进来 POST /api/sessions 建一个，id 存 localStorage（存 id 不是“自己存历史”）
        async function ensureHermesSession(forceNew = false) {
            // ① URL 上的会话开关：?session=<id> 临时换一条；?session=new 另开一条新的。
            if (!forceNew) {
                const qs = new URLSearchParams(location.search).get('session');
                if (qs === 'new') {
                    forceNew = true;
                } else if (qs) {
                    hermesSessionId = qs;
                    localStorage.setItem(HERMES.sessionStorageKey, qs);
                    updateGatewaySessionDisplay();
                    return hermesSessionId;
                }
            }
            // ② 钉住的默认会话：保持多端共享同一会话上下文。
            //    ⚠️ 这段必须单独一个 if：上面 `?session=new` 会把 forceNew 翻成 true，
            //    但那是**在同一个 if 块里面**翻的 —— 写在一个块里的话，`if (!forceNew)`
            //    早就判过一遍了，翻完照样往下走，于是「另开一条」变成「钉住的那条」，
            //    避免测试消息误写入正在使用的主会话。
            if (!forceNew) {
                const pinned = String(window.APP_PINNED_SESSION || '').trim();
                if (pinned) {
                    const chk = await fetch(`/api/sessions/${encodeURIComponent(pinned)}`, { headers: hermesHeaders() })
                        .catch(() => null);
                    if (!chk || chk.ok) {
                        hermesSessionId = pinned;
                        localStorage.setItem(HERMES.sessionStorageKey, pinned);
                        updateGatewaySessionDisplay();
                        return hermesSessionId;
                    }
                    console.warn('[助手] 钉住的会话不存在，改为新建:', pinned, chk && chk.status);
                }
            }
            const saved = forceNew ? '' : (localStorage.getItem(HERMES.sessionStorageKey) || '');
            if (saved) {
                try {
                    const check = await fetch(`/api/sessions/${encodeURIComponent(saved)}`, { headers: hermesHeaders() });
                    if (check.ok) {
                        hermesSessionId = saved;
                        updateGatewaySessionDisplay();
                        return hermesSessionId;
                    }
                    console.warn('[助手] 本地记的网关会话已不存在，重新创建:', saved, check.status);
                } catch (e) {
                    console.warn('[助手] 校验网关会话失败，先用本地 id:', e.message);
                    hermesSessionId = saved;
                    updateGatewaySessionDisplay();
                    return hermesSessionId;
                }
            }
            const res = await fetch('/api/sessions', {
                method: 'POST',
                headers: hermesHeaders(),
                body: JSON.stringify({})
            });
            if (!res.ok) throw new Error(`创建网关会话失败：HTTP ${res.status}`);
            const data = await res.json();
            const id = (data && data.session && data.session.id) || (data && data.id) || (data && data.session_id);
            if (!id) throw new Error('创建网关会话失败：响应里没有会话 id');
            localStorage.setItem(HERMES.sessionStorageKey, id);
            hermesSessionId = id;
            updateGatewaySessionDisplay();
            console.log('[助手] 新建网关会话:', id);
            return id;
        }

        // 模型名从 GET /v1/models 拿，不写死
        async function loadHermesModels() {
            const res = await fetch('/v1/models', { headers: hermesHeaders() });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            hermesModels = ((data && data.data) || [])
                .map(m => (m && typeof m === 'object') ? m.id : m)
                .filter(m => typeof m === 'string' && m.trim());
            return hermesModels;
        }

        function setModelEverywhere(model) {
            if (!model) return;
            currentConfig.model = model;
            const input = document.getElementById('input-model');
            if (input) {
                input.removeAttribute('data-polaris-persist-bound');
                input.value = model;
                input.setAttribute('value', model);
            }
            const personaInput = document.getElementById('persona-input-model');
            if (personaInput) {
                personaInput.value = model;
                personaInput.setAttribute('value', model);
            }
            try {
                localStorage.setItem('phone_config', JSON.stringify(currentConfig));
            } catch (e) { /* 本地存储不可用时忽略 */ }
            updateModelDisplay();
        }

        function populateModelSelect(models, selected) {
            const fill = (select) => {
                if (!select) return;
                select.innerHTML = '<option value="">-- 选择模型 --</option>';
                models.forEach(id => {
                    const opt = document.createElement('option');
                    opt.value = id;
                    opt.textContent = id;
                    if (id === selected) opt.selected = true;
                    select.appendChild(opt);
                });
                select.classList.remove('hidden');
            };
            fill(document.getElementById('select-model'));
            fill(document.getElementById('persona-select-model'));
        }

        // 启动时：确保有网关会话 + 拉一次模型列表
        async function bootstrapHermes() {
            try {
                await ensureHermesSession();
            } catch (e) {
                console.error('[助手] 网关会话初始化失败:', e.message);
                updateGatewaySessionDisplay();
            }
            try {
                const models = await loadHermesModels();
                if (models.length) {
                    const savedModel = (currentConfig.model || '').trim();
                    const model = models.includes(savedModel) ? savedModel : models[0];
                    setModelEverywhere(model);
                    populateModelSelect(models, model);
                }
            } catch (e) {
                console.error('[助手] 拉取模型列表失败:', e.message);
            }
        }

        // SSE 帧解析：event: xxx / data: {...}
        function parseSSEFrame(frame) {
            let eventName = 'message';
            const dataLines = [];
            frame.split(/\r?\n/).forEach(line => {
                if (!line || line.startsWith(':')) return;   // 网关 keepalive 注释行
                if (line.startsWith('event:')) eventName = line.slice(6).trim();
                else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
            });
            if (!dataLines.length) return null;
            const raw = dataLines.join('\n');
            if (raw === '[DONE]') return { event: 'done', data: {} };
            try {
                return { event: eventName, data: JSON.parse(raw) };
            } catch (e) {
                console.warn('[助手] 无法解析的 SSE 帧:', raw.slice(0, 200));
                return null;
            }
        }

        // 真流式：POST /api/sessions/{id}/chat/stream，getReader() + TextDecoder 边收边吐
        // options.sessionId：排队的消息记着自己该进哪条会话（中途切了会话也不会送错地方）
        //
        // inputText 现在可能是**字符串**（纯文字）也可能是**content 数组**（带图）。
        // 数组走网关本来就有的原生 vision 口（`_normalize_multimodal_content`）：
        //   [{type:'text',text:'你看这个'}, {type:'image_url',image_url:{url:'data:image/...'}}]
        // 文字和图在同一个数组里，顺序就是她发出去时的顺序；网关不落盘、不中转，直接喂给模型。
        async function streamHermesChat(inputText, handlers = {}, options = {}) {
            const sessionId = options.sessionId || hermesSessionId || await ensureHermesSession();
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), HERMES.streamTimeoutMs);
            let completed = null;
            let streamError = null;
            try {
                const payload = { input: inputText };
                if (currentConfig.model) payload.model = currentConfig.model;
                const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/chat/stream`, {
                    method: 'POST',
                    headers: hermesHeaders({ 'Accept': 'text/event-stream' }),
                    body: JSON.stringify(payload),
                    signal: controller.signal
                });
                if (!response.ok) {
                    const errText = await response.text().catch(() => '');
                    throw new Error(`网关返回 HTTP ${response.status}${errText ? `：${errText.slice(0, 300)}` : ''}`);
                }
                if (!response.body) throw new Error('网关响应没有可读流（ReadableStream 不可用）');

                const reader = response.body.getReader();
                const decoder = new TextDecoder('utf-8');
                let buffer = '';

                const handleFrame = (frame) => {
                    const parsed = parseSSEFrame(frame);
                    if (!parsed) return;
                    const event = parsed.event;
                    const data = parsed.data || {};
                    if (event === 'assistant.delta') {
                        if (data.delta && handlers.onDelta) handlers.onDelta(data.delta);
                    } else if (event === 'reasoning.delta') {
                        // 第十九轮：网关补丁 #4 给这条流接上了**真思考链**（`reasoning.delta`，
                        // 内容是模型的 reasoning，跟同一次 `assistant.delta` 的正文不是同一段）。
                        // `delta` / `text` 两个键同值，认哪个都行；历史上「思考」那条走过来的是
                        // `tool.progress{tool_name:"_thinking"}`，那个还是**正文截断**（见下面
                        // onToolProgress 那段注释），不在这儿认。
                        const rdelta = (typeof data.delta === 'string' ? data.delta : data.text);
                        if (rdelta && handlers.onReasoning) handlers.onReasoning(rdelta);
                    } else if (event === 'assistant.completed') {
                        completed = data;
                    } else if (event === 'run.completed') {
                        completed = Object.assign({}, completed, data);
                    } else if (event === 'tool.progress') {
                        // 网关把「假思考」也走这条：{tool_name:"_thinking", delta:"..."}。
                        // 这里只往上传，认不认由调用方定（任务 5）——**第十九轮起不当思考链用**：
                        // `_thinking` 推的是正文截断，真思考链走上面的 `reasoning.delta`。
                        if (handlers.onToolProgress) handlers.onToolProgress(data);
                    } else if (event === 'tool.started' || event === 'tool.completed' || event === 'tool.failed') {
                        // 普通工具事件：另走一条，不跟思考链混
                        if (handlers.onToolEvent) handlers.onToolEvent(event, data);
                    } else if (event === 'approval_required' || event === 'approval_resolved') {
                        // 任务 B：危险命令等她点头。卡片在 pages/approval.js，浮在输入框上面，不进 messages。
                        if (typeof approvalOnEvent === 'function') approvalOnEvent(event, data, sessionId);
                    } else if (event === 'error') {
                        streamError = new Error(data.message || '网关返回了错误事件');
                    }
                    if (handlers.onEvent) handlers.onEvent(event, data);
                };

                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    buffer += decoder.decode(value, { stream: true });
                    let sep;
                    while ((sep = buffer.indexOf('\n\n')) !== -1) {
                        const frame = buffer.slice(0, sep);
                        buffer = buffer.slice(sep + 2);
                        handleFrame(frame);
                    }
                }
                buffer += decoder.decode();
                if (buffer.trim()) handleFrame(buffer);
            } catch (e) {
                if (e && e.name === 'AbortError') {
                    throw new Error(`回复超过 ${Math.round(HERMES.streamTimeoutMs / 60000)} 分钟上限，已停止等待`);
                }
                throw e;
            } finally {
                clearTimeout(timer);
                // 流一断网关就作废这一轮的审批：卡片也跟着收，别留一张点了也没用的
                if (typeof approvalOnStreamEnd === 'function') approvalOnStreamEnd(sessionId);
            }
            if (streamError) throw streamError;
            const finalText = (completed && typeof completed.content === 'string') ? completed.content : '';
            return { content: finalText, completed, sessionId };
        }
