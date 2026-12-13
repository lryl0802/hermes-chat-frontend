// 块 R13 · 主房间 · 审批卡 + 指令小窗。
// index.html 在主脚本结束后面用 script src 引这份；全是常量 + 函数，载入时不调别人、不挂监听、不打网关。
// 用到 index.html 主脚本里的：hermesHeaders / hermesSessionId（R4）、switchSession（R3）、closeTopMenu（R3）。
// 别处用这儿的：R4 streamHermesChat 收到 approval_required / approval_resolved → approvalOnEvent；
//              流结束（不管成没成）→ approvalOnStreamEnd；顶栏 ⋮「发指令」→ openCmdWindow。
// ⚠️ 这一块**一个字都不往 messages 里写**，也不调 renderMessages / enqueueUserMessage：
//    审批卡和指令小窗都是浮在房间上面的 DOM，关掉就没了，主对话里看不到。

        // ══════════════════════════════════════════════════════════════════════
        // 块：R13a · 审批卡 —— 网关（任务 A）在 SSE 里推：
        //   approval_required {approval_id, command(已脱敏), reason, level: high|medium,
        //                      allow_remember, timeout_seconds, expires_at, ...}
        //   approval_resolved {approval_id, decision, remember, reason: user|timeout, message?}
        // 回执：POST /api/sessions/{id}/approval {approval_id, decision: allow|deny, remember}
        //   200 = 收到；409 approval_not_pending = 过期 / 作废 / 点过了（都当收掉）；400 = 参数不对。
        // 一次只一张：新的来了直接换掉旧的。样式是从输入框上沿滑上来的一张条，不是模态框（她讨厌被打断）。
        // ══════════════════════════════════════════════════════════════════════
        let approvalCard = null;   // { id, sessionId, el, timer, tick, deadline, busy }

        function approvalOnEvent(event, data, sessionId) {
            data = data || {};
            if (event === 'approval_required') {
                if (!data.approval_id) return;
                showApprovalCard(data, sessionId);
            } else if (event === 'approval_resolved') {
                if (approvalCard && approvalCard.id === data.approval_id) dismissApprovalCard();
            }
        }

        // 这一轮的流断了 / 结束了：网关那头当场作废这一轮的审批，这边也收掉，别留一张死卡。
        function approvalOnStreamEnd(sessionId) {
            if (approvalCard && approvalCard.sessionId === sessionId) dismissApprovalCard();
        }

        function approvalButton(text, cls, onClick) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = cls;
            b.textContent = text;
            b.addEventListener('click', onClick);
            return b;
        }

        function showApprovalCard(data, sessionId) {
            dismissApprovalCard(true);
            const host = document.querySelector('[data-ui="room-composer"]');
            if (!host) return;

            const high = data.level === 'high';
            const el = document.createElement('div');
            el.id = 'approval-card';
            el.setAttribute('data-approval-id', data.approval_id);
            el.className = 'absolute left-4 right-4 bottom-full mb-2 z-[106] bg-white border border-stone-200 rounded-2xl shadow-xl p-3 space-y-2 '
                + 'transition-all duration-200 translate-y-2 opacity-0';

            const head = document.createElement('div');
            head.className = 'flex items-center gap-2';
            const badge = document.createElement('span');
            badge.className = 'shrink-0 px-1.5 py-0.5 rounded-md text-tiny font-medium '
                + (high ? 'bg-red-50 text-red-600' : 'bg-amber-50 text-amber-700');
            badge.textContent = high ? '高危' : '中等';
            const title = document.createElement('span');
            title.className = 'flex-1 min-w-0 text-xs font-medium text-stone-700';
            title.textContent = '这条命令要你点头';
            const left = document.createElement('span');
            left.className = 'shrink-0 text-tiny text-stone-400 tabular-nums';
            left.setAttribute('data-role', 'countdown');
            head.append(badge, title, left);

            const cmd = document.createElement('pre');
            cmd.className = 'max-h-32 overflow-y-auto bg-stone-50 border border-stone-100 rounded-lg px-2 py-1.5 font-mono text-mini leading-snug text-stone-800 whitespace-pre-wrap break-all';
            cmd.setAttribute('data-role', 'command');
            cmd.textContent = String(data.command == null ? '' : data.command);

            const reason = document.createElement('div');
            reason.className = 'text-mini leading-snug text-stone-500';
            reason.setAttribute('data-role', 'reason');
            reason.textContent = data.reason ? `为什么拦：${data.reason}` : '为什么拦：网关没给理由';

            const err = document.createElement('div');
            err.className = 'hidden text-mini leading-snug text-red-600';
            err.setAttribute('data-role', 'error');

            const row = document.createElement('div');
            row.className = 'flex items-center gap-1.5';
            const deny = approvalButton('拒绝', 'px-2 py-1 text-tiny text-stone-400 hover:text-stone-600 transition-colors',
                () => answerApproval('deny', false));
            deny.setAttribute('data-role', 'deny');
            const spacer = document.createElement('span');
            spacer.className = 'flex-1';
            const once = approvalButton('允许一次', 'px-2.5 py-1 bg-stone-100 hover:bg-stone-200 text-stone-700 rounded-lg text-tiny font-medium transition-colors',
                () => answerApproval('allow', false));
            once.setAttribute('data-role', 'allow-once');
            row.append(deny, spacer, once);
            // 网关说这条不能「记住」（smart_denied / 不许永久放行）就不给这颗按钮
            if (data.allow_remember !== false) {
                const always = approvalButton('一直允许', 'px-2.5 py-1 bg-stone-800 hover:bg-stone-700 text-white rounded-lg text-tiny font-medium transition-colors',
                    () => answerApproval('allow', true));
                always.setAttribute('data-role', 'allow-always');
                row.append(always);
            }

            el.append(head, cmd, reason, err, row);
            host.appendChild(el);
            requestAnimationFrame(() => el.classList.remove('translate-y-2', 'opacity-0'));

            // 超时按网关给的秒数从收到那一刻算（不拿 expires_at 比本机钟，两边钟差几秒卡就提前没了）
            const secs = Number(data.timeout_seconds) > 0 ? Number(data.timeout_seconds) : 300;
            const card = { id: data.approval_id, sessionId, el, deadline: Date.now() + secs * 1000, busy: false, timer: null, tick: null };
            const paint = () => {
                const s = Math.max(0, Math.ceil((card.deadline - Date.now()) / 1000));
                left.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} 后按拒绝`;
            };
            paint();
            card.tick = setInterval(paint, 1000);
            card.timer = setTimeout(() => { if (approvalCard === card) dismissApprovalCard(); }, secs * 1000);
            approvalCard = card;
        }

        function dismissApprovalCard(instant) {
            const card = approvalCard;
            if (!card) return;
            approvalCard = null;
            clearTimeout(card.timer);
            clearInterval(card.tick);
            if (instant) { card.el.remove(); return; }
            card.el.classList.add('translate-y-2', 'opacity-0');
            setTimeout(() => card.el.remove(), 200);
        }

        async function answerApproval(decision, remember) {
            const card = approvalCard;
            if (!card || card.busy) return;
            card.busy = true;
            const buttons = card.el.querySelectorAll('button');
            buttons.forEach(b => { b.disabled = true; b.classList.add('opacity-50'); });
            const err = card.el.querySelector('[data-role="error"]');
            err.classList.add('hidden');
            try {
                const res = await fetch(`/api/sessions/${encodeURIComponent(card.sessionId)}/approval`, {
                    method: 'POST',
                    headers: hermesHeaders(),
                    body: JSON.stringify({ approval_id: card.id, decision, remember: !!remember })
                });
                // 409 = 已经过期 / 作废 / 点过了：网关那头这张已经不等了，这边也收
                if (res.ok || res.status === 409) {
                    if (approvalCard === card) dismissApprovalCard();
                    return;
                }
                const text = await res.text().catch(() => '');
                throw new Error(`网关返回 HTTP ${res.status}${text ? `：${text.slice(0, 200)}` : ''}`);
            } catch (e) {
                if (approvalCard !== card) return;
                card.busy = false;
                buttons.forEach(b => { b.disabled = false; b.classList.remove('opacity-50'); });
                err.textContent = `没送到，再点一次：${e.message}`;
                err.classList.remove('hidden');
            }
        }

        // ══════════════════════════════════════════════════════════════════════
        // 块：R13b · 指令小窗 —— 顶栏 ⋮「发指令」点开。设计说明：
        //   在主对话的菜单里做一个发指令的小窗口，让指令内容和返回的东西不留在主对话上面显示
        // 所以这儿：输入、输出都只画在小窗自己的 DOM 里，不进 messages、不进本地留底、不发给模型。
        // 关掉就整个拆掉，下次打开是空的。
        // 现在只认 /compress [想重点留住什么]：
        //   POST /api/sessions/{id}/compress {focus_topic?}（接口按 .cc-report-compress-route.md 那份计划）
        //   → {status, session_id(压缩可能换 id), previous_session_id, before_tokens, after_tokens, ...}
        //   压缩要一两分钟：fetch 不设超时，压着的时候不收第二条。
        // ══════════════════════════════════════════════════════════════════════
        let cmdBusy = false;

        function openCmdWindow() {
            if (typeof closeTopMenu === 'function') closeTopMenu();
            const existing = document.getElementById('cmd-window');
            if (existing) { existing.querySelector('input').focus(); return; }
            const host = document.getElementById('view-chat');
            if (!host) return;

            const win = document.createElement('div');
            win.id = 'cmd-window';
            win.className = 'absolute right-4 top-16 mt-2 w-80 max-w-[calc(100%-2rem)] z-[110] bg-white border border-stone-200 rounded-2xl shadow-xl flex flex-col '
                + 'transition-all duration-200 -translate-y-1 opacity-0';
            win.addEventListener('click', e => e.stopPropagation());

            const head = document.createElement('div');
            head.className = 'flex items-center justify-between px-3 pt-2.5 pb-1.5';
            const title = document.createElement('span');
            title.className = 'text-xs font-medium text-stone-700';
            title.textContent = '发指令';
            const close = document.createElement('button');
            close.type = 'button';
            close.className = 'w-6 h-6 rounded-full hover:bg-stone-100 text-stone-400 text-xs';
            close.textContent = '✕';
            close.addEventListener('click', closeCmdWindow);
            head.append(title, close);

            const out = document.createElement('div');
            out.id = 'cmd-output';
            out.className = 'mx-3 h-40 overflow-y-auto hide-scrollbar bg-stone-50 border border-stone-100 rounded-lg px-2 py-1.5 font-mono text-mini leading-snug text-stone-700 whitespace-pre-wrap break-all';

            const input = document.createElement('input');
            input.id = 'cmd-input';
            input.type = 'text';
            input.placeholder = '/compress　回车发送';
            input.autocomplete = 'off';
            input.className = 'm-3 bg-gray-50 rounded-xl px-3 py-1.5 text-xs font-mono outline-none border border-gray-100 focus:border-gray-300 text-gray-800';
            input.addEventListener('keydown', e => {
                e.stopPropagation();   // 别让房间里别的回车 / 快捷键接到
                if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); runCmd(input.value); }
                else if (e.key === 'Escape') closeCmdWindow();
            });

            // 快捷项：只往输入框里填，不直接发 —— 她想加重点就接着打，回车才发
            const quick = document.createElement('div');
            quick.className = 'flex gap-1.5 mx-3 mt-2';
            [['压缩', '/compress ']].forEach(([label, fill]) => {
                const chip = document.createElement('button');
                chip.type = 'button';
                chip.className = 'px-2 py-0.5 rounded-full border border-stone-200 bg-stone-50 hover:bg-stone-100 text-mini text-stone-600';
                chip.textContent = label;
                chip.addEventListener('click', () => {
                    if (input.disabled) return;
                    input.value = fill;
                    input.focus();
                    input.setSelectionRange(fill.length, fill.length);
                });
                quick.appendChild(chip);
            });

            win.append(head, out, quick, input);
            host.appendChild(win);
            cmdPrint('能用的：/compress [想重点留住什么]', 'hint');
            requestAnimationFrame(() => win.classList.remove('-translate-y-1', 'opacity-0'));
            input.focus();
        }

        function closeCmdWindow() {
            const win = document.getElementById('cmd-window');
            if (win) win.remove();   // 内容不留：下次打开从空的开始（正在压的那条照样跑完，只是不再往这儿写）
        }

        function cmdPrint(text, tone) {
            const out = document.getElementById('cmd-output');
            if (!out) return;
            const line = document.createElement('div');
            line.className = tone === 'error' ? 'text-red-600'
                : tone === 'ok' ? 'text-emerald-700'
                : tone === 'hint' ? 'text-stone-400'
                : tone === 'cmd' ? 'text-stone-800 font-medium'
                : 'text-stone-600';
            line.textContent = text;
            out.appendChild(line);
            out.scrollTop = out.scrollHeight;
        }

        function cmdTokens(n) {
            const v = Number(n);
            return Number.isFinite(v) ? v.toLocaleString('en-US') : '?';
        }

        async function runCmd(raw) {
            const text = String(raw || '').trim();
            if (!text) return;
            const input = document.getElementById('cmd-input');
            if (cmdBusy) { cmdPrint('上一条还在跑，等它回来', 'hint'); return; }
            if (input) input.value = '';
            cmdPrint(`> ${text}`, 'cmd');
            if (!text.startsWith('/')) { cmdPrint('指令要 / 开头', 'error'); return; }
            const [name, ...rest] = text.slice(1).split(/\s+/);
            if (name === 'compress') return cmdCompress(rest.join(' '));
            cmdPrint(`还不认 /${name}，现在只有 /compress`, 'error');
        }

        async function cmdCompress(focus) {
            const sessionId = hermesSessionId;
            if (!sessionId) { cmdPrint('现在没有会话可压', 'error'); return; }
            cmdBusy = true;
            const input = document.getElementById('cmd-input');
            if (input) input.disabled = true;
            cmdPrint('正在压…（可能要一两分钟）');
            try {
                const body = focus ? { focus_topic: focus } : {};
                // 不设超时：压缩本身由网关 compression.context_timeout_seconds 兜着
                const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/compress`, {
                    method: 'POST',
                    headers: hermesHeaders(),
                    body: JSON.stringify(body)
                });
                const textBody = await res.text().catch(() => '');
                let data = null;
                try { data = JSON.parse(textBody); } catch (e) { /* 网关没这条路由时回的是纯文本 404 */ }
                if (!res.ok) {
                    const msg = (data && (data.message || (data.error && (data.error.message || data.error)))) || '';
                    if (res.status === 404 && !data) throw new Error('网关还没有压缩这条路由（404）');
                    if (res.status === 409) throw new Error(`正在压缩或正在回话，等一下再压${msg ? `：${msg}` : ''}`);
                    throw new Error(`网关返回 HTTP ${res.status}${msg ? `：${msg}` : (textBody ? `：${textBody.slice(0, 200)}` : '')}`);
                }
                data = data || {};
                if (data.status === 'noop') { cmdPrint('不用压：这条会话还太短', 'ok'); return; }
                if (data.status === 'aborted') { cmdPrint('压到一半停了，会话没动', 'error'); return; }
                cmdPrint(`压完了：${cmdTokens(data.before_tokens)} → ${cmdTokens(data.after_tokens)} tokens`, 'ok');
                // 压缩会换会话 id：切过去，主对话从网关重拉（拉的是网关上的记录，这条指令本身不在里面）
                const newId = data.session_id;
                if (newId && newId !== sessionId && hermesSessionId === sessionId && typeof switchSession === 'function') {
                    cmdPrint('会话换了新 id，已切过去');
                    switchSession(newId);
                }
            } catch (e) {
                cmdPrint(`压失败了：${e.message}`, 'error');
            } finally {
                cmdBusy = false;
                const inp = document.getElementById('cmd-input');
                if (inp) { inp.disabled = false; inp.focus(); }
            }
        }
