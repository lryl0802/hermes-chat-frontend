/* 对话分块：标记解析、虚拟列表分组、块结束摘要、卡片外壳。
 *
 * 主对话只把消息数组和“渲染单条消息”的回调交给这里。本文件不改主对话内部状态，
 * 也不接管图片 / 语音 / 思考链 / 工具卡；展开时那些消息仍由原来的渲染函数生成。
 */
(function (global) {
    'use strict';

    const START_RE = /^[ \t]*\[\[\s*块开始\s*[:：]\s*(.+?)\s*[|｜]\s*([^\]|｜]+?)\s*\]\][ \t]*$/u;
    const END_RE = /^[ \t]*\[\[\s*块结束\s*\]\][ \t]*$/u;
    const STORE_KEY = 'app_chat_blocks_v1';
    const MAX_SUMMARY_CHARS = 300;
    const MAX_PROMPT_CHARS = 24000;
    const SUMMARY_FAILED_RETRY_MS = 5 * 60 * 1000;

    let store = readStore();
    const attempted = new Map();       // session|blockKey -> 时间；失败时避免每次重绘都打模型
    const inflight = new Map();        // session|blockKey -> Promise
    const expanded = new Set();        // session|blockKey
    const updateCallbacks = new Map(); // session -> 当前渲染回调

    function readStore() {
        try {
            const raw = global.localStorage && global.localStorage.getItem(STORE_KEY);
            const parsed = raw ? JSON.parse(raw) : null;
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (err) {
            return {};
        }
    }

    function writeStore() {
        try {
            if (global.localStorage) global.localStorage.setItem(STORE_KEY, JSON.stringify(store));
        } catch (err) {
            // 隐私模式 / 配额满了：摘要本次仍可显示，只是不跨刷新。
        }
    }

    // 摘要的权威副本在服务端（files-server 的 /home/block-summary）。
    // localStorage 只当一层本地缓存用：换设备、清缓存都不会把摘要弄丢。
    const PULLED = new Set();     // 已经拉过的 session
    const PULLING = new Set();    // 正在拉的 session

    function summaryEndpoint(sessionId) {
        return `/home/block-summary?session=${encodeURIComponent(sessionId)}`;
    }

    function pullSummaries(sessionId) {
        if (!sessionId || PULLED.has(sessionId) || PULLING.has(sessionId)) return Promise.resolve(false);
        PULLING.add(sessionId);
        return fetch(summaryEndpoint(sessionId), { credentials: 'same-origin' })
            .then(resp => (resp.ok ? resp.json() : null))
            .then(data => {
                PULLED.add(sessionId);
                const remote = (data && data.ok && data.summaries) || null;
                if (!remote) return false;
                let changed = false;
                const local = store[sessionId] || {};
                Object.keys(remote).forEach(key => {
                    const item = remote[key] || {};
                    if (!item.summary) return;
                    if (local[key] && local[key].summary === item.summary) return;
                    if (!store[sessionId]) store[sessionId] = {};
                    store[sessionId][key] = {
                        name: item.name || (local[key] && local[key].name) || '',
                        type: item.type || (local[key] && local[key].type) || 'default',
                        summary: item.summary,
                        savedAt: Number(item.saved_at || 0) * 1000 || Date.now()
                    };
                    changed = true;
                });
                if (changed) writeStore();
                return changed;
            })
            .catch(() => false)
            .finally(() => { PULLING.delete(sessionId); });
    }

    function pushSummary(sessionId, block, summary) {
        if (!sessionId || !block || !summary) return;
        fetch('/home/block-summary', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-App-Home': '1' },
            body: JSON.stringify({
                session: sessionId,
                key: block.key,
                name: block.name,
                type: block.type,
                summary
            })
        }).catch(err => {
            console.warn('[对话分块] 摘要没存到服务端（本地还留着）：', err && err.message ? err.message : err);
        });
    }

    function hashText(text) {
        let h = 2166136261;
        for (let i = 0; i < text.length; i++) {
            h ^= text.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        return (h >>> 0).toString(36);
    }

    function messageIdentity(msg, index) {
        if (!msg) return `index:${index}`;
        if (msg.gwId !== undefined && msg.gwId !== null) return `gw:${msg.gwId}`;
        if (msg.id !== undefined && msg.id !== null) return `id:${msg.id}`;
        return `index:${index}`;
    }

    function inspectMessage(msg) {
        const raw = msg && typeof msg.content === 'string' ? msg.content : '';
        if (!raw || (raw.indexOf('[[块') < 0 && raw.indexOf('[[ 块') < 0)) {
            return { start: null, end: false, stripped: raw, hadMarker: false };
        }
        const kept = [];
        let start = null;
        let end = false;
        let hadMarker = false;
        String(raw).split(/\r?\n/).forEach(line => {
            let hit = START_RE.exec(line);
            if (hit) {
                hadMarker = true;
                if (!start && !end) {
                    start = {
                        name: String(hit[1] || '').trim() || '未命名块',
                        type: String(hit[2] || '').trim() || 'default'
                    };
                }
                return;
            }
            if (END_RE.test(line)) {
                hadMarker = true;
                end = true;
                return;
            }
            kept.push(line);
        });
        return { start, end, stripped: kept.join('\n'), hadMarker };
    }

    function hasVisiblePayload(msg, strippedContent) {
        if (!msg) return false;
        if (String(strippedContent || '').trim()) return true;
        if (msg.isImage || msg.isSticker || msg.isAudio || msg.isFile) return true;
        if (Array.isArray(msg.attachments) && msg.attachments.length) return true;
        if (Array.isArray(msg.displaySegments) && msg.displaySegments.length) return true;
        return false;
    }

    function stripMessage(msg) {
        if (!msg || typeof msg.content !== 'string') return msg;
        const parsed = inspectMessage(msg);
        if (!parsed.hadMarker) return msg;
        const copy = Object.assign({}, msg);
        copy.content = parsed.stripped;
        if (typeof copy.displayCaption === 'string') {
            copy.displayCaption = inspectMessage({ content: copy.displayCaption }).stripped;
        }
        delete copy.__normKey;
        return copy;
    }

    function readPhoneConfig() {
        try {
            const raw = global.localStorage && global.localStorage.getItem('phone_config');
            return raw ? (JSON.parse(raw) || {}) : {};
        } catch (err) {
            return {};
        }
    }

    function currentModel() {
        const doc = global.document;
        const select = doc && doc.getElementById('select-model');
        const input = doc && doc.getElementById('input-model');
        const persona = doc && doc.getElementById('persona-input-model');
        return String(
            (select && select.value) ||
            (input && input.value) ||
            (persona && persona.value) ||
            readPhoneConfig().model ||
            ''
        ).trim();
    }

    async function resolveModel() {
        const configured = currentModel();
        if (configured) return configured;
        const res = await fetch('/v1/models', { headers: requestHeaders() });
        if (!res.ok) throw new Error(`模型列表 HTTP ${res.status}`);
        const data = await res.json().catch(() => null);
        const rows = Array.isArray(data && data.data) ? data.data : (Array.isArray(data && data.models) ? data.models : []);
        const first = rows.map(row => typeof row === 'string' ? row : (row && (row.id || row.name))).find(Boolean);
        if (!first) throw new Error('网关没有返回可用模型');
        return String(first);
    }

    function requestHeaders() {
        const headers = { 'Content-Type': 'application/json' };
        const key = String(readPhoneConfig().apiKey || '').trim();
        if (key) headers.Authorization = `Bearer ${key}`;
        return headers;
    }

    function summaryRecord(sessionId, blockKey) {
        const bySession = store[sessionId];
        return bySession && bySession[blockKey] ? bySession[blockKey] : null;
    }

    function saveSummary(sessionId, block, summary) {
        if (!store[sessionId]) store[sessionId] = {};
        store[sessionId][block.key] = {
            name: block.name,
            type: block.type,
            summary,
            savedAt: Date.now(),
            startId: messageIdentity(block.startMessage, block.startIndex),
            endId: messageIdentity(block.endMessage, block.endIndex)
        };
        const keys = Object.keys(store[sessionId]);
        if (keys.length > 120) {
            keys.sort((a, b) => Number(store[sessionId][a].savedAt || 0) - Number(store[sessionId][b].savedAt || 0));
            keys.slice(0, keys.length - 120).forEach(key => { delete store[sessionId][key]; });
        }
        writeStore();
        pushSummary(sessionId, block, summary);
    }

    function summaryMessageFor(sessionId, block, summary) {
        if (!summary) return null;
        return {
            id: `blocks-summary-${hashText(`${sessionId}|${block.key}`)}`,
            role: 'assistant',
            content: summary,
            ts: (block.startMessage && block.startMessage.ts) || Date.now(),
            origin: 'blocks',
            displayOnly: true,
            metadata: {
                blockSummary: true,
                collapsed: false,
                blockId: block.key,
                blockName: block.name,
                blockType: block.type
            }
        };
    }

    function cleanSummary(text) {
        let value = String(text == null ? '' : text)
            .replace(/```[\s\S]*?```/g, ' ')
            .replace(/^\s{0,3}#{1,6}\s+/gm, '')
            .replace(/^\s*(?:[-*•]|\d+[.)、])\s+/gm, '')
            .replace(/[*_`~]/g, '')
            .replace(/\s+/g, ' ')
            .trim();
        if (value.length > MAX_SUMMARY_CHARS) value = value.slice(0, MAX_SUMMARY_CHARS).trim();
        return value;
    }

    function gatewayContent(data) {
        if (!data || typeof data !== 'object') return '';
        const choice = Array.isArray(data.choices) ? data.choices[0] : null;
        let content = choice && choice.message ? choice.message.content : '';
        if (Array.isArray(content)) {
            content = content.map(part => typeof part === 'string' ? part : (part && (part.text || part.content)) || '').join('');
        }
        if (!content && data.output_text) content = data.output_text;
        if (!content && data.content) content = data.content;
        return typeof content === 'string' ? content : '';
    }

    // 过滤注入到用户消息里的系统上下文/召回提示，避免被写入对话摘要。
    // 摘要模型照着念了，因为它在 message.content 里。
    // 改法：喂给摘要模型之前，把这几类注入行剔掉。
    // 以后再加别的注入格式，往这个正则里补。
    // 实测格式（库里 api_content 原文）：
    //   [时间戳] 用户消息…
    //
    //   【状态·此刻｜环境参考】
    //   驱力：…
    //
    //   这事我记过：…；状态里记过：…
    // 注意最后那行：两条挤在同一行，中间用「；」隔开——按整行过滤只能去掉前半句，
    // 所以改成**按内容切**：这几类提示串，出现多少次切多少次。
    // 召回那边改成带回 <memory-context> 围栏了（match.py 的 fence_context）。
    // 这条必须放最前面 —— 先把整段围栏切掉，里面的「这事我记过」才不会被单独留下半句。
    const INJECTED_PATTERNS = [
        /<memory-context>[\s\S]*?<\/memory-context>/g,
        /【状态·此刻｜[\s\S]*?(?=\n\s*\n|$)/g,   // 整块状态上下文（到空行为止）
        /【定时器[\s\S]*?(?=\n\s*\n|$)/g,
        /这事我记过：[^\n]*/g,                       // 记过提示（可能是半句，切到行尾）
        /状态里记过：[^\n]*/g,
        /^\[语音:[^\]]*\]\s*$/gm,
        /^\[图片:[^\]]*\]\s*$/gm
    ];

    function stripInjectedLines(text) {
        let out = String(text || '');
        INJECTED_PATTERNS.forEach(re => {
            out = out.replace(re, '');
        });
        return out
            .split('\n')
            .map(line => line.trim())
            .filter((line, index, all) => line || (index > 0 && all[index - 1]))
            .join('\n')
            .trim();
    }

    // 摘要只截取到结果消息为止，避免把结束后无关的闲聊写入摘要。
    // 规矩：看到结果消息就切，后面的都不要。
    const RESULT_LINE_RE = /【[^】]{0,24}·\s*结束】/;

    function cutAtResult(messages) {
        const rows = Array.isArray(messages) ? messages : [];
        const out = [];
        for (const entry of rows) {
            out.push(entry);
            const msg = entry && entry.message;
            const text = String((msg && msg.content) || '');
            if (RESULT_LINE_RE.test(text)) break;
        }
        return out;
    }

    function promptFor(block, sessionId, strip) {
        const lines = [];
        cutAtResult(block.messages).forEach(entry => {
            const msg = strip(entry.message);
            const role = msg && msg.role === 'user' ? '用户' : (msg && msg.role === 'tool' ? '工具结果' : '助手');
            let text = stripInjectedLines((msg && msg.content) || '');
            if (!text && msg && msg.isImage) text = '[图片]';
            if (!text && msg && msg.isAudio) text = '[语音]';
            if (!text && msg && msg.isFile) text = `[文件: ${msg.fileName || msg.filePath || ''}]`;
            // 块摘要只记录实际对话和工具调用，不纳入思考链内容。
            if (msg && Array.isArray(msg.toolCalls) && msg.toolCalls.length) {
                const names = msg.toolCalls.map(call => call && call.name).filter(Boolean).join('、');
                if (names) text += `${text ? '\n' : ''}[调用工具：${names}]`;
            }
            if (!text) return;
            lines.push(`${role}：${text}`);
        });
        let body = lines.join('\n');
        if (body.length > MAX_PROMPT_CHARS) {
            const head = body.slice(0, Math.floor(MAX_PROMPT_CHARS * 0.62));
            const tail = body.slice(-Math.floor(MAX_PROMPT_CHARS * 0.32));
            body = `${head}\n……（中间略）……\n${tail}`;
        }
        return [
            `下面是一次「${block.name}」${block.type ? `（${block.type}）` : ''} 的完整对话记录。`,
            '请把这一整块压成一段中文摘要，不超过 300 字。',
            '要求：写成人话，连贯成一段，不要分条、不要小标题、不要评价文风。',
            '保留发生了什么、去过哪里、做出的安排和最后结果；细节能省就省。',
            '',
            body
        ].join('\n');
    }

    async function requestSummary(block, sessionId, strip) {
        const model = await resolveModel();
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 45000) : 0;
        try {
            const res = await fetch('/v1/chat/completions', {
                method: 'POST',
                headers: requestHeaders(),
                body: JSON.stringify({
                    model,
                    messages: [
                        { role: 'system', content: '你负责压缩对话记录，只输出一段简洁、准确的中文摘要。\n\n人称必须理清楚：对话里说「我」的是用户，说「你」的是助手（AI）。写摘要时一律用「用户」「助手」这两个称呼，不要用「我」「你」——用代词会把两个人的牌、话、动作混成一团，游戏记录尤其容易反。' },
                        { role: 'user', content: promptFor(block, sessionId, strip) }
                    ],
                    temperature: 0.2,
                    max_tokens: 600,
                    stream: false
                }),
                signal: controller ? controller.signal : undefined
            });
            if (!res.ok) {
                const detail = await res.text().catch(() => '');
                throw new Error(`摘要 HTTP ${res.status}${detail ? `：${detail.slice(0, 180)}` : ''}`);
            }
            const data = await res.json();
            const summary = cleanSummary(gatewayContent(data));
            if (!summary) throw new Error('网关返回了空摘要');
            return summary;
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    function scheduleSummary(block, sessionId, strip) {
        if (!block || block.status !== 'closed' || block.summary || !block.summaryReady) return;
        const id = `${sessionId}|${block.key}`;
        if (inflight.has(id)) return;
        const lastTry = Number(attempted.get(id) || 0);
        if (lastTry && Date.now() - lastTry < SUMMARY_FAILED_RETRY_MS) return;
        attempted.set(id, Date.now());
        const task = requestSummary(block, sessionId, strip)
            .then(summary => {
                saveSummary(sessionId, block, summary);
                block.summary = summary;
                block.summaryMessage = summaryMessageFor(sessionId, block, summary);
                const callback = updateCallbacks.get(sessionId);
                if (typeof callback === 'function') callback(block);
            })
            .catch(err => {
                console.warn('[对话分块] 摘要没取到，先保留折叠：', err && err.message ? err.message : err);
            })
            .finally(() => {
                inflight.delete(id);
            });
        inflight.set(id, task);
    }

    function makeBlock(name, type, startIndex, startMessage, sessionId) {
        const provisional = `${messageIdentity(startMessage, startIndex)}|${name}|${type}`;
        return {
            id: `block-${hashText(provisional)}`,
            key: hashText(`${sessionId}|${provisional}`),
            name,
            type,
            sessionId,
            startIndex,
            endIndex: -1,
            startMessage,
            endMessage: null,
            status: 'open',
            summaryReady: false,
            messages: [],
            count: 0,
            summary: '',
            summaryMessage: null
        };
    }

    function finalizeBlock(block, endIndex, endMessage, sessionId) {
        block.status = 'closed';
        block.endIndex = endIndex;
        block.endMessage = endMessage;
        block.count = block.messages.length;
        block.key = hashText([
            sessionId,
            block.name,
            block.type,
            messageIdentity(block.startMessage, block.startIndex),
            messageIdentity(endMessage, endIndex)
        ].join('|'));
        block.id = `block-${block.key}`;
        const saved = summaryRecord(sessionId, block.key);
        if (saved && saved.summary) {
            block.summary = cleanSummary(saved.summary);
            block.summaryMessage = summaryMessageFor(sessionId, block, block.summary);
        }
        // 流式结束标记先是本地临时行，收尾对账后会换成网关行。两边都落稳再压，
        // 否则同一个块会拿两套 id 各压一次。
        block.summaryReady = !(block.startMessage && block.startMessage.origin === 'local')
            && !(endMessage && endMessage.origin === 'local')
            && !(endMessage && endMessage.isStreaming);
        block.messages.forEach(entry => {
            entry.message.metadata = Object.assign({}, entry.message.metadata || {}, {
                collapsed: true,
                block: {
                    id: block.key,
                    name: block.name,
                    type: block.type,
                    startId: messageIdentity(block.startMessage, block.startIndex),
                    endId: messageIdentity(endMessage, endIndex)
                }
            });
        });
    }

    function group(messages, options) {
        const list = Array.isArray(messages) ? messages : [];
        const opts = options || {};
        const sessionId = String(opts.sessionId || '');
        if (typeof opts.onUpdate === 'function') updateCallbacks.set(sessionId, opts.onUpdate);

        // 第一次遇到这场会话：先去服务端把摘要拉回来。
        // 拉到了就重渲染一次，把「已折叠但有摘要」的块补上摘要。
        pullSummaries(sessionId).then(changed => {
            if (!changed) return;
            const callback = updateCallbacks.get(sessionId);
            if (typeof callback === 'function') callback(null);
        });

        const blocks = [];
        const cardByIndex = new Map();
        const hiddenByIndex = new Map();
        const markerOnly = new Set();
        let current = null;

        list.forEach((msg, index) => {
            const parsed = inspectMessage(msg);
            const strippedPayload = hasVisiblePayload(msg, parsed.stripped);

            if (parsed.start && !current) {
                current = makeBlock(parsed.start.name, parsed.start.type, index, msg, sessionId);
                blocks.push(current);
                cardByIndex.set(index, current);
                if (strippedPayload) current.messages.push({ message: msg, index: index, edge: 'start' });
            } else if (parsed.end && current) {
                if (strippedPayload) current.messages.push({ message: msg, index: index, edge: 'end' });
                finalizeBlock(current, index, msg, sessionId);
                current.messages.forEach(entry => hiddenByIndex.set(entry.index, current));
                current = null;
            } else if (current) {
                current.messages.push({ message: msg, index: index, edge: 'inner' });
                hiddenByIndex.set(index, current);
            } else if (parsed.hadMarker && !strippedPayload) {
                markerOnly.add(index);
            }

            if (parsed.hadMarker && !strippedPayload && cardByIndex.get(index) === undefined) {
                markerOnly.add(index);
            }
        });

        // 进行中的块不折叠；起点画一条很淡的「进行中」，里面照常平铺。
        if (current) {
            current.count = current.messages.length;
            current.messages.forEach(entry => {
                if (entry.index !== current.startIndex) hiddenByIndex.delete(entry.index);
            });
        }

        const strip = stripMessage;
        const plan = {
            sessionId,
            blocks,
            cardByIndex,
            markerOnly,
            blockAt(index) {
                return cardByIndex.get(index) || hiddenByIndex.get(index) || null;
            },
            cardAt(index) {
                return cardByIndex.get(index) || null;
            },
            visibility(index) {
                if (cardByIndex.has(index)) return true;
                if (markerOnly.has(index) || hiddenByIndex.has(index)) return false;
                return undefined;
            },
            stripMessage: strip,
            isExpanded(block) {
                return expanded.has(`${sessionId}|${block.key}`);
            },
            toggle(block, next) {
                const id = `${sessionId}|${block.key}`;
                const want = next === undefined ? !expanded.has(id) : !!next;
                if (want) expanded.add(id);
                else expanded.delete(id);
                return want;
            },
            revealMessage(index) {
                const block = hiddenByIndex.get(index);
                if (!block) return cardByIndex.has(index) ? index : -1;
                expanded.add(`${sessionId}|${block.key}`);
                return block.startIndex;
            },
            estimate(block) {
                if (!block) return 0;
                if (block.status === 'open') return 28;
                const open = expanded.has(`${sessionId}|${block.key}`);
                if (!open) return block.summary ? 108 : 76;
                return Math.min(1800, 108 + Math.max(1, block.count) * 82);
            },
            render(container, block, renderOneMessage, renderOptions) {
                return render(container, block, renderOneMessage, Object.assign({
                    expanded: expanded.has(`${sessionId}|${block.key}`),
                    onToggle: (next) => {
                        plan.toggle(block, next);
                    }
                }, renderOptions || {}));
            }
        };

        // 已结束的块立刻触发一次；同一块失败后不会随每次重绘反复请求。
        blocks.forEach(block => {
            if (block.status === 'closed') scheduleSummary(block, sessionId, strip);
        });
        return plan;
    }

    function render(container, block, renderOneMessage, options) {
        if (!container || !block) return null;
        const opts = options || {};
        if (block.status === 'open') {
            const strip = document.createElement('div');
            strip.className = 'chat-block-ongoing';
            strip.dataset.blockType = block.type;
            const dot = document.createElement('span');
            dot.className = 'chat-block-ongoing-dot';
            dot.setAttribute('aria-hidden', 'true');
            const name = document.createElement('span');
            name.className = 'chat-block-ongoing-name';
            name.textContent = block.name;
            const state = document.createElement('span');
            state.className = 'chat-block-ongoing-state';
            state.textContent = '进行中';
            strip.appendChild(dot);
            strip.appendChild(name);
            strip.appendChild(state);
            container.appendChild(strip);
            return strip;
        }

        const isOpen = !!opts.expanded;
        const card = document.createElement('section');
        card.className = 'chat-block-card';
        card.dataset.blockType = block.type;
        card.dataset.blockId = block.key;

        const head = document.createElement('button');
        head.type = 'button';
        head.className = 'chat-block-head';
        head.setAttribute('aria-expanded', isOpen ? 'true' : 'false');

        const marker = document.createElement('span');
        marker.className = 'chat-block-marker';
        marker.setAttribute('aria-hidden', 'true');

        const heading = document.createElement('span');
        heading.className = 'chat-block-heading';
        const title = document.createElement('span');
        title.className = 'chat-block-title';
        title.textContent = block.name;
        const subtitle = document.createElement('span');
        subtitle.className = 'chat-block-subtitle';
        subtitle.textContent = `${block.count} 条`;
        heading.appendChild(title);
        heading.appendChild(subtitle);

        const chevron = document.createElement('span');
        chevron.className = 'chat-block-chevron';
        chevron.setAttribute('aria-hidden', 'true');

        head.appendChild(marker);
        head.appendChild(heading);
        head.appendChild(chevron);
        card.appendChild(head);

        if (block.summary) {
            const summary = document.createElement('div');
            summary.className = 'chat-block-summary';
            summary.textContent = block.summary;
            card.appendChild(summary);
        }

        if (isOpen) {
            const body = document.createElement('div');
            body.className = 'chat-block-body';
            let rendered = 0;
            block.messages.forEach(entry => {
                if (typeof renderOneMessage !== 'function') return;
                const row = renderOneMessage(entry.message, entry.index, block);
                if (!row) return;
                const wrap = document.createElement('div');
                wrap.className = 'chat-block-message';
                wrap.dataset.blockMessageIndex = String(entry.index);
                wrap.appendChild(row);
                body.appendChild(wrap);
                rendered++;
            });
            if (!rendered) {
                const empty = document.createElement('div');
                empty.className = 'chat-block-empty';
                empty.textContent = '这一块没有可显示的消息';
                body.appendChild(empty);
            }
            card.appendChild(body);
        }

        head.onclick = () => {
            const next = !isOpen;
            if (typeof opts.onToggle === 'function') opts.onToggle(next, block);
        };

        container.appendChild(card);
        return card;
    }

    global.Blocks = {
        group,
        render,
        stripMessage
    };
})(window);
