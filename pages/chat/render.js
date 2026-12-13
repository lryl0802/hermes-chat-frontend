        // 判断滚动条是不是贴着底（留一点容差：差 80px 以内都算“在底部”）
        function isNearBottom(el, slack = 80) {
            return el.scrollHeight - el.scrollTop - el.clientHeight <= slack;
        }

        // ╔══ 块：P3 · 公共件 · 时间戳与日期线 ═════════════════════════════════════════════
        // ║ 管什么：一轮一个的时间（年月日 + 时分）、气泡下面那行送达状态（排队中、发送中、未送达点这里重发）、跨天那条日期线。
        // ║ 入口：R7 buildMessageRow → buildRoundStamp / buildMessageStamp / 日期线。
        // ║ 依赖：公共件 P1 BUBBLE.stampRow。
        // ╚══════════════════════════════════════════════════════════════════════════════════
        // ── 时间戳与日期分隔（任务 4）──
        function dayKeyOf(ts) {
            const d = new Date(ts);
            return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
        }

        function clockText(ts) {
            if (!ts) return '';
            const d = new Date(ts);
            return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        }

        function dayHeadingText(ts) {
            const d = new Date(ts);
            const week = '日一二三四五六'[d.getDay()];
            const sameYear = d.getFullYear() === new Date().getFullYear();
            const date = sameYear
                ? `${d.getMonth() + 1}月${d.getDate()}日`
                : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
            const isToday = dayKeyOf(ts) === dayKeyOf(Date.now());
            return `${date} 周${week}${isToday ? ' · 今天' : ''}`;
        }

        // 这条消息上面要不要插一条日期线：跟前面那条不是同一天就要
        function startsNewDay(index) {
            const node = messages[index];
            if (!node || !node.ts) return false;
            // 跟前面**上屏的**那条比（中间可能夹着不上屏的 tool / 空正文行）。
            let p = index - 1;
            while (p >= 0 && !isRowVisible(p)) p--;
            const prev = p >= 0 ? messages[p] : null;
            if (!prev || !prev.ts) return true;
            return dayKeyOf(prev.ts) !== dayKeyOf(node.ts);
        }

        function buildDaySeparator(ts) {
            const wrap = document.createElement('div');
            wrap.className = "flex items-center gap-2 w-full text-micro text-stone-300 select-none py-1";
            const left = document.createElement('span');
            left.className = "h-px flex-1 bg-stone-200/70";
            const label = document.createElement('span');
            label.textContent = dayHeadingText(ts);
            const right = document.createElement('span');
            right.className = "h-px flex-1 bg-stone-200/70";
            wrap.appendChild(left);
            wrap.appendChild(label);
            wrap.appendChild(right);
            return wrap;
        }

        // ── 一轮一个时间──
        // 以前每个气泡下面各挂一个「12:47」，一轮好几条就好几个。现在**一轮（她一句 → 我一回）只显示一次**，
        // 单独一行，摆在我这一轮最上面、紧挨着「思考与工具调用(n)」那块（在它上面，不进折叠）。
        // 时间取**这一轮开始那一刻** = 她发那一句的时间，不是我回完的时间；
        // 每一行都带年月日（翻历史时一眼看出是哪天，不用往上找日期线）。
        function roundStampText(ts) {
            if (!ts) return '';
            const d = new Date(ts);
            return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${clockText(ts)}`;
        }

        // 这一轮开始的时刻：开这一轮的那条 user 行的时间（历史开头没有 user 的那一轮，取它第一行）。
        function roundStartTs(index) {
            const agg = roundAgg(index);
            if (!agg) return 0;
            const first = agg.startIndex >= 0 ? messages[agg.startIndex] : messages[agg.rows[0]];
            return (first && first.ts) || 0;
        }

        function buildRoundStamp(index) {
            const text = roundStampText(roundStartTs(index));
            if (!text) return null;
            const el = document.createElement('div');
            el.dataset.roundStamp = String((messages[index] || {}).id || '');
            el.className = 'px-1 text-micro leading-[14px] text-stone-400 select-none tabular-nums';
            el.textContent = text;
            return el;
        }

        // 气泡下面那行：队列状态（排队中 / 发送中 / 未送达·点一下重发）。
        // 时间不再挂在每个气泡下面（见上面「一轮一个时间」）；只有**还没有我的回复上屏**的那一轮，
        // 时间先挂在她那句下面（roundTs），等我这边开始回了就挪到我这一轮最上面。
        function buildMessageStamp(node, roundTs) {
            const wrap = document.createElement('span');
            wrap.className = "flex items-center gap-1 text-micro text-stone-300";

            const clock = document.createElement('span');
            clock.textContent = roundStampText(roundTs);
            if (clock.textContent) {
                clock.dataset.roundStamp = String(node.id || '');
                wrap.appendChild(clock);
            }

            if (node.queueState === 'queued' || node.queueState === 'sending') {
                const state = document.createElement('span');
                state.className = "text-stone-400";
                state.textContent = node.queueState === 'queued' ? '· 排队中…' : '· 发送中…';
                wrap.appendChild(state);
            } else if (node.queueState === 'failed') {
                const retry = document.createElement('button');
                retry.className = "text-amber-600 hover:text-amber-700 underline";
                retry.textContent = '· 未送达，点这里重发';
                retry.onclick = () => {
                    node.queueState = 'queued';
                    node.pending = true;
                    node.failed = false;
                    queueUserMessage(node);
                    renderMessages();
                };
                wrap.appendChild(retry);
            }
            return wrap;
        }

        // 流式输出期间只更新这一条气泡的正文（+ 折叠里那行思考链），不整屏重绘。
        // 贴着底就继续贴着底跟着字走；你正往上翻历史时，滚动位置一个字都不动。
        // 返回 false 表示这条现在得整屏重画：不在 DOM 里（换会话 / 还没画出来），
        // 或者思考链刚出现、那一行还没有 DOM（只补一次，之后就只改文字）。
        function paintStreamingBubble(msg) {
            const container = document.getElementById('chat-messages');
            if (!container) return false;
            const bubble = container.querySelector(`[data-bubble-id="${msg.id}"]`);
            if (!bubble) return false;
            const stick = isNearBottom(container);
            const shown = vlist.blocks ? vlist.blocks.stripMessage(msg) : msg;
            paintParagraphBubbles(bubble, shown.content || '正在思考...', msg.id);   // 边流边拆：已成段的先出来
            // 第十九轮：思考链边来边长 —— 直播期间那一轮的折叠块默认展开（见 roundFlowOpen 的
            // liveThinking），里面那行「思考」的灰字就地更新成最新的一份。
            // 那一行还不存在（第一条 reasoning 刚来、折叠还没长出来）→ 返回 false 整屏重画一次，
            // 之后就只改文字，不再整屏重排（长历史下每次 chunk 全量重绘是必卡的）。
            const live = container.querySelector(`[data-live-thinking="${msg.id}"]`);
            if (msg.reasoning && String(msg.reasoning).trim()) {
                if (!live) return false;
                const text = oneLineSummary(msg.reasoning);
                if (live.textContent !== text) live.textContent = text;
            } else if (live) {
                live.textContent = '';
            }

            // 正文长了这条就高了：重量一次，顺便把总高度改掉（贴着底就继续贴底）
            vlist.heights.delete(msg.id);
            vlistRender({ stickBottom: stick });
            return true;
        }

        // ╔══ 块：R6 · 主房间 · 一轮与流水账 ═════════════════════════════════════════════════
        // ║ 管什么：一轮（她一句 → 我想、调工具、说话）怎么合成一条折叠行；展开后的每一步；点开看原文的底部面板。
        // ║ 入口：R7 画消息时 isRoundDisplay / buildRoundFlow；点「展开更多 N 步」。
        // ║ 依赖：R2 消息模型；公共件 P2 正文排版。
        // ╚══════════════════════════════════════════════════════════════════════════════════
        // ── 「一轮」的边界与合并（第八轮重做）──
        // 一轮 = 从一条 user 行开始，到下一条 user 行之前（她发一句算一轮）——边界没动。
        //
        // 第八轮她定的新样子（照 Claude）：外面一轮**只显示最后一条有正文的 assistant 行**；
        // 点开是**一条流水账**（这一轮真实发生的每一步），每步还能再点开弹面板看原文。
        // 所以这里把这一轮**所有**行（含以前被门口丢掉的 tool 行 / 空正文 assistant 行）
        // 按真实时间顺序收成 steps：一行一步，步数 = 这一轮的行数。
        // 一次算好（O(n)），别让每一行都回头扫一遍（五千条就变成 O(n²) 了）。
        function computeRounds() {
            const startOf = new Array(messages.length);
            const aggByStart = new Map();
            const makeAgg = () => ({
                startIndex: -1,
                anchorIndex: -1,          // 上屏的那一条 = 这一轮里 content 非空、最靠后的 assistant 行
                hostIndex: -1,            // 折叠块的落点 = 这一轮**第一条**上屏的 assistant 行（正文之前）
                rows: [],                 // 这一轮的非 user 行（真实时间顺序）——步骤就对它数
                steps: [],                // 流水账：一行一步（见 buildRoundSteps）
                reasonings: [],           // 兼容旧口径：这一轮的全部思考
                tools: [],                // 兼容旧口径：这一轮的全部工具调用
                streaming: false,
                hasThinking: false,
                hasTool: false,
                liveThinking: false   // 直播期间这一轮流里有真思考（reasoning.delta）→ 默认展开
            });
            let curStart = -1;
            let cur = makeAgg();
            aggByStart.set(-1, cur);   // 第一条 user 之前那些 assistant（历史开头就是回复）算一轮
            for (let i = 0; i < messages.length; i++) {
                const m = messages[i];
                if (!m) { startOf[i] = curStart; continue; }
                if (m.role === 'user') {
                    curStart = i;
                    cur = makeAgg();
                    cur.startIndex = i;
                    aggByStart.set(i, cur);
                    startOf[i] = i;
                    continue;
                }
                startOf[i] = curStart;
                if (m.role === 'assistant' || m.role === 'tool') {
                    cur.rows.push(i);
                    if (m.role === 'assistant') {
                        // 上屏的那一条：content 非空、最靠后的 assistant 行。
                        // 例外：正在流的那条也算（「直播时最后一条正文就是正在写的那条」，
                        // 还没吐出字之前也得让占位气泡在，屏幕上才有「正在输出」的动静）。
                        if ((m.content && m.content.trim()) || m.isStreaming) cur.anchorIndex = i;
                        if (m.reasoning && m.reasoning.trim()) { cur.reasonings.push(m.reasoning); cur.hasThinking = true; }
                        // 第十九轮：正在流的那条（还没收尾）手里已经有真思考 = 这一轮思考链正在长
                        if (m.isStreaming && m.reasoning && String(m.reasoning).trim()) cur.liveThinking = true;
                        if (m.toolCalls && m.toolCalls.length) {
                            cur.tools.push.apply(cur.tools, m.toolCalls);
                            cur.hasTool = true;
                        }
                        if (m.isStreaming) cur.streaming = true;
                    } else {
                        cur.hasTool = true;   // tool 行：结果就是这一轮的一步
                    }
                }
            }
            // 一轮里没有带正文的 assistant（比如只调了工具就断了）：anchorIndex 留在 -1，
            // 这一轮就没有单独上屏的行（不画空气泡）——别退回空壳那条（那就退化成空气泡了）。
            aggByStart.forEach(agg => {
                agg.steps = buildRoundSteps(agg);
                // 第十九轮：折叠块不再挂在「收尾那条」上，改挂**这一轮第一条上屏的正文**上
                // ——「展开更多 N 步」要显示在整轮的最上面（所有正文之前），不能夹在中间。
                agg.hostIndex = -1;
                for (let k = 0; k < agg.rows.length; k++) {
                    const i = agg.rows[k];
                    if (messages[i] && messages[i].role === 'assistant' && isRoundDisplay(i)) {
                        agg.hostIndex = i;
                        break;
                    }
                }
            });
            return { startOf: startOf, aggByStart: aggByStart };
        }

        // 把一轮的行拼成流水账：一行一步（这样步数 = 这一轮的行数）。
        //   · assistant 行 → 一步：有思考是「思考」，没思考但有正文是「我说的话」，
        //     只有 tool_calls 的是「调用工具」（它带的调用名/参数原文会落到后面那条 tool 行上）；
        //   · tool 行 → 一步「调用工具」：名字/参数原文从前面 assistant 行的 tool_call_id 对上，
        //     结果原文就是这一行自己的正文。
        // 第十八轮：多条正文段都自己上屏之后，只把**收尾那条**（anchor）留在流水账里当
        // 「上面那条的出处」（她点开还能对着看）；前面几条纯正文段已经各自是一个气泡了，
        // 不再在折叠里重复一遍 —— 折叠里只该是思考 / 工具那几步。
        // （带思考的那条仍按「思考」收在折叠里：思考本来就该在折叠里。）
        function buildRoundSteps(agg) {
            const anchorIndex = agg.anchorIndex;
            const callsById = new Map();
            agg.rows.forEach(i => {
                const m = messages[i];
                if (m && m.role === 'assistant' && m.toolCalls) {
                    m.toolCalls.forEach(c => { if (c.id) callsById.set(c.id, c); });
                }
            });
            const steps = [];
            agg.rows.forEach(i => {
                const m = messages[i];
                if (!m) return;
                if (m.role === 'assistant') {
                    // 第十轮：思考完接着说的时候，`reasoning` 和 `content`
                    // 是**同一条消息上的两个字段**，以前用 else-if 只认第一个命中的——有思考就归成
                    // `thinking`，那条正文当场被丢掉。现在三样各收各的（有哪样算哪样），
                    // kind 只决定一级行挂哪个标题；一条消息仍然只算**一步**（步数 = 行数不变）。
                    const hasReasoning = !!(m.reasoning && String(m.reasoning).trim());
                    const hasBody = !!(m.content && String(m.content).trim());
                    const hasCalls = !!(m.toolCalls && m.toolCalls.length);
                    let kind = 'empty';
                    if (hasCalls && !hasReasoning && !hasBody) kind = 'tool';
                    if (hasBody) kind = 'body';
                    if (hasReasoning) kind = 'thinking';
                    // 前面几条纯正文段（kind='body' 且不是收尾那条）：已经是一个气泡了，
                    // 不往折叠里再塞一份。
                    if (kind === 'body' && i !== anchorIndex) return;
                    steps.push({
                        kind: kind,
                        // 面板按「实际有哪几样」拼格子（跟工具那两格一个做法），别只挑第一样。
                        hasReasoning: hasReasoning,
                        hasBody: hasBody,
                        rowId: m.gwId,
                        msgId: m.id,
                        reasoning: m.reasoning || '',
                        body: m.content || '',
                        isStreaming: !!m.isStreaming,
                        calls: (m.toolCalls || []).map(c => ({ name: c.name, arguments: c.arguments }))
                    });
                } else if (m.role === 'tool') {
                    const call = m.toolCallId ? callsById.get(m.toolCallId) : null;
                    steps.push({
                        kind: 'tool',
                        rowId: m.gwId,
                        msgId: m.id,
                        name: (call && call.name) || m.toolName || '',
                        arguments: call ? call.arguments : '',
                        result: m.content || ''
                    });
                }
            });
            return steps;
        }

        // 一次布局算一次（vlistLayout 里把缓存扔掉重算）。为什么不做内容级缓存：
        // 「这一轮的思考 / 工具」是挂在消息对象上的，同一句话收尾对齐时会被就地补上
        // reasoning，光看数组有没有换 / 长度变没变根本发现不了，缓存下来就会漏。
        // 一次 O(n) 而已（5000 条也就几毫秒），别为省这点儿把结果搞脏。
        function messagesRounds() {
            if (vlist.rounds) return vlist.rounds;
            vlist.rounds = computeRounds();
            return vlist.rounds;
        }

        function roundAgg(index) {
            const r = messagesRounds();
            const start = r.startOf[index];
            return r.aggByStart.get(start === undefined ? -1 : start) || null;
        }

        // 第十九轮：折叠块（「展开更多 N 步」）挂在**这一轮第一条上屏的正文**上，
        // 这样它显示在整轮的最上面（所有正文之前），不再夹在「说话 → 工具 → 说话」中间。
        // 这一轮没有上屏的 assistant 行（只调了工具就断了）时退回 anchorIndex，
        // 没有 anchor 就是 -1（不画）。
        function roundFlowHost(index) {
            const agg = roundAgg(index);
            if (!agg) return -1;
            return (agg.hostIndex >= 0) ? agg.hostIndex : agg.anchorIndex;
        }

        // 这一轮里**每一条有正文的 assistant 行**都上屏（第十八轮）。
        // 以前只上屏「最后一条有正文的」，前面的正文段被并进折叠里 ——
        // 「说话 → 工具 → 说话」她只看得见最后一句，前面两句得点开「展开更多 N 步」去翻
        // 。现在每一段正文各自一个气泡，屏幕上就是
        // 正文段 / 工具块 / 正文段；工具 / 思考那几步照旧收在折叠里，只是不再吞正文。
        // 正在流的那一条（还没吐字）也上屏，屏幕上才有「正在输出」的光标气泡。
        function isRoundDisplay(index) {
            const m = messages[index];
            if (!m || m.role !== 'assistant') return false;
            if (m.isStreaming) return true;
            if (!(m.content && String(m.content).trim())) return false;
            // 第十九轮：只回一个「·」这种没实质内容的（夜里醒一下）不单独上屏。
            // 判据同 isTrivialAssistantText（一个字符且不是词）；两字以上的正常短句照常显示。
            if (isTrivialAssistantText(m.content)) return false;
            return true;
        }

        // 这一条要不要单独上屏：user 行照旧；一轮里只有「上屏的那条」assistant 显示；
        // tool 行和空正文行（hidden）不单独上屏——它们只进流水账。
        function isRowVisible(index) {
            // pages/blocks.js 只管外壳：块起点 / 进行中标签 / 已折叠的内部行在这里定；
            // 没被块接管的行仍走下面原来那套消息可见性。
            const blockVisibility = vlist.blocks && vlist.blocks.visibility(index);
            if (blockVisibility !== undefined) return blockVisibility;
            return isMessageRowVisible(index);
        }

        // 块展开时传给 blocks.js 的回调按这个判：跳过工具 / 空壳 / 内部消息，
        // 其余仍由 buildMessageRow 原样渲染。
        function isMessageRowVisible(index) {
            // 用 vlistItems()（messages 为空时是那句开场白「在。」），别让开场白被当成隐藏行。
            const m = vlistItems()[index];
            if (!m) return false;
            if (m.isGreeting) return true;
            // 内部消息（定时器 / 压缩交接 / 异步委派完成 / 后台进程 / 状态注入）：只在显示层挡掉。
            // 单独一个标记，别跟「网关空壳行」那套 hidden 混用（那是合并素材，还要进流水账）。
            if (m.internalHidden) return false;
            // 没实质内容的 assistant 消息（「·」）：同一条显示出口，挡掉（数据还在）。
            if (m.trivialHidden) return false;
            if (m.role === 'user') return !m.hidden;
            if (m.role === 'assistant') return isRoundDisplay(index);
            return false;
        }

        // 这一轮的流水账现在该不该展开：她手动点过的按记录；没点过的默认**收起**
        // （外面就干净的一行正文——第八轮第 2 条）。
        // 第十九轮加一条：**直播期间思考链一边来一边长**，所以这一轮正在流、且流里有真思考
        // （reasoning.delta 攒下来的）时默认展开，让「思考链」露在屏幕上；收尾后回默认收起。
        // 她手动点过（flowOpen 有值）就一律按她点的来，别抢。
        function roundFlowOpen(index) {
            const node = messages[index];
            if (!node) return false;
            if (node.flowOpen !== undefined && node.flowOpen !== null) return !!node.flowOpen;
            const agg = roundAgg(index);
            return !!(agg && agg.liveThinking);
        }

        // ── 一轮的流水账：折叠行 + 展开后的每一步（第八轮第 3/4 条）──
        function oneLineSummary(s, max) {
            const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
            if (!t) return '';
            const n = max || 88;
            return t.length > n ? t.slice(0, n) + '…' : t;
        }

        // 正文上方那行「展开更多 N 步」+（展开后）一条流水账。
        // N = 这一轮的行数（含纯工具 / 空正文那几行）——数不对就是有行没接进来。
        function buildRoundFlow(node, index) {
            const agg = roundAgg(index);
            if (!agg) return null;
            const steps = agg.steps || [];
            // 只有正文那一行、没有思考 / 工具：没什么可展开的，不画折叠行（别平白多一行）。
            if (!steps.some(s => s.kind === 'thinking' || s.kind === 'tool')) return null;
            const open = roundFlowOpen(index);
            const displayId = (messages[agg.anchorIndex] || {}).id;

            const wrap = document.createElement('div');
            wrap.className = 'flex flex-col items-start';

            const line = document.createElement('button');
            line.type = 'button';
            line.dataset.roundMore = node.id;
            line.dataset.stepCount = String(steps.length);
            // 折叠态必须**只占一行**（第七轮第 7 条的标准：22–26px）：文字 16px + 上下 3px = 22px。
            line.className = 'flex items-center gap-1 text-mini leading-[16px] text-stone-400 hover:text-stone-600 select-none px-2 py-[3px] rounded-lg bg-stone-50/70 border border-stone-100';
            line.textContent = open ? '收起' : `思考与工具调用(${steps.length})`;   // 步骤折叠栏标题
            line.onclick = () => toggleRoundFlow(node.id);
            wrap.appendChild(line);

            if (open) {
                const list = document.createElement('div');
                list.className = 'mt-1 ml-1 space-y-0.5 border-l-2 border-stone-200 pl-2 max-w-[320px]';
                list.dataset.roundFlow = node.id;
                steps.forEach((step, i) => list.appendChild(buildFlowStep(step, i, displayId)));
                wrap.appendChild(list);
            }
            return wrap;
        }

        // 流水账里的一步：一级行（思考 / 调用工具: 名字 / 我说的话，前面各一颗线描图标）+ 一行灰字摘要。
        // 原来那三个彩色 emoji（🧠/🔧/💬）换成跟页面同一套的线描 SVG（块 P1 · 图标）。
        // 一步「调用工具」的可读名字：工具结果行自己有 name；只有 tool_calls 的 assistant 行
        // 名字挂在 calls 上（一行可能带多个调用，取第一个够看了）。都没有就返回空——
        // 调用处**不写 (未命名)**：那行就显示成「调用工具」。
        function stepToolName(step) {
            if (step.name) return step.name;
            const calls = step.calls || [];
            return (calls[0] && calls[0].name) || '';
        }

        // 一步「调用工具」的参数原文：工具结果行自己有 arguments；只有 tool_calls 的 assistant
        // 行的参数挂在 calls 上。弹面板的「参数」段用它。
        function stepToolArgs(step) {
            if (step.arguments) return step.arguments;
            const calls = step.calls || [];
            return (calls[0] && calls[0].arguments) || '';
        }

        // 第十轮：这一步手里到底有几样东西。思考 / 正文可以同时挂在一条消息上，
        // 面板按这两个判断拼格子（跟工具那两格一个做法），不看 kind 挑一个。
        function stepHasReasoning(step) {
            return !!(step && step.reasoning && String(step.reasoning).trim());
        }
        function stepHasBody(step) {
            return !!(step && step.body && String(step.body).trim());
        }

        const FLOW_STEP_ICON = { thinking: 'Brain', tool: 'Wrench', body: 'MessageCircle' };

        function buildFlowStep(step, i, displayId) {
            const row = document.createElement('div');
            row.dataset.step = String(i);
            row.dataset.stepKind = step.kind;
            if (step.rowId !== undefined && step.rowId !== null) row.dataset.stepRow = String(step.rowId);

            const head = document.createElement('div');
            head.className = 'flex items-center gap-1 text-mini leading-[18px] text-stone-600 cursor-pointer select-none hover:text-stone-900 rounded px-1';
            head.onclick = () => openStepPanel(step);
            let label;
            if (step.kind === 'thinking') label = '思考';
            else if (step.kind === 'tool') {
                const nm = stepToolName(step);
                label = nm ? `调用工具: ${nm}` : '调用工具';
            }
            else if (step.kind === 'body') label = '我说的话';
            else label = '⋯ 这一步没有正文';
            // 图标是 SVG（没有字），所以这一行的 textContent 就是标题本身。
            const icon = FLOW_STEP_ICON[step.kind];
            if (icon) head.innerHTML = iconSvg(icon, 13, 'shrink-0 text-stone-400');
            const labelEl = document.createElement('span');
            labelEl.textContent = label;
            head.appendChild(labelEl);
            row.appendChild(head);

            // 灰字、缩进一行的摘要（可能不止一行）：
            //   · 第十九轮起，**思考那一步的灰字显示思考链本身**（直播期间 `reasoning.delta`
            //     攒下来的那份 / 收尾后网关 `reasoning_content` 那份），所以「边写边出」——
            //     直播时这一行就是思考链在长。思考 + 正文挂同一条时，正文再单独占一行
            //     （跟面板那两格一个口径）。
            //   · 工具挂结果摘要（结果没回来时拿参数原文顶上）。
            const subs = [];
            if (step.kind === 'thinking') {
                const thinkText = oneLineSummary(step.reasoning);
                if (thinkText) subs.push({ text: thinkText, live: !!step.isStreaming });
                if (step.body) {
                    const bodyText = oneLineSummary(step.body);
                    const isThis = step.msgId === displayId;
                    if (bodyText || isThis) {
                        subs.push({ text: bodyText + (isThis ? (bodyText ? ' ' : '') + '（这条就是上面显示的那条）' : '') });
                    }
                }
            } else if (step.kind === 'tool') {
                // 结果还没回来时，拿参数原文当摘要（那一行就不再是光秃秃一个标题）。
                const d = oneLineSummary(step.result) || oneLineSummary(stepToolArgs(step));
                if (d) subs.push({ text: d });
            } else if (step.kind === 'body') {
                const bodyText = oneLineSummary(step.body);
                const isThis = step.msgId === displayId;
                if (bodyText || isThis) {
                    subs.push({ text: bodyText + (isThis ? (bodyText ? ' ' : '') + '（这条就是上面显示的那条）' : '') });
                }
            }
            subs.forEach(info => {
                const sub = document.createElement('div');
                sub.className = 'pl-5 text-tiny leading-[14px] text-stone-400 truncate';
                // 直播期间的思考行：标上消息 id，paintStreamingBubble 靠它就地更新（边写边长）。
                if (info.live && step.msgId) sub.dataset.liveThinking = step.msgId;
                sub.textContent = info.text;
                row.appendChild(sub);
            });
            return row;
        }

        // 折叠行此刻对应的那个按钮（虚拟滚动只画视口附近那几条，没画出来就返回 null）。
        function roundMoreBtnAt(index) {
            const el = vlist.indices.get(index);
            return el ? el.querySelector('[data-round-more]') : null;
        }

        // 重绘后把这一步折叠行摆回它在视口里的**原位置**：变的是它下面的内容，不是它的位置。
        // 为什么：贴底时展开会按「谁在底部谁继续贴底」把滚动条
        // 又往下推（实测 scrollTop 7115→7517），结果被点的这行「收起」被顶到页头后面
        // （视口 y=9，elementFromPoint 命中 HEADER），用户再也点不回去。这里的补偿就是治它。
        function restoreRoundMorePosition(index, anchor) {
            const container = document.getElementById('chat-messages');
            if (!container) return;
            // 按钮在「内容坐标」里的位置 = 行偏移 + 按钮相对行顶的偏移；这一行上面的东西没动，
            // 所以那个相对偏移（anchor.inRow）是稳的，直接拿它算新的 scrollTop。
            const target = (vlist.offsets[index] || 0) + anchor.inRow - anchor.viewTop;
            if (Math.abs(target - container.scrollTop) > 0.5) {
                container.scrollTop = Math.max(0, target);   // 超出底部由浏览器自己夹住
            }
            keepRoundMoreInView(index);
        }

        // 第二次补偿用的锚：复用第一次那份内容坐标就行（同一行、上面的东西没动），
        // 只有在按钮已经不在画出来的窗口里（被虚拟滚动回收）时才重新读一次它的位置——
        // 那种情况下锚里的 viewTop 反而是老的，得按当前 scrollTop 重算。
        function restoreRoundMoreAnchor(index, anchor) {
            const container = document.getElementById('chat-messages');
            const btn = roundMoreBtnAt(index);
            if (!container || !btn || typeof btn.getBoundingClientRect !== 'function') return anchor;
            const rect = btn.getBoundingClientRect();
            if (!rect.height && !rect.width) return anchor;   // 没排版（rect 全 0）：那个 0 不可信
            const viewTop = rect.top;
            return { viewTop: viewTop, inRow: (container.scrollTop + viewTop) - (vlist.offsets[index] || 0) };
        }

        // 兜底（任务书第 1 条第 3 款）：万一它还是被顶到页头 / 输入框那两条边外，
        // 就再拽一点回来——**只要它在屏上就必须点得到**。
        // jsdom 没有排版（rect 全是 0），量不到就什么都不做。
        function keepRoundMoreInView(index) {
            const container = document.getElementById('chat-messages');
            const btn = roundMoreBtnAt(index);
            if (!container || !btn || typeof btn.getBoundingClientRect !== 'function') return;
            const rect = btn.getBoundingClientRect();
            if (!rect.height && !rect.width) return;
            const bar = container.getBoundingClientRect();
            const margin = 4;
            if (rect.top < bar.top + margin) {
                container.scrollTop = Math.max(0, container.scrollTop - (bar.top + margin - rect.top));
            } else if (rect.bottom > bar.bottom - margin) {
                container.scrollTop += (rect.bottom - (bar.bottom - margin));
            }
        }

        function toggleRoundFlow(msgId) {
            const node = findMessage(msgId);
            if (!node) return;
            const index = messages.indexOf(node);
            const container = document.getElementById('chat-messages');
            // 只在**贴底**那一档补偿滚动：不贴底时本来就 Δ0（第八轮验过，不许回退）。
            let anchor = null;
            if (container && isNearBottom(container)) {
                const btn = roundMoreBtnAt(index);
                if (btn) {
                    const viewTop = btn.getBoundingClientRect().top;
                    anchor = { viewTop: viewTop, inRow: (container.scrollTop + viewTop) - (vlist.offsets[index] || 0) };
                }
            }
            // 状态挂在消息对象上（虚拟滚动回收 DOM 也不丢，跟第六轮那条一个道理）。
            node.flowOpen = !roundFlowOpen(index);
            renderMessages();
            if (anchor) {
                restoreRoundMorePosition(index, anchor);
                // 再补一次。
                // renderMessages() 是同步的，它回来那一刻**新展开的流水账还没排版完**——
                // 那行的实高没量到，vlist.offsets 还是按折叠态的估算（ROUND_FLOW_ONE_LINE）
                // 算的，上面这句补出来的位置就是错的。等下一帧排版落定、高度量进 vlist 之后
                // 再补一次才落回真位置。第二次点开不跳，是因为那时高度已经缓存好了——同一根因。
                // anchor 是内容坐标（行偏移 + 按钮相对行顶的偏移 - 视口位置），不随 scrollTop 变，
                // 这一行上面的东西也没动，所以直接复用；万一这一帧按钮被回收了，就按行的新偏移
                // 重新读一次它的位置再算（见 restoreRoundMoreAnchor）。
                const again = () => restoreRoundMorePosition(index, restoreRoundMoreAnchor(index, anchor));
                if (typeof requestAnimationFrame === 'function') {
                    requestAnimationFrame(again);   // 排版稳了再补；后台标签页不跑也无所谓，上面那次已经补过了
                } else {
                    setTimeout(again, 0);
                }
            } else keepRoundMoreInView(index);   // 没补偿也兜个底：别让它停在可视区外
        }

        // ── 底部弹出面板：点开某一步看原文（第八轮第 5 条）──
        // 不是行内展开；fixed 覆盖层，面板自己滚，**不把外面的对话推走**。
        // 参数用等宽字体显示 JSON 原文，结果 / 思考 / 正文显示原文（不做整理）。
        function closeStepPanel() {
            const el = document.getElementById('round-step-panel');
            if (el) el.remove();
        }

        function panelSection(label, text, mono) {
            const sec = document.createElement('div');
            sec.dataset.panelSection = label;
            const h = document.createElement('div');
            h.className = 'text-tiny uppercase tracking-wider text-stone-400 mb-1';
            h.textContent = label;
            const pre = document.createElement('pre');
            pre.className = `whitespace-pre-wrap break-words rounded-lg p-2.5 bg-stone-50 text-stone-700 text-note leading-relaxed ${mono ? 'font-mono' : ''}`;
            pre.textContent = (text === undefined || text === null || text === '') ? '(无)' : String(text);
            sec.appendChild(h);
            sec.appendChild(pre);
            return sec;
        }

        function openStepPanel(step) {
            closeStepPanel();
            const overlay = document.createElement('div');
            overlay.id = 'round-step-panel';
            overlay.dataset.stepPanel = '1';
            overlay.className = 'fixed inset-0 z-[140] flex flex-col justify-end';

            const backdrop = document.createElement('div');
            backdrop.className = 'absolute inset-0 bg-stone-900/30';
            backdrop.dataset.stepPanelBackdrop = '1';
            backdrop.onclick = closeStepPanel;
            overlay.appendChild(backdrop);

            const panel = document.createElement('div');
            panel.className = 'relative bg-white rounded-t-2xl shadow-2xl border-t border-stone-100 max-h-[72vh] flex flex-col';
            panel.dataset.stepPanelBody = '1';

            const header = document.createElement('div');
            header.className = 'flex items-center justify-between px-4 py-3 border-b border-stone-100 shrink-0';
            const title = document.createElement('div');
            title.className = 'text-sm font-medium text-stone-700 truncate';
            const toolNm = step.kind === 'tool' ? stepToolName(step) : '';
            title.textContent = step.kind === 'tool'
                ? (toolNm ? `调用工具: ${toolNm}` : '调用工具')
                : (step.kind === 'thinking'
                    ? (stepHasBody(step) ? '思考 + 我说的话' : '思考')
                    : '我说的话');
            const close = document.createElement('button');
            close.type = 'button';
            close.dataset.stepPanelClose = '1';
            close.className = 'text-stone-400 hover:text-stone-600 text-lg leading-none px-2 py-1';
            close.textContent = '✕';
            close.onclick = closeStepPanel;
            header.appendChild(title);
            header.appendChild(close);
            panel.appendChild(header);

            // 面板自己滚：长内容（JSON / 报错原文）在这层里滚，不推外面的对话。
            const body = document.createElement('div');
            body.className = 'overflow-y-auto overscroll-contain px-4 py-3 space-y-3';
            body.dataset.stepPanelScroll = '1';
            if (step.kind === 'tool') {
                body.appendChild(panelSection('参数', stepToolArgs(step), true));
                body.appendChild(panelSection('结果', step.result, false));
            } else {
                // 第十轮：思考 + 正文常常挂在同一条消息上（「想完了接着说」那一下）。
                // 有哪样摆哪样，跟工具那两格（参数／结果）一模一样的做法——别只挑第一样，
                // 那样点进来就只有思考、没有那条正文。
                const hasReasoning = stepHasReasoning(step);
                const hasBody = stepHasBody(step);
                if (hasReasoning) body.appendChild(panelSection('思考', step.reasoning, false));
                if (hasBody) body.appendChild(panelSection('我说的话', step.body, false));
                if (!hasReasoning && !hasBody) body.appendChild(panelSection('我说的话', step.body, false));
            }
            panel.appendChild(body);
            overlay.appendChild(panel);
            document.body.appendChild(overlay);
        }

        // ╔══ 块：R7 · 主房间 · 消息列表（渲染）═════════════════════════════════════════════
        // ║ 管什么：把 messages 画成屏幕上的那一列 —— 虚拟滚动、流式时只重画一条、图撑高后补位、渲染出口预处理；
        // ║         每一条长什么样在后面「块：R7（续）」buildMessageRow 里挑。
        // ║ 入口：renderMessages()（谁改了 messages 谁调它）。
        // ║ 依赖：公共件 P1（BUBBLE / 头像）、P2 正文排版、P3 时间戳、P4 语音条、P5 表情包；R6 一轮。
        // ╚══════════════════════════════════════════════════════════════════════════════════
        // --- 渲染消息（任务 2：线性时间线）---
        // 滚动位置的处理（验收 1、2）：
        //   默认「谁在底部谁就继续贴着底部」——往上翻历史时重绘不会把人拽回底部；
        //   toBottom:true 明确贴底——自己刚发了消息、刚换了会话时用。
        // 任务 6：长历史改虚拟滚动 —— 只画视口里那几十条，一万多条也不会把 DOM 撑爆。
        // 真凶不是数据量（一年约 12MB，内存毫无压力），是把 12,000 条全塞进 DOM。
        const VLIST_GAP = 24;        // 条与条之间的空档（原来是容器上的 space-y-6）
        const VLIST_PAD = 24;        // 上下留白（原来是容器上的 p-6）
        const VLIST_OVERSCAN = 600;  // 视口上下各多画这么多像素，滚动时不容易看见白
        // 一轮的折叠行就是**一行**（第七轮第 7 条的标准：22–26px）。
        // 估算里按这个算，不然折叠态还按老那样（53px）估，总高度虚高。
        const ROUND_FLOW_ONE_LINE = 24;
        // 估算校准：估算值系统性偏小 —— 验证方在真会话 + 真 Chromium 上量的，
        // 9 条抽样「真实 = 估算 × 1.147」、5000 条抽样 × 1.196，后果是滚动条比实际短、
        // 没量过的行位置轻微漂移（白屏倒是 0，所以这事儿不紧急）。
        // 与其写死一个拍脑袋的系数（那个 1.147 是别人的浏览器、别人的字号量出来的，
        // 换个窗口宽度就不对），不如让页面拿「已经量到的那些行」自己算：
        // 真实 ÷ 估算 的中位数。量到 VLIST_CALIB_MIN_SAMPLES 行以上才敢用。
        // 已经量过的行本来就吃实测值（vlist.heights），这里只管**还没量到**的那些。
        const VLIST_CALIB_MIN_SAMPLES = 5;
        const VLIST_CALIB_MIN = 0.7;   // 护栏：别让一两行离谱的测量把全局拉飞
        const VLIST_CALIB_MAX = 2.5;
        let vlistCalib = { ratio: 1, samples: [] };
        let vlist = {
            heights: new Map(),  // 消息 id -> 实测高度（量不到的先用估算，例如 jsdom 里没有排版）
            offsets: [0],        // 前缀和：第 i 条从多少 px 开始
            total: 0,
            indices: new Map(),  // index -> 已经画出来的那个 DOM
            rounds: null,        // 第七轮第 5 条：一轮的边界 + 合并内容（见 computeRounds），按 messages 缓存
            blocks: null         // pages/blocks.js 给的块分组；渲染 / 高度 / 可见性都读这一份
        };

        // 空会话那句开场白不是网关记录，单独摆，不进 messages
        function vlistItems() {
            return messages.length ? messages : [greetingMessage()];
        }

        function vlistInner() {
            return document.getElementById('chat-scroll-inner');
        }

        // 没量过的行先按内容估一个高度。估得不准没关系——量到真的会自己纠正。
        function vlistEstimate(msg, index) {
            if (vlist.blocks) {
                const block = vlist.blocks.cardAt(index);
                if (block) return vlist.blocks.estimate(block);
            }
            if (msg.isGreeting) return 60;
            if (msg.isSticker) return 150;
            if (msg.isImage) return 250;
            // 第 20 轮：语音气泡 96（一个 <audio controls> + 可能一句话）。
            // 第 21 轮：同时带正文和语音的那条拆成**两个气泡**（正文 + 播放条），这一行比 96 高，
            // 估高得把正文也算进去 —— 不然没量到的行按 96 估、总高偏小、滚动条位置漂。
            // ⚠️ 只带语音的还是 96，那个数没动。
            if (msg.isAudio) {
                const bodyText = audioBodyCaption(msg);
                if (!bodyText) return 96;
                return 96 + 30 + Math.max(20, Math.ceil(bodyText.length / 20) * 20);
            }
            if (msg.isFile) return 210;
            if (!isRowVisible(index)) return 0;   // 不单独上屏的行（tool / 空正文）不占高
            // 气泡内边距 14 + 时间那一行 18（字 14 + 跟气泡的间距）。起时间一轮只有一个（挂在这一轮第一条上屏的
            // 回复上面；还没回复的那一轮挂在她那句下面），其余气泡下面没有那一行了，别再按每条都有估。
            let h = 14;
            if (rowHasStampLine(msg, index)) h += 18;
            if (startsNewDay(index)) h += 26;
            // 正文按空行拆成多个气泡：每段各算（每个气泡多出内边距 + 气泡间距）
            splitBodyParagraphs(msg.content || '').forEach((para, i) => {
                h += Math.max(20, Math.ceil(para.length / 20) * 20) + (i ? 28 : 0);
            });
            // 第八轮：折叠行（一行）+ 展开后的流水账，都算在「这一轮上屏的那条」身上。
            // 第十九轮：一轮可能有好几条正文段上屏，折叠行只在**这一轮第一条上屏的正文**
            // （roundFlowHost）上，别给每一段都算一行折叠行的高度（那会把估算撑高、位置估歪）。
            if (msg.role === 'assistant' && isRoundDisplay(index)) {
                const agg = roundAgg(index);
                if (agg && roundFlowHost(index) === index && (agg.hasThinking || agg.hasTool)) {
                    h += ROUND_FLOW_ONE_LINE;
                    if (roundFlowOpen(index)) h += estimateRoundFlowHeight(agg);
                }
            }
            return h;
        }

        // 这一行带不带「时间 / 送达状态」那一行（跟 buildMessageRow 里画的口径一致）
        function rowHasStampLine(msg, index) {
            if (msg.role === 'assistant') return isRoundDisplay(index) && roundFlowHost(index) === index;
            if (msg.role === 'user') {
                return roundFlowHost(index) < 0 || ['queued', 'sending', 'failed'].includes(msg.queueState);
            }
            return false;
        }

        // 展开后的流水账估高：每步一级行 18px，有灰字摘要再 +14px。估算而已，量到会自己纠正。
        function estimateRoundFlowHeight(agg) {
            let h = 6;
            (agg.steps || []).forEach(s => {
                h += 18;
                if (s.kind === 'tool' || s.kind === 'body' || (s.kind === 'thinking' && s.body)) h += 14;
            });
            return Math.min(600, h);
        }

        // 记一次「这条估算 vs 实测」，重算中位数。返回 true 表示校准值变了（总高度得重算）。
        // 注意样本里用的是**没校准的**估算（vlistEstimate），不然校准自己会追着自己跑。
        function vlistNoteCalibration(estimate, measured) {
            if (!(estimate > 0) || !(measured > 0)) return false;
            vlistCalib.samples.push(measured / estimate);
            if (vlistCalib.samples.length > 300) vlistCalib.samples.shift();
            if (vlistCalib.samples.length < VLIST_CALIB_MIN_SAMPLES) return false;
            const sorted = vlistCalib.samples.slice().sort((a, b) => a - b);
            const mid = sorted.length >> 1;
            const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
            const next = Math.min(VLIST_CALIB_MAX, Math.max(VLIST_CALIB_MIN, median));
            if (Math.abs(next - vlistCalib.ratio) < 0.001) return false;
            vlistCalib.ratio = next;
            return true;
        }

        // 没量到的行：估算 × 校准值。表情/图片/文件/开场白那几种是固定尺寸（估算里就是
        // 一个常数），别跟着缩放，不然越校越偏。
        function vlistRowHeight(msg, index) {
            const measured = vlist.heights.get(msg.id);
            if (typeof measured === 'number' && measured > 0) return measured;
            const est = vlistEstimate(msg, index);
            if (msg.isGreeting || msg.isSticker || msg.isImage || msg.isAudio || msg.isFile) return est;
            return Math.max(20, Math.round(est * vlistCalib.ratio));
        }

        function vlistLayout() {
            const items = vlistItems();
            // 主对话只在这里把消息交给 blocks.js。它负责标记、折叠、摘要和卡片外壳；
            // 这里仍按原数组下标做虚拟滚动，块内消息不会离开 messages。
            vlist.blocks = null;
            if (globalThis.Blocks) {
                const blockSessionId = hermesSessionId;
                vlist.blocks = globalThis.Blocks.group(messages, {
                    sessionId: blockSessionId,
                    onUpdate: () => {
                        if (hermesSessionId === blockSessionId) renderMessages();
                    }
                });
            }
            // 先把「一轮」的边界 / 合并内容重算一遍（估算和渲染都靠它）。每次布局一次 O(n)。
            vlist.rounds = null;
            messagesRounds();
            // 哪些行要单独上屏（一轮里只有「上屏的那条」assistant + user 行）。
            // 不上屏的行（tool / 空正文）留在 items 里占着同一下标，但 0 高、也不占条间空档。
            const visible = items.map((_, i) => isRowVisible(i));
            const nextVisible = new Array(items.length).fill(false);
            let seenVisible = false;
            for (let i = items.length - 1; i >= 0; i--) {
                nextVisible[i] = seenVisible;
                if (visible[i]) seenVisible = true;
            }
            const offsets = new Array(items.length + 1);
            let y = VLIST_PAD;
            for (let i = 0; i < items.length; i++) {
                offsets[i] = y;
                if (!visible[i]) continue;
                y += vlistRowHeight(items[i], i);
                if (nextVisible[i]) y += VLIST_GAP;
            }
            offsets[items.length] = y;
            vlist.offsets = offsets;
            vlist.total = y + VLIST_PAD;
            const inner = vlistInner();
            if (inner) inner.style.height = Math.max(0, Math.round(vlist.total)) + 'px';
        }

        // 二分找「y 这个位置落在哪一条上」
        function vlistIndexAt(y) {
            const offsets = vlist.offsets;
            const n = offsets.length - 1;
            if (n <= 0) return 0;
            if (y <= offsets[0]) return 0;
            if (y >= offsets[n]) return n - 1;
            let lo = 0;
            let hi = n - 1;
            while (lo < hi) {
                const mid = (lo + hi + 1) >> 1;
                if (offsets[mid] <= y) lo = mid;
                else hi = mid - 1;
            }
            return lo;
        }

        function vlistRange() {
            const container = document.getElementById('chat-messages');
            const n = vlist.offsets.length - 1;
            if (!container || n <= 0) return { start: 0, end: 0 };
            const viewH = container.clientHeight || 600;
            const top = Math.max(0, container.scrollTop - VLIST_OVERSCAN);
            const bottom = container.scrollTop + viewH + VLIST_OVERSCAN;
            let start = vlistIndexAt(top);
            // 隐藏行不画：把窗口两边都挪到「能上屏」的行上，免得夹在隐藏行中间什么都画不出。
            while (start > 0 && !isRowVisible(start)) start--;
            if (!isRowVisible(start)) {
                let f = start;
                while (f < n && !isRowVisible(f)) f++;
                start = f;
            }
            let end = vlistIndexAt(bottom) + 1;
            while (end < n && !isRowVisible(end - 1)) end++;
            if (end <= start) end = start + 1;
            return { start: start, end: Math.min(n, end) };
        }

        // 量已经画出来的那些行（estimate → 真高度）。返回 true 表示总高度得重算。
        function vlistMeasure(items) {
            let changed = false;
            vlist.indices.forEach((el, index) => {
                const msg = items[index];
                if (!msg) return;
                const h = Math.round(el.offsetHeight || 0);
                if (h <= 0) return;   // 量不到（没有排版引擎）就先留着估算值
                const prev = vlist.heights.get(msg.id);
                if (prev === undefined || Math.abs(prev - h) > 1) {
                    vlist.heights.set(msg.id, h);
                    // 顺手拿这条（估算 vs 实测）更新全局校准值；校准变了 = 没量到的那些行高度变了
                    vlistNoteCalibration(vlistEstimate(msg, index), h);
                    changed = true;
                }
            });
            return changed;
        }

        function vlistApplyOffsets() {
            vlist.indices.forEach((el, index) => {
                if (vlist.offsets[index] === undefined) return;
                el.style.top = vlist.offsets[index] + 'px';
            });
        }

        // 记下视口最上面那条（和它离视口顶多远）：插进更早的一页、或者估的高度被纠正之后，
        // 按它把位置摆回原样，眼前的东西不会跳。
        function vlistCaptureAnchor() {
            const container = document.getElementById('chat-messages');
            if (!container) return null;
            const items = vlistItems();
            const viewH = container.clientHeight || 600;
            let bestIndex = -1;
            let bestRel = Infinity;
            let fallbackIndex = -1;
            let fallbackRel = -Infinity;
            vlist.indices.forEach((el, index) => {
                const rel = (vlist.offsets[index] || 0) - container.scrollTop;
                // 只认视口附近的：不然「刚才在底部、现在滚到顶」会拿底部那条当锚，
                // 把滚动位置硬拽回去（实测踩到：滚到顶之后 scrollTop 自己变成 244）
                if (rel > viewH || rel < -viewH) return;
                if (rel >= 0 && rel < bestRel) {
                    bestRel = rel;
                    bestIndex = index;
                } else if (rel < 0 && rel > fallbackRel) {
                    fallbackRel = rel;
                    fallbackIndex = index;
                }
            });
            if (bestIndex < 0 && fallbackIndex >= 0) {
                bestIndex = fallbackIndex;
                bestRel = fallbackRel;
            }
            if (bestIndex < 0 || !Number.isFinite(bestRel)) return null;
            return { index: bestIndex, rel: bestRel, id: (items[bestIndex] || {}).id };
        }

        function vlistRestoreAnchor(anchor) {
            const container = document.getElementById('chat-messages');
            if (!container || !anchor) return;
            let index = anchor.index;
            if (anchor.id) {
                const found = vlistItems().findIndex(m => m.id === anchor.id);
                if (found >= 0) index = found;   // 前面插了新页：按 id 找回来
            }
            const target = (vlist.offsets[index] || 0) - anchor.rel;
            vlistWriteScrollTop(target);
        }

        function vlistClear() {
            vlist.indices.forEach(el => el.remove());
            vlist.indices.clear();
        }

        // ── 图加载完 → 那一行被撑高 → 总高变长（第十六轮补丁）──────────────────────────
        //
        // ⚠️ **判据要取在图撑开之前那一刻。** 第十六轮那个改动是在图 decode 完之后**现问**
        //    `chatDistanceFromBottom() <= 80`，可那一刻图已经把这一行撑高、总高（scrollHeight /
        //    vlist.total）已经长上去了，距离变成几十上百像素（真机实测 175px > 80）→ 判成
        //    「她不在底部」→ 贴底那条永远回不去。问题不是没写这个功能，是**问的时机不对**。
        //
        // 所以改成：图**开始加载**那一刻，先把当时「她贴不贴底 + 滚在哪」记下来（那一刻图还没
        // decode，vlist.total / scrollTop 都还是撑开之前的）；等 decode 完、这一行按实测高度重排
        // 之后，**只有**记下来的状态是「本来贴底 且 她没往上翻」才强制贴回底。
        // ⚠️ 本来就没贴底（她在往上翻历史）时一个字都不动 —— 修的就是这条。
        // ⚠️（第十六轮补丁 2）那个「她滚在哪」的锚点，必须取**这趟渲染落定之后**她实际到的位置，
        //    不能取渲染开工前的位置：她发图前在上翻时，一旦 `stickBottom:true` 把她带到新底，
        //    开工前那个位置还停在上面（比新底高一截）——拿它当基准，她解码期间往上翻就永远
        //    「不算往上翻」→ 被拽回底。改成贴底之后的新底，她只要往上翻一点就认得出来。
        //
        // 一条消息可能带好几张图：计数器累计「还有几张在路上」，**每张落定都按那个状态贴一次**
        // ——不然第一张贴回底、第二张又把它撑开，最后停不到底。重排 + 贴底仍走 那条
        // 老路（同一个 vlistRender，同步重排 + 下一帧锚定补偿都还在），跟它对齐，不另开测量时机。
        const IMAGE_STICK_SLACK = 80;      // 和 isNearBottom 同一个 slack
        let imageLoadsInFlight = 0;        // 还在路上的图有几张（一条消息可能好几张）
        let imageLoadWasSticking = false;  // 图撑开之前那一瞬她贴不贴底
        let imageLoadAnchorTop = 0;        // 我们把她摆到的那个位置（判她有没有往上翻）
        let imageUserScrolledUp = false;   // 这批图加载期间她自己把滚动条往上拨过吗
        // 最近一次「我们自己」写进 #chat-messages.scrollTop 的值 —— scroll 事件里拿它区分
        // 「她自己滚的」和「我们摆的位置」：重排时的锚定补偿也会写 scrollTop（实测能差几个
        // 像素），不能把那几下当成她在上翻（第十六轮补丁 2 的 RC 时序就是这么被打偏的）。
        let vlistOwnScrollTop = null;
        // vlistRender 每次开工前那一刻的快照（图撑开判定全用它，别在图 decode 之后再问）。
        let vlistPreRender = { atBottom: false, scrollTop: 0 };

        // 我们自己写滚动位置（贴底 / 锚定补偿）都走这儿，顺手记下写了多少。
        function vlistWriteScrollTop(top) {
            const container = document.getElementById('chat-messages');
            if (!container) return;
            const clamped = Math.max(0, top);
            if (Math.abs(container.scrollTop - clamped) > 0.5) container.scrollTop = clamped;
            vlistOwnScrollTop = container.scrollTop;   // 读回来（浏览器会夹到合法范围）
        }

        // 把一个 <img> 接上「解码完按实测高度重排」那条路；同一个元素只挂一次。
        function watchImageLoad(img, msgId) {
            if (!img || img.__appImgWatch) return;
            img.__appImgWatch = true;
            if (img.complete) return;   // 已经解码 / 从缓存来的：不欠这一次重排
            noteImageStart();
            const done = () => imageSettled(msgId);
            img.addEventListener('load', done, { once: true });
            img.addEventListener('error', done, { once: true });
        }

        function noteImageStart() {
            // 只有「从没图在路上」变成「有图在路上」那一刻才记：那一刻的 scrollTop / 总高还没被图撑开。
            // ⚠️ 锚点取「此刻容器实际滚到哪」（图新建的时候这趟渲染该贴底已经贴过了，所以这就是
            //    落定之后的新底），不是 vlistPreRender 那个开工前的旧位置。
            if (imageLoadsInFlight === 0) {
                imageLoadWasSticking = vlistPreRender.atBottom;
                imageLoadAnchorTop = imageScrollTopNow();
                imageUserScrolledUp = false;
            }
            imageLoadsInFlight++;
        }

        // 此刻容器实际滚到哪（贴底的话就是新底；她翻上去的话就是她那个位置）。
        function imageScrollTopNow() {
            const container = document.getElementById('chat-messages');
            return container ? container.scrollTop : 0;
        }

        // 「这批图加载期间她有没有自己往上翻」——只看她**手动的**那部分。
        // 位置还停在我们上一次摆的地方（差 ≤2px）就当我们摆的，不算她翻；只有真的滚到
        // 我们摆的那个位置**上面**了才算。scroll 事件里先记，落定那一刻再兜一次。
        function imageUserPulledUp(container) {
            if (imageUserScrolledUp) return true;
            if (!container) return false;
            const movedByUs = vlistOwnScrollTop !== null
                && Math.abs(container.scrollTop - vlistOwnScrollTop) <= 2;
            return !movedByUs && container.scrollTop < imageLoadAnchorTop - 2;
        }

        function imageSettled(msgId) {
            const container = document.getElementById('chat-messages');
            if (imageLoadsInFlight > 0) imageLoadsInFlight--;
            const allSettled = imageLoadsInFlight === 0;
            // 她在这一批图加载期间往上翻过吗？翻过就别把她拽回底。
            const scrolledUp = imageUserPulledUp(container);
            // 每张图落定都按「撑开之前」的状态决定贴不贴：一条消息好几张图时，第一张贴回底之后
            // 第二张又把它撑开——所以不能只贴一次，得有图在路上就一直贴着（计数器就是干这个的）。
            const stick = imageLoadWasSticking && !scrolledUp;
            if (allSettled) {
                imageLoadWasSticking = false;
                imageLoadAnchorTop = 0;
                imageUserScrolledUp = false;
            }
            vlist.heights.delete(msgId);   // 这一条高度变了，扔掉实测值，按实测重新排
            vlistRender({ stickBottom: stick });
        }

        // 把窗口里该有的画出来、窗口外的撤掉
        function vlistFill(items, range) {
            const inner = vlistInner();
            if (!inner) return 0;
            vlist.indices.forEach((el, index) => {
                if (index < range.start || index >= range.end || index >= items.length) {
                    el.remove();
                    vlist.indices.delete(index);
                }
            });

            const frag = document.createDocumentFragment();
            let added = 0;
            for (let i = range.start; i < range.end; i++) {
                if (vlist.indices.has(i)) continue;
                if (!isRowVisible(i)) continue;   // 不单独上屏的行（tool / 空正文）跳过
                const block = vlist.blocks && vlist.blocks.cardAt(i);
                let el;
                if (block) {
                    el = document.createElement('div');
                    vlist.blocks.render(el, block, (message, index) => {
                        if (!isMessageRowVisible(index)) return null;
                        return buildMessageRow(vlist.blocks.stripMessage(message), index);
                    }, {
                        onToggle: (next, item) => {
                            vlist.blocks.toggle(item, next);
                            vlist.heights.delete((items[i] || {}).id);
                            // 卡片已经在窗口里，普通 vlistRender 会复用旧 DOM；这里必须重建，
                            // 才能把新展开 / 收起的块内消息挂进去。
                            vlistRender({ rebuild: true, stickBottom: false });
                        }
                    });
                } else {
                    const message = vlist.blocks ? vlist.blocks.stripMessage(items[i]) : items[i];
                    el = buildMessageRow(message, i);
                }
                el.dataset.rowIndex = String(i);
                el.style.position = 'absolute';
                el.style.left = '0';
                el.style.right = '0';
                el.style.top = vlist.offsets[i] + 'px';
                vlist.indices.set(i, el);
                frag.appendChild(el);
                added++;
            }
            if (added) inner.appendChild(frag);
            return added;
        }

        function vlistScrollToBottom() {
            const container = document.getElementById('chat-messages');
            if (!container) return;
            const viewH = container.clientHeight || 600;
            vlistWriteScrollTop(Math.max(0, vlist.total - viewH));
        }

        // 只画视口这一段。rebuild=true 表示内容变了（或换了会话），先全部撤掉重画。
        function vlistRender(options = {}) {
            const container = document.getElementById('chat-messages');
            const inner = vlistInner();
            if (!container || !inner) return null;
            // 开工前先把「她此刻贴不贴底、滚在哪」记下来 —— 这是这一趟新建的行里那些图
            // 「撑开之前」的状态（图一 decode 总高就变了，之后再问就不准了，见 imageSettled）。
            vlistPreRender = {
                atBottom: options.stickBottom === true
                    ? true
                    : (options.stickBottom === false ? false : chatDistanceFromBottom() <= IMAGE_STICK_SLACK),
                scrollTop: container.scrollTop
            };
            if (options.rebuild) vlistClear();

            const items = vlistItems();
            vlistLayout();
            // 贴底这件事必须**在算窗口之前**做：不然会先按 scrollTop=0 画顶部那截，
            // 再把滚动条甩到底，屏幕上就停在上面那几条上了（实测踩到）。
            if (options.stickBottom) vlistScrollToBottom();
            // 「平滑回到底」那半秒里别锚定：vlistRestoreAnchor 会往 scrollTop 里写值，
            // 一写就把浏览器正在跑的平滑滚动掐掉（屏幕上看着像点了没反应）。
            const anchor = (options.stickBottom || vlistSmoothScroll) ? null : vlistCaptureAnchor();
            let range = vlistRange();

            let added = vlistFill(items, range);
            if (vlistMeasure(items)) {
                vlistLayout();
                vlistApplyOffsets();
                if (options.stickBottom) vlistScrollToBottom();
                // 高度纠正之后窗口可能要挪一格，再补一次
                range = vlistRange();
                added += vlistFill(items, range);
            }

            if (options.stickBottom) vlistScrollToBottom();
            else if (!vlistSmoothScroll) vlistRestoreAnchor(anchor);
            // 图还在路上、这趟又把她贴回底了：锚点跟到**这趟落定之后**的新底，别停在开工前那个
            // 旧位置（她发图前在上翻时就靠这个把「她往上翻了」认出来，见 noteImageStart / imageSettled）。
            if (options.stickBottom && imageLoadsInFlight > 0) imageLoadAnchorTop = container.scrollTop;
            updateBottomButton();   // 第九轮第 3 条：离底部多远决定那个按钮露不露脸
            return { start: range.start, end: range.end, added: added };
        }

        // ── 渲染出口要干的事（第十四轮）──────────────────────────────────────────
        //
        // 屏幕上每一条消息在画出来之前都过这里。它是**加法，不放数据里**：
        //   · 内部消息（定时器 / 压缩交接 / 异步委派完成 / 后台进程 / 状态注入）在显示层挡掉；
        //   · 正文里的 [表情:名字] 就地拆成「文字 + 图 + 文字」（可能不止一个、可能在中间）；
        //   · 她发过的图，网关库里只有 `[screenshot]` 那行 —— 本地留了一份就贴回来。
        //
        // ⚠️ 这份内部消息清单要和 files-server.py（服务器侧那份，搜索 / 中转用）保持一致
        //    —— 加新类型时两处一起改。
        const INTERNAL_MESSAGE_PREFIXES = [
            '【定时器 · 不是你发来的】',
            '[CONTEXT COMPACTION',
            '[ASYNC DELEGATION BATCH COMPLETE',
            '【状态·此刻｜环境参考'
        ];
        // 第 4 类判据要严：光看 `[IMPORTANT:` 会误伤，必须同一段里带上 background process。
        // 真网关写的是大写开头的 `Background process`，所以按大小写不敏感比。
        const INTERNAL_IMPORTANT_MARKER = '[IMPORTANT:';
        const INTERNAL_IMPORTANT_NEEDLE = 'background process';

        function isInternalMessageText(text) {
            if (typeof text !== 'string' || !text) return false;
            const head = text.replace(/^\s+/, '');
            for (let i = 0; i < INTERNAL_MESSAGE_PREFIXES.length; i++) {
                if (head.startsWith(INTERNAL_MESSAGE_PREFIXES[i])) return true;
            }
            if (head.startsWith(INTERNAL_IMPORTANT_MARKER)
                && head.toLowerCase().indexOf(INTERNAL_IMPORTANT_NEEDLE) >= 0) return true;
            return false;
        }

        // 第十九轮：定时器夜里唤醒时，我有时候只回一个「·」——那是「我醒了一下」，
        // 不是「我说了什么」。其它端可能过滤极短消息，前端需主动拦截，所以「·」会露出来。
        // 判据：一条 **assistant** 消息，去掉所有空白之后**只剩一个字符**，而且那个字符
        // 不是「词」（拉丁字母 / 数字 / 汉字 / 假名 / 谚文），就判成没实质内容、不画。
        // 这样「嗯」「好」「在」这类正常的一字回复照常显示（它们是词），只有「·」「。」「.」
        // 「…」这种纯标点 / 符号才挡掉；两个字以上的照常显示（不误伤）。
        // ⚠️ 只判显示：数据还在 `messages` 里、还在库里，只是不上屏（跟内部消息过滤同一路）。
        const TRIVIAL_CHAR_RE = /[0-9A-Za-z\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af\u0400-\u04ff]/;
        function isTrivialAssistantText(text) {
            if (typeof text !== 'string') return false;
            const t = text.replace(/\s+/g, '');
            if (!t) return true;               // 没有实质内容（空 / 全空白）
            if (t.length !== 1) return false;  // 两个字符以上：照常显示
            return !TRIVIAL_CHAR_RE.test(t);   // 恰好一个字符：是「词」就显示，纯标点 / 符号才挡
        }

        const STICKER_MARKER_RE = /\[表情[:：]\s*([^\]]+)\]/g;

        // 把正文按 [表情:名字] 切成「文字 / 图 / 文字」的段。没出现过标记返回 null。
        // 名字在 stickerLibrary 里按 name.includes 找；找不到的那段直接丢掉（标记不露面）。
        function buildStickerSegments(text) {
            const segs = [];
            STICKER_MARKER_RE.lastIndex = 0;
            let last = 0;
            let hit = false;
            let m;
            while ((m = STICKER_MARKER_RE.exec(text))) {
                hit = true;
                if (m.index > last) segs.push({ type: 'text', text: text.slice(last, m.index) });
                const want = String(m[1] || '').trim();
                const sticker = stickerLibrary.find(s => s.name.includes(want));
                if (sticker) segs.push({ type: 'sticker', name: sticker.name, url: resolveStickerUrl(sticker.url) });
                last = m.index + m[0].length;
            }
            if (!hit) return null;
            if (last < text.length) segs.push({ type: 'text', text: text.slice(last) });
            // 整条都是标记、又一个都没命中：留一个空文字段，气泡别塌成零高度
            if (!segs.length) segs.push({ type: 'text', text: '' });
            return segs;
        }

        // 她发的图：网关只有占位符，本地留了一份（2.4）就贴回来。拿不到就什么都不做 ——
        // 正文里那行 [screenshot] 照原样显示，别把「没图」变成「页面坏了」。
        function hasScreenshotPlaceholder(text) {
            return typeof text === 'string' && /\[screenshot\]/i.test(text);
        }

        // 新格式那行 `[图片: /path]` 在不在。给 normalizeMessageForDisplay
        // 那个开关用 —— 它俩任一出现，就说明这条的图要从正文/留底里贴回来。
        // ⚠️ 原来不管在哪儿出现都算。结果我在句子里提一句 `[图片: …]` 这种写法，
        // 它就去建附件、正文那行被吃掉、屏幕顶上多一个坏图（她截图问「你发了什么」）。
        // 现在只认「单独占一行」的——真的发图本来就是单独一行。
        function hasUploadImageLine(text) {
            return typeof text === 'string' && /^[ \t]*\[图片:[^\]]*\][ \t]*$/m.test(text);
        }

        // 新格式那行 `[语音: /path]` 在不在。给 normalizeMessageForDisplay
        // 那个开关用 —— 出现就说明这条要就地出一个 <audio> 播放器（并把那行吃掉）。
        // 跟图片那条一样，只认单独占一行的，句子里提到的写法不算。
        function hasUploadAudioLine(text) {
            return typeof text === 'string' && /^[ \t]*\[语音:[^\]]*\][ \t]*$/m.test(text);
        }

        // 前端发图改成「上传落盘 + 正文里留一行 [图片: /var/lib/app-uploads/…]」。
        // 这一行**本身就是图的地址**（nginx 那个 /upload/ 别名能 GET 回来），所以不用
        // 等本地留底、也不用等 IndexedDB —— 从正文直接就能把图贴回气泡。
        // 好处：刷新、换设备、收尾对齐之后都成立；坏处是没有。
        const UPLOAD_IMAGE_LINE_RE = /\[图片:\s*([^\]\s]+)\s*\]/gi;
        function imagesFromUploadLines(text) {
            const out = [];
            if (typeof text !== 'string') return out;
            UPLOAD_IMAGE_LINE_RE.lastIndex = 0;
            let m;
            while ((m = UPLOAD_IMAGE_LINE_RE.exec(text)) !== null) {
                const p = String(m[1] || '').trim();
                const name = p.split('/').filter(Boolean).pop() || '';
                if (!name) continue;
                out.push({
                    kind: 'image',
                    dataUrl: UPLOAD.url + encodeURIComponent(name),  // 直接当 <img src> 用
                    path: p,
                    name: name
                });
            }
            return out;
        }

        function attachLocalImages(msg, atts) {
            if (!atts || !atts.length) return;
            msg.isImage = true;
            msg.imageUrl = atts[0].dataUrl;
            msg.attachments = atts;
            if (!msg.fileName) msg.fileName = atts.length > 1 ? `${atts.length} 张图片` : (atts[0].name || '图片');
            // 占位符、「图存在哪」那一行、以及新格式的 `[图片: /path]` 从显示上抹掉，
            // 她配的那句话留着（正文本身不动）
            msg.displayCaption = String(msg.content || '')
                .replace(SCREENSHOT_PLACEHOLDER_RE, '')
                .replace(IMAGE_ATTACHED_LINE_RE, '')
                .replace(LOCAL_IMAGE_LINE_RE, '')
                .replace(/[ \t]+\n/g, '\n')
                .replace(/\n{3,}/g, '\n\n')
                .trim();
        }

        function applyLocalImages(msg) {
            // ① 正文里那行 `[图片: /var/lib/app-uploads/…]` 最可靠 —— 不用 session、
            //    不用 gwId、不用等 IndexedDB，刷新和换设备都成立。有它就先用它。
            if (!(Array.isArray(msg.attachments) && msg.attachments.length)) {
                const fromText = imagesFromUploadLines(msg.content);
                if (fromText.length) { attachLocalImages(msg, fromText); return; }
            }
            const session = hermesSessionId;
            const gwId = Number(msg.gwId);
            if (!session || !Number.isFinite(gwId)) return;
            const key = archiveImageKey(session, gwId);
            const cached = imageCache.get(key);
            if (cached && cached.length) { attachLocalImages(msg, cached); return; }
            // 手上就有 attachments（刚发出去那一轮：carryLocalIntoGw 把本地那份搬到了网关那条上）：
            // 直接用，别等 IndexedDB 那一趟 —— 这样占位符当轮就剥掉，不用等刷新（第十五轮）。
            if (Array.isArray(msg.attachments) && msg.attachments.length) {
                imageCache.set(key, msg.attachments);
                attachLocalImages(msg, msg.attachments);
                return;
            }
            if (imageLookupTried.has(key)) return;
            imageLookupTried.add(key);
            archiveGetImages(session, gwId).then(atts => {
                if (!atts || !atts.length) return;
                imageCache.set(key, atts);
                // 直接挂到当前这条（还有 messages 里同一个网关行 id 的那条 —— 收尾对齐
                // 可能已经把对象换过一轮了），再重画一次。别指望下一遍 normalize：
                // 它这会儿被 __normKey 缓存挡着，不会重算。
                let touched = false;
                messages.forEach(m => {
                    if (m && m.role === 'user' && Number(m.gwId) === gwId && !m.attachments) {
                        attachLocalImages(m, atts);
                        touched = true;
                    }
                });
                if (!touched) attachLocalImages(msg, atts);
                renderMessages();   // 图回来了：重画一次（这条走 isImage 那条路）
            }).catch(() => {});
        }

        // 出口那一遍：输入一条消息，就地补上「显示用」的字段，返回同一条。
        // 注入给模型的 <memory-context> 记忆块不应展示给用户：
        // 渲染前将其剥离；若剥离后正文为空则直接隐藏该条。
        const MEM_CTX_RE = /<memory-context>[\s\S]*?<\/memory-context>/g;

        function normalizeMessageForDisplay(msg) {
            if (!msg || msg.isGreeting) return msg;
            if (typeof msg.content === 'string' && msg.content.indexOf('<memory-context>') >= 0) {
                const cleaned = msg.content.replace(MEM_CTX_RE, '').trim();
                if (!cleaned) {
                    msg.internalHidden = true;
                    msg.__normKey = null;
                    return msg;
                }
                msg.content = cleaned;
            }
            const raw = typeof msg.content === 'string' ? msg.content : '';
            // 内容 / 表情库 / 归属行都没变就不用重算（renderMessages 是高频调用）
            // 第十九轮：把「正不正在流」也编进 key —— 「·」这种在直播时先攒到、收尾才定下来，
            // 不带这个标记的话收尾那次会命中缓存、跳过重判，挡不掉。
            // normKey 里加上「有没有附件 / 几张」——确保缓存键包含附件变化，避免历史图片不渲染（
            // 会变成路径」就是这个：收尾或同步把对象换了一轮、attachments 掉了，可 raw 没变，
            // 钥匙一样 → 直接 return，占位符就留在正文里了。把附件数编进去，掉了就会重算。
            const normKey = raw + '\u0000' + stickerLibrary.length + '.' + stickerLibraryRev + '\u0000'
                + (msg.gwId || msg.id || '') + '\u0000' + (msg.isStreaming ? 'S' : '-')
                + '\u0000' + (Array.isArray(msg.attachments) ? msg.attachments.length : 0);
            if (msg.__normKey === normKey) return msg;

            // 1. 内部消息：显示层挡掉（不动数据、不改网关）
            if (isInternalMessageText(raw)) {
                msg.internalHidden = true;
                msg.__normKey = normKey;
                return msg;
            }

            // 1b. 没实质内容的 assistant 消息（夜里唤醒只回一个「·」那种「我醒了一下」）：
            //     跟内部消息同一路，只在显示层挡掉 —— 不画 ≠ 不存，数据还在 messages / 库里。
            //     只误判不了「嗯」「好」这种正常一字回复（见 isTrivialAssistantText 的判据）。
            if (msg.role === 'assistant' && !msg.isStreaming && isTrivialAssistantText(raw)) {
                msg.trivialHidden = true;
                msg.__normKey = normKey;
                return msg;
            }
            if (msg.trivialHidden) msg.trivialHidden = false;

            // 2. [表情:名字] → 就地拆段（可能多个、可能在中间）。找不到名字的整段去掉。
            //    她发的表情包现在同时也当附件发给模型，网关那行会多一行 [screenshot] /
            //    [Image attached at:…]（图的占位符）。拆段前先把这两行摘掉，免得它们露面
            //    ——「就地出图」这条的正文里只该有标记和她说的话。
            if (raw.indexOf('[表情') >= 0) {
                const segText = raw
                    .replace(SCREENSHOT_PLACEHOLDER_RE, '')
                    .replace(IMAGE_ATTACHED_LINE_RE, '')
                    .replace(/[ \t]+\n/g, '\n')
                    .replace(/\n{3,}/g, '\n\n');
                const segs = buildStickerSegments(segText);
                if (segs) msg.displaySegments = segs;
                else if (msg.displaySegments) delete msg.displaySegments;
            } else if (msg.displaySegments) {
                delete msg.displaySegments;
            }

            // 3. 图：网关那份正文里只有一行占位（`[screenshot]`，或 起的
            //    `[图片: /var/lib/app-uploads/…]`），图本身在本地留底或磁盘上，贴回来。
            //    ⚠️ 判据是**正文里有没有那行占位**，不是「有没有 attachments」（第十五轮）：
            //    「有附件」≠「占位符已经处理完了」——她发的表情包/图恰恰带着 attachments，
            //    老判据一挡，这一步整段跳过，占位符就留在正文里了。
            //    ⚠️ 换格式时忘了把这行也认进来，结果图整整半小时都是文字。
            //    ⚠️ 原来这里是 `msg.role === 'user' && …`。跟语音那次一模一样的错——
            //    图现在我也会发（赛博旅游那边要发实拍照片），只判 user 的话我发的一律是裸路径。
            //    改成不分角色（跟下面语音那条路保持一致）。
            if (hasScreenshotPlaceholder(raw) || hasUploadImageLine(raw)) {
                applyLocalImages(msg);
            }

            // 3b. 语音（第 20 轮，）：正文里那行 `[语音: /var/lib/app-uploads/…]`
            //     就地渲染一个 <audio controls>，并把这行吃掉。
            //     ⚠️ 这里**不能**加 `role === 'user'`：
            //     图片那条路的占位行是**她**发的，所以判 user 没问题；但语音是我发的，
            //     网关给的 role 是 assistant。只判 user 的话，我发的语音在前端永远不渲染。
            if (hasUploadAudioLine(raw)) {
                applyLocalAudios(msg);
            }

            msg.__normKey = normKey;
            return msg;
        }

        function renderMessages(options = {}) {
            const container = document.getElementById('chat-messages');
            const stickToBottom = options.toBottom === undefined ? isNearBottom(container) : !!options.toBottom;
            // 渲染出口（第十四轮）：每一条在画出来之前先过一遍预处理。
            // **加法，不改内容**：内部消息挡掉、[表情:名字] 拆成「文字 + 图 + 文字」、
            // 她发过的图从本地留底贴回来。两条路（流式那一轮 / 从网关拉历史）最后都走这儿。
            messages.forEach(normalizeMessageForDisplay);
            vlistRender({ rebuild: true, stickBottom: stickToBottom });
        }

        // 滚动时重画窗口（rAF 兜一下，别每个 scroll 事件都算一遍）
        let vlistScrollTick = false;
        function vlistOnScroll() {
            // 图还在路上：先判一下这下滑动是她自己拨的、还是我们重排时摆的（第十六轮补丁 2）。
            if (imageLoadsInFlight > 0 && imageUserPulledUp(document.getElementById('chat-messages'))) {
                imageUserScrolledUp = true;
            }
            if (vlistScrollTick) return;
            vlistScrollTick = true;
            const run = () => {
                if (!vlistScrollTick) return;   // rAF 和这个兜底谁先到谁干活，另一个作废
                vlistScrollTick = false;
                vlistRender();
                maybeLoadOlderHistory();
            };
            if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
            // 后台标签页里 rAF 不跑：留个兜底，免得 vlistScrollTick 卡在 true 上再也不重画
            setTimeout(run, 80);
        }

        // 往上滚到头 → 从网关再拉一页更早的（任务 6 的「翻历史」）
        async function maybeLoadOlderHistory() {
            const container = document.getElementById('chat-messages');
            // 最上面是搜索跳过来的那一段（任务 56）：往上翻接的是**它**更早的，不是下面手里那段的——
            // 不然新的一页会插进中间那个空档里，空档越补越大，等于把中间的历史全拉下来了。
            const island = activeJumpIsland();
            const exhausted = island ? island.exhausted : historyState.exhausted;
            if (!container || exhausted || historyState.loadingOlder || historyState.loading) return;
            if (container.scrollTop > 200) return;
            historyState.loadingOlder = true;
            setHistoryStatus('正在拉更早的消息…');
            const sessionAtStart = hermesSessionId;
            let ok = false;
            try {
                const page = island ? await fetchOlderIslandPage(island) : await fetchOlderHistoryPage();
                if (sessionAtStart !== hermesSessionId) return;   // 拉的时候切走了：这页不是这屏的
                // 锚点在贴之前那一刻才取：她在等这一页的时候手指还在拖，取早了贴完会被拽回去
                const anchor = vlistCaptureAnchor();
                const anchorBottom = olderAnchorBottom(anchor);
                const added = island
                    ? applyOlderIslandPage(island, page)
                    : applyOlderPage(page.rows, { rawOffset: page.rawOffset, ahead: page.ahead, reachedStart: page.reachedStart });
                // 本地留底按「从最新往回连着的一段」记覆盖范围：跳过来那段不连着，不往里并
                if (!island) archiveIngest(hermesSessionId, page.rows, { reachedStart: page.reachedStart }).catch(() => {});
                setHistoryStatus(page.reachedStart ? '已经到最早了' : '');
                if (added) {
                    vlistRender({ rebuild: false });
                    vlistRestoreAnchor(anchor);   // 新页插在前面：把眼前那条摆回原来的位置
                    holdOlderAnchor(anchor, anchorBottom);
                    renderSessions();
                }
                ok = true;
            } catch (err) {
                console.error('[助手] 拉更早的消息失败:', err);
                setHistoryStatus(`更早的消息这会儿取不到：${err.message}（再往上拖一下试试）`, true);
            } finally {
                historyState.loadingOlder = false;
            }
            if (ok) fillScreenWithOlderHistory();
        }

        // 往前插一页之后，眼前那条还会再动一下：它那行当时可能还没画（下一帧才画、才量出真高度），
        // 而且它头上那条「10月20日 · 今天」日期线会挪到新插进来的同一天那几条上——行变矮了，
        // 按行顶摆回去的话字会往上蹿一截（真浏览器里量到 7px + 日期线那 26px）。
        // 所以再按这一行的**下沿**（正文在下沿那头）对一次屏幕位置，插完那一刻 + 后面两帧各对一次。
        function olderAnchorRow(anchor) {
            if (!anchor || !anchor.id) return null;
            const index = vlistItems().findIndex(m => m.id === anchor.id);
            return index >= 0 ? (vlist.indices.get(index) || null) : null;
        }
        function olderAnchorBottom(anchor) {
            const el = olderAnchorRow(anchor);
            return el && el.getBoundingClientRect ? el.getBoundingClientRect().bottom : null;
        }
        function holdOlderAnchor(anchor, bottomBefore) {
            if (bottomBefore === null || bottomBefore === undefined) return;
            const fix = () => {
                const container = document.getElementById('chat-messages');
                let el = olderAnchorRow(anchor);
                if (!el) { vlistRender(); el = olderAnchorRow(anchor); }   // 摆回去之后那一段还没画：先画出来再量
                if (!container || !el) return;
                const delta = el.getBoundingClientRect().bottom - bottomBefore;
                if (Math.abs(delta) >= 1) {
                    vlistWriteScrollTop(container.scrollTop + delta);
                    vlistRender();
                }
            };
            fix();
            if (typeof requestAnimationFrame !== 'function') return;
            requestAnimationFrame(() => { fix(); requestAnimationFrame(fix); });
        }

        // 一页 50 行里可能大半是工具行（不单独上屏），画出来不够一屏、或者离顶还不到 200px 时
        // 她再怎么往上拖也滚不动、等不来 scroll 事件——那就自己接着补，补到上面有余量为止。
        // 没排版（clientHeight 为 0，比如离线自验的 jsdom）时不动，免得一口气把整条会话翻完。
        function fillScreenWithOlderHistory() {
            const container = document.getElementById('chat-messages');
            const island = activeJumpIsland();
            if (!container || !container.clientHeight || (island ? island.exhausted : historyState.exhausted)) return;
            if (container.scrollTop > 200) return;
            setTimeout(maybeLoadOlderHistory, 0);
        }

        // ╔══ 块：R8 · 主房间 · 列表周边 ═════════════════════════════════════════════════════
        // ║ 管什么：「回到最新一条」按钮、本地留底（IndexedDB，只给搜索用）、她发的图本地补存、消息搜索。
        // ║ 入口：消息区滚动、顶栏放大镜 toggleSearch。
        // ║ 依赖：R7 渲染（vlist）、R4 网关（搜整个会话）。
        // ╚══════════════════════════════════════════════════════════════════════════════════
        // ── 回到最新一条（第九轮第 3 条）──
        //
        // 当向上翻阅较早历史时，提供一键返回最新消息的按钮。
        // 能不能做个可隐藏的按钮让我直接回到最下面，然后如果我就在下面的这个按钮就不显示。」
        // 那个小圆点是她没提、但配套必须有的：她在上面看历史时底下又来了新消息，
        // 得让她**知道该回去**——光有「回得去」不够。
        const BOTTOM_BTN_PX = 200;          // 离底部超过这么多才显示；已经在底部时**完全不显示**
        const BOTTOM_BTN_SMOOTH_PX = 1200;  // 短距离滑一下；长距离直接跳（超长距离直接跳转避免卡顿）
        let bottomBtnState = { pending: false, tailKey: null };
        let vlistSmoothScroll = false;      // 平滑回到底那半秒：这段时间不锚定、不硬写 scrollTop

        function chatTailKey() {
            const items = vlistItems();
            const last = items[items.length - 1];
            return last ? String(last.id) : '';
        }

        function chatDistanceFromBottom() {
            const container = document.getElementById('chat-messages');
            if (!container) return 0;
            const viewH = container.clientHeight || 600;
            return Math.max(0, vlist.total - (container.scrollTop + viewH));
        }

        function updateBottomButton() {
            const btn = document.getElementById('chat-bottom-btn');
            if (!btn) return;
            const dot = document.getElementById('chat-bottom-dot');
            const atBottom = chatDistanceFromBottom() <= BOTTOM_BTN_PX;
            const tail = chatTailKey();
            if (atBottom) {
                // 到底了：清掉「底下有新的」标记，并把「底在这条上」记下来 ——
                // 下次她翻上去，才知道中间有没有真的来过新东西。
                bottomBtnState.pending = false;
                if (tail) bottomBtnState.tailKey = tail;
            } else if (tail && bottomBtnState.tailKey !== null && tail !== bottomBtnState.tailKey) {
                bottomBtnState.pending = true;
            }
            btn.classList.toggle('hidden', atBottom);
            if (dot) dot.classList.toggle('hidden', !bottomBtnState.pending || atBottom);
        }

        // 点了直接到底：长距离不做平滑滚动（几千条滚起来会花屏），短距离滑一下。
        function jumpToLatest() {
            const container = document.getElementById('chat-messages');
            if (!container) return;
            vlistLayout();   // 先把高度摆正，不然 total 还是旧的
            const viewH = container.clientHeight || 600;
            const target = Math.max(0, vlist.total - viewH);
            const distance = Math.max(0, target - container.scrollTop);
            bottomBtnState.pending = false;
            if (distance <= BOTTOM_BTN_SMOOTH_PX && typeof container.scrollTo === 'function') {
                vlistSmoothScroll = true;
                vlistRender();   // 先按当前位置画一屏（vlistSmoothScroll 期间不锚定）
                try {
                    container.scrollTo({ top: target, behavior: 'smooth' });
                } catch (e) {
                    vlistSmoothScroll = false;
                }
                // 兜底：浏览器不认平滑滚动 / 动画被打断时，这半秒后也一定落到底。
                setTimeout(() => {
                    const done = chatDistanceFromBottom() <= 2;
                    vlistSmoothScroll = false;
                    if (!done) container.scrollTop = Math.max(0, vlist.total - (container.clientHeight || 600));
                    vlistRender({ stickBottom: true });
                    updateBottomButton();
                }, 450);
            } else {
                container.scrollTop = target;   // 长距离：一步到位
                vlistRender({ stickBottom: true });
            }
            updateBottomButton();
        }

        // ── 块：R7（续）· 每一条消息怎么画（buildMessageRow）──
        // 气泡 / 头像的长相都在块 P1 公共件里（BUBBLE、buildAvatarEl），这里只决定「这条用哪一种、摆在哪」。
        // （消息头像 avatarSrcFor / buildAvatarEl 搬到脚本开头「块 P1 · 公共件」里了。）

        // 画一条消息（含它上面可能有的日期分隔线）。
        // 单独抽出来是给任务 6 的虚拟滚动用的：窗口里只画这几十条，每条都要能单独造。
        function buildMessageRow(node, index) {
                const isUser = node.role === 'user';
                
                const groupWrapper = document.createElement('div');
                groupWrapper.className = "message-group flex flex-col space-y-1 w-full animate-fade-in";
                // 给 game-open.js 认的：这条消息在网关上的 id。历史/滚动重画的节点也是这个 id，
                // 靠它分「首屏历史」和「真新到的消息」。
                if (node && node.gwId !== undefined && node.gwId !== null) {
                    groupWrapper.dataset.gwId = String(node.gwId);
                }

                // 搜索跳过来那段跟下面这段不连着（任务 56）：画一条虚线说清中间隔着没拉的
                if (startsAfterJumpGap(index)) groupWrapper.appendChild(buildJumpGapMarker());
                // 库里直接取来的那段（任务 57）：上边也画一条，说清这段是压缩前的原文、再往上还有
                if (startsJumpIsland(index)) groupWrapper.appendChild(buildJumpGapMarker('top'));

                // 日期分隔线（任务 4）：跨天的地方插一条，不然翻历史只看见一串时间点
                if (startsNewDay(index)) {
                    groupWrapper.appendChild(buildDaySeparator(node.ts));
                }

                const messageAlignRow = document.createElement('div');
                messageAlignRow.className = `flex w-full ${isUser ? 'justify-end' : 'justify-start'}`;
                messageAlignRow.style.alignItems = 'flex-start';   // 头像跟气泡顶对齐

                const bubbleContainer = document.createElement('div');
                bubbleContainer.className = "max-w-[85%] flex flex-col space-y-1.5 min-w-0";

                // 一轮的流水账（第八轮）：正文上方一行「展开更多 N 步」，点开才是这一轮真实
                    // 发生的每一步（思考 / 调用工具）；每一步再点开弹面板看原文。
                    // 第十八轮：这一轮**每一条有正文的 assistant 行**都上屏（isRoundDisplay）。
                    // 第十九轮：折叠行只挂在**这一轮第一条上屏的正文**上（roundFlowHost），
                    // 所以它出现在整轮的最上面（所有正文之前）——「说话→工具→说话」时不再夹在
                    // 两条正文中间；挂一次就够，别给每段正文前头都挂一行。
                    // 开合状态挂在消息对象上（node.flowOpen），不存 DOM。
                    if (!isUser && isRoundDisplay(index)) {
                        if (roundFlowHost(index) === index) {
                            // 一轮一个时间：单独一行，摆在折叠行上面（块 P3 buildRoundStamp）。
                            const roundStamp = buildRoundStamp(index);
                            if (roundStamp) bubbleContainer.appendChild(roundStamp);
                            const flow = buildRoundFlow(node, index);
                            if (flow) bubbleContainer.appendChild(flow);
                        }
                    }

                    // 气泡正文 (支持文本、表情包、图片、文件展示)
                    // 气泡长什么样只在公共件 BUBBLE 里写（块 P1），这里只挑哪一种
                    const bubble = document.createElement('div');
                    bubble.className = `${BUBBLE.text(isUser)} ${node.isStreaming ? 'cursor-blink' : ''}`;
                    // 标上消息 id：流式输出时靠它只重画这一条气泡，不用整屏重绘（见 paintStreamingBubble）
                    bubble.dataset.bubbleId = node.id;
                    let textBody = null;        // 普通文本气泡的正文（null = 不是这一支）
                    let stickerExtras = [];     // 带 [表情:名字] 的正文按空行多出来的气泡

                    if (node.isSticker) {
                        // 表情包气泡：只显示表情大图，完全隐藏 [表情包:xxx] 这种丑陋的文字标签！
                        bubble.className = BUBBLE.sticker;
                        bubble.innerHTML = `
                            <img src="${resolveStickerUrl(node.stickerUrl)}" class="w-24 h-24 object-contain rounded-xl bg-white/40 p-2 shadow-sm border border-stone-100/40" alt="sticker">
                            <span class="text-micro text-stone-400 mt-1 select-none font-medium">${node.stickerName}</span>
                        `;
                    } else if (Array.isArray(node.displaySegments)) {
                        // 正文里带 [表情:名字]：文字 / 图 / 文字就地摆开（第十四轮 2.1）。
                        // ⚠️ 这一支必须在 isImage 前面：她发的表情包现在带着附件（给模型看的），
                        // 刷新后那条会被贴上 attachments / isImage —— 先走这里才不会把「就地出图」
                        // 变成「图片气泡 + 一行字」。（那份附件只给模型，不上屏。）
                        stickerExtras = renderStickerSegments(bubble, node);
                    } else if (node.isImage) {
                        // 用户发出去的图片气泡（第九轮第 1 条）：图 + 她配的那句话。
                        // 本地发的和刷新后从网关拿回来的（content 数组里的图段）走的是同一支。
                        // 第十一轮：一条消息可以带好几张——缩略图按顺序排成小格，底下写明这条带了几张。
                        bubble.className = BUBBLE.image;
                        bubble.innerHTML = '';
                        const pics = (Array.isArray(node.attachments) ? node.attachments : [])
                            .filter(a => a && a.kind === 'image' && a.dataUrl);
                        if (!pics.length && node.imageUrl) pics.push({ kind: 'image', dataUrl: node.imageUrl, name: node.fileName });
                        const picBox = document.createElement('div');
                        picBox.className = pics.length > 1 ? BUBBLE.imageGrid : "";
                        pics.forEach(a => {
                            const img = document.createElement('img');
                            img.src = a.dataUrl;
                            img.className = BUBBLE.imageCell;
                            img.alt = a.name || node.fileName || '图片';
                            picBox.appendChild(img);
                        });
                        bubble.appendChild(picBox);
                        if (pics.length > 1) {
                            // 说清楚这条带了几张（不然只看见几张小图，不知道后面还有没有）
                            const countEl = document.createElement('div');
                            countEl.className = "px-3 pt-1.5 text-micro text-stone-400";
                            countEl.textContent = `这条带了 ${pics.length} 张图`;
                            bubble.appendChild(countEl);
                        }
                        // displayCaption：从本地留底贴回图之后，占位符那行已经抹掉的正文（第十四轮 2.3）
                        const caption = (node.displayCaption !== undefined ? node.displayCaption : (node.content || '')).trim();
                        if (caption) {
                            const capEl = document.createElement('div');
                            capEl.className = "px-3 py-2 text-xs text-stone-800 border-t border-stone-50 mt-1 whitespace-pre-wrap break-words";
                            capEl.textContent = caption;
                            bubble.appendChild(capEl);
                        }
                        if (node.imageCompressed) {
                            // 缩过就得说一句：她以为发的是原图（模型看到的确实小了一档）
                            const note = document.createElement('div');
                            note.className = "px-3 pb-1.5 text-micro text-stone-400";
                            note.textContent = `原图 ${node.fileSize || ''} 超过网关单条上限，已自动缩小后发送`.trim();
                            bubble.appendChild(note);
                        }
                    } else if (node.isAudio && isUser && isVoiceMsgNode(node)) {
                        // 她按住说的那一条（单条语音）：一个气泡，播放条在上、转写的字在下面一行（不拆两个气泡）
                        bubble.innerHTML = '';
                        paintVoiceMsgBubble(bubble, node);
                    } else if (node.isAudio) {
                        // 语音气泡（第 20 轮，）：正文里那行 `[语音: /var/lib/app-uploads/…]`
                        // 就地出一个播放条（第 24 轮起是自己画的 buildVoiceBar，不再用原生 controls）。src 用 /upload/<文件名>（跟图同一条路，
                        // /var/lib/... 是服务器绝对路径，浏览器取不到）。不点才加载：preload="metadata" 直接给。
                        //
                        // 第 21 轮：**同时有正文和语音**的这一条拆两个气泡 ——
                        // 正文（audioBodyCaption，非空）单独一个气泡走正常那条路（renderBubbleContent
                        // → markdown 照常解析），下面这个 `bubble` 只管播放条。只带语音的不拆，
                        // 正文那行被 displayCaption 吃掉，屏幕上就一个只有 <audio> 的气泡。
                        // ⚠️ 两个气泡都在**同一个 vlist 行**里（同一个 bubbleContainer，就是微信里
                        //    「一条消息两个气泡」那个样子）：vlist 的下标 / 锚点 / 隔天全按下标算，
                        //    一条对一行，拆了行下标就会错位。所以宁可「一行两气泡」，不动行数。
                        bubble.innerHTML = '';
                        const bodyText = audioBodyCaption(node);
                        if (bodyText) {
                            const bodyBubble = document.createElement('div');
                            bodyBubble.className = BUBBLE.text(isUser);
                            bubbleContainer.appendChild(bodyBubble);   // 正文在上（先塞进容器）
                            paintParagraphBubbles(bodyBubble, bodyText, node.id);   // 按空行拆成 N 个，播放条仍挂最后
                        }
                        const audios = (Array.isArray(node.audioAttachments) ? node.audioAttachments : []);
                        // 第 24 轮：不再用原生 controls，换自己画的播放条（buildVoiceBar）。
                        // 多条语音各一行，中间留点缝。
                        audios.forEach((a, i) => {
                            const vbar = getVoiceBar(`${node.id}|${i}|${a.url || ''}`, a.url || '', isUser);
                            vbar.classList.toggle('mt-2', i > 0);
                            bubble.appendChild(vbar);
                        });
                    } else if (node.isFile) {
                        // 用户上传的文件气泡（第九轮第 2 条）。
                        // 以前这里把整个文件读成正文塞进气泡（几十 MB 的 PDF 会直接把页面拖死，
                        // 而且网关那边还是只看到「内容如下」那一大段）。现在文件在网关上就是一行落盘路径
                        // ——卡片只负责说清楚「已发送文件：文件名」，路径照实摆出来（她能一眼看见对不对）。
                        bubble.className = BUBBLE.file(isUser);
                        bubble.innerHTML = '';
                        const caption = (node.content || '').trim();
                        if (caption) {
                            const capEl = document.createElement('div');
                            capEl.className = "whitespace-pre-wrap break-words mb-2";
                            capEl.textContent = caption;
                            bubble.appendChild(capEl);
                        }
                        const card = document.createElement('div');
                        card.className = "flex items-center gap-3";
                        card.innerHTML = `
                            <div class="w-10 h-10 rounded-xl ${isUser ? 'bg-orange-200/80' : 'bg-orange-100'} flex items-center justify-center shrink-0 text-orange-700/70">${iconSvg('FileText', 20)}</div>
                            <div class="flex-1 min-w-0">
                                <div class="font-medium text-xs truncate">已发送文件：${escapeHtml(node.fileName || '')}</div>
                                <div class="text-micro opacity-60">${escapeHtml(node.fileSize || '')}</div>
                            </div>
                        `;
                        bubble.appendChild(card);
                        if (node.filePath) {
                            const pathEl = document.createElement('div');
                            pathEl.className = "text-micro opacity-60 mt-1.5 break-all select-all";
                            pathEl.textContent = node.filePath;
                            bubble.appendChild(pathEl);
                        }
                        if (node.uploading) {
                            const up = document.createElement('div');
                            up.className = "text-micro opacity-70 mt-1";
                            up.textContent = '正在上传…';
                            bubble.appendChild(up);
                        } else if (node.uploadError) {
                            const err = document.createElement('div');
                            err.className = `text-micro mt-1 ${isUser ? 'text-rose-200' : 'text-rose-600'}`;
                            err.textContent = node.uploadError;
                            bubble.appendChild(err);
                            if (node.fileRef) {
                                const retry = document.createElement('button');
                                retry.className = `mt-1.5 text-micro underline ${isUser ? 'text-white/80 hover:text-white' : 'text-stone-500 hover:text-stone-700'}`;
                                retry.textContent = '重试上传';
                                retry.onclick = () => retryFileUpload(node.id);
                                bubble.appendChild(retry);
                            }
                        }
                    } else {
                        // 普通文本气泡
                        // 正文按空行拆成多个气泡（paintParagraphBubbles，等 bubble 挂上去再插后面的）
                        textBody = node.content || (node.isStreaming ? "正在思考..." : "");
                    }

                    bubbleContainer.appendChild(bubble);
                    if (textBody !== null) paintParagraphBubbles(bubble, textBody, node.id);
                    stickerExtras.forEach(b => bubbleContainer.appendChild(b));

                    // 智能表情包回复连带展示文字（只有当 AI 在发表情包的同时还有文字回复时才渲染）
                    if (node.isSticker && node.content && !node.content.startsWith('[')) {
                        const extraTextBubble = document.createElement('div');
                        extraTextBubble.className = `${BUBBLE.text(false)} mt-1`;
                        renderBubbleContent(extraTextBubble, node.content);
                        bubbleContainer.appendChild(extraTextBubble);
                    }

                    // 开场白是个纯装饰，不挂状态行也不加头像
                    if (node.isGreeting) {
                        messageAlignRow.appendChild(bubbleContainer);
                        groupWrapper.appendChild(messageAlignRow);
                        return groupWrapper;
                    }
                    // 气泡下方只留时间戳 / 送达状态这一行（「排队中 / 发送中 / 未送达，点这里重发」）。
                    // 起时间一轮只显示一次（挂在我这一轮最上面），这一行只剩送达状态；
                    // 她那句还没等到我的回复上屏时，这一轮的时间先挂在这儿。空的就不画（别平白多一截空行）。
                    const roundTs = isUser && roundFlowHost(index) < 0 ? roundStartTs(index) : 0;
                    const stamp = buildMessageStamp(node, roundTs);
                    if (stamp.childNodes.length) {
                        const stampRow = document.createElement('div');
                        stampRow.className = BUBBLE.stampRow(isUser);
                        stampRow.appendChild(stamp);
                        bubbleContainer.appendChild(stampRow);
                    }

                // 第十七轮：真人对话消息旁边那颗圆头像 —— **只有「正文气泡」才配**：
                // 开场白（isGreeting，上面已经提前 return）不加。
                // 头像跟自己的气泡同侧（微信那样）：她的（user）气泡靠右，头像贴在她气泡右侧；
                // 我的（assistant）气泡靠左，头像贴在我气泡左侧。两者并排、顶对齐。
                // 给头像留出一列（头像宽 + 间距），气泡相应地缩一点，别把 400px 的版面撑爆。
                //
                // ⚠️ DOM 顺序**保持原样不动**（气泡容器始终是这一行的 children[0] —— 第七轮的结构
                //    判据 `row.children[0].children[0]` 认的就是它）。要换头像在哪一侧，只改视觉：
                //    给头像设 flex 的 order —— 她的（行靠右）头像排到气泡右边（order 1）；
                //    我的（行靠左）头像排到气泡左边（order -1）。不挪 DOM 节点，结构判据就不会被带崩。
                const avatarEl = buildAvatarEl(node.role);
                messageAlignRow.style.gap = AVATAR_GUTTER + 'px';
                bubbleContainer.style.maxWidth = `calc(85% - ${AVATAR_SIZE + AVATAR_GUTTER}px)`;
                if (isUser) {
                    messageAlignRow.appendChild(avatarEl);        // DOM 在前
                    messageAlignRow.appendChild(bubbleContainer); // DOM 在后
                    avatarEl.style.order = '1';                   // 视觉：气泡在左、头像在右（跟她气泡同侧）
                } else {
                    messageAlignRow.appendChild(bubbleContainer); // DOM 在前（= children[0]）
                    messageAlignRow.appendChild(avatarEl);        // DOM 在后
                    avatarEl.style.order = '-1';                  // 视觉：头像在左、气泡在右（跟我气泡同侧）
                }
                groupWrapper.appendChild(messageAlignRow);
                // 搜索命中高亮（任务 7）：词在那儿就顺手标上，翻到哪段标到哪段
                highlightSearchHits(groupWrapper);
                // 图片 / 表情包的高度要等图真的加载完才知道：解码完这一行按实测高度重排。
                // 贴不贴底按「图撑开之前那一刻她贴不贴底」定（见 watchImageLoad / noteImageStart），
                // 不在这儿现问「现在的距离」——图 decode 完之后那个距离已经不准了。
                groupWrapper.querySelectorAll('img').forEach(img => watchImageLoad(img, node.id));
                return groupWrapper;
        }
