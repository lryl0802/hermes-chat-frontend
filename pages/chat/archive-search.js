        // ── 本地留底，只给搜索用（第九轮第四条）────────────────────────────────
        //
        // 为什么要有：网关的 `GET /api/sessions/{id}/messages` 只给 active=1 的行，
        // 被压缩掉的老消息（active=0 / compacted=1）谁都拿不到 —— 搜索就搜不到。
        // B 半（给网关加 `include_compacted`）要动 Hermes，她先不动；所以先做 A 半：
        // **前端自己留一份底**。这份底只给搜索，不当正本。
        //
        // 她亲口提的硬约束：iOS Safari 会在「7 天没访问」或「清除网站数据」时把本地数据清掉。
        // 所以这份底**丢了必须自己能回来**，规则就这么三条：
        //   ① 每次打开页面 / 每次成功拉到 messages，把新行增量并进去（同一条 key 覆盖，幂等）；
        //   ② 发现本地空了、或者落下一大截，就从当前能拿到的最大范围重拉——不报错、不弹窗、不要她手动修；
        //   ③ 搜索如实说搜的是哪一段：只搜到服务端给的那部分，就标一句「更早的消息可能没存到」。
        // 另外两条：**不许**把这份底当渲染来源（渲染还是走服务端）；上限 5000 条 / 约 8MB，
        // 超了从最旧的丢，并把「已经在丢最早的」标出来。
        const ARCHIVE = {
            dbName: 'app_archive',
            version: 2,
            store: 'messages',
            metaStore: 'meta',
            imageStore: 'images',          // 她发的图本地补存一份（第十四轮），按「会话 + 网关行 id」取
            maxRecords: 5000,
            maxBytes: 8 * 1024 * 1024,
            searchLimit: 400
        };
        // 她发的图：网关只把 `[screenshot]` 那行写进库，图本身没落盘。
        // 本地这份是「网关确认之后才写」的副本（见 carryLocalExtras）—— 刷新页面按 id 贴回来。
        const IMAGE_STORE_CAP_BYTES = 2 * 1024 * 1024;   // 单条超 2MB 就不硬存（别把 IndexedDB 撑爆）
        let imageCache = new Map();                      // key -> attachments（这次会话里现取现用）
        let imageLookupTried = new Set();                // 已经去 IndexedDB 找过的 key（找不到也别反复找）
        let archiveHandle = null;          // IDBDatabase：打开一次就复用
        let archiveOpenFailed = false;
        let archiveState = {
            session: '',
            ready: false,          // 当前会话的留底信息读出来了没有
            available: false,      // 这个浏览器给不给 IndexedDB
            count: 0,
            bytes: 0,
            minGwId: 0,
            maxGwId: 0,
            trimmed: false,        // 已经在丢最早的
            reachedStart: false,   // 这份底已经拉到网关上能读到的最早那条
            needsBackfill: false,  // 上一次进来时这份底是空的 / 落下一大截 → 得回填
            backfilling: false,
            hits: [],
            term: ''
        };
        let archiveSearchToken = 0;

        function archiveSupported() {
            try { return typeof indexedDB !== 'undefined' && !!indexedDB && typeof IDBKeyRange !== 'undefined'; }
            catch (e) { return false; }
        }

        function openArchiveDb() {
            if (archiveHandle) return Promise.resolve(archiveHandle);
            if (archiveOpenFailed || !archiveSupported()) return Promise.resolve(null);
            return new Promise(resolve => {
                let req;
                try { req = indexedDB.open(ARCHIVE.dbName, ARCHIVE.version); }
                catch (e) { archiveOpenFailed = true; return resolve(null); }
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(ARCHIVE.store)) db.createObjectStore(ARCHIVE.store, { keyPath: 'key' });
                    if (!db.objectStoreNames.contains(ARCHIVE.metaStore)) db.createObjectStore(ARCHIVE.metaStore, { keyPath: 'key' });
                    if (!db.objectStoreNames.contains(ARCHIVE.imageStore)) db.createObjectStore(ARCHIVE.imageStore, { keyPath: 'key' });
                };
                req.onsuccess = () => { archiveHandle = req.result; resolve(archiveHandle); };
                req.onerror = () => { archiveOpenFailed = true; resolve(null); };
                req.onblocked = () => resolve(null);
            });
        }

        // key = 会话 + 补零的网关行 id：这样游标天然按「先会话、再时间」排序，
        // 「丢最早的」就是从游标最前面删，不需要额外索引。
        function archiveKey(sessionId, gwId) {
            return `${sessionId}~${String(gwId).padStart(14, '0')}`;
        }

        function archiveSessionRange(sessionId) {
            return IDBKeyRange.bound(`${sessionId}~`, `${sessionId}~\uffff`);
        }

        // ── 她发的图：本地补存一份（第十四轮 2.4）──────────────────────────────
        // 铁律：**网关确认之后才写**（调用点在 carryLocalExtras —— 那时候网关那条已经在手上）。
        function archiveImageKey(sessionId, gwId) {
            return `${sessionId}~${String(gwId).padStart(14, '0')}`;
        }

        function archiveImagesBytes(atts) {
            return (atts || []).reduce((n, a) => n + String((a && a.dataUrl) || '').length, 0);
        }

        function archivePutImages(sessionId, gwId, attachments) {
            const session = String(sessionId || '');
            const id = Number(gwId);
            if (!session || !Number.isFinite(id)) return Promise.resolve(false);
            const atts = (Array.isArray(attachments) ? attachments : [])
                .filter(a => a && a.kind === 'image' && a.dataUrl)
                .map(a => ({ kind: 'image', dataUrl: a.dataUrl, name: a.name || '', mime: a.mime || '' }));
            if (!atts.length) return Promise.resolve(false);
            // 太大就别硬存：整条超上限就把超标的单张摘掉，一张都留不下就干脆不存。
            let kept = atts;
            if (archiveImagesBytes(kept) > IMAGE_STORE_CAP_BYTES) {
                kept = atts.filter(a => a.dataUrl.length <= IMAGE_STORE_CAP_BYTES);
                if (!kept.length) return Promise.resolve(false);
            }
            const key = archiveImageKey(session, id);
            imageCache.set(key, kept);   // 这次会话里马上就能用上
            const rec = {
                key: key, session: session, gwId: id, attachments: kept,
                bytes: archiveImagesBytes(kept), ts: Date.now()
            };
            return openArchiveDb().then(db => {
                if (!db) return false;
                return new Promise(resolve => {
                    let tx;
                    try { tx = db.transaction(ARCHIVE.imageStore, 'readwrite'); } catch (e) { return resolve(false); }
                    try { tx.objectStore(ARCHIVE.imageStore).put(rec); } catch (e) { return resolve(false); }
                    tx.oncomplete = () => resolve(true);
                    tx.onerror = () => resolve(false);
                    tx.onabort = () => resolve(false);
                });
            }).catch(() => false);
        }

        function archiveGetImages(sessionId, gwId) {
            const session = String(sessionId || '');
            const id = Number(gwId);
            if (!session || !Number.isFinite(id)) return Promise.resolve(null);
            return openArchiveDb().then(db => {
                if (!db) return null;
                return new Promise(resolve => {
                    let tx;
                    try { tx = db.transaction(ARCHIVE.imageStore, 'readonly'); } catch (e) { return resolve(null); }
                    const req = tx.objectStore(ARCHIVE.imageStore).get(archiveImageKey(session, id));
                    req.onsuccess = () => {
                        const rec = req.result;
                        resolve(rec && Array.isArray(rec.attachments) && rec.attachments.length ? rec.attachments : null);
                    };
                    req.onerror = () => resolve(null);
                });
            }).catch(() => null);
        }

        // 一条网关行 → 留底记录。只留搜索要用的：正文、角色、时间、行 id。
        // 空正文的行（工具空壳 / 压缩交接的隐藏行）不留；tool 行也不留 —— 跟屏幕上那份
        // 「能搜的」口径保持一致，不然她会搜到一堆屏幕上看不见的东西。
        function archiveRowRecord(row, sessionId) {
            if (!row) return null;
            const role = String(row.role || '').toLowerCase();
            if (role !== 'user' && role !== 'assistant') return null;
            const gwId = Number(row.id);
            if (!Number.isFinite(gwId)) return null;
            let content = row.content;
            if (Array.isArray(content)) {
                content = content.map(part => (part && typeof part === 'object') ? (part.text || '') : String(part == null ? '' : part)).join('');
            } else if (content && typeof content === 'object') {
                content = content.text || '';
            }
            const text = typeof content === 'string' ? content.trim() : '';
            if (!text) return null;
            const ts = Number(row.timestamp);
            const session = String(row.session_id || sessionId || '');
            return {
                key: archiveKey(session, gwId),
                session: session,
                gwId: gwId,
                role: role,
                content: text.slice(0, 8000),
                ts: Number.isFinite(ts) && ts > 0 ? ts : 0
            };
        }

        function archiveRecordBytes(rec) {
            return String((rec && rec.content) || '').length + 96;
        }

        function archiveReadMeta(db) {
            return new Promise(resolve => {
                let tx;
                try { tx = db.transaction(ARCHIVE.metaStore, 'readonly'); } catch (e) { return resolve(null); }
                const req = tx.objectStore(ARCHIVE.metaStore).get(`archive:${archiveState.session}`);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => resolve(null);
            });
        }

        function archiveWriteMeta(db) {
            return new Promise(resolve => {
                let tx;
                try { tx = db.transaction(ARCHIVE.metaStore, 'readwrite'); } catch (e) { return resolve(false); }
                try {
                    tx.objectStore(ARCHIVE.metaStore).put({
                        key: `archive:${archiveState.session}`,
                        session: archiveState.session,
                        trimmed: !!archiveState.trimmed,
                        reachedStart: !!archiveState.reachedStart,
                        maxGwId: archiveState.maxGwId || 0,
                        count: archiveState.count || 0,
                        updatedAt: Date.now()
                    });
                } catch (e) { return resolve(false); }
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
                tx.onabort = () => resolve(false);
            });
        }

        // 增量并一页进来（幂等：同一条 key 覆盖，重复拉同一页不会长出两份）
        function archiveMerge(sessionId, rows) {
            return openArchiveDb().then(db => {
                if (!db || !rows || !rows.length) return 0;
                const records = [];
                rows.forEach(row => {
                    const rec = archiveRowRecord(row, sessionId);
                    if (rec) records.push(rec);
                });
                if (!records.length) return 0;
                return new Promise(resolve => {
                    let tx;
                    try { tx = db.transaction(ARCHIVE.store, 'readwrite'); } catch (e) { return resolve(0); }
                    const store = tx.objectStore(ARCHIVE.store);
                    records.forEach(rec => { try { store.put(rec); } catch (e) { /* 单条写不进就算了 */ } });
                    tx.oncomplete = () => resolve(records.length);
                    tx.onerror = () => resolve(0);
                    tx.onabort = () => resolve(0);
                });
            }).catch(() => 0);
        }

        // 超上限就从**最早**的删，并记下「已经在丢最早的」
        function archiveTrim(db) {
            return new Promise(resolve => {
                let tx;
                try { tx = db.transaction(ARCHIVE.store, 'readwrite'); } catch (e) { return resolve(false); }
                const store = tx.objectStore(ARCHIVE.store);
                // 'prev'：从**最新**那头往回数，超上限时删的是游标这一头 —— 也就是最旧的
                const req = store.openCursor(archiveSessionRange(archiveState.session), 'prev');
                let count = 0;
                let bytes = 0;
                let trimmed = false;
                req.onsuccess = () => {
                    const cursor = req.result;
                    if (!cursor) return;
                    const rec = cursor.value || {};
                    const size = archiveRecordBytes(rec);
                    count += 1;
                    bytes += size;
                    if (count > ARCHIVE.maxRecords || bytes > ARCHIVE.maxBytes) {
                        trimmed = true;
                        count -= 1;
                        bytes -= size;
                        cursor.delete();
                    }
                    cursor.continue();
                };
                tx.oncomplete = () => resolve(trimmed);
                tx.onerror = () => resolve(trimmed);
                tx.onabort = () => resolve(trimmed);
            });
        }

        // 数一遍当前会话的留底：多少条、多少字节、最早/最晚的网关行 id
        function archiveScan(db) {
            return new Promise(resolve => {
                let tx;
                try { tx = db.transaction(ARCHIVE.store, 'readonly'); } catch (e) { return resolve(null); }
                const req = tx.objectStore(ARCHIVE.store).openCursor(archiveSessionRange(archiveState.session), 'next');
                const info = { count: 0, bytes: 0, minGwId: 0, maxGwId: 0 };
                req.onsuccess = () => {
                    const cursor = req.result;
                    if (!cursor) return;
                    const rec = cursor.value || {};
                    const gwId = Number(rec.gwId) || 0;
                    info.count += 1;
                    info.bytes += archiveRecordBytes(rec);
                    if (gwId && (!info.minGwId || gwId < info.minGwId)) info.minGwId = gwId;
                    if (gwId > info.maxGwId) info.maxGwId = gwId;
                    cursor.continue();
                };
                tx.oncomplete = () => resolve(info);
                tx.onerror = () => resolve(info);
                tx.onabort = () => resolve(info);
            });
        }

        async function archiveFinalize(db) {
            if (!db) return;
            const trimmed = await archiveTrim(db);
            const info = await archiveScan(db);
            if (info) {
                archiveState.count = info.count;
                archiveState.bytes = info.bytes;
                archiveState.minGwId = info.minGwId;
                archiveState.maxGwId = info.maxGwId;
            }
            archiveState.trimmed = !!(archiveState.trimmed || trimmed);
            // 「已经在丢最早的」= 这份底不再覆盖会话最早那一段，那句「已经到最早」就不能说了
            if (archiveState.trimmed) archiveState.reachedStart = false;
            await archiveWriteMeta(db);
        }

        // 页面这边统一从这个口子喂：把刚拉到的一页并进去，顺手把状态摆正
        // options.finalize=false：回填那种「一页接一页」的场合先别每页都数一遍
        // （数一遍 = 整库游标扫一次，5000 条要几十毫秒），回填完统一收尾。
        async function archiveIngest(sessionId, rows, options = {}) {
            if (!rows || !rows.length) return;
            const db = await openArchiveDb();
            archiveState.available = !!db;
            if (!db) { archiveState.ready = true; return; }
            const sid = String(sessionId || '');
            if (sid !== archiveState.session) {
                archiveState.session = sid;
                archiveState.hits = [];
                const meta = await archiveReadMeta(db);
                archiveState.trimmed = !!(meta && meta.trimmed);
                archiveState.reachedStart = !!(meta && meta.reachedStart);
                const info = await archiveScan(db);
                if (info) {
                    archiveState.count = info.count;
                    archiveState.bytes = info.bytes;
                    archiveState.minGwId = info.minGwId;
                    archiveState.maxGwId = info.maxGwId;
                }
            }
            archiveState.ready = true;
            // 动手合并**之前**先看一眼：这份底原来是不是空的 / 落下一大截。
            // 是的话，合并完这一页也得回填——不然「本地被 iOS 清空之后只把最新一页补回来」，
            // 老消息照样搜不到。
            const newest = newestGatewayRowId();
            const behind = archiveState.maxGwId > 0 && newest > 0 && (newest - archiveState.maxGwId) > HISTORY_PAGE_SIZE;
            if (archiveState.count === 0 || behind) archiveState.needsBackfill = true;
            // 聊天区首屏只拉 50 行：上回留底停在的那条要是比这 50 行还早，
            // 中间那截就记下来，archiveEnsureCoverage 去补（以前首屏 500 行，一般自己就盖住了）。
            const ids = historyRowIds(rows);
            if (options.tail && !options.reachedStart && archiveState.maxGwId > 0 && ids.length
                && Math.min.apply(null, ids) > archiveState.maxGwId) {
                archiveState.catchUp = { session: sid, sinceGwId: archiveState.maxGwId, offset: rows.length };
            }
            await archiveMerge(sid, rows);
            // 网关一页不满 = 这一页已经到这条会话的最早那一条了，
            // 留底跟着记下「拉到起点了」——搜索那行字就敢说「已经到最早」，不用瞎猜。
            // 聊天区那几条路一页是 50 行，由调用方直接说到没到头（options.reachedStart）。
            const reachedStart = options.reachedStart !== undefined ? options.reachedStart : rows.length < HISTORY_PAGE_SIZE;
            if (reachedStart) archiveState.reachedStart = true;
            if (options.finalize !== false) await archiveFinalize(db);
        }

        // 补上面记下的那截：从首屏那段的下一行起往回拉，拉到见着上回留底停的那条为止。
        // 一页拉多少按 id 差估（不少于 50、不超过网关上限 500），别为了补几十行又拉一页 700 KB。
        async function archiveCatchUp() {
            const job = archiveState.catchUp;
            archiveState.catchUp = null;
            if (!job || job.session !== archiveState.session) return;
            let offset = job.offset;
            for (let guard = 0; guard < 40 && offset < HISTORY_MAX_ROWS; guard++) {
                const gap = Math.max(0, newestGatewayRowId() - job.sinceGwId - offset);
                const limit = Math.min(HISTORY_PAGE_SIZE, Math.max(HISTORY_VIEW_PAGE, gap + 1));
                const page = await fetchSessionMessages({
                    limit: limit, offset: offset, order: 'latest', sessionId: job.session
                });
                if (!page.rows.length) break;
                await archiveMerge(job.session, page.rows);
                offset += page.rows.length;
                if (page.rows.length < limit) break;
                if (historyRowIds(page.rows).some(id => id <= job.sinceGwId)) break;
            }
        }

        // 本地空了 / 落下一大截 → 从能拿到的最大范围重拉（不报错、不弹窗、不要她手动修）
        async function archiveEnsureCoverage() {
            if (!archiveState.available || archiveState.backfilling || archiveState.ready !== true) return;
            const sessionId = archiveState.session || hermesSessionId;
            if (!sessionId) return;
            // 补中间那截不等聊天区翻页（首屏不够一屏时聊天区会接着翻，等它就补不上了）
            if (archiveState.catchUp) {
                archiveState.backfilling = true;
                try {
                    await archiveCatchUp();
                    await archiveFinalize(archiveHandle);
                } catch (e) {
                    console.warn('[助手] 本地留底补中间那截失败（不影响别的）:', e && e.message);
                } finally {
                    archiveState.backfilling = false;
                }
            }
            if (historyState.loading || historyState.loadingOlder) return;
            // 已经确认拉到会话最早，也没有落下，就不用再翻一遍
            if (archiveState.reachedStart) { archiveState.needsBackfill = false; return; }
            const newest = newestGatewayRowId();
            const empty = archiveState.count === 0;
            const bigGap = archiveState.maxGwId > 0 && newest > 0 && (newest - archiveState.maxGwId) > HISTORY_PAGE_SIZE;
            if (!archiveState.needsBackfill && !empty && !bigGap) return;
            archiveState.needsBackfill = false;
            archiveState.backfilling = true;
            try {
                let offset = 0;
                let guard = 0;
                while (guard++ < 60 && offset < HISTORY_MAX_ROWS) {
                    const page = await fetchSessionMessages({
                        limit: HISTORY_PAGE_SIZE, offset: offset, order: 'latest', sessionId: sessionId
                    });
                    if (!page.rows.length) { archiveState.reachedStart = true; break; }
                    await archiveMerge(sessionId, page.rows);
                    offset += page.rows.length;
                    if (page.rows.length < HISTORY_PAGE_SIZE) { archiveState.reachedStart = true; break; }
                }
                await archiveFinalize(archiveHandle);
            } catch (e) {
                // 回填失败**不报错**：这份底本来就是「有更好、没有也不影响」的东西
                console.warn('[助手] 本地留底回填失败（不影响别的）:', e && e.message);
            } finally {
                archiveState.backfilling = false;
                updateSearchArchiveLine();
            }
        }

        // 在留底里搜（异步）。搜到多少算多少，最多 ARCHIVE.searchLimit 条。
        function archiveSearch(term) {
            return openArchiveDb().then(db => {
                if (!db || !term) return [];
                const needle = String(term).toLowerCase();
                const session = archiveState.session;
                return new Promise(resolve => {
                    const hits = [];
                    let tx;
                    try { tx = db.transaction(ARCHIVE.store, 'readonly'); } catch (e) { return resolve([]); }
                    const req = tx.objectStore(ARCHIVE.store).openCursor(archiveSessionRange(session), 'next');
                    req.onsuccess = () => {
                        const cursor = req.result;
                        if (!cursor) return;
                        const rec = cursor.value || {};
                        const text = String(rec.content || '');
                        const at = text.toLowerCase().indexOf(needle);
                        if (at >= 0) hits.push({
                            gwId: rec.gwId, role: rec.role, ts: rec.ts,
                            snippet: searchSnippet(text, at, needle.length)
                        });
                        if (hits.length >= ARCHIVE.searchLimit) return;
                        cursor.continue();
                    };
                    tx.oncomplete = () => resolve(hits);
                    tx.onerror = () => resolve(hits);
                    tx.onabort = () => resolve(hits);
                });
            }).catch(() => []);
        }

        // 留底里那些**屏幕上没有**的命中（屏幕上已经有的不重复算）
        function archiveHitsOutsideLoaded() {
            const loaded = new Set(
                messages.filter(m => m.origin === 'gateway' && m.gwId !== undefined).map(m => String(m.gwId))
            );
            return (archiveState.hits || []).filter(h => !loaded.has(String(h.gwId)));
        }

        // 「留底这一行」到底说什么 —— 只说真话：
        // 留底没有就说没有；没拉到最早就说「更早的消息可能没存到」；正在丢最早的也说出来。
        function archiveSummaryText() {
            if (!archiveState.available) return '本地留底没建起来（这个浏览器没给 IndexedDB），更早的消息可能没存到。';
            if (!archiveState.count) return '本地留底还是空的，更早的消息可能没存到。';
            const outside = archiveHitsOutsideLoaded().length;
            const found = outside ? `另有 ${outside} 条命中在留底里` : '留底里没有别的命中';
            const reach = archiveState.reachedStart
                ? '已经到这条会话能读到的最早'
                : '更早的消息可能没存到';
            const drop = archiveState.trimmed ? '；留底满了，已经在丢最早的' : '';
            return `本地留底共 ${archiveState.count} 条，${found}（${reach}${drop}）。`;
        }

        function updateSearchArchiveLine() {
            const el = document.getElementById('chat-search-archive');
            if (!el) return;
            // 这个词已经问过库里了（任务 56）：库里那份是全的、还点得过去，留底这行就不说了，免得三套数摆一起
            if (!searchState.term || serverSearchCurrent()) { el.classList.add('hidden'); el.textContent = ''; return; }
            el.classList.remove('hidden');
            el.textContent = archiveSummaryText();
        }

        // 搜索的那一半：异步补上「留底里还有什么」。
        async function searchArchiveFor(term) {
            const token = ++archiveSearchToken;
            if (!term) { archiveState.hits = []; archiveState.term = ''; updateSearchArchiveLine(); return; }
            if (!archiveState.available) { archiveState.hits = []; updateSearchArchiveLine(); return; }
            // 这个词库里已经搜过了（「搜整个会话」，任务 56）：库里那份覆盖了留底、还能点过去，留底就不用再翻了
            if (serverSearchCurrent()) { archiveState.hits = []; archiveState.term = term; updateSearchArchiveLine(); return; }
            let hits = [];
            try { hits = await archiveSearch(term); } catch (e) { hits = []; }
            if (token !== archiveSearchToken) return;   // 词已经换过了，这次的结果作废
            archiveState.hits = hits;
            archiveState.term = term;
            // 这一步可能落在「页面已经开始拆了」的时候（切走 / 关页 / 测试收尾）——
            // 留底只是搜索的加分项，画不出来就算了，别让它变成一个没人接的异常。
            try {
                updateSearchArchiveLine();
                renderSearchResults();
            } catch (e) { /* 页面不在了 */ }
        }

        // ── 消息搜索（任务 7）──
        // 分两层（任务书定的）：
        //   ① 搜**已经加载**的那些（屏幕上这份，含刚翻上来的几页）——立刻能搜；
        //   ② 「搜整个会话」= 问服务端 `GET /home/search`（任务 56，）。
        //      它直接查 state.db（只读），**压缩以前的也搜得到**；只回命中那几条。
        //      以前这里是把网关能读到的历史一页页（每页 500）全拉回来再本地搜，几十次请求、几 MB，
        //      而且压缩掉的（active=0）一条都拉不到——整段换掉了。
        // 库里的命中并进同一个结果列表，打「库里」的标；点过去只拉**那一段**（60 行，见 jumpToServerHit），
        // 不拉中间的历史。压缩以前的那些网关不给原文（/messages 只给 active=1），点开只能看库里那段摘录。
        // 第三层「跨会话搜」**这批不做**（/home/search 不带 session 就是跨会话，前端没接）。
        let searchState = {
            term: '',
            results: [],
            cursor: -1,
            whole: false,
            truncated: false,   // 老口径留着的字段（拉全撞护栏）；问服务端以后恒为 false
            timer: null
        };

        // 「搜整个会话」那一半：服务端 /home/search 的回包（任务 56）
        const SERVER_SEARCH_LIMIT = 100;
        const JUMP_WINDOW = 60;     // 点库里那条：拉它前后这么多行（网关 limit）
        const JUMP_BEFORE = 30;     // offset = 它的位置往回让这么多行，让它落在这一段中间
        const AROUND_MAX_CHARS = 20000;   // /home/around 单条正文最多给这么多字（files-server 那头的上限）
        let serverSearch = {
            term: '',
            session: '',
            loading: false,
            done: false,
            ok: false,
            error: '',
            total: 0,          // 库里一共多少条命中（不止返回的这些）
            returned: 0,
            hits: [],          // [{gwId, role, ts(ms), offset, snippet, compacted}]，新的在前
            activeCount: null, // 网关能读到的行数（= /api/sessions 里的 message_count）；offset ≥ 它的就是压缩以前的
            token: 0
        };

        // 这个词、这条会话，库里搜过了（或正在搜）
        function serverSearchCurrent() {
            return !!(serverSearch.term && serverSearch.term === searchState.term
                && serverSearch.session === hermesSessionId && (serverSearch.loading || serverSearch.done));
        }

        // 库里那些命中里，本地结果列表里**没有**的（本地已经列了的就不重复列）
        function serverOnlyHits() {
            if (!serverSearchCurrent() || !serverSearch.ok) return [];
            const local = new Set(searchState.results.map(r => String(r.id)));
            return serverSearch.hits.filter(h => !local.has(`gw-${h.gwId}`));
        }

        // 为什么**不再**判「这条会话有没有被压缩掉的历史」：
        //
        // 上一版拿「接口返回的行里带不带 `[CONTEXT COMPACTION` / `[CONTEXT SUMMARY]:`
        // 标记」来判有没有压缩过。那是错的，但**不是「恒假」**——它是**会亮、亮得不对**：
        // 把上一版 `402994f` 部署到同一个入口上跑，琥珀警告真的亮了，触发源是
        // 一条 user 行：她转发验证报告，正文里引用了这串标记。所以删掉的不是「从来不亮的
        // 代码」，是「拿『有人引用过这串字』当『这条会话被压过』」这条断言。
        //   • 网关每条都过 `api_server.py::_project_client_message`
        //     → `agent/compaction_display.py::project_compaction_message_for_display`。
        //     压缩交接行有两种：独立的（整条就是摘要）投影成**空正文的隐藏行**；
        //     合并进尾部的（merge-into-tail），只保留分隔符之前的「真实前一轮正文」——
        //     标记和摘要整段被抹掉。实测主线会话 <session_id>（只读 state.db，
        //     直接跑网关那个投影函数数的）：active=1 的行里，正文**以这两个标记开头**的原始行
        //     有 **1 条**、**投影之后 0 条**（标记被抹干净）；而库里 active=0 + compacted=1 的
        //     8724 行接口一条都不返回。
        //   • 反过来，**投影之后正文里仍然含**这串标记的行是有的（实测 9 行：工具行的回显、
        //     转发验证报告的用户行、转述报告的 assistant 行），它们跟「压缩过」一点关系没有。
        //     所以 `indexOf` 命中不但会漏真正的压缩行，还会把这种行误报成压缩——上面那条
        //     反证就是它。
        //   • 换个口径也拿不到证据：`GET /api/sessions` 每一项里的 `message_count`
        //     实测**恒等于**这条会话 active 的行数（41 条会话逐条对过，差 0），也就是
        //     「接口能读到的行数」本身，拿它减一减减不出「还有多少读不到」。
        // 所以这里**不猜有没有被压缩过**：宁可不说，不要说错的。要真数出「读不到多少」，
        // 得让网关把这件事直接告诉前端（include_compacted / 服务端搜索端点，见 PATCHES.md）——
        // 此项改动涉及后端协议，前端暂不修改。

        // 已经拉到手的网关**消息条数**——数的是「能上屏的消息」。
        // 第八轮起 tool 行 / 空正文行也**收进 `messages` 了**（打 hidden 标记、参与一轮的合并），
        // 但它们不单独上屏、也不参与搜索，所以这里必须按**能上屏的**数：数出来的是**条**，不是行。
        // 别把两个口径摆在一起：主线会话实测接口给 **921 行**、
        // 能上屏的 **600 条**；差的是工具行 + 空正文行这类不上屏的记录。这条会话还在长，
        // 随手再量就是另一个数（同一天晚些时候：931 行 / 604 条），所以这两个数只当例子，
        // 别当常量。原来还在这儿并排写「网关行 id 9529–10611」（跨度 1083 个 id）跟「593」
        // 放一起，自己打自己——id 区间一并去掉（见 PATCHES.md 必做 B）。
        function gatewayScopeText() {
            let n = 0;
            messages.forEach((m, i) => { if (m && m.origin === 'gateway' && isRowVisible(i)) n++; });
            return `${n} 条消息`;
        }

        function toggleSearch(show) {
            const bar = document.getElementById('chat-search');
            if (!bar) return;
            const want = show === undefined ? bar.classList.contains('hidden') : !!show;
            bar.classList.toggle('hidden', !want);
            if (want) {
                const input = document.getElementById('chat-search-input');
                if (input) input.focus();
            } else {
                closeSearch();
            }
        }

        function closeSearch() {
            const bar = document.getElementById('chat-search');
            if (bar) bar.classList.add('hidden');
            if (searchState.term) {
                resetSearch();
                renderMessages();   // 把高亮撤掉
            }
        }

        function resetSearch() {
            searchState.term = '';
            searchState.results = [];
            searchState.cursor = -1;
            searchState.whole = false;
            searchState.truncated = false;
            archiveState.hits = [];
            archiveState.term = '';
            archiveSearchToken++;   // 让还在飞的那次留底搜索作废
            serverSearch.token++;   // 库里那次也作废
            Object.assign(serverSearch, { term: '', session: '', loading: false, done: false, ok: false, error: '', total: 0, returned: 0, hits: [], activeCount: null });
            if (searchState.timer) { clearTimeout(searchState.timer); searchState.timer = null; }
            const input = document.getElementById('chat-search-input');
            if (input) input.value = '';
            const box = document.getElementById('chat-search-results');
            if (box) { box.innerHTML = ''; box.classList.add('hidden'); }
            const summary = document.getElementById('chat-search-summary');
            if (summary) { summary.classList.add('hidden'); summary.textContent = ''; }
            const scopeEl = document.getElementById('chat-search-scope');
            if (scopeEl) { scopeEl.classList.add('hidden'); scopeEl.textContent = ''; }
            const archiveEl = document.getElementById('chat-search-archive');
            if (archiveEl) { archiveEl.classList.add('hidden'); archiveEl.textContent = ''; }
            // 按钮字面跟着复位：关掉搜索再打开时，别还挂着上一次「已搜过 · 再搜一次」。
            syncWholeButton();
        }

        function onSearchInput() {
            const input = document.getElementById('chat-search-input');
            const term = input ? input.value : '';
            if (searchState.timer) clearTimeout(searchState.timer);
            searchState.timer = setTimeout(() => {
                searchState.timer = null;
                runSearch(term);
            }, 180);
        }

        function onSearchKeydown(event) {
            if (event.key === 'Enter') {
                event.preventDefault();
                if (searchState.timer) {
                    clearTimeout(searchState.timer);
                    searchState.timer = null;
                    runSearch(event.target.value);
                }
                jumpToNextResult();
            } else if (event.key === 'Escape') {
                event.preventDefault();
                closeSearch();
            }
        }

        function searchableText(msg) {
            if (!msg) return '';
            if (msg.isSticker) return `[表情包: ${msg.stickerName || ''}] ${msg.content || ''}`;
            if (msg.isFile) return `${msg.fileName || ''} ${msg.filePath || ''} ${msg.content || ''}`;
            return msg.content || '';
        }

        // 命中处那一小段（前后各留一点，够看出上下文就行）
        function searchSnippet(text, at, len) {
            const start = Math.max(0, at - 12);
            const end = Math.min(text.length, at + len + 18);
            return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
        }

        function runSearch(rawTerm) {
            const term = String(rawTerm == null ? '' : rawTerm).trim();
            searchState.term = term;
            searchState.results = [];
            searchState.cursor = -1;

            if (term) {
                const needle = term.toLowerCase();
                messages.forEach((msg, index) => {
                    if (!msg || !isRowVisible(index)) return;   // 不上屏的行（tool / 空正文）不进搜索
                    const text = searchableText(msg);
                    const at = text.toLowerCase().indexOf(needle);
                    if (at < 0) return;
                    searchState.results.push({
                        index: index,
                        id: msg.id,
                        role: msg.role,
                        ts: msg.ts,
                        snippet: searchSnippet(text, at, term.length)
                    });
                });
            }

            renderSearchSummary();
            renderSearchResults();
            renderMessages();   // 高亮跟着词走
            // 屏幕上这一份搜完了；本地留底那一半是异步的（搜完只多一行字，不动屏幕）
            searchArchiveFor(term);
        }

        // 「搜整个会话」按钮的字面：按钮说什么、点下去就得做什么（见 PATCHES.md 的 nit）。
        // 现在点下去是问库里（任务 56）——手里这段拉没拉到头都一样有用（压缩以前的只在库里），
        // 所以不再按 historyState.exhausted 换成「再搜一遍」。
        function wholeButtonText() {
            if (serverSearchCurrent()) return serverSearch.loading ? '在搜…' : '已搜过 · 再搜一次';
            return '搜整个会话';
        }

        function syncWholeButton() {
            const btn = document.getElementById('chat-search-whole');
            if (!btn) return;
            const busy = serverSearchCurrent() && serverSearch.loading;
            btn.textContent = wholeButtonText();
            btn.disabled = busy;
            btn.classList.toggle('opacity-60', busy);
            btn.classList.toggle('cursor-wait', busy);
        }

        function renderSearchSummary() {
            const el = document.getElementById('chat-search-summary');
            const scopeEl = document.getElementById('chat-search-scope');
            if (!el) return;
            if (!searchState.term) {
                el.classList.add('hidden');
                el.textContent = '';
                if (scopeEl) { scopeEl.classList.add('hidden'); scopeEl.textContent = ''; }
                updateSearchArchiveLine();
                // 词清空了、按钮字面也得复位：以前这里提前 return，字面停在「已搜过 · 再搜一次」，
                // 明明手里已经没在搜了（见 PATCHES.md 第四轮·3/5）。
                syncWholeButton();
                return;
            }
            el.classList.remove('hidden');
            // 口径统一成「条」：`gatewayScopeText()` 数的是能上屏的消息条数（不是网关的行数，
            // 那几百行工具行 / 空正文行不上屏也就不参与搜索）。
            const scope = gatewayScopeText();
            const asked = serverSearchCurrent();
            if (asked) {
                // 问过库里了（任务 56）：本地 N 条 / 库里另翻出 M 条 / 库里一共多少条。
                // 库里的总数数的是库里的**行**（含工具行），跟本地「条」不是一个口径，所以分开说、不相加。
                const localPart = `本地 ${searchState.results.length} 条（已经拉下来的 ${scope}）`;
                if (serverSearch.loading) {
                    el.textContent = `${localPart} · 正在问库里…`;
                } else if (!serverSearch.ok) {
                    el.textContent = `${localPart} · 库里没搜成：${serverSearch.error}`;
                } else {
                    const extra = serverOnlyHits().length;
                    const capped = serverSearch.total > serverSearch.returned
                        ? `，只取了最新的 ${serverSearch.returned} 条` : '';
                    el.textContent = `${localPart} · 库里另翻出 ${extra} 条 · 库里一共 ${serverSearch.total} 条${capped}`;
                }
            } else {
                el.textContent = searchState.results.length
                    ? `命中 ${searchState.results.length} 条 · 只搜了已经拉下来的 ${scope}`
                    : `没找到「${searchState.term}」· 只搜了已经拉下来的 ${scope}，可以点右边的「搜整个会话」试试`;
            }
            if (scopeEl) {
                if (!asked) {
                    scopeEl.classList.remove('hidden');
                    scopeEl.textContent = historyState.exhausted
                        ? '网关上这条会话能读到的已经全在手里了；压缩以前的点「搜整个会话」去库里搜。'
                        : '这只是已经拉下来的那一段；点「搜整个会话」去库里搜（压缩以前的也在）。';
                } else if (serverSearch.ok && serverSearch.hits.some(h => h.compacted)) {
                    scopeEl.classList.remove('hidden');
                    scopeEl.textContent = '标「压缩前」的那些网关已经不给原文了，点开是从库里直接取的那一段原文（前后各 30 条）。';
                } else {
                    scopeEl.classList.add('hidden');
                    scopeEl.textContent = '';
                }
            }
            syncWholeButton();
            // 第九轮第四条：本地留底那一路（含「更早的消息可能没存到」）也摆在搜索条里
            updateSearchArchiveLine();
        }

        function renderSearchResults() {
            const box = document.getElementById('chat-search-results');
            if (!box) return;
            box.innerHTML = '';
            const asked = searchState.term && serverSearchCurrent();
            const archiveHits = searchState.term && !asked ? archiveHitsOutsideLoaded() : [];
            const serverHits = asked ? serverOnlyHits() : [];
            if (!searchState.term || (!searchState.results.length && !archiveHits.length && !serverHits.length)) {
                box.classList.add('hidden');
                return;
            }
            box.classList.remove('hidden');
            searchState.results.slice(0, 60).forEach((hit, i) => {
                const row = document.createElement('button');
                row.className = "w-full text-left px-2.5 py-1.5 rounded-xl hover:bg-stone-100 transition-colors flex items-baseline gap-2";
                const who = document.createElement('span');
                who.className = "shrink-0 text-micro text-stone-400";
                who.textContent = `${hit.role === 'user' ? '我' : '助手'} ${clockText(hit.ts) || ''}`;
                const text = document.createElement('span');
                text.className = "text-mini text-stone-600 leading-snug break-all";
                text.textContent = hit.snippet;
                row.appendChild(who);
                row.appendChild(text);
                // 问过库里以后两种并在一个列表里：本地这些标「本地」，库里翻出来的标「库里」
                if (asked) row.appendChild(searchTag('本地'));
                row.onclick = () => jumpToSearchResult(i);
                box.appendChild(row);
            });
            if (searchState.results.length > 60) {
                const more = document.createElement('div');
                more.className = "px-2.5 py-1 text-micro text-stone-400";
                more.textContent = `还有 ${searchState.results.length - 60} 条没列出来（列表只列前 60 条）`;
                box.appendChild(more);
            }
            // 第九轮第四条：留底里那几条——屏幕上没有这一段，所以点不过去（跳不了就不装能跳），
            // 但让她知道「这话你确实说过，只是不在这屏上」。
            archiveHits.slice(0, 20).forEach(hit => {
                const row = document.createElement('div');
                row.className = "w-full text-left px-2.5 py-1.5 rounded-xl flex items-baseline gap-2 opacity-90";
                const who = document.createElement('span');
                who.className = "shrink-0 text-micro text-stone-400";
                who.textContent = `${hit.role === 'user' ? '我' : '助手'} ${clockText(hit.ts) || ''}`;
                const text = document.createElement('span');
                text.className = "text-mini text-stone-500 leading-snug break-all";
                text.textContent = hit.snippet;
                const tag = document.createElement('span');
                tag.className = "shrink-0 text-micro text-stone-400 border border-stone-200 rounded px-1";
                tag.textContent = '留底';
                row.appendChild(who);
                row.appendChild(text);
                row.appendChild(tag);
                box.appendChild(row);
            });
            if (archiveHits.length > 20) {
                const more = document.createElement('div');
                more.className = "px-2.5 py-1 text-micro text-stone-400";
                more.textContent = `留底里还有 ${archiveHits.length - 20} 条没列出来`;
                box.appendChild(more);
            }
            // 任务 56：库里翻出来的（本地列表里没有的那些）。能跳的点了拉那一段过来；
            // 压缩以前的网关不给原文：任务 57 起点了直接从库里取那一段（/home/around）。
            serverHits.forEach(hit => {
                const row = document.createElement('button');
                row.className = "w-full text-left px-2.5 py-1.5 rounded-xl hover:bg-stone-100 transition-colors flex items-baseline gap-2";
                row.dataset.serverHit = String(hit.gwId);
                const who = document.createElement('span');
                who.className = "shrink-0 text-micro text-stone-400";
                who.textContent = `${searchRoleLabel(hit.role)} ${searchHitTimeText(hit.ts)}`;
                const text = document.createElement('span');
                text.className = "min-w-0 flex-1 text-mini text-stone-500 leading-snug break-all";
                text.textContent = clipSearchSnippet(hit.snippet, searchState.term);
                row.title = hit.snippet;
                row.appendChild(who);
                row.appendChild(text);
                row.appendChild(searchTag(hit.compacted ? '压缩前' : '库里'));
                row.onclick = () => jumpToServerHit(hit);
                box.appendChild(row);
            });
        }

        function searchTag(label) {
            const tag = document.createElement('span');
            tag.className = "shrink-0 text-micro text-stone-400 border border-stone-200 rounded px-1";
            tag.textContent = label;
            return tag;
        }

        function searchRoleLabel(role) {
            if (role === 'user') return '我';
            if (role === 'tool') return '工具';
            return '助手';
        }

        // 库里的命中可能是很久以前的：不是今天的就带上日期（年份不同再带年）
        function searchHitTimeText(ts) {
            if (!ts) return '';
            const d = new Date(ts);
            if (dayKeyOf(ts) === dayKeyOf(Date.now())) return clockText(ts);
            const sameYear = d.getFullYear() === new Date().getFullYear();
            return `${sameYear ? '' : d.getFullYear() + '/'}${d.getMonth() + 1}/${d.getDate()} ${clockText(ts)}`;
        }

        // 库里给的摘录前后各约 60 字、还可能带换行：列表里压成一行、截到 max 字，命中那个词尽量留在里面
        function clipSearchSnippet(snippet, term, max = 90) {
            const flat = String(snippet || '').replace(/\s+/g, ' ').trim();
            if (flat.length <= max) return flat;
            const at = term ? flat.toLowerCase().indexOf(String(term).toLowerCase()) : -1;
            const start = at < 0 ? 0 : Math.max(0, Math.min(at - 30, flat.length - max));
            const cut = flat.slice(start, start + max).replace(/^…/, '').replace(/…$/, '');
            return (start > 0 ? '…' : '') + cut + (start + max < flat.length ? '…' : (flat.endsWith('…') ? '…' : ''));
        }

        // 跳到第 i 条命中：滚到它、闪一下
        function jumpToSearchResult(i) {
            const hit = searchState.results[i];
            if (!hit) return;
            searchState.cursor = i;
            scrollToMessageId(hit.id, true);
        }

        function jumpToNextResult() {
            if (!searchState.results.length) return;
            const next = (searchState.cursor + 1) % searchState.results.length;
            jumpToSearchResult(next);
        }

        // 滚到某条消息（虚拟滚动下就是把它那段算出来、贴到视口中间）
        function scrollToMessageId(msgId, flash) {
            const container = document.getElementById('chat-messages');
            const items = vlistItems();
            let index = items.findIndex(m => m.id === msgId);
            if (index < 0 || !container) return false;
            vlistLayout();
            // 命中已结束块里的消息：先展开那张卡，再滚到卡片起点。块内原始消息本身
            // 不单独占虚拟行，直接滚它的下标只会停在同一张折叠卡上。
            let revealChanged = false;
            if (vlist.blocks) {
                const cardIndex = vlist.blocks.revealMessage(index);
                if (cardIndex >= 0 && cardIndex !== index) {
                    index = cardIndex;
                    vlist.heights.delete((items[index] || {}).id);
                    vlistLayout();
                    revealChanged = true;
                }
            }
            const viewH = container.clientHeight || 600;
            container.scrollTop = Math.max(0, (vlist.offsets[index] || 0) - Math.round(viewH / 3));
            vlistRender(revealChanged ? { rebuild: true } : {});
            if (flash) {
                const row = container.querySelector(`[data-row-index="${index}"]`);
                if (row) {
                    row.classList.add('ring-2', 'ring-amber-300', 'rounded-2xl', 'transition-all');
                    setTimeout(() => row.classList.remove('ring-2', 'ring-amber-300', 'rounded-2xl'), 1400);
                }
            }
            return true;
        }

        // ② 搜整个会话（任务 56）：问服务端 /home/search，只回命中那几条（压缩以前的也有）。
        // 以前这里是把网关上能读到的历史一页页全拉回来再搜——几十次请求、几 MB、压缩掉的还拉不到，整段换掉了。
        // 本地那一份（runSearch）照旧即时搜；这边回来的并进同一个结果列表（renderSearchResults 标「库里」）。
        async function searchWholeSession() {
            const input = document.getElementById('chat-search-input');
            const term = String(searchState.term || (input ? input.value : '') || '').trim();
            if (!term) return;
            if (serverSearch.loading && serverSearch.term === term && serverSearch.session === hermesSessionId) return;
            const session = hermesSessionId;
            const token = ++serverSearch.token;
            Object.assign(serverSearch, {
                term: term, session: session, loading: true, done: false, ok: false,
                error: '', total: 0, returned: 0, hits: [], activeCount: null
            });
            searchState.whole = true;
            searchState.truncated = false;
            if (searchState.timer) { clearTimeout(searchState.timer); searchState.timer = null; }
            // 防抖还没跑完就点了：先把本地那份搜出来（runSearch 会顺带重画摘要 / 列表）
            if (searchState.term !== term) runSearch(term);
            else { renderSearchSummary(); renderSearchResults(); updateSearchArchiveLine(); }

            let result;
            if (!session) {
                result = { ok: false, error: '还没连上会话，等一下再搜' };
            } else {
                const [found, activeCount] = await Promise.all([
                    fetchServerSearch(term, session),
                    fetchActiveRowCount(session)
                ]);
                result = Object.assign(found, { activeCount: activeCount });
            }
            if (token !== serverSearch.token || session !== hermesSessionId) return;   // 词 / 会话换过了，作废

            serverSearch.loading = false;
            serverSearch.done = true;
            serverSearch.ok = !!result.ok;
            serverSearch.error = result.ok ? '' : (result.error || '没说为什么');
            if (result.ok) {
                serverSearch.total = result.total;
                serverSearch.returned = result.hits.length;
                serverSearch.hits = result.hits;
                setServerActiveCount(result.activeCount);
            }
            try {
                renderSearchSummary();
                renderSearchResults();
                updateSearchArchiveLine();
            } catch (e) { /* 页面不在了 */ }
        }

        // 问一次 /home/search。不抛错：出什么事都折成 {ok:false, error:人话}
        async function fetchServerSearch(term, session) {
            const url = `/home/search?q=${encodeURIComponent(term)}&session=${encodeURIComponent(session)}&limit=${SERVER_SEARCH_LIMIT}`;
            let res;
            try {
                res = await fetch(url);
            } catch (err) {
                return { ok: false, error: `连不上搜索服务（${err.message || '网络断了'}）` };
            }
            let data = null;
            try { data = await res.json(); } catch (e) { data = null; }
            if (!data || typeof data !== 'object') {
                return { ok: false, error: `搜索服务没回正经结果（HTTP ${res.status}）` };
            }
            if (!data.ok) {
                const why = data.error && typeof data.error === 'object' ? data.error.message : data.error;
                return { ok: false, error: String(why || `HTTP ${res.status}`) };
            }
            const hits = (Array.isArray(data.hits) ? data.hits : []).map(h => {
                const offset = Number(h && h.offset_from_newest);
                const ts = Number(h && h.ts);
                return {
                    gwId: Number(h && h.id),
                    role: String((h && h.role) || ''),
                    ts: Number.isFinite(ts) && ts > 0 ? ts * 1000 : 0,
                    offset: h && h.offset_from_newest !== null && h.offset_from_newest !== undefined && Number.isFinite(offset) ? offset : null,
                    snippet: String((h && h.snippet) || ''),
                    compacted: false
                };
            }).filter(h => Number.isFinite(h.gwId) && h.gwId > 0);
            const total = Number(data.total);
            return { ok: true, total: Number.isFinite(total) ? total : hits.length, hits: hits };
        }

        // 网关能读到这条会话多少行：/api/sessions 每项的 message_count 实测恒等于 active 行数
        // （见上面「为什么不再判压缩」那段）。offset_from_newest ≥ 它的命中就是压缩以前的——
        // 先标出来，点之前就知道跳不过去，省一次白拉。取不到就是 null，点的时候再试。
        async function fetchActiveRowCount(session) {
            try {
                const res = await fetch('/api/sessions', { headers: hermesHeaders() });
                if (!res.ok) return null;
                const data = await res.json();
                const item = (Array.isArray(data && data.data) ? data.data : []).find(s => s && s.id === session);
                const n = Number(item && item.message_count);
                return Number.isFinite(n) && n >= 0 ? n : null;
            } catch (e) {
                return null;
            }
        }

        function setServerActiveCount(n) {
            if (n === null || n === undefined || !Number.isFinite(Number(n))) return;
            serverSearch.activeCount = Number(n);
            serverSearch.hits.forEach(h => {
                if (h.offset !== null && h.offset >= serverSearch.activeCount) h.compacted = true;
            });
        }

        // ── 点库里那条：只拉它前后那一段（任务 56）──
        // GET /api/sessions/{id}/messages?limit=60&offset=max(0, offset_from_newest-30)&order=latest
        // 拉回来：跟手里这段接得上就当往上翻了一页（applyOlderPage）；接不上就作为「跳过来的一段」
        // 单独插在前面（jumpIsland），中间那截**不拉**，画一条线说清楚隔着。
        // 只留一段：再跳别处，上一段就收掉，免得前面堆一串互不相连的碎片。
        // （jumpIsland 本身声明在 historyState 旁边：resetHistoryState 要清它，得先有它。）

        function activeJumpIsland() {
            if (!jumpIsland || jumpIsland.session !== hermesSessionId) { jumpIsland = null; return null; }
            if (!messages.some(m => m && m.jumpIsland)) { jumpIsland = null; return null; }
            return jumpIsland;
        }

        function dropJumpIsland() {
            if (messages.some(m => m && m.jumpIsland)) messages = messages.filter(m => !(m && m.jumpIsland));
            jumpIsland = null;
        }

        // 手里有这一行就滚过去、闪一下。工具行 / 空壳行不单独上屏：落到这一轮上屏的那条上。
        function scrollToGatewayRow(gwId) {
            const index = messages.findIndex(m => m && m.origin === 'gateway' && Number(m.gwId) === Number(gwId));
            if (index < 0) return false;
            let target = -1;
            if (isRowVisible(index)) target = index;
            for (let j = index + 1; target < 0 && j < messages.length; j++) {
                if (messages[j] && messages[j].role === 'user') break;   // 出了这一轮
                if (isRowVisible(j)) target = j;
            }
            for (let j = index - 1; target < 0 && j >= 0; j--) {
                if (isRowVisible(j)) target = j;
            }
            if (target < 0) return false;
            return scrollToMessageId(messages[target].id, true);
        }

        // 拉那一段。新消息进来会让它往后挪几行：没在这一段里就顺着挪一下再拉，最多三次（≤180 行）。
        // 回 {rows, offset, reachedStart}；网关不给（压缩以前的）回 {missing:true, activeCount}；对不上回 null。
        async function fetchJumpWindow(hit) {
            let offset = Math.max(0, hit.offset - JUMP_BEFORE);
            for (let tries = 0; tries < 3; tries++) {
                const page = await fetchSessionMessages({ limit: JUMP_WINDOW, offset: offset, order: 'latest' });
                const ids = historyRowIds(page.rows);
                const reachedStart = page.rows.length < JUMP_WINDOW;
                if (ids.indexOf(hit.gwId) !== -1) return { rows: page.rows, offset: offset, reachedStart: reachedStart };
                if (!ids.length) return { missing: true, activeCount: offset };
                if (Math.min.apply(null, ids) > hit.gwId) {
                    // 这一段全比它新：要么它被挤到后面去了，要么已经到头了——到头了还没有，就是网关不给
                    if (reachedStart) return { missing: true, activeCount: offset + page.rows.length };
                    offset += JUMP_BEFORE;
                } else {
                    if (offset === 0) break;
                    offset = Math.max(0, offset - JUMP_BEFORE);
                }
            }
            return null;
        }

        // 拉回来的那一段放进 messages
        function placeJumpWindow(found) {
            const rows = found.rows;
            const ids = historyRowIds(rows);
            dropJumpIsland();
            const oldest = Number(historyState.oldestId) || 0;
            if (oldest && ids.indexOf(oldest) !== -1) {
                // 跟手里这段接上了：就是往上翻了一页（offset 口径照 fetchOlderHistoryPage 那样记）
                const expectedPos = historyState.rawRowsLoaded - 1;
                const ahead = found.offset + ids.filter(id => id > oldest).length - expectedPos;
                applyOlderPage(rows.filter(r => Number(r && r.id) < oldest), {
                    rawOffset: found.offset + rows.length - ahead,
                    ahead: ahead,
                    reachedStart: found.reachedStart
                });
                return;
            }
            const known = new Set(messages.filter(m => m.origin === 'gateway').map(m => String(m.gwId)));
            const fresh = mapHistoryRows(rows).filter(m => !known.has(String(m.gwId)));
            fresh.forEach(m => { m.jumpIsland = true; });
            const top = Math.max.apply(null, ids);
            let at = messages.findIndex(m => m && m.origin === 'gateway' && Number(m.gwId) > top);
            if (at < 0) at = messages.findIndex(m => m && m.origin !== 'gateway');
            if (at < 0) at = messages.length;
            messages = messages.slice(0, at).concat(fresh, messages.slice(at));
            jumpIsland = {
                session: hermesSessionId,
                oldestId: Math.min.apply(null, ids),
                newestId: top,
                pos: found.offset + rows.length - 1,
                exhausted: found.reachedStart
            };
        }

        async function jumpToServerHit(hit) {
            if (!hit) return;
            if (scrollToGatewayRow(hit.gwId)) return;   // 手里已经有（含上回跳过来的那段）
            if (hit.compacted) return jumpToCompactedHit(hit);
            if (hit.offset === null) {
                setHistoryStatus('库里没给这条的位置，跳不过去。', true);
                return;
            }
            if (historyState.loading || historyState.loadingOlder) {
                setHistoryStatus('正在拉别的历史，等一下再点。');
                return;
            }
            const session = hermesSessionId;
            let toDb = false;
            historyState.loadingOlder = true;   // 跟往上翻共用这把锁，别两头同时往 messages 里插
            setHistoryStatus('正在把那一段拉过来…');
            try {
                // 比手里最新那条还新（搜完之后又说了话）：收一下尾就有了
                if (hit.gwId > (Number(historyState.newestId) || 0)) {
                    historyState.loadingOlder = false;
                    await loadGatewayHistory({ toBottom: false });
                    if (session !== hermesSessionId) return;
                    if (!scrollToGatewayRow(hit.gwId)) setHistoryStatus('那条没找着（可能刚被压缩掉了）。', true);
                    return;
                }
                const found = await fetchJumpWindow(hit);
                if (session !== hermesSessionId) return;   // 拉的时候切走了
                if (!found || found.missing) {
                    if (found && found.missing) {
                        hit.compacted = true;
                        // 顺手量到了网关能读到多少行：比它更早的那些也一并标上，不用一条条去白拉
                        if (serverSearch.activeCount === null) setServerActiveCount(found.activeCount);
                        renderSearchSummary();
                        renderSearchResults();
                        toDb = true;   // 网关不给了就去库里取（等 finally 把锁放了再进去）
                    } else {
                        setHistoryStatus('那一段跟库里的位置对不上，这回没跳过去（再搜一次试试）。', true);
                    }
                    return;
                }
                placeJumpWindow(found);
                renderMessages({ toBottom: false });
                setHistoryStatus('');
                scrollToGatewayRow(hit.gwId);
            } catch (err) {
                console.error('[助手] 跳到库里那条失败:', err);
                setHistoryStatus(`那一段这会儿拉不过来：${err.message}`, true);
            } finally {
                historyState.loadingOlder = false;
                // try 里是 return 出来的，接在 finally 外面的不会跑：放完锁就在这儿接着去库里取
                if (toDb && session === hermesSessionId) await jumpToCompactedHit(hit);
            }
        }

        // ── 点「压缩前」那条：从库里直接取它前后那一段（任务 57）──
        // GET /home/around?session=&id=&before=30&after=30 → messages 按 id 从小到大、夹着它。
        // 网关那条 /messages 只给 active 的行，压缩掉的它不给；这条接口直接查库，原文整段都在。
        // 拿回来跟网关行一个形状（id/role/content/timestamp），照 gatewayRowToMessage 画——
        // 只是没有 tool_calls / 思考那几列，所以流水账里工具那步没名字，结果原文照旧折叠在里面。
        // 这一段**不往上 / 往下翻**（要翻得再调接口，这回不做）：exhausted 置 true，往上拖不去拉网关。
        // 回 {ok:true, rows, reachedStart, reachedEnd} 或 {ok:false, error:人话}，不抛错。
        async function fetchAroundWindow(hit, session) {
            const url = `/home/around?session=${encodeURIComponent(session)}&id=${encodeURIComponent(hit.gwId)}&before=${JUMP_BEFORE}&after=${JUMP_BEFORE}`;
            let res;
            try {
                res = await fetch(url);
            } catch (err) {
                return { ok: false, error: `连不上库（${err.message || '网络断了'}）` };
            }
            let data = null;
            try { data = await res.json(); } catch (e) { data = null; }
            if (!data || typeof data !== 'object') return { ok: false, error: `库那头没回正经结果（HTTP ${res.status}）` };
            if (!data.ok) {
                const why = data.error && typeof data.error === 'object' ? data.error.message : data.error;
                return { ok: false, error: String(why || `HTTP ${res.status}`) };
            }
            const list = (Array.isArray(data.messages) ? data.messages : [])
                .filter(m => m && Number.isFinite(Number(m.id)) && Number(m.id) > 0);
            const rows = list.map(m => ({
                id: Number(m.id),
                role: m.role,
                content: decodeDbContent(m.content, !!m.truncated),
                timestamp: m.ts,
                truncated: !!m.truncated
            }));
            const anchor = Number(hit.gwId);
            return {
                ok: true,
                rows: rows,
                // 前后不够 30 条：库里这条会话往上 / 往下就到头了
                reachedStart: rows.filter(r => r.id < anchor).length < JUMP_BEFORE,
                reachedEnd: rows.filter(r => r.id > anchor).length < JUMP_BEFORE
            };
        }

        // 库里存的正文是原样的：带图那一轮是 JSON 编码的 vision 数组（网关读出来会还原，这里自己还原）。
        // 截断了的那条 JSON 已经不完整，别解，原样显示。
        function decodeDbContent(content, truncated) {
            if (typeof content !== 'string') return content == null ? '' : content;
            if (truncated || content.charAt(0) !== '[') return content;
            try {
                const parsed = JSON.parse(content);
                if (Array.isArray(parsed) && parsed.length && parsed.every(p => p && typeof p === 'object' && p.type)) return parsed;
            } catch (e) { /* 不是 JSON，就是文字 */ }
            return content;
        }

        // 取回来那一段放进 messages：跟网关跳过来那段（placeJumpWindow）一个插法，标 source:'db'
        function placeDbIsland(found) {
            dropJumpIsland();
            const known = new Set(messages.filter(m => m.origin === 'gateway').map(m => String(m.gwId)));
            const rows = found.rows.filter(r => !known.has(String(r.id)));
            const fresh = [];
            rows.forEach(r => {
                const msg = gatewayRowToMessage(r);
                if (!msg) return;
                if (r.truncated) {
                    // 别让人以为原文就这么多。工具行在流水账里只露开头一行：提示放最前面，不然看不见
                    msg.dbTruncated = true;
                    const note = `（这条太长，截断了——库里只取了前 ${AROUND_MAX_CHARS} 字）`;
                    msg.content = msg.role === 'tool' ? `${note}\n${msg.content || ''}` : `${msg.content || ''}\n\n${note}`;
                }
                msg.jumpIsland = true;
                fresh.push(msg);
            });
            if (!fresh.length) return false;
            const ids = fresh.map(m => Number(m.gwId));
            const top = Math.max.apply(null, ids);
            let at = messages.findIndex(m => m && m.origin === 'gateway' && Number(m.gwId) > top);
            if (at < 0) at = messages.findIndex(m => m && m.origin !== 'gateway');
            if (at < 0) at = messages.length;
            messages = messages.slice(0, at).concat(fresh, messages.slice(at));
            jumpIsland = {
                session: hermesSessionId,
                source: 'db',
                oldestId: Math.min.apply(null, ids),
                newestId: top,
                pos: 0,
                exhausted: true,             // 不往上翻（见上）
                reachedStart: found.reachedStart,
                // 取回来的有几行手里本来就有：这一段跟下面手里那段是接着的，中间没空档
                joined: rows.length < found.rows.length
            };
            return true;
        }

        async function jumpToCompactedHit(hit) {
            if (historyState.loading || historyState.loadingOlder) {
                setHistoryStatus('正在拉别的历史，等一下再点。');
                return;
            }
            const session = hermesSessionId;
            if (!session) {
                setHistoryStatus('还没连上会话，等一下再点。', true);
                return;
            }
            historyState.loadingOlder = true;
            setHistoryStatus('这条在压缩以前，正在从库里取那一段原文…');
            try {
                const found = await fetchAroundWindow(hit, session);
                if (session !== hermesSessionId) return;   // 取的时候切走了
                if (!found.ok) {
                    setHistoryStatus(`库里那一段没取到：${found.error}`, true);
                    return;
                }
                if (!placeDbIsland(found)) {
                    setHistoryStatus('库里那一段是空的（这一轮可能全是不上屏的内部行）。', true);
                    return;
                }
                renderMessages({ toBottom: false });
                setHistoryStatus('');
                if (!scrollToGatewayRow(hit.gwId)) {
                    // 它那一轮整个不上屏（定时器之类的内部行）：落到这一段第一条上屏的
                    const first = messages.findIndex((m, i) => m && m.jumpIsland && isRowVisible(i));
                    if (first >= 0) scrollToMessageId(messages[first].id, false);
                    setHistoryStatus('那一段取回来了，但这条本身不上屏（内部行），落到这一段开头了。', true);
                }
            } catch (err) {
                console.error('[助手] 从库里取那一段失败:', err);
                setHistoryStatus(`库里那一段这会儿取不到：${err.message}`, true);
            } finally {
                historyState.loadingOlder = false;
            }
        }

        // 跳过来那一段再往上翻：从这一段最早那行往回接（口径同 fetchOlderHistoryPage，只是起点换成这一段）
        async function fetchOlderIslandPage(island) {
            const oldest = island.oldestId;
            const limit = HISTORY_VIEW_PAGE + 1;
            let offset = Math.max(0, island.pos);
            for (let tries = 0; tries < 6; tries++) {
                const page = await fetchSessionMessages({ limit: limit, offset: offset, order: 'latest' });
                const ids = historyRowIds(page.rows);
                if (ids.indexOf(oldest) !== -1) {
                    const older = page.rows.filter(r => Number(r && r.id) < oldest);
                    const oldestPos = offset + ids.filter(id => id > oldest).length;
                    return { rows: older, pos: oldestPos + older.length, reachedStart: page.rows.length < limit };
                }
                if (ids.length && Math.min.apply(null, ids) > oldest) {
                    offset += page.rows.length;
                } else {
                    if (offset === 0) break;
                    offset = Math.max(0, offset - HISTORY_VIEW_PAGE);
                }
            }
            throw new Error('更早那一页跟跳过来的那段没接上');
        }

        function applyOlderIslandPage(island, page) {
            const known = new Set(messages.filter(m => m.origin === 'gateway').map(m => String(m.gwId)));
            const fresh = mapHistoryRows(page.rows).filter(m => !known.has(String(m.gwId)));
            // 同上：跳转段往前插时也只重排，不经过 renderMessages()。
            fresh.forEach(normalizeMessageForDisplay);
            fresh.forEach(m => { m.jumpIsland = true; });
            messages = fresh.concat(messages);
            const ids = historyRowIds(page.rows);
            if (ids.length) island.oldestId = Math.min(island.oldestId, Math.min.apply(null, ids));
            island.pos = page.pos;
            if (page.reachedStart) island.exhausted = true;
            return fresh.length;
        }

        // 跳过来那段跟下面手里那段中间隔着没拉的：在下面那段第一条上屏的消息上面画一条线
        function startsAfterJumpGap(index) {
            if (!jumpIsland) return false;
            const node = messages[index];
            if (!node || node.jumpIsland) return false;
            let p = index - 1;
            while (p >= 0 && !isRowVisible(p)) p--;
            return p >= 0 && !!(messages[p] && messages[p].jumpIsland);
        }

        // 库里取来的那段（任务 57）上边也画一条：这一段从哪来、再往上还有没取的
        function startsJumpIsland(index) {
            if (!jumpIsland || jumpIsland.source !== 'db') return false;
            const node = messages[index];
            if (!node || !node.jumpIsland) return false;
            let p = index - 1;
            while (p >= 0 && !isRowVisible(p)) p--;
            return !(p >= 0 && messages[p] && messages[p].jumpIsland);
        }

        function jumpGapText(where) {
            if (!jumpIsland || jumpIsland.source !== 'db') return '上面是搜索跳过来的一段 · 中间还有没拉下来的';
            if (where === 'top') {
                return jumpIsland.reachedStart
                    ? '下面这一段是从库里直接取的，压缩前的原文 · 往上已经是这条会话的开头'
                    : '下面这一段是从库里直接取的，压缩前的原文 · 再往上还有，这回没取';
            }
            return jumpIsland.joined
                ? '上面那段是从库里直接取的压缩前原文 · 下面接着就是手里这段'
                : '上面那段是从库里直接取的压缩前原文 · 再往下还有，这回没取';
        }

        function buildJumpGapMarker(where) {
            const wrap = document.createElement('div');
            wrap.className = "flex items-center gap-2 w-full text-micro text-stone-400 select-none py-1";
            wrap.dataset.jumpGap = where === 'top' ? 'top' : '1';
            const left = document.createElement('span');
            left.className = "h-px flex-1 border-t border-dashed border-stone-300";
            const label = document.createElement('span');
            label.textContent = jumpGapText(where);
            const right = document.createElement('span');
            right.className = "h-px flex-1 border-t border-dashed border-stone-300";
            wrap.appendChild(left);
            wrap.appendChild(label);
            wrap.appendChild(right);
            return wrap;
        }

        // 命中的地方高亮（只动文字节点，别碰已经生成的 HTML）
        function highlightSearchHits(root) {
            const needle = (searchState.term || '').trim().toLowerCase();
            if (!needle || !root) return;
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
                acceptNode(node) {
                    const value = node.nodeValue || '';
                    if (!value.trim()) return NodeFilter.FILTER_REJECT;
                    if (node.parentElement && node.parentElement.closest('mark')) return NodeFilter.FILTER_REJECT;
                    return value.toLowerCase().includes(needle) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
                }
            });
            const targets = [];
            while (walker.nextNode()) targets.push(walker.currentNode);
            targets.forEach(node => {
                const text = node.nodeValue;
                const lower = text.toLowerCase();
                const frag = document.createDocumentFragment();
                let i = 0;
                while (i <= text.length) {
                    const at = lower.indexOf(needle, i);
                    if (at < 0) {
                        frag.appendChild(document.createTextNode(text.slice(i)));
                        break;
                    }
                    if (at > i) frag.appendChild(document.createTextNode(text.slice(i, at)));
                    const mark = document.createElement('mark');
                    mark.className = "bg-amber-200/70 rounded px-0.5";
                    mark.textContent = text.slice(at, at + needle.length);
                    frag.appendChild(mark);
                    i = at + needle.length;
                }
                if (node.parentNode) node.parentNode.replaceChild(frag, node);
            });
        }
