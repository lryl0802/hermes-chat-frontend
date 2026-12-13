        // 拉一次网关会话列表，记下「网关上到底有哪几条」（第五轮做 1c）。
        // 拉不到就返回 null 并且**什么都不标**：宁可少标，也别把正常会话误标成「已删除」。
        async function refreshGatewaySessionIds() {
            try {
                const res = await fetch('/api/sessions', { headers: hermesHeaders() });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = await res.json();
                const ids = new Set();
                const titles = {};
                ((data && data.data) || []).forEach(s => {
                    const id = String((s && s.id) || '').trim();
                    if (!id) return;
                    ids.add(id);
                    // 第七轮第 4 条：网关那份标题收下来，列表取名时拿它兜底（顶栏不用它）。
                    const t = (s && typeof s.title === 'string') ? s.title.trim() : '';
                    if (t) titles[id] = t;
                });
                gatewaySessionIds = ids;
                gatewaySessionTitles = titles;
                return ids;
            } catch (err) {
                console.warn('[助手] 拉网关会话列表失败，这次不标「已在网关删除」:', err && err.message);
                return null;
            }
        }

        // 渲染会话列表（任务 9 第二半：能改名、看得出「现在这条」、钉住那条单独标）
        function renderSessions() {
            const container = document.getElementById('session-list-container');
            if (!container) return;
            container.innerHTML = '';

            // 前端真正在用的会话活在网关上（hermesSessionId），本地 sessions 里原来只有
            // createNewSession 建的那几条，所以列表里看不到自己正在用的这条、也没法给它改名。
            // 这里先把「正在用的」和「钉住的那条」登记进来（只登记一条空名字的记录，不碰消息）。
            const pinnedId = String(window.APP_PINNED_SESSION || '').trim();
            const activeId = String(hermesSessionId || '').trim() || currentSessionId;
            let registered = false;
            if (ensureSessionRecord(activeId)) registered = true;
            if (ensureSessionRecord(pinnedId)) registered = true;
            if (registered) saveSessions();

            // 键就是会话 id。老数据 / 手工塞进来的记录（她复现时塞的就是 `{"fake-local-session":{"title":""}}`）
            // 可能没有 id 字段，那就拿键当 id——不然这条路整行都是空的，点了也不动。
            Object.entries(sessions).map(([key, session]) => ({ key: key, rec: session || {} }))
                .sort((a, b) => (Number(b.rec.createdAt) || 0) - (Number(a.rec.createdAt) || 0))
                .forEach(({ key, rec }) => {
                const sid = String(rec.id || key || '').trim();
                if (!sid) return;
                // 「当前」按网关会话认：你在哪条里说话，哪条亮。网关 id 还没就位时才退回本地那个。
                const isActive = sid === activeId;
                const isPinned = !!pinnedId && sid === pinnedId;
                // 网关列表还没拉到时候（gatewaySessionIds === null）一条都不标，别把正常会话误标成已删。
                const onGateway = !gatewaySessionIds || gatewaySessionIds.has(sid);
                const item = document.createElement('div');
                item.className = `group flex items-center justify-between p-3 rounded-2xl border transition-all cursor-pointer ${
                    !onGateway
                    ? 'bg-stone-50 hover:bg-stone-100 text-stone-400 border-dashed border-stone-200'
                    : (isActive
                        ? (isPinned ? 'bg-stone-800 text-white border-amber-400 shadow-md' : 'bg-stone-800 text-white border-stone-800 shadow-md')
                        : (isPinned ? 'bg-amber-50/70 hover:bg-amber-50 text-stone-700 border-amber-200' : 'bg-white hover:bg-stone-50 text-stone-700 border-stone-100'))
                }`;
                item.onclick = () => switchSession(sid);

                // 左侧标题和时间
                const left = document.createElement('div');
                left.className = "flex flex-col space-y-0.5 max-w-[70%]";

                const titleRow = document.createElement('div');
                titleRow.className = "flex items-center gap-1.5 min-w-0";

                // 当前这条：圆点 + 「当前」两个字，光靠底色深浅看不清
                if (isActive) {
                    const dot = document.createElement('span');
                    dot.className = "shrink-0 w-1.5 h-1.5 rounded-full bg-emerald-400";
                    dot.title = "当前正在用的会话";
                    titleRow.appendChild(dot);

                    const now = document.createElement('span');
                    now.className = "shrink-0 text-micro text-emerald-300";
                    now.textContent = "当前";
                    titleRow.appendChild(now);
                }

                const title = document.createElement('span');
                title.className = "text-xs font-semibold truncate";
                title.textContent = sessionDisplayTitle(sid);
                titleRow.appendChild(title);
                left.appendChild(titleRow);

                const ts = Number(rec.createdAt);
                if (ts) {
                    const time = document.createElement('span');
                    time.className = "text-micro text-stone-400";
                    time.textContent = new Date(ts).toLocaleDateString('zh-CN', {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit'
                    });
                    left.appendChild(time);
                }

                // 钉住的主会话：展示提示说明
                if (isPinned) {
                    const note = document.createElement('span');
                    note.className = `text-micro leading-snug ${isActive ? 'text-amber-300' : 'text-amber-700'}`;
                    note.textContent = "默认钉住的主会话";
                    left.appendChild(note);
                }
                // 网关那边已经没有这条了：标出来，别让它长得跟正常会话一样（点开会给一张说清楚的卡片）
                if (!onGateway) {
                    const gone = document.createElement('span');
                    gone.className = "text-micro leading-snug text-stone-400";
                    gone.textContent = "已在网关删除 · 点开可把这条列表记录删掉";
                    gone.title = "这条会话网关那边已经不在了，读不到消息";
                    left.appendChild(gone);
                }
                item.appendChild(left);

                // 右侧操作
                const right = document.createElement('div');
                right.className = "flex items-center gap-1 shrink-0";

                // 重命名按钮（一直露着，不再藏在 hover 里）
                const editBtn = document.createElement('button');
                editBtn.className = `text-tiny p-1 rounded transition-colors ${
                    isActive ? 'text-stone-300 hover:bg-stone-700 hover:text-white' : 'text-stone-400 hover:bg-stone-100 hover:text-stone-700'
                }`;
                editBtn.innerHTML = iconSvg('Pencil', 12);
                editBtn.title = "改名字";
                editBtn.setAttribute('aria-label', '重命名会话');
                editBtn.onclick = (e) => {
                    e.stopPropagation();
                    beginRenameSession(sid, title);
                };
                right.appendChild(editBtn);

                // 删除按钮（默认会话 / 钉住的那条不可删）
                if (sid !== 'default' && !isPinned) {
                    const delBtn = document.createElement('button');
                    delBtn.className = `text-tiny opacity-0 group-hover:opacity-100 transition-opacity p-1 rounded hover:bg-red-50 text-red-400 hover:text-red-500`;
                    delBtn.innerHTML = iconSvg('Trash', 12);
                    delBtn.onclick = (e) => {
                        e.stopPropagation();
                        deleteSession(sid);
                    };
                    right.appendChild(delBtn);
                }

                item.appendChild(right);
                container.appendChild(item);
            });
        }

        // ── 块：R3（续）· 会话列表 ──
        // --- 会话列表：显示名 / 登记 / 改名（任务 9 第二半）---
        // 第七轮第 4 条把「顶栏」和「列表」的取名分开了（她今天撞了两次：名字一会儿变一串数字、
        // 刷新一下窗口名字也跟着刷新）：
        //   · 列表（为了分辨哪条是哪条）：她的名 > 网关的 title > 「未命名 · MM-DD HH:MM」/「新对话」。
        //   · 顶栏（currentSessionDisplayName）：只认她的名，没起过就「助手」——**不显示时间、不显示 id**。
        // 网关那份标题是她 auto-title 出来的（「确认在线状态」这种），列表里拿来区分就够了；
        // 她自己改名字只认网页端那套（renameSession 写 chat_sessions_v1），不往网关写。
        // **别再把内部 id 露到界面上**（旧版退回 id 前 8 位，她看到的就是一串数字）。
        function sessionDisplayTitle(sessionId) {
            const id = String(sessionId == null ? '' : sessionId).trim();
            if (!id) return '';
            const rec = sessions && sessions[id];
            const name = (rec && typeof rec.title === 'string') ? rec.title.trim() : '';
            if (name) return name;
            // 她没起过名：网关那份标题比「记录建的时刻」稳（那个每次重建都可能变），先用它。
            const gwTitle = gatewaySessionTitles[id];
            if (gwTitle) return gwTitle;
            const ts = rec && Number(rec.createdAt);
            if (ts) {
                // 到头来还是没名：带上建这条的时间，同一天的不同会话尽量还分得开。
                const d = new Date(ts);
                const pad = n => String(n).padStart(2, '0');
                return `未命名 · ${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
            }
            return '新对话';
        }

        function saveSessions() {
            try {
                localStorage.setItem('chat_sessions_v1', JSON.stringify(sessions));
            } catch (e) {
                console.error('保存会话列表失败:', e);
            }
        }

        // 把一条会话登记进列表（已经在里面就什么都不做）。只加一条记录，不动消息、不动 currentSessionId。
        function ensureSessionRecord(sessionId) {
            const id = String(sessionId == null ? '' : sessionId).trim();
            if (!id || (sessions && sessions[id])) return false;
            sessions[id] = { id: id, title: '', createdAt: Date.now() };
            return true;
        }

        // 改名字：写进 localStorage('chat_sessions_v1')，列表和顶栏一起刷新。空名字不认（保持原名）。
        function renameSession(sessionId, newTitle) {
            const id = String(sessionId == null ? '' : sessionId).trim();
            if (!id) return false;
            const name = String(newTitle == null ? '' : newTitle).replace(/\s+/g, ' ').trim();
            if (!name) return false;
            if (!sessions[id]) ensureSessionRecord(id);
            if (sessions[id].title === name) return false;
            sessions[id].title = name;
            saveSessions();
            renderSessions();
            updateChatTitle();   // 改的就是当前这条的话，顶栏跟着变
            return true;
        }

        // 就地改名：点右边的铅笔把标题换成输入框，回车 / 失焦提交，Esc 取消。
        // 不做「双击标题改名」：那只手会先把整行点一下（切会话 + 关弹窗），第二下就落在空气上了。
        // 不用 prompt：某些内嵌浏览器里 prompt 直接不弹，那就永远改不了名。
        function beginRenameSession(sessionId, titleEl) {
            if (!titleEl || !titleEl.isConnected) return;

            const input = document.createElement('input');
            input.type = 'text';
            input.className = "text-xs font-semibold w-full min-w-0 bg-white text-stone-800 border border-stone-300 rounded px-1.5 py-0.5 outline-none focus:border-stone-500";
            input.value = sessionDisplayTitle(sessionId);
            input.setAttribute('aria-label', '会话名称');

            let done = false;
            const commit = (save) => {
                if (done) return;
                done = true;
                const changed = save ? renameSession(sessionId, input.value) : false;
                // 名字没变 / 空名字 / Esc：renameSession 不会重画，这里把输入框换回标题
                if (!changed) renderSessions();
            };
            input.onclick = (e) => e.stopPropagation();
            input.ondblclick = (e) => e.stopPropagation();
            input.onkeydown = (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    commit(true);
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    commit(false);
                }
            };
            input.onblur = () => commit(true);

            titleEl.replaceWith(input);
            input.focus();
            input.select();
        }

        // 另开一条网关会话（任务 3）：「开新会话」＝ POST /api/sessions，旧的那条原样留着。
        // title 只记在本地列表里（网关那边标题会让 POST 撞名报 400，不值当为它冒风险）。
        async function openNewGatewaySession(title) {
            let newId = '';
            try {
                newId = await ensureHermesSession(true);
            } catch (err) {
                alert(`新建会话失败：${err.message}`);
                return '';
            }
            const name = String(title || '').trim();
            if (name) {
                ensureSessionRecord(newId);
                sessions[newId].title = name;
                saveSessions();
            }
            await switchSession(newId, { force: true });
            return newId;
        }

        // 创建新会话（HTML 里「＋ 新建会话」指着它）
        async function createNewSession() {
            const fallbackName = `新会话 ${Object.keys(sessions).length + 1}`;
            const name = prompt("请输入新会话的名称：", fallbackName);
            if (name === null) return; // 取消
            await openNewGatewaySession(name.trim() || fallbackName);
        }

        // ── 「这条会话网关上没有」的那张卡片（第五轮做 1）──
        // 点了一条只在本地存在、网关已经删掉的旧会话时：不切过去（见 switchSession），
        // 在消息区画张卡片把话说清楚，并给一个「从列表里删掉」的出口。
        let missingSessionId = '';
        let switchSeq = 0;   // 连点会话时只认最后一条（见 switchSession）

        function showMissingSessionNotice(sessionId) {
            const id = String(sessionId == null ? '' : sessionId).trim();
            missingSessionId = id;
            const inner = vlistInner();
            if (inner) inner.classList.add('hidden');   // 把当前会话的消息先收起来，卡片独占这块地方
            const box = document.getElementById('chat-missing-session');
            if (!box) return;
            const detail = document.getElementById('chat-missing-session-detail');
            if (detail) {
                detail.textContent = `点开的是「${sessionDisplayTitle(id)}」。它多半是早期只在本地建过、`
                    + `后来在网关那边删掉的会话——网关已经读不到它的消息，所以没法切过去。`;
            }
            box.classList.remove('hidden');
            const container = document.getElementById('chat-messages');
            if (container) container.scrollTop = 0;
        }

        function hideMissingSessionNotice() {
            missingSessionId = '';
            const inner = vlistInner();
            if (inner) inner.classList.remove('hidden');
            const box = document.getElementById('chat-missing-session');
            if (box) box.classList.add('hidden');
        }

        // 「关掉」：留在原来那条会话上，把当前会话的消息重新摆回来
        function closeMissingSessionNotice() {
            hideMissingSessionNotice();
            renderMessages({ toBottom: false });
        }

        // 「从列表里删掉」：只删本地这条记录（网关那边本来就没有，不必再打一趟 DELETE）。
        // 万一删的正好是「当前」这条（比如 ?session= 指到一条网关没有的），得给自己找条活路。
        async function deleteMissingSessionFromList() {
            const id = missingSessionId;
            if (!id) return;
            delete sessions[id];
            saveSessions();
            hideMissingSessionNotice();
            renderSessions();
            if (id !== hermesSessionId) {
                renderMessages({ toBottom: false });
                return;
            }
            const pinned = String(window.APP_PINNED_SESSION || '').trim();
            if (pinned && pinned !== id) {
                await switchSession(pinned, { force: true });
                return;
            }
            const newId = await openNewGatewaySession('');
            if (!newId) {
                messages = [];
                resetHistoryState();
                renderMessages({ toBottom: true });
                setHistoryStatus('当前会话网关上没有，请新建一条', true);
            }
        }

        // 切换会话（任务 3：会话在网关，切会话 = 换 hermesSessionId + 从网关把历史拉回来）
        // 第五轮做 1b：**先拉成功再落** hermesSessionId / localStorage。旧写法先改状态后拉，
        // 点到一条网关上没有的旧会话时「当前会话」已经变成那条坏的，刷新还会落上去——第二个坑。
        async function switchSession(sessionId, options = {}) {
            const target = String(sessionId == null ? '' : sessionId).trim();
            if (!target) return;
            closeMenuModal();
            closeTopMenu();
            if (target === hermesSessionId && !options.force) {
                if (missingSessionId) { hideMissingSessionNotice(); renderMessages({ toBottom: false }); }
                renderSessions();
                return;
            }
            // 切会话：「刚结束、先别塌」那条随会话一起收（第六轮第 1 条）。
            justFinishedThinkingId = '';
            hideMissingSessionNotice();

            // 连点几条会话时只认最后一条（seq 令牌），别让先回来的那条把状态盖回去。
            const seq = ++switchSeq;
            historyState.loading = true;
            setHistoryStatus('正在从网关拉历史…');
            let page;
            try {
                page = await fetchHistoryTail({ sessionId: target });
            } catch (err) {
                if (seq !== switchSeq) return;   // 期间又点了别的，这次结果作废（loading 交给最新那次收）
                historyState.loading = false;
                if (err.notFound) {
                    console.warn('[助手] 这条会话网关上没有:', err.message);
                    // 卡片会把话说清楚，别让状态行卡在「正在从网关拉历史…」（第六轮第 3 条）。
                    setHistoryStatus('');
                    showMissingSessionNotice(target);
                    renderSessions();
                } else {
                    console.error('[助手] 拉会话历史失败:', err);
                    setHistoryStatus(`历史这会儿取不到：${err.message}（刷新页面试一次）`, true);
                }
                return;
            }
            if (seq !== switchSeq) return;   // 期间又点了别的，这次结果作废
            historyState.loading = false;

            // 拉到了：这才算真的切过去
            hermesSessionId = target;
            localStorage.setItem(HERMES.sessionStorageKey, target);
            currentSessionId = target;   // 旧字段：任务 3 之后只是「当前会话」的别名
            localStorage.setItem('current_session_id', target);

            messages = [];
            resetHistoryState();
            resetSearch();
            updateGatewaySessionDisplay();
            applyLoadedTailPage(page, { toBottom: true });
            renderSessions();
        }

        // 删除会话：现在删的是网关上那一条（本地那份历史早就没有了，删本地等于骗人）
        async function deleteSession(sessionId) {
            const id = String(sessionId == null ? '' : sessionId).trim();
            if (!id) return;
            const pinned = String(window.APP_PINNED_SESSION || '').trim();
            if (pinned && id === pinned) {
                alert('当前为钉住的默认主会话，无法直接删除。');
                return;
            }
            if (!confirm("确定要删除网关上的这条会话及其全部聊天记录吗？此操作不可恢复。")) return;

            try {
                const res = await fetch(`/api/sessions/${encodeURIComponent(id)}`, {
                    method: 'DELETE',
                    headers: hermesHeaders()
                });
                if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
            } catch (err) {
                alert(`删除失败：${err.message}`);
                return;
            }

            delete sessions[id];
            saveSessions();

            if (id === hermesSessionId) {
                // 删掉的正是当前这条：切回钉住的那条；没有就去新建一条
                if (pinned && pinned !== id) {
                    await switchSession(pinned, { force: true });
                } else {
                    const newId = await openNewGatewaySession('');
                    if (!newId) {
                        messages = [];
                        resetHistoryState();
                        renderMessages({ toBottom: true });
                        setHistoryStatus('当前会话已删除，请新建一条', true);
                    }
                }
            } else {
                renderSessions();
            }
        }
