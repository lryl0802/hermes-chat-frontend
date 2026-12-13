        // 手机 / 桌面分开：手机上软键盘没有 Shift，回车只能当换行（发送用旁边的按钮）；
        // 桌面上照惯例——回车发送、Shift+回车换行。按指针类型 + UA 一起判，别漏。
        function isMobileComposer() {
            const coarse = typeof window.matchMedia === 'function'
                && window.matchMedia('(pointer: coarse)').matches;
            const ua = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent || '');
            return !!(coarse || ua);
        }

        // ╔══ 块：R5 · 主房间 · 发送与输入框 ═════════════════════════════════════════════════
        // ║ 管什么：她按发送之后的事 —— 先上屏、排队、一条一条送网关、收尾对账、失败重发；输入框长高 / 回车。
        // ║ 入口：发送键 / 回车 → sendChatMessage；图 / 文件 / 语音 / 表情最后也都进 enqueueUserMessage。
        // ║ 依赖：R4 fetchAIResponse；R7 renderMessages。
        // ╚══════════════════════════════════════════════════════════════════════════════════
        // --- 聊天核心逻辑 ---
        // 任务 4：连发。发出去就上屏（标「排队中 / 发送中」），后台按顺序一条一条送给网关。
        // 输入框不禁用、也不清空排队中的东西——允许用户在回复进行中继续排队发送。
        // 队列里带的是「这一轮真正发给网关的 input」——纯文字是字符串，带图是 content 数组
        // （见 messageToGatewayInput / streamHermesChat）。
        let sendQueue = [];      // [{ msgId, input, sessionId }]
        let sendingNow = false;

        // ── 输入框（第六轮第 2 条）──
        // 输入框从一行起往上长，到上限再出滚动条（别让它把消息区顶没了）。
        const CHAT_INPUT_MAX_ROWS = 6;

        function autoGrowChatInput() {
            const el = document.getElementById('chat-input');
            if (!el) return;
            const before = el.style.height;
            el.style.height = 'auto';
            const cs = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
            const line = cs ? (parseFloat(cs.lineHeight) || 22) : 22;
            const pad = cs ? (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) : 0;
            const maxH = line * CHAT_INPUT_MAX_ROWS + pad;
            // scrollHeight 装得下就矮、装不下就封顶；封顶之后才让滚动条出来。
            // （jsdom 里没有排版，scrollHeight 是 0，这里不炸就行——真行为靠真浏览器那一关验。）
            const grow = el.scrollHeight || line + pad;
            const next = Math.min(grow, maxH);
            el.style.height = next + 'px';
            el.style.overflowY = grow > maxH ? 'auto' : 'hidden';
            // 输入框变高 = 消息区矮了一截。任务 6 的虚拟滚动只在重画时重新读容器高度，
            // 不重画的话贴着底的那些消息会差出这一截，所以高度真变了就补一次重画（仍贴着底）。
            if (el.style.height !== before) {
                const container = document.getElementById('chat-messages');
                if (container && typeof vlistRender === 'function') {
                    vlistRender({ stickBottom: isNearBottom(container) });
                }
            }
        }

        // 回车怎么用，桌面和手机分开（第七轮第 6 条）：
        //   桌面：回车发送、Shift+回车换行；
        //   手机：软键盘没有 Shift，回车 = 换行，发送走旁边那个按钮
        //         （免得打字打到一半半句话飞出去）。
        // 中文输入法组字中（isComposing / keyCode 229）时回车是「选词上屏」，哪边都不当发送。
        function onChatInputKeydown(event) {
            if (event.isComposing || event.keyCode === 229) return;
            if (event.key !== 'Enter') return;
            if (event.shiftKey) return;          // Shift+回车：交给 textarea 自己换行
            if (isMobileComposer()) return;      // 手机：回车就是换行，别拦
            event.preventDefault();              // 不然回车会在框里插一个换行再发送
            sendChatMessage();
        }

        function sendChatMessage() {
            const inputEl = document.getElementById('chat-input');
            const text = inputEl.value.trim();
            if (!text) return;
            // 通话中不让打字发：同一会话两条流并发会打架（语音通话第二版）
            if (vc.phase === 'dialing' || vc.phase === 'live') {
                showAttachmentNotice('正在通话，挂了再发文字。');
                return;
            }

            enqueueUserMessage(text);
            inputEl.value = '';
            autoGrowChatInput();   // 清空之后高度跟着缩回一行
            closePlusMenus();
        }

        // 追加一条用户消息（立刻上屏）并把它排进发送队列。
        // extraData：图片 / 文件 / 表情包这些本地才有的东西。
        // extraData.deferSend：先上屏、先别发——附件要先传完（有时几秒）才凑得出这一轮该发的东西，
        // 传完再调 queueUserMessage()。上传期间她照样能接着打字 / 接着发别的（任务 4 的连发规矩没破）。
        function enqueueUserMessage(text, extraData = {}) {
            // 又发了一句：上一轮那条「刚结束、先别塌」的思考链到这儿收起来（第六轮第 1 条）。
            justFinishedThinkingId = '';
            const { deferSend, ...extras } = extraData || {};
            const userMsg = {
                id: newMessageId(),
                role: "user",
                content: text,
                ts: Date.now(),
                origin: 'local',
                pending: true,        // 还没送到网关
                queueState: 'queued', // queued → sending → '' (送到)
                gwWatermark: newestGatewayRowId(),   // 发这条的时候网关上最新的行 id
                // 这条该进哪条会话：**发的时候**就定死，别等排队轮到它时再读全局变量
                // （附件上传要几秒，这几秒里她可能已经切走了会话）。
                sendSessionId: hermesSessionId,
                ...extras
            };

            messages.push(userMsg);
            renderMessages({ toBottom: true });   // 自己刚发的这条就是最新的，停在它上面

            if (!deferSend) queueUserMessage(userMsg);
            return userMsg;
        }

        // 把一条本地消息排进发送队列（内容这一刻才成形：附件可能刚传完）。
        function queueUserMessage(userMsg) {
            if (!userMsg) return;
            sendQueue.push({
                msgId: userMsg.id,
                input: messageToGatewayInput(userMsg),
                sessionId: userMsg.sendSessionId || hermesSessionId
            });
            drainSendQueue();
        }

        // 队列：一轮一轮地送（同一个网关会话同时只能跑一轮，所以串行最稳，回复顺序也天然是对的）
        async function drainSendQueue() {
            if (sendingNow) return;
            sendingNow = true;
            try {
                while (sendQueue.length) {
                    const item = sendQueue.shift();
                    const userMsg = findMessage(item.msgId);
                    const stillHere = item.sessionId === hermesSessionId;
                    if (userMsg) {
                        userMsg.queueState = 'sending';
                        if (stillHere) renderMessages();
                    }
                    let result = { ok: false };
                    try {
                        result = await fetchAIResponse(item.input, userMsg, {
                            sessionId: item.sessionId,
                            silent: !stillHere      // 已经切到别的会话去了：照送，但别再往屏幕上画
                        });
                    } catch (err) {
                        console.error('[助手] 这条送出去但没收好尾:', err);
                    }
                    if (userMsg) {
                        userMsg.pending = !!result.failed;
                        userMsg.failed = !!result.failed;
                        userMsg.queueState = result.failed ? 'failed' : '';
                    }
                    if (stillHere) renderMessages();
                }
            } finally {
                sendingNow = false;
            }
        }

        // 触发 AI 回复
        //
        // 一条本地消息在网关上应该长成什么**文字**。
        // 图片不再有这一段：它走原生 vision（content 数组，见 messageToGatewayInput），
        // 以前那句 `[发送了图片: 文件名]` 就是她这次要拆掉的那行占位符（模型只看见文件名，
        // 看不见图）。文件还是「一行路径」——与后端文件消息格式保持一致。
        function fileMessageText(msg) {
            const line = `[发送了文件: ${msg.filePath || msg.fileName || ''}]`;
            const caption = (msg.content || '').trim();
            return caption ? `${caption}\n${line}` : line;
        }

        function messageToGatewayText(msg) {
            if (!msg) return '';
            if (msg.isSticker) return `[发送了表情包: ${msg.stickerName}]`;
            if (msg.isFile) return fileMessageText(msg);
            return msg.content || '';
        }

        // 这一轮真正发给网关的 `input`：纯文字 = 字符串；带图 = 原生 OpenAI vision 的 content 数组。
        // 文字在前、图在后，两段在**同一个数组**里，顺序就是她发出去时的顺序。
        // ⚠️ 图不再内联成 image_url 块塞进 content。
        //
        // 原来这里是 `parts.push({type:'image_url', image_url:{url: a.dataUrl}})`：
        // 整张图 base64 进消息 → 网关把它当正文存进历史 → **之后每一轮请求都背着它走**。
        // 若将大图 base64 直接入库会导致单条消息体积暴涨，
        // 单次请求冲到 87 万 token，还撞过一次 104.8 万上限（HTTP 400）。
        //
        // 现在只把**落盘的绝对路径**写进正文。仅当前轮次携带图片内容：
        // 当轮我拿这个路径去读（vision_analyze），下一轮正文里就只剩这一行字。
        // 图也不再进库变成 base64 —— 它躺在 /var/lib/app-uploads/ 里。
        // 改回**content 数组**（保留双通道方案）。
        //   ① 给模型：数组走网关本来就有的原生 vision 口（`_normalize_multimodal_content`）——
        //      我直接看得见图，不用再调 vision_analyze。
        //   ② 落库：网关自己只留文本（`image_url` 那一段不进历史），
        //      所以正文里那行 `[图片: /path]` 就是落库的全部内容，一轮游。
        //   ⚠️ url 用 `/upload/<名>` 那个公网地址，**不再内联 base64**
        //      （内联那坨会被当正文存进库、每轮重发；那天 87 万 token 就是它）。
        //   ⚠️ 别把这条改回字符串——那是 10-05 下午我犯的错：以为"模型只吃 base64/http"，
        //      就把图整块撤了，结果我得调工具才看得见。
        function imageUrlsFor(msg) {
            return (msg.attachments || [])
                .filter(a => a && a.kind === 'image')
                .map(a => a.visionUrl || a.dataUrl)          // 优先给模型那份（base64）
                .filter(u => typeof u === 'string' && /^data:image\//.test(u));   // ⚠️ 只认 base64。
                // 不认 http：网关在外面，拉不到我们这台机器（DeepSeek 回过 400
                // "Failed to download image from https://example.com/upload/..."）。
                // 万一没有 base64（读文件失败/太大缩不动），就退回纯文本那条，消息不会丢。
        }

        function messageToGatewayInput(msg) {
            if (!msg) return '';
            // ⚠️ 判据是"有没有图"，不是"有没有 path"。
            //    表情包带的是 `dataUrl`（base64）、**没有 path** —— 用 `a.path` 过滤会把
            //    它整个漏掉，只剩正文那行 `[表情: 名字]` 发给模型（确保表情包图片作为视觉附件发送给模型，
            //    就是这么来的）。
            const images = (msg.attachments || []).filter(a => a && a.kind === 'image');
            if (images.length) {
                const base = messageToGatewayText(msg);
                // 路径只有落盘的图才有（表情包没有）——有就附一行，前端靠它贴回缩略图。
                // 第 20 轮：附件里若混着语音（kind === 'audio'），也附一行 `[语音: /path]`，
                // 跟图一样是落库正文的一部分（前端靠它就地出 <audio> 播放器）。
                const pathLines = images
                    .filter(a => a.path)
                    .map(a => `[图片: ${a.path}]`)
                    .concat((msg.attachments || [])
                        .filter(a => a && a.kind === 'audio' && a.path)
                        .map(a => `[语音: ${a.path}]`))
                    .join('\n');
                const text = [base, pathLines].filter(Boolean).join('\n\n');
                const urls = imageUrlsFor(msg);
                if (!urls.length) return text;      // 图还没成形（上传失败/转换失败）——退回纯文本，别丢消息
                return [{ type: 'text', text: text }]
                    .concat(urls.map(u => ({ type: 'image_url', image_url: { url: u } })));
            }
            // 第 20 轮：只有语音、没有图那条。前端现在没有发音频的入口，但判据先留着 ——
            // 附件里出现 kind === 'audio'（带落盘 path）就把它写成正文里那一行。
            const audios = (msg.attachments || []).filter(a => a && a.kind === 'audio' && a.path);
            if (audios.length) {
                const base = messageToGatewayText(msg);
                const audioLines = audios.map(a => `[语音: ${a.path}]`).join('\n');
                return [base, audioLines].filter(Boolean).join('\n\n');
            }
            return messageToGatewayText(msg);
        }

        // input 是这一轮要发给网关的东西：一段文字，或者带图时的 content 数组
        // （历史在网关会话里，前端只发新输入）；
        // userMsg 是这条输入在前端对应的那条消息；
        // options.sessionId 送到哪条会话，options.silent 只送不画（切走的那条会话）。
        // 返回 { ok, failed }：队列靠它标「未送达」。
        async function fetchAIResponse(input, userMsg, options = {}) {
            // 设置页输入框的最新值先生效（模型 / 可选 key），不需要先点“保存”
            syncConfigFromInputs();
            setLoadingState(true);

            // 先摆一条空的 AI 消息占位，流式往里填。
            // 第十八轮：这一轮按「段」累积（见下面 current / sealSegment）——
            // 「说话 → 工具 → 说话」在屏幕上就是 正文段 / 工具块 / 正文段，
            // 不再把整轮的正文全塞进同一条 aiMsg（那样收尾重拉时前面几段会被并进折叠）。
            const aiMsg = {
                id: newMessageId(),
                role: "assistant",
                content: "",
                reasoning: "",
                tools: [],
                ts: Date.now(),
                origin: 'local',
                silent: !!options.silent,
                isStreaming: true
            };
            // 这一轮的所有正文档（收尾出错要跟网关对账时，靠它把本地这几条一次摘干净）。
            const segments = [aiMsg];
            let current = aiMsg;   // 当前这一段：正文往它身上加

            if (!options.silent) {
                messages.push(aiMsg);
                renderMessages({ toBottom: true });
            }

            // 起一段新的正文档（还没吐字，屏幕上先是个「正在输出」的光标气泡）
            const startSegment = () => ({
                id: newMessageId(),
                role: "assistant",
                content: "",
                reasoning: "",
                tools: [],
                ts: Date.now(),
                origin: 'local',
                silent: !!options.silent,
                isStreaming: true
            });

            // 碰到工具事件 = 这一段的边界（第十八轮第 1 条）：
            // 当前段有正文就封口（isStreaming=false，定下来），后面的话另起一段。
            // 当前段还没正文（比如模型先调工具再说话）就不封——工具直接跟后面那段一起，
            // 免得屏幕上冒出一堆空气泡。
            const sealSegment = () => {
                if (!current.content || !current.content.trim()) return false;
                current.isStreaming = false;
                current.sealed = true;
                current = startSegment();
                segments.push(current);
                if (!options.silent) {
                    // 新段要上屏；贴不贴底沿用 renderMessages 的默认（她在翻历史就不动她）。
                    messages.push(current);
                    renderMessages();
                }
                return true;
            };

            // 流式逐字上屏：重绘节流到约 60ms，避免每个 chunk 都全量重排
            let pendingRender = false;
            let lastRenderAt = 0;
            const paint = () => {
                const now = performance.now();
                const wait = Math.max(0, 60 - (now - lastRenderAt));
                if (wait > 0) {
                    if (!pendingRender) {
                        pendingRender = true;
                        setTimeout(() => { pendingRender = false; paint(); }, wait);
                    }
                    return;
                }
                lastRenderAt = now;
                // 只重画正在流式输出的这一条气泡。
                // 全量 renderMessages 在几百条历史下要上百毫秒，而流式期间是每 60ms 一次，
                // 等于边输出边把整屏推倒重来 —— 这时候往上翻历史必然卡、必然被打断（验收 1）。
                // 找不到那条气泡（换了会话 / 还没画出来）才退回全量重绘。
                // 第十八轮：只重画**当前这一段**（封口那几段已经定下来、不再动）。
                if (!paintStreamingBubble(current)) renderMessages();
            };

            // 这一轮发出去之前，网关上最新一条已显示的行 id。出错要跟网关对账时靠它判断
            // 「网关那头到底答完没有」（比它新的 assistant 行 = 这一轮的回复已经落地了）。
            const roundWatermark = newestGatewayRowId();

            try {
                // 只发这一轮的新输入：历史在网关会话里，不在前端（前端不存历史）
                const result = await streamHermesChat(input, {
                    // 纯图（没写字）时 input 是数组、没有文字段：onDelta 照旧只认网关给的 delta
                    onDelta: (delta) => {
                        current.content += delta;
                        if (!options.silent) paint();
                    },
                    // 思考链（第十九轮改）：网关补丁 #4 之后，流里有**真**思考链了 ——
                    // `reasoning.delta`（内容是模型 reasoning，跟 `assistant.delta` 的正文不是
                    // 一段）。攒进这一段的 `reasoning` 就能「边写边出」（渲染在「展开更多 N 步」
                    // 那一步的灰字里，见 buildRoundFlow / buildFlowStep）。
                    // ⚠️ 收尾 refreshGatewayTail() 会把本地这条换成网关记录那条，网关那份
                    //    `reasoning_content` 是真身；`CARRY_FIELDS` 里没有 'reasoning'，所以
                    //    直播攒的这份不会盖掉它（只在直播期间用，收尾以网关那份为准）。
                    onReasoning: (delta) => {
                        if (!delta) return;
                        current.reasoning = (current.reasoning || '') + delta;
                        if (!options.silent) paint();
                    },
                    // `tool.progress{tool_name:"_thinking"}` 的 delta 实测推的是**正文截断**
                    // （跟同一轮 `assistant.delta` 同源，抓帧确认）——第十九轮起
                    // **不拿它当思考链**（只记个数，方便排查「网关到底推没推」）。
                    // 普通工具不在这里：走下面的 onToolEvent（WebUI 就是在这儿把正文挤掉的）。
                    onToolProgress: (data) => {
                        const tname = String(data.tool_name || '');
                        if (tname === '_thinking') {
                            // 收到了，但**不当思考链**（那还是正文）；真思考走上面的 onReasoning。
                            current.liveThinkingFrames = (current.liveThinkingFrames || 0) + 1;
                            return;
                        }
                        // 普通工具的第一个进度：也算这一段的边界（真机里 tool.started 一般先到）
                        if (tname) sealSegment();
                    },
                    onToolEvent: (event, data) => {
                        const name = data.tool_name || data.name || '';
                        if (!name) return;
                        // 工具事件就是「一段的边界」（第十八轮第 1 条）：先把前一段封口。
                        sealSegment();
                        current.tools = current.tools || [];
                        const running = current.tools.find(t => t.name === name && !t.done);
                        if (event === 'tool.started') {
                            current.tools.push({
                                name: name,
                                arguments: data.args ? JSON.stringify(data.args) : '',
                                result: data.preview || '',
                                done: false
                            });
                        } else if (running) {
                            running.done = true;
                            if (data.preview) running.result = data.preview;
                        } else {
                            current.tools.push({
                                name: name,
                                arguments: data.args ? JSON.stringify(data.args) : '',
                                result: data.preview || '',
                                done: true
                            });
                        }
                        if (!options.silent) paint();
                    }
                }, { sessionId: options.sessionId });

                // 网关给的是完整最终正文：以它为准，避免最后一个 chunk 丢尾。
                // ⚠️ 第十八轮这一轮分了段：这份「最终正文」只能贴回**当前这一段**——
                //    前面已经封口的几段是真实发生过的，不能被这一句盖掉 / 吞掉。
                //    只在「当前段还是空的」或「它就是这一段更全的版本」时才认它。
                if (result.content) {
                    const cur = current.content || '';
                    if (!cur.trim() || result.content === cur || result.content.startsWith(cur)) {
                        current.content = result.content;
                    }
                }
                // 思考链：直播已经由 onReasoning 从 `reasoning.delta` 攒进各段的 `reasoning` 了；
                // 收尾 refreshGatewayTail() 会把网关记录的 reasoning_content 带回来当准。

                segments.forEach(s => { s.isStreaming = false; });

                // 智能表情包回复逻辑：如果回复中包含某些关键词，会带一个表情包
                handleAISmartSticker(current);

                renderMessages();
                setLoadingState(false);
                await refreshGatewayTail();
                // 这一轮刚说完：把「先别塌」的标记落到收尾对齐后的那条 assistant 上，
                // 再重画一次让它的思考链按新默认（展开）出来（第六轮第 1 条）。
                // silent（送的是已切走的那条会话）不在这个屏上画，也不该动当前屏的标记。
                if (!options.silent) {
                    markJustFinishedThinking();
                    renderMessages();
                }
                return { ok: true, failed: false };

            } catch (err) {
                console.error(err);
                // ⚠️ 前端出错**不许撒谎**（第七轮第 3 条）：
                // 原来这里直接盖一条「抱歉，我现在连不上 Hermes 网关」——可 nginx 那边的日志里
                // `POST …/chat/stream` 全是 200，网关收到也答完了。她那句是前端自己编的，
                // 盖上之后还真回复就看不见了；`localOnly` 又给这条打了「拒绝跟网关对账」的标记，
                // 于是这条假错误永远不会被纠正（「假的盖住真的」能长期存在的原因）。
                // 触发场景：iOS Safari 在后台会掐掉前台的流式连接 —— 她在几条会话之间切来切去时最容易撞上。
                //
                // 先跟网关对一眼最新一页：这一轮其实答完了 → 把真回复贴回来，别挂错误。
                let reconciled = false;
                try {
                    if (hermesSessionId) {
                        const page = await fetchHistoryTail({
                            sessionId: options.sessionId,
                            knownNewest: (!options.sessionId || options.sessionId === hermesSessionId) ? historyState.newestId : 0
                        });
                        const answered = page.rows.some(r =>
                            String((r && r.role) || '').toLowerCase() === 'assistant'
                            && Number(r.id) > roundWatermark);
                        if (answered) {
                            // 网关答完了：把本地这条占位丢掉，让网关那条真的顶回来
                            // （正文、思考链、工具都是完整那份，比流到一半的更全）。
                            // 第十八轮：这一轮可能分了好几段，一次全摘干净。
                            messages = messages.filter(m => segments.indexOf(m) === -1);
                            applyTailPage(page.rows, page);
                            reconciled = true;
                        }
                    }
                } catch (probeErr) {
                    console.warn('[助手] 出错后跟网关对账失败:', probeErr && probeErr.message);
                }

                setLoadingState(false);
                if (reconciled) {
                    // 对上了：不挂错误，跟正常收尾一样画一遍（刚结束的思考链默认展开）。
                    if (!options.silent) {
                        markJustFinishedThinking();
                        renderMessages();
                    }
                    return { ok: true, failed: false };
                }

                // 真对不上才说话，而且说人话：让她知道「可能已经发出去了 / 答完了」，
                // 而不是「连不上网关」（那句话让她以为没发出去，其实发出去了）。
                const reason = err && err.message ? `（${err.message}）` : '';
                current.content = `我这边断了，网关那头可能已经答完了。${reason}\n` +
                    `先刷新一下看它的回复在不在；要是它没答上，再发一句我接着听。`;
                segments.forEach(s => { s.isStreaming = false; s.pending = false; });
                // 这条本地提示不是网关记录，先留着；但带上水位线——下一次成功对齐时，
                // 只要网关那边出现了比它新的同角色行，就把这条假提示丢掉（别再「假的盖住真的」）。
                segments.forEach(s => { s.localOnly = true; s.gwWatermark = roundWatermark; });
                if (!options.silent) renderMessages();
                return { ok: false, failed: true };
            }
        }

        // 一轮说完，把最新一页从网关拉回来对齐：
        // 屏幕上的东西就是网关上存的那一份（时间戳 / id / 思考链都对得上），
        // 本地还没送到的、正在流的那些留在原地不动。
        async function refreshGatewayTail() {
            if (!hermesSessionId) return;
            try {
                const page = await fetchHistoryTail({ knownNewest: historyState.newestId });
                applyTailPage(page.rows, page);
                archiveIngest(hermesSessionId, page.rows, { reachedStart: page.reachedStart }).catch(() => {});
                renderMessages();
                renderSessions();
            } catch (err) {
                // 拉不动不算失败：本地这一份还在屏幕上，下一轮再说
                console.warn('[助手] 收尾对齐网关历史失败:', err.message);
                setHistoryStatus(`收尾对齐失败：${err.message}`, true);
            }
        }

        // 表情包：由助手主动标记，不是关键词自动触发。
        //
        // 原来那版是「回复里含 好/对/收到 就自动贴一张图」——那两个字太常用，
        // 等于每条回复都可能被硬塞一张表情包，看着像有反应，其实是机械触发
        // （跟「回音壁」同一类毛病）。现在改成：助手想发的时候在正文里写
        // 表情包：由助手主动标记，不是关键词自动触发。
        // [表情:贴贴] / [表情:抱抱] / [表情:收到]，前端看到标记才出图。
        //
        // 第十四轮起，剥标记 / 出图这件事统一挪到了渲染出口（normalizeMessageForDisplay）——
        // 流式那一轮和「从网关拉历史」两路都经过它，不再只在这儿做一次（做一次会被
        // 紧接着的 refreshGatewayTail 用网关那份正文顶掉）。这里只留个名字，调用点不动。
        function handleAISmartSticker(aiNode) {
            normalizeMessageForDisplay(aiNode);
        }

        // 任务 3：前端这套压缩/总结整段拆了。
        // checkAutoSummaryThreshold / summarizeCurrentSession / triggerManualSummary 三个函数
        // 连同历史弹窗里的「✨ 总结开新窗」按钮一起删掉 —— 压缩归网关，
        // 前端再总结一次就是两套逻辑打架（任务 8 已经先停掉调用，这里把函数也拆干净）。
        // 设置面板里那两个控件（自动总结阈值 / 方式）保留标灰，见任务 8。

        // 输出中的视觉提示（任务 4）。
        // **不再禁用输入框、不动 placeholder** —— 等它说话的时候照样能接着写、接着发；
        // 「它正在输出」这件事由流式气泡上的光标（cursor-blink）自己说明。
        function setLoadingState(loading) {
            const input = document.getElementById('chat-input');
            const btn = document.getElementById('chat-send-btn');
            if (input) {
                input.disabled = false;
                input.placeholder = "跟助手说点什么…";
            }
            if (!btn) return;
            btn.disabled = false;
            if (loading) btn.classList.add('opacity-60');
            else btn.classList.remove('opacity-60');
        }
