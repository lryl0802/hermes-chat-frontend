// 思考链沉浸式翻译。
// 挂在 document.body 的 MutationObserver 上，不改动主程序任何渲染或流式逻辑。
// 处理三处思考链 DOM：
//   1. 直播中的思考摘要：[data-live-thinking="<msgId>"]（停止增长 1.2s 后翻译）
//   2. 流水账展开后的历史思考摘要：[data-round-flow] [data-step-kind="thinking"] 的第一行摘要
//   3. 点击思考步弹出的完整正文面板：#round-step-panel [data-panel-section="思考"] > pre（逐段翻译）
(function () {
    'use strict';

    if (window.__appThinkingTranslateLoaded) return;
    window.__appThinkingTranslateLoaded = true;

    const ENDPOINT = String(window.APP_TRANSLATE_ENDPOINT || '/translate');
    const LIVE_DEBOUNCE_MS = 1200;
    const MAX_CONCURRENT = 2;
    const REQUEST_TIMEOUT_MS = 25000;
    const CACHE_MAX = 2000;

    const OBSERVER_OPTS = {
        childList: true,
        subtree: true,
        characterData: true
    };

    const ATTR_ZH = 'data-thinking-zh';
    const ATTR_ORIG = 'data-thinking-orig';

    // ── 一、语言判据（独立小函数）──────────────────────────────────────────────
    // 非空白字符里：ASCII 字母占比 ≥ 60% 且汉字占比 < 5% → 判为英文。
    // 中英混写的段落按主要语言整体判，不切碎。
    function shouldTranslate(text) {
        if (!text) return false;
        const stripped = String(text).replace(/\s+/g, '');
        if (stripped.length < 6) return false;
        let asciiLetters = 0;
        let hanChars = 0;
        for (let i = 0; i < stripped.length; i++) {
            const code = stripped.charCodeAt(i);
            if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
                asciiLetters++;
            } else if (
                (code >= 0x4e00 && code <= 0x9fff) ||
                (code >= 0x3400 && code <= 0x4dbf) ||
                (code >= 0xf900 && code <= 0xfaff)
            ) {
                hanChars++;
            }
        }
        const total = stripped.length;
        // 改过一次：原来要求「英文字母 ≥60% 且汉字 <5%」，结果
        // 稍微夹几个中文（名字、术语）就整段不翻了，因此放宽了语言判定阈值。
        // 改成：只要有英文，而且英文比中文多，就翻。纯中文或中文为主的不动。
        void total;
        return asciiLetters >= 6 && asciiLetters > hanChars;
    }

    // ── 二、文本哈希与分段 ───────────────────────────────────────────────────
    function hashText(str) {
        const s = String(str || '');
        let h1 = 0x811c9dc5;
        let h2 = 0x01000193;
        for (let i = 0; i < s.length; i++) {
            const c = s.charCodeAt(i);
            h1 ^= c;
            h1 = Math.imul(h1, 0x01000193);
            h2 ^= (c + i);
            h2 = Math.imul(h2, 0x85ebca6b);
        }
        return (h1 >>> 0).toString(36) + '_' + (h2 >>> 0).toString(36) + '_' + s.length;
    }

    // 按空行拆段；若整段很长但只有单换行，则退回按单换行拆，避免整块糊成一坨。
    function splitParagraphs(raw) {
        const normalized = String(raw || '').replace(/\r\n?/g, '\n');
        if (!normalized.trim()) return [];
        const blocks = normalized.split(/\n[ \t]*\n+/);
        const items = [];
        for (let i = 0; i < blocks.length; i++) {
            const block = blocks[i].trim();
            if (!block) continue;
            const splitThreshold = blocks.length === 1 ? 240 : 600;
            if (block.length > splitThreshold && block.indexOf('\n') >= 0) {
                const lines = block.split(/\n+/);
                for (let j = 0; j < lines.length; j++) {
                    const line = lines[j].trim();
                    if (!line) continue;
                    items.push({ text: line, gap: j === 0 ? 'blank' : 'line' });
                }
            } else {
                items.push({ text: block, gap: 'blank' });
            }
        }
        return items;
    }

    // ── 三、内存缓存 + 并发排队（最多 2 个请求在飞）──────────────────────────
    const cache = new Map();        // hash -> zh
    const inFlight = new Map();     // hash -> { promise, checks: Array<() => boolean> }
    const highQueue = [];           // 面板正文 / 刚稳定的直播思考优先
    const normalQueue = [];         // 历史流水账摘要排队
    let activeCount = 0;

    function cacheSet(key, zh) {
        if (!zh) return;
        if (cache.size >= CACHE_MAX && !cache.has(key)) {
            const oldestKey = cache.keys().next().value;
            if (oldestKey !== undefined) cache.delete(oldestKey);
        }
        cache.set(key, zh);
    }

    async function fetchTranslation(text) {
        let controller = null;
        let timer = null;
        try {
            if (typeof AbortController === 'function') {
                controller = new AbortController();
                timer = setTimeout(() => {
                    try { controller.abort(); } catch (e) { /* ignore */ }
                }, REQUEST_TIMEOUT_MS);
            }
            const res = await fetch(ENDPOINT, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'same-origin',
                body: JSON.stringify({ text: text }),
                signal: controller ? controller.signal : undefined
            });
            if (!res || !res.ok) return '';
            const data = await res.json();
            if (!data || !data.ok || typeof data.zh !== 'string') return '';
            const zh = data.zh.trim();
            if (!zh || zh === text) return '';
            return zh;
        } catch (e) {
            // 静默失败：不弹错、不红字、不留占位符
            return '';
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    function pumpQueue() {
        while (activeCount < MAX_CONCURRENT) {
            const job = highQueue.length ? highQueue.shift() : normalQueue.shift();
            if (!job) return;
            const entry = inFlight.get(job.key);
            // 若所有等待此文本的节点都已被卸载或文字已变，直接跳过网络请求
            if (entry && entry.checks.length > 0 && !entry.checks.some(fn => {
                try { return !!fn(); } catch (e) { return false; }
            })) {
                inFlight.delete(job.key);
                job.resolve('');
                continue;
            }
            activeCount++;
            fetchTranslation(job.text)
                .then(zh => {
                    if (zh) cacheSet(job.key, zh);
                    inFlight.delete(job.key);
                    job.resolve(zh);
                })
                .catch(() => {
                    inFlight.delete(job.key);
                    job.resolve('');
                })
                .finally(() => {
                    activeCount--;
                    pumpQueue();
                });
        }
    }

    function requestTranslation(text, priority, isStillNeeded) {
        const clean = String(text || '').trim();
        if (!clean || !shouldTranslate(clean)) return Promise.resolve('');
        const key = hashText(clean);
        if (cache.has(key)) return Promise.resolve(cache.get(key));

        const existing = inFlight.get(key);
        if (existing) {
            if (typeof isStillNeeded === 'function') existing.checks.push(isStillNeeded);
            return existing.promise;
        }

        const checks = typeof isStillNeeded === 'function' ? [isStillNeeded] : [];
        let resolveJob;
        const promise = new Promise(resolve => { resolveJob = resolve; });
        inFlight.set(key, { promise: promise, checks: checks });

        const targetQueue = priority === 'high' ? highQueue : normalQueue;
        targetQueue.push({ key: key, text: clean, resolve: resolveJob });
        pumpQueue();
        return promise;
    }

    // ── 四、防 MutationObserver 死循环的 DOM 写入包装 ────────────────────────
    let observer = null;
    let remeasureScheduled = false;
    let remeasureStickBottom = false;

    function runOwnDomMutation(fn) {
        if (!observer) return fn();
        const pending = observer.takeRecords();
        observer.disconnect();
        try {
            return fn();
        } finally {
            if (document.body) {
                observer.observe(document.body, OBSERVER_OPTS);
            }
            if (pending && pending.length) {
                Promise.resolve().then(() => handleMutations(pending));
            }
        }
    }

    function isOwnNode(node) {
        if (!node || node.nodeType !== 1) return false;
        return node.hasAttribute(ATTR_ZH) || node.hasAttribute(ATTR_ORIG);
    }

    function isInsideOwnNode(node) {
        let cur = node && node.nodeType === 1 ? node : (node && node.parentElement);
        while (cur && cur !== document.body) {
            if (cur.hasAttribute && (cur.hasAttribute(ATTR_ZH) || cur.hasAttribute(ATTR_ORIG))) {
                return true;
            }
            cur = cur.parentElement;
        }
        return false;
    }

    // 翻译插入进主聊天区的流水账行后，行高会增加 15~35px；
    // 通知虚拟滚动轻量重测，避免展开后的行与下面消息重叠。
    function captureStickBottom(anchorEl) {
        if (!anchorEl || !anchorEl.closest || !anchorEl.closest('[data-round-flow]')) return false;
        const container = document.getElementById('chat-messages');
        if (!container || typeof window.isNearBottom !== 'function') return false;
        try {
            return !!window.isNearBottom(container);
        } catch (e) {
            return false;
        }
    }

    function scheduleVlistRemeasure(anchorEl, wasAtBottom) {
        if (!anchorEl || !anchorEl.isConnected || !anchorEl.closest) return;
        if (!anchorEl.closest('[data-round-flow]')) return;
        if (typeof window.vlistRender !== 'function') return;
        if (wasAtBottom) remeasureStickBottom = true;
        if (remeasureScheduled) return;
        remeasureScheduled = true;
        const run = () => {
            const stick = remeasureStickBottom;
            remeasureScheduled = false;
            remeasureStickBottom = false;
            try {
                window.vlistRender({ stickBottom: stick });
            } catch (e) { /* ignore */ }
        };
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(run);
        } else {
            setTimeout(run, 0);
        }
    }

    // ── 五、渲染翻译节点 ─────────────────────────────────────────────────────
    function findNextZhSibling(el) {
        const next = el && el.nextElementSibling;
        return (next && next.hasAttribute(ATTR_ZH)) ? next : null;
    }

    function removeNextZhSibling(el) {
        const sib = findNextZhSibling(el);
        if (!sib) return;
        const wasAtBottom = captureStickBottom(el);
        runOwnDomMutation(() => {
            if (sib.parentNode) sib.parentNode.removeChild(sib);
        });
        scheduleVlistRemeasure(el, wasAtBottom);
    }

    function upsertSummaryZh(el, zh, kind, sourceHash) {
        if (!el || !el.isConnected || !zh) return;
        const existing = findNextZhSibling(el);
        if (existing && existing.dataset.thinkingZhHash === sourceHash && existing.textContent === zh) {
            return;
        }
        const wasAtBottom = captureStickBottom(el);
        runOwnDomMutation(() => {
            let box = existing;
            if (!box) {
                box = document.createElement('div');
                box.setAttribute(ATTR_ZH, kind);
                box.className = 'ml-5 mt-0.5 pl-2 border-l-2 border-stone-200/80 text-micro leading-[14px] text-stone-400/90 break-words';
                el.insertAdjacentElement('afterend', box);
            }
            box.dataset.thinkingZhHash = sourceHash;
            box.textContent = zh;
        });
        scheduleVlistRemeasure(el, wasAtBottom);
    }

    // ── 六、三类思考链 DOM 处理器 ────────────────────────────────────────────
    const liveStateMap = new WeakMap();     // liveEl -> { timer, lastText, renderedHash, seq }
    const summaryStateMap = new WeakMap();  // subEl -> { attemptedHash }
    const panelStateMap = new WeakMap();    // preEl -> { rawHash, items, upgraded, paraNodes, zhMap }

    // 1. 直播中的思考摘要：[data-live-thinking]（停止增长 1.2s 后再翻）
    function handleLiveThinkingEl(el) {
        if (!el || !el.isConnected) return;
        const text = (el.textContent || '').trim();
        let st = liveStateMap.get(el);
        if (!st) {
            st = { timer: null, lastText: '', renderedHash: '', seq: 0 };
            liveStateMap.set(el, st);
        }

        if (!text || !shouldTranslate(text)) {
            if (st.timer) { clearTimeout(st.timer); st.timer = null; }
            st.lastText = text;
            st.renderedHash = '';
            removeNextZhSibling(el);
            return;
        }

        const hash = hashText(text);
        if (hash === st.renderedHash && findNextZhSibling(el)) return;
        if (text === st.lastText && st.timer) return;

        st.lastText = text;
        if (st.timer) clearTimeout(st.timer);
        const mySeq = ++st.seq;

        // 命中缓存仍走同一套 1.2s 节流，避免流式前半段短文本刚巧命中缓存就乱闪；
        // 真正停稳 1.2s 后立刻读缓存零延迟显示。
        st.timer = setTimeout(() => {
            st.timer = null;
            if (!el.isConnected || st.seq !== mySeq) return;
            const currentText = (el.textContent || '').trim();
            if (!currentText || !shouldTranslate(currentText)) {
                removeNextZhSibling(el);
                return;
            }
            const currentHash = hashText(currentText);
            if (currentHash === st.renderedHash && findNextZhSibling(el)) return;

            requestTranslation(
                currentText,
                'high',
                () => el.isConnected && (el.textContent || '').trim() === currentText
            ).then(zh => {
                if (!el.isConnected || st.seq !== mySeq) return;
                if ((el.textContent || '').trim() !== currentText) return;
                if (!zh) {
                    // 翻译失败：静默不显示；若下面留着旧文案的过期翻译则清掉
                    if (st.renderedHash && st.renderedHash !== currentHash) {
                        st.renderedHash = '';
                        removeNextZhSibling(el);
                    }
                    return;
                }
                st.renderedHash = currentHash;
                upsertSummaryZh(el, zh, 'live', currentHash);
            });
        }, LIVE_DEBOUNCE_MS);
    }

    // 2. 流水账展开后的非直播思考摘要：[data-round-flow] [data-step-kind="thinking"]
    function handleFlowThinkingRow(row) {
        if (!row || !row.isConnected) return;
        const children = row.children;
        if (!children || children.length < 2) return;
        // buildFlowStep 中：children[0] 是点击标题行（思考），紧随其后的第一个非翻译 div 必是思考摘要
        let sub = null;
        for (let i = 1; i < children.length; i++) {
            const child = children[i];
            if (!child || child.hasAttribute(ATTR_ZH)) continue;
            sub = child;
            break;
        }
        if (!sub) return;
        // 直播行交给 handleLiveThinkingEl（需要 1.2s 防抖）
        if (sub.hasAttribute('data-live-thinking')) {
            handleLiveThinkingEl(sub);
            return;
        }

        const text = (sub.textContent || '').trim();
        if (!text || !shouldTranslate(text)) return;

        const hash = hashText(text);
        let st = summaryStateMap.get(sub);
        if (st && st.attemptedHash === hash) return;
        st = { attemptedHash: hash };
        summaryStateMap.set(sub, st);

        requestTranslation(
            text,
            'normal',
            () => sub.isConnected && (sub.textContent || '').trim() === text
        ).then(zh => {
            if (!zh || !sub.isConnected) return;
            if ((sub.textContent || '').trim() !== text) return;
            upsertSummaryZh(sub, zh, 'summary', hash);
        });
    }

    // 3. 底部展开面板中的完整思考正文：#round-step-panel [data-panel-section="思考"] > pre
    function upgradePanelPre(pre, st) {
        if (st.upgraded) return;
        st.upgraded = true;
        runOwnDomMutation(() => {
            pre.textContent = '';
            const frag = document.createDocumentFragment();
            st.paraNodes = new Array(st.items.length);
            for (let i = 0; i < st.items.length; i++) {
                const item = st.items[i];
                const p = document.createElement('div');
                p.setAttribute(ATTR_ORIG, String(i));
                // 保持与原 <pre> 完全一致的字体、字号、颜色与换行排版
                let cls = 'whitespace-pre-wrap break-words';
                if (i > 0) cls += item.gap === 'blank' ? ' mt-3' : ' mt-1.5';
                p.className = cls;
                p.textContent = item.text;
                st.paraNodes[i] = p;
                frag.appendChild(p);
            }
            pre.appendChild(frag);
        });
    }

    function insertPanelParaZh(pre, st, idx, zh) {
        if (!pre.isConnected || !zh) return;
        if (!st.upgraded) upgradePanelPre(pre, st);
        const origEl = st.paraNodes[idx];
        if (!origEl || !origEl.isConnected) return;
        if (st.zhMap.has(idx)) {
            const existing = st.zhMap.get(idx);
            if (existing && existing.isConnected) {
                if (existing.textContent !== zh) {
                    runOwnDomMutation(() => { existing.textContent = zh; });
                }
                return;
            }
        }
        runOwnDomMutation(() => {
            const zhEl = document.createElement('div');
            zhEl.setAttribute(ATTR_ZH, 'para');
            zhEl.dataset.thinkingZhFor = String(idx);
            // 原文是 text-note(12px) text-stone-700，翻译小一号 text-mini(11px)、淡色 text-stone-500、细竖线+极淡底色
            zhEl.className = 'mt-1 pl-2.5 py-0.5 border-l-2 border-stone-300/70 bg-stone-100/50 rounded-r text-mini leading-relaxed text-stone-500 font-sans whitespace-pre-wrap break-words';
            zhEl.textContent = zh;
            origEl.insertAdjacentElement('afterend', zhEl);
            st.zhMap.set(idx, zhEl);
        });
    }

    function handlePanelThinkingPre(pre) {
        if (!pre || !pre.isConnected) return;
        // 若已被我们升级成逐段结构，跳过
        if (panelStateMap.has(pre)) return;

        const rawText = pre.textContent || '';
        const rawHash = hashText(rawText);
        const items = splitParagraphs(rawText);
        if (!items.length) {
            panelStateMap.set(pre, { rawHash: rawHash, items: [], upgraded: false, paraNodes: [], zhMap: new Map() });
            return;
        }

        const targets = [];
        for (let i = 0; i < items.length; i++) {
            if (shouldTranslate(items[i].text)) targets.push(i);
        }

        const st = {
            rawHash: rawHash,
            items: items,
            upgraded: false,
            paraNodes: [],
            zhMap: new Map()
        };
        panelStateMap.set(pre, st);
        if (!targets.length) return;

        // 按阅读顺序逐段排队翻译；只有拿到非空中文才懒升级 DOM，全失败时原 <pre> 一字不动
        for (let t = 0; t < targets.length; t++) {
            const idx = targets[t];
            const paraText = items[idx].text;
            requestTranslation(
                paraText,
                'high',
                () => pre.isConnected
            ).then(zh => {
                if (!zh || !pre.isConnected) return;
                insertPanelParaZh(pre, st, idx, zh);
            });
        }
    }

    // ── 七、扫描与 MutationObserver ──────────────────────────────────────────
    function scanNode(root) {
        if (!root || root.nodeType !== 1 || isOwnNode(root)) return;

        if (root.matches) {
            if (root.matches('[data-live-thinking]')) {
                handleLiveThinkingEl(root);
            }
            if (root.matches('[data-step-kind="thinking"]') && root.closest('[data-round-flow]')) {
                handleFlowThinkingRow(root);
            }
            if (root.matches('pre') && root.closest('[data-step-panel] [data-panel-section="思考"]')) {
                handlePanelThinkingPre(root);
            }
        }

        if (!root.querySelectorAll) return;

        const liveNodes = root.querySelectorAll('[data-live-thinking]');
        for (let i = 0; i < liveNodes.length; i++) {
            handleLiveThinkingEl(liveNodes[i]);
        }

        const flowRows = root.querySelectorAll('[data-round-flow] [data-step-kind="thinking"]');
        for (let i = 0; i < flowRows.length; i++) {
            handleFlowThinkingRow(flowRows[i]);
        }

        const panelPres = root.querySelectorAll('[data-step-panel] [data-panel-section="思考"] > pre');
        for (let i = 0; i < panelPres.length; i++) {
            handlePanelThinkingPre(panelPres[i]);
        }
    }

    function handleMutations(records) {
        if (!records || !records.length) return;
        for (let i = 0; i < records.length; i++) {
            const rec = records[i];
            if (!rec) continue;
            if (rec.type === 'characterData') {
                if (isInsideOwnNode(rec.target)) continue;
                const parent = rec.target && rec.target.parentElement;
                const live = parent && parent.closest ? parent.closest('[data-live-thinking]') : null;
                if (live) handleLiveThinkingEl(live);
                continue;
            }
            if (rec.type === 'childList') {
                if (isInsideOwnNode(rec.target)) continue;
                if (rec.target && rec.target.nodeType === 1 && rec.target.hasAttribute('data-live-thinking')) {
                    handleLiveThinkingEl(rec.target);
                }
                const added = rec.addedNodes;
                if (added && added.length) {
                    for (let j = 0; j < added.length; j++) {
                        const node = added[j];
                        if (!node || node.nodeType !== 1 || isOwnNode(node)) continue;
                        scanNode(node);
                    }
                }
            }
        }
    }

    function start() {
        if (!document.body || typeof MutationObserver !== 'function') return;
        observer = new MutationObserver(handleMutations);
        observer.observe(document.body, OBSERVER_OPTS);
        scanNode(document.body);
    }

    if (document.body) {
        start();
    } else if (document.addEventListener) {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    }

    // 仅暴露只读工具给自测使用，不污染业务逻辑
    window.AppThinkingTranslate = {
        shouldTranslate: shouldTranslate,
        splitParagraphs: splitParagraphs,
        hashText: hashText,
        requestTranslation: requestTranslation,
        scanNode: scanNode,
        _stats: () => ({
            cacheSize: cache.size,
            inFlightSize: inFlight.size,
            activeCount: activeCount,
            queuedCount: highQueue.length + normalQueue.length
        })
    };
})();
