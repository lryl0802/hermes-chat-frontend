/* 抽鬼牌：主对话内的小游戏。
 *
 * 牌局活在这个文件里，另用本会话的 localStorage 快照支持刷新恢复。轮到助手时，
 * 三行牌面通过主对话现有的 enqueueUserMessage 发出去；这里只读主对话的消息，
 * 等他的回复，不直接改 messages，也不另开模型请求。
 */
(function (global) {
    'use strict';

    const START_MARKER = '[[块开始: 抽鬼牌 | game]]';
    const END_MARKER = '[[块结束]]';
    const SUITS = [
        { key: 'spade', mark: '♠', red: false },
        { key: 'heart', mark: '♥', red: true },
        { key: 'club', mark: '♣', red: false },
        { key: 'diamond', mark: '♦', red: true }
    ];
    const RANK_LABELS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
    const CN_DIGITS = {
        零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4,
        五: 5, 六: 6, 七: 7, 八: 8, 九: 9
    };
    // 这是模型控制牌局时唯一认的语法。整行锚死，避免正文里聊到
    // “你刚才抽第 3 张”时被误当成这一轮的操作指令。
    // C. 助手每次回复都会把「抽第 N 张」放在单独一行（通常放最后）；
    // 前端只认这一行，其余正文可以留在前后别行。
    // 末尾必须宽容。
    // 之前只允许 [。.!！] 收尾，可我习惯在句末挂一个 🫧——
    // 「抽第 5 张🫧」整行就对不上，面板报「没有独立一行的指令」，一整晚卡在这。
    // 现在允许任何非中英文、非数字的字符收尾（标点、空格、emoji 都行）。
    const DRAW_LINE_RE = /^\s*(?:抽\s*)?第\s*([0-9零〇一二两三四五六七八九十百]+)\s*张[^0-9A-Za-z\u4e00-\u9fa5]*$/;
    const BOARD_LINE_PATTERNS = [
        /^你的手牌：/,
        /^她手里有 \d+ 张牌（背面朝上，你看不见）$/,
        /^轮到你抽，1-\d+ 选一个$/
    ];
    const CONVERSATION_LIMIT = 30;
    const REPLY_TIMEOUT_MS = 120000;
    const STORAGE_PREFIX = 'app_oldmaid_state_v1:';

    let state = null;
    let root = null;
    let launcher = null;
    let transport = fakeModelTransport;
    let chatObserver = null;
    let conversationRefreshTimer = 0;
    let conversationSignature = '';
    let recoveryError = '';
    let recoveryQueued = false;
    const reportingGames = new WeakSet();

    function createDeck() {
        const deck = [];
        SUITS.forEach(suit => {
            RANK_LABELS.forEach((label, rankIndex) => {
                const rank = rankIndex + 1;
                deck.push({
                    id: `${suit.key}-${rank}`,
                    suit: suit.key,
                    suitMark: suit.mark,
                    red: suit.red,
                    rank,
                    label,
                    joker: false
                });
            });
        });
        deck.push({
            id: 'joker',
            suit: 'joker',
            suitMark: '★',
            red: false,
            rank: 0,
            label: '鬼',
            joker: true
        });
        return deck;
    }

    function shuffle(cards, random) {
        const rand = typeof random === 'function' ? random : Math.random;
        const copy = cards.slice();
        for (let i = copy.length - 1; i > 0; i--) {
            const j = Math.floor(rand() * (i + 1));
            const card = copy[i];
            copy[i] = copy[j];
            copy[j] = card;
        }
        return copy;
    }

    function deal(deck, random) {
        const shuffled = shuffle(deck, random);
        return {
            user: shuffled.slice(0, 27),
            model: shuffled.slice(27)
        };
    }

    // 同一手牌里同点数的牌，两张就算一对。先收对子再开始，
    // 这样玩家看到的剩余张数和真实可抽位置从一开始就是一致的。
    function discardPairs(hand) {
        const byRank = new Map();
        const jokers = [];
        hand.forEach(card => {
            if (card.joker) {
                jokers.push(card);
                return;
            }
            if (!byRank.has(card.rank)) byRank.set(card.rank, []);
            byRank.get(card.rank).push(card);
        });

        const kept = [];
        const discarded = [];
        byRank.forEach(cards => {
            const pairCount = Math.floor(cards.length / 2) * 2;
            discarded.push.apply(discarded, cards.slice(0, pairCount));
            kept.push.apply(kept, cards.slice(pairCount));
        });
        kept.push.apply(kept, jokers);
        return { hand: sortHand(kept), discarded };
    }

    function sortHand(hand) {
        return hand.slice().sort((a, b) => {
            if (a.joker !== b.joker) return a.joker ? 1 : -1;
            if (a.rank !== b.rank) return a.rank - b.rank;
            return String(a.suit).localeCompare(String(b.suit));
        });
    }

    function createGame(random) {
        const dealt = deal(createDeck(), random);
        const userStart = discardPairs(dealt.user);
        const modelStart = discardPairs(dealt.model);
        const game = {
            phase: 'playing',
            turn: 'user',
            busy: false,
            hands: {
                user: userStart.hand,
                model: modelStart.hand
            },
            discarded: userStart.discarded.concat(modelStart.discarded),
            initialDiscarded: userStart.discarded.length + modelStart.discarded.length,
            log: [],
            modelReply: '',
            resultSent: false,
            error: '',
            winner: '',
            loser: '',
            blockStarted: false,
            blockEnded: false,
            markerLines: [],
            pendingReply: null,
            animation: null,
            startedAt: Date.now(),
            // 回复的消息 id 一旦消费就不能再用。放在牌局状态里，
            // 刷新恢复时也一起带回来，避免同一段助手正文推进两手。
            consumedReplyIds: new Set(),
            // 打乱位置和发牌用同一个随机源，测试注入固定随机数时仍可复现。
            random: typeof random === 'function' ? random : Math.random
        };
        game.log.push(`开局：你 ${game.hands.user.length} 张，助手 ${game.hands.model.length} 张。`);
        if (game.initialDiscarded) game.log.push(`自动收走 ${game.initialDiscarded} 张对子。`);
        settleGame(game);
        return game;
    }

    function sameRank(a, b) {
        return !!a && !!b && !a.joker && !b.joker && a.rank === b.rank;
    }

    // 抽牌动作是一个纯状态变化：从对方手牌移除一张，再看自己手里有没有同点数。
    // 返回抽到的牌和是否成对，界面与测试都只看这个结果。
    function drawCard(game, actor, requestedIndex, random) {
        if (!game || game.phase !== 'playing') return { ok: false, reason: 'not-playing' };
        if (actor !== 'user' && actor !== 'model') return { ok: false, reason: 'bad-actor' };
        if (game.turn !== actor) return { ok: false, reason: 'not-your-turn' };
        if (game.busy) return { ok: false, reason: 'busy' };

        const target = actor === 'user' ? 'model' : 'user';
        const source = game.hands[target];
        if (!source.length) return { ok: false, reason: 'empty-hand' };

        // 牌位缺失或越界时明确拒绝，不拿第一张兜底。回复识别那边会停手报错，
        // 用户点击也只可能传来当前牌背上的合法下标。
        const numericIndex = Number(requestedIndex);
        if (!Number.isFinite(numericIndex) || numericIndex < 0 || numericIndex >= source.length) {
            return { ok: false, reason: 'bad-index' };
        }
        const index = Math.trunc(numericIndex);
        const card = source.splice(index, 1)[0];
        const own = game.hands[actor];
        const matchIndex = own.findIndex(item => sameRank(item, card));

        let paired = false;
        let matchedCard = null;
        if (matchIndex >= 0) {
            matchedCard = own.splice(matchIndex, 1)[0];
            game.discarded.push(matchedCard, card);
            paired = true;
        } else {
            own.push(card);
        }

        // 以前这里会把刚抽到的牌重新排序，鬼牌因此总落在最后。
        // 每次抽完把双方的手牌都重新洗乱；牌只换位置，不换身份，
        // 这样对子判定和剩余张数不受影响，牌背却无法靠位置猜。
        const drawRandom = typeof random === 'function' ? random : game.random;
        game.hands[actor] = shuffle(own, drawRandom);
        game.hands[target] = shuffle(game.hands[target], drawRandom);

        const actorName = actor === 'user' ? '你' : '助手';
        const targetName = target === 'user' ? '你' : '助手';
        game.log.push(`${actorName}从${targetName}手里抽走第 ${index + 1} 张。`);
        game.log.push(paired
            ? `成对，${matchedCard.label} 和 ${card.label} 一起丢掉。`
            : `没配上，${card.joker ? '鬼牌' : card.label} 留在${actorName}手里。`);

        settleGame(game);
        if (game.phase === 'playing') game.turn = target;
        return { ok: true, card, paired, matchedCard, index };
    }

    function settleGame(game) {
        const userCount = game.hands.user.length;
        const modelCount = game.hands.model.length;
        if (userCount && modelCount) return false;

        // 抽鬼牌结束时，空手的一方安全；另一方手里那唯一的鬼牌就是输因。
        game.phase = 'finished';
        game.busy = false;
        game.turn = '';
        if (!userCount) {
            game.winner = 'user';
            game.loser = 'model';
        } else {
            game.winner = 'model';
            game.loser = 'user';
        }
        game.log.push(game.loser === 'user' ? '你手里只剩鬼牌，这局你输了。' : '助手手里只剩鬼牌，这局你赢了。');
        return true;
    }

    function cnNumber(text) {
        if (!text) return NaN;
        if (/^\d+$/.test(text)) return parseInt(text, 10);
        if (text === '十') return 10;
        const tenAt = text.indexOf('十');
        if (tenAt >= 0) {
            const left = tenAt === 0 ? 1 : CN_DIGITS[text[tenAt - 1]];
            const right = tenAt === text.length - 1 ? 0 : CN_DIGITS[text[tenAt + 1]];
            if (left === undefined || right === undefined) return NaN;
            return left * 10 + right;
        }
        let value = 0;
        for (const ch of text) {
            if (CN_DIGITS[ch] === undefined) return NaN;
            value = value * 10 + CN_DIGITS[ch];
        }
        return value;
    }

    // 指令必须独占一行。正文里顺口提到“抽第 N 张”只当聊天，
    // 不能推进牌局；整行抓取也让其余回复能原样留在对话区。
    function extractDrawCommand(reply) {
        const lines = String(reply == null ? '' : reply).replace(/\r\n?/g, '\n').split('\n');
        for (let index = 0; index < lines.length; index++) {
            const line = lines[index].trim();
            const match = line.match(DRAW_LINE_RE);
            if (!match) continue;
            const number = cnNumber(match[1]);
            if (!Number.isFinite(number) || number < 1) continue;
            return {
                line,
                token: match[1],
                number,
                displayText: lines.filter((item, lineIndex) => lineIndex !== index).join('\n').trim()
            };
        }
        return { line: '', token: '', number: NaN, displayText: lines.join('\n').trim() };
    }

    // 这里只做纯换算；找不到独立行、数字不合法或越过当前手牌范围时返回 null。
    // 正式牌局由调用方停手报错，绝不把普通正文或越界数字猜成第一张。
    function parseDrawIndex(reply, handSize) {
        const command = extractDrawCommand(reply);
        if (!command.line || !Number.isFinite(command.number)) return null;
        const size = Math.max(0, Math.trunc(Number(handSize) || 0));
        if (!size || command.number > size) return null;
        return Math.trunc(command.number) - 1;
    }

    // 每次只给模型这三行，且不带历史。它不需要知道上一轮，
    // 只要按当前局面回一个位置；状态全由前端持有。
    // 原来只发了「她手里有几张」，没发自己手里是什么牌，
    // 这样模型只能瞎抽，不叫下棋。抽鬼牌真正需要的判断全在自己手里有什么，
    // 所以必须把自己的牌一起送过去。
    function makeModelPrompt(handCount, myHand) {
        const mine = Array.isArray(myHand) && myHand.length
            ? myHand.map(card => (card && card.label) || '?').join(' ')
            : '（空）';
        return [
            `你的手牌：${mine}`,
            `她手里有 ${handCount} 张牌（背面朝上，你看不见）`,
            `轮到你抽，1-${Math.max(1, handCount)} 选一个`
        ].join('\n');
    }

    // 她把话和牌一起提交时，话在前，原有三行牌面原样留在末尾。
    // 这样仍然只有一条主对话消息，模型既听得到她说什么，也拿到完整牌面。
    function makeRoundMessage(spokenText, handCount, myHand) {
        const speech = String(spokenText == null ? '' : spokenText).trim();
        const board = makeModelPrompt(handCount, myHand);
        return speech ? `${speech}\n\n${board}` : board;
    }

    // 主对话里的 messages 是页面顶层的会话数组。这里只读，用来确认哪条助手回复
    // 排在本轮三行消息之后；发送和落库仍然全部交给主对话自己的函数。
    function mainConversationMessages() {
        try {
            return typeof messages !== 'undefined' && Array.isArray(messages) ? messages : null;
        } catch (err) {
            return null;
        }
    }

    function mainChatSessionId() {
        try {
            return typeof hermesSessionId !== 'undefined' ? String(hermesSessionId || '') : '';
        } catch (err) {
            return '';
        }
    }

    function contentText(content) {
        if (typeof content === 'string') return content;
        if (!Array.isArray(content)) return '';
        return content.map(part => {
            if (typeof part === 'string') return part;
            return part && typeof part.text === 'string' ? part.text : '';
        }).join('');
    }

    function messageIdOf(msg) {
        if (!msg) return '';
        if (msg.id !== undefined && msg.id !== null && String(msg.id)) return String(msg.id);
        if (msg.gwId !== undefined && msg.gwId !== null && String(msg.gwId)) return String(msg.gwId);
        return '';
    }

    // 网关对账会把本地占位换成 gw-id 那一刻的新对象。网关 id 比本地临时 id 稳定，
    // 所以水位线和“已消费”都优先记 gw:<id>，同时保留实际消息 id 兜底。
    function messageKey(msg) {
        if (!msg) return '';
        if (msg.gwId !== undefined && msg.gwId !== null && String(msg.gwId)) {
            return `gw:${String(msg.gwId)}`;
        }
        return messageIdOf(msg) ? `id:${messageIdOf(msg)}` : '';
    }

    function replyIdentityKeys(msg) {
        const keys = [];
        const key = messageKey(msg);
        const id = messageIdOf(msg);
        if (key) keys.push(key);
        if (id && keys.indexOf(`id:${id}`) < 0) keys.push(`id:${id}`);
        if (msg && msg.gwId !== undefined && msg.gwId !== null) {
            const gwKey = `gw:${String(msg.gwId)}`;
            if (keys.indexOf(gwKey) < 0) keys.push(gwKey);
        }
        return keys;
    }

    function consumedSet(value) {
        if (value instanceof Set) return value;
        return new Set(Array.isArray(value) ? value.map(String) : []);
    }

    function replyIsConsumed(msg, consumed) {
        const used = consumedSet(consumed);
        return replyIdentityKeys(msg).some(key => used.has(key));
    }

    function markReplyConsumed(msg, consumed) {
        const used = consumedSet(consumed);
        replyIdentityKeys(msg).forEach(key => used.add(key));
    }

    function findMessageIndexByIdentity(list, key, id) {
        const rows = Array.isArray(list) ? list : [];
        if (key && key.indexOf('gw:') === 0) {
            const gwId = key.slice(3);
            for (let i = rows.length - 1; i >= 0; i--) {
                const row = rows[i];
                if (row && row.gwId !== undefined && row.gwId !== null && String(row.gwId) === gwId) return i;
            }
        }
        if (key) {
            for (let i = rows.length - 1; i >= 0; i--) {
                if (messageKey(rows[i]) === key) return i;
            }
        }
        if (id) {
            for (let i = rows.length - 1; i >= 0; i--) {
                if (messageIdOf(rows[i]) === String(id)) return i;
            }
        }
        return -1;
    }

    // 本轮只看水位线之后的消息。万一对账时水位线那条本地占位被替换掉，
    // 就退到本轮 user 消息之后；两条都找不到时宁可停手，也绝不扫回旧回复。
    function replyWindowStart(receipt, messagesNow) {
        if (!receipt) return -1;
        const waterlineIndex = findMessageIndexByIdentity(
            messagesNow,
            receipt.waterlineKey,
            receipt.waterlineId
        );
        if (waterlineIndex >= 0) return waterlineIndex + 1;

        const promptIndex = findMessageIndexByIdentity(
            messagesNow,
            receipt.promptKey,
            receipt.promptId
        );
        if (promptIndex >= 0) return promptIndex + 1;

        // 两条本地记录都被网关行替换掉时，用这一轮唯一的三行牌面正文从末尾认回
        // user 消息。只接受发送时刻之后的那条，仍然不会把上一局指令放进来。
        const promptText = String(receipt.promptText || '').trim();
        if (promptText) {
            const earliest = Number(receipt.startedAt) - 2000;
            for (let i = messagesNow.length - 1; i >= 0; i--) {
                const msg = messagesNow[i];
                if (!msg || msg.role !== 'user') continue;
                const ts = Number(msg.ts);
                if (Number.isFinite(ts) && ts >= earliest
                    && contentText(msg.content).trim() === promptText) {
                    return i + 1;
                }
            }
        }
        return -1;
    }

    function findDrawReply(messagesNow, startIndex, consumed) {
        const rows = Array.isArray(messagesNow) ? messagesNow : [];
        let found = null;
        for (let i = Math.max(0, Number(startIndex) || 0); i < rows.length; i++) {
            const msg = rows[i];
            if (!msg || msg.role !== 'assistant') continue;
            const text = contentText(msg.content);
            if (!text.trim()) continue;
            const command = extractDrawCommand(text);
            if (!command.line || replyIsConsumed(msg, consumed)) continue;
            found = {
                index: i,
                text,
                messageId: messageIdOf(msg),
                messageKey: messageKey(msg),
                command
            };
        }
        return found;
    }

    function stripTrailingBlankLines(lines) {
        while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
        return lines;
    }

    // 面板只展示她真正说的话。发给模型的最后三行是牌局协议，
    // 既不是聊天内容，也不该把输入框里的一句话淹没掉。
    function stripBoardPrompt(text) {
        const lines = stripTrailingBlankLines(String(text || '').replace(/\r\n?/g, '\n').split('\n'));
        if (lines.length < 3) return lines.join('\n').trim();
        const tail = lines.slice(-3);
        const isBoard = BOARD_LINE_PATTERNS.every((pattern, index) => pattern.test(tail[index].trim()));
        return (isBoard ? lines.slice(0, -3) : lines).join('\n').trim();
    }

    function stripMarkerLines(text) {
        return String(text || '')
            .split('\n')
            .filter(line => {
                const value = line.trim();
                return value !== START_MARKER && value !== END_MARKER;
            })
            .join('\n')
            .trim();
    }

    function conversationTextForMessage(msg) {
        if (!msg || (msg.role !== 'user' && msg.role !== 'assistant')) return '';
        let text = contentText(msg.content);
        if (msg.role === 'user') text = stripBoardPrompt(text);
        else text = extractDrawCommand(text).displayText;
        return stripMarkerLines(text);
    }

    function conversationIsNearBottom(host) {
        return host.scrollHeight - host.scrollTop - host.clientHeight <= 28;
    }

    function renderConversation(forceBottom) {
        if (!root) return;
        const host = root.querySelector('[data-oldmaid-conversation]');
        if (!host) return;
        const list = mainConversationMessages() || [];
        const rows = [];
        list.forEach(msg => {
            const text = conversationTextForMessage(msg);
            if (!text) return;
            rows.push({
                id: String(msg.id || msg.gwId || ''),
                role: msg.role,
                text
            });
        });
        const recent = rows.slice(-CONVERSATION_LIMIT);
        const signature = recent.map(row => `${row.id}\u0000${row.role}\u0000${row.text}`).join('\u0001');
        if (!forceBottom && signature === conversationSignature) {
            renderComposerState();
            return;
        }

        const stick = forceBottom || conversationIsNearBottom(host);
        const oldTop = host.scrollTop;
        conversationSignature = signature;
        host.replaceChildren();
        if (!recent.length) {
            const empty = global.document.createElement('p');
            empty.className = 'oldmaid-conversation-empty';
            empty.textContent = '这里的对话会跟着主聊天更新。';
            host.appendChild(empty);
            return;
        }

        recent.forEach(row => {
            const wrap = global.document.createElement('div');
            wrap.className = `oldmaid-message is-${row.role}`;
            const name = global.document.createElement('div');
            name.className = 'oldmaid-message-name';
            name.textContent = row.role === 'user' ? '你' : '助手';
            const bubble = global.document.createElement('div');
            bubble.className = 'oldmaid-message-bubble';
            bubble.textContent = row.text;
            wrap.appendChild(name);
            wrap.appendChild(bubble);
            host.appendChild(wrap);
        });

        if (stick) host.scrollTop = host.scrollHeight;
        else host.scrollTop = oldTop;
    }

    function scheduleConversationRender() {
        if (conversationRefreshTimer) return;
        conversationRefreshTimer = global.setTimeout(() => {
            conversationRefreshTimer = 0;
            renderConversation(false);
            scheduleConversationRecovery();
        }, 40);
    }

    function startChatObserver() {
        if (typeof global.MutationObserver !== 'function') return;
        const chatMessages = global.document.getElementById('chat-messages');
        if (!chatMessages) return;
        if (chatObserver) chatObserver.disconnect();
        chatObserver = new global.MutationObserver(scheduleConversationRender);
        // 主对话既会整段重画，也会流式改文字；两条路都只看，不反向改 DOM。
        chatObserver.observe(chatMessages, {
            childList: true,
            subtree: true,
            characterData: true
        });
    }

    function stopChatObserver() {
        if (chatObserver) chatObserver.disconnect();
        chatObserver = null;
        if (conversationRefreshTimer) global.clearTimeout(conversationRefreshTimer);
        conversationRefreshTimer = 0;
    }

    function autoGrowComposer() {
        if (!root) return;
        const input = root.querySelector('[data-oldmaid-input]');
        if (!input) return;
        input.style.height = 'auto';
        input.style.height = `${Math.min(96, Math.max(42, input.scrollHeight || 42))}px`;
    }

    function readComposer() {
        const input = root && root.querySelector('[data-oldmaid-input]');
        return input ? String(input.value || '').trim() : '';
    }

    function clearComposer() {
        const input = root && root.querySelector('[data-oldmaid-input]');
        if (!input) return;
        input.value = '';
        autoGrowComposer();
    }

    function renderComposerState() {
        if (!root) return;
        const input = root.querySelector('[data-oldmaid-input]');
        if (!input) return;
        const canTalk = !!state && state.phase === 'playing' && state.turn === 'user' && !state.busy;
        input.disabled = !canTalk;
        input.placeholder = canTalk
            ? '跟助手说点什么… 写完点牌提交'
            : (state && state.phase === 'playing' ? '等这一手走完…' : '开始一局后，在这里说话');
    }

    function delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    // 只看水位线之后的 assistant 消息，并取其中最后一条带独立指令的。
    // 一轮回复可能被拆成多块；旧逻辑只记 lastText，会把指令块整个漏掉。
    // 这里也显式跳过已经消费过的消息 id，同一条回复不能推进两手。
    async function waitForMainChatReply(userMsg, receipt, options = {}) {
        const now = typeof options.now === 'function' ? options.now : Date.now;
        const sleep = typeof options.sleep === 'function' ? options.sleep : delay;
        const readMessages = typeof options.readMessages === 'function'
            ? options.readMessages
            : mainConversationMessages;
        const readSession = typeof options.readSession === 'function'
            ? options.readSession
            : mainChatSessionId;
        const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : REPLY_TIMEOUT_MS;
        const consumed = options.consumed || (state && state.consumedReplyIds) || new Set();
        const deadline = now() + timeoutMs;

        while (now() < deadline) {
            if (userMsg && (userMsg.failed || userMsg.queueState === 'failed')) {
                throw new Error('这一轮没发到主对话，牌局停在当前手；可以重试这一步。');
            }

            const sentSession = String(userMsg && userMsg.sendSessionId || '');
            const currentSession = String(readSession() || '');
            if (sentSession && currentSession && sentSession !== currentSession) {
                throw new Error('对局期间切换了会话，这一手没有完成；切回来可以重试。');
            }

            const list = readMessages();
            if (Array.isArray(list)) {
                const start = replyWindowStart(receipt, list);
                if (start >= 0) {
                    const hit = findDrawReply(list, start, consumed);
                    if (hit) {
                        markReplyConsumed(
                            list[hit.index],
                            consumed
                        );
                        return hit;
                    }
                }

                // queueState 清空 = 这一轮流和收尾对账都已结束。此时仍没有指令，
                // 就明确停手；绝不拿正文里的数字或默认第一张继续走。
                if (userMsg && userMsg.queueState === '' && !userMsg.pending) {
                    if (start < 0) {
                        throw new Error('本轮水位线已经找不到，牌局停在当前手；可以重试这一步。');
                    }
                    throw new Error('助手这条回复里没有独占一行的「抽第 N 张」，这一手先不执行。');
                }
            }
            await sleep(120);
        }
        throw new Error('等助手 120 秒没有等到独占一行的「抽第 N 张」，这一手先停下；可以重试这一步。');
    }

    async function requestModelMove(handCount, myHand, spokenText, game) {
        const send = global.enqueueUserMessage;
        if (typeof send !== 'function') throw new Error('主对话发消息函数还没准备好');
        if (game && state !== game) return '';

        // 牌桌就在主对话页里；这里再确保对话页展开，消息会正常进入当前会话。
        if (typeof global.toggleChat === 'function') global.toggleChat(true);
        if (typeof global.ensureHermesSession === 'function') await global.ensureHermesSession();
        // 等会话的这几百毫秒里她可能已经重新开局；旧一手不能再往新局发牌面。
        if (game && state !== game) return '';

        const prompt = makeRoundMessage(spokenText, handCount, myHand);
        // 水位线必须在三行牌面进入 messages **之前**读。这样上一局残留的
        // “抽第 N 张”即使还躺在对话里，也永远落在本轮扫描范围之外。
        const beforeSend = mainConversationMessages();
        if (!beforeSend) throw new Error('读不到当前主对话的消息，这一手没有发送；可以重试这一步。');
        const last = beforeSend.length ? beforeSend[beforeSend.length - 1] : null;
        const waterline = {
            key: messageKey(last),
            id: messageIdOf(last),
            index: beforeSend.length - 1
        };

        let userMsg = null;
        try {
            userMsg = send(prompt);
        } catch (err) {
            throw new Error(`三行牌面没发进主对话：${err && err.message ? err.message : String(err)}；可以重试这一步。`);
        }
        if (!userMsg || !userMsg.id) throw new Error('三行牌面没有进入主对话');

        const list = mainConversationMessages();
        if (!list) throw new Error('读不到当前主对话的消息');
        const promptIndex = list.findIndex(msg => msg && msg.id === userMsg.id);
        if (promptIndex < 0) throw new Error('三行牌面没有出现在当前主对话里');

        const receipt = {
            userMsg,
            waterlineKey: waterline.key,
            waterlineId: waterline.id,
            waterlineIndex: waterline.index,
            promptKey: messageKey(userMsg),
            promptId: messageIdOf(userMsg),
            promptText: prompt,
            promptIndex,
            startedAt: Date.now()
        };
        if (state) state.pendingReply = receipt;
        try {
            return await waitForMainChatReply(userMsg, receipt, {
                consumed: game && game.consumedReplyIds
            });
        } finally {
            if (state && state.pendingReply === receipt) state.pendingReply = null;
        }
    }

    // 测试和断网调试时仍可注入替身；正式入口默认走主对话。
    async function fakeModelTransport(handCount, myHand) {
        const count = Math.max(1, Number(handCount) || 1);
        return `抽第 ${1 + Math.floor(Math.random() * count)} 张`;
    }

    function storageKey(sessionId) {
        return `${STORAGE_PREFIX}${String(sessionId || '')}`;
    }

    // 刷新只恢复最近一局自己留的快照，不碰主对话内部状态，也不自动重开。
    // 快照按会话分开，切到别的会话时不会把上一场牌搬过来。
    function persistState(game) {
        const target = game || state;
        const sessionId = mainChatSessionId();
        if (!target || !sessionId) return;
        try {
            const stored = Object.assign({}, target, {
                random: null,
                animation: null,
                pendingReply: null,
                busy: false,
                consumedReplyIds: Array.from(target.consumedReplyIds || [])
            });
            global.localStorage.setItem(storageKey(sessionId), JSON.stringify({
                version: 1,
                sessionId,
                savedAt: Date.now(),
                game: stored
            }));
        } catch (err) {
            // 隐私模式 / 配额满了不应打断牌局，只是这一局无法跨刷新恢复。
        }
    }

    function loadSavedState(sessionId) {
        try {
            const raw = global.localStorage.getItem(storageKey(sessionId));
            const saved = raw ? JSON.parse(raw) : null;
            if (!saved || saved.version !== 1 || String(saved.sessionId || '') !== sessionId) return null;
            const game = saved.game;
            if (!game || (game.phase !== 'playing' && game.phase !== 'finished')) return null;
            if (!game.hands || !Array.isArray(game.hands.user) || !Array.isArray(game.hands.model)) return null;
            const restored = Object.assign({}, game, {
                random: Math.random,
                animation: null,
                pendingReply: null,
                busy: false,
                consumedReplyIds: new Set(
                    Array.isArray(game.consumedReplyIds) ? game.consumedReplyIds.map(String) : []
                )
            });
            restored.log = Array.isArray(restored.log) ? restored.log : [];
            restored.discarded = Array.isArray(restored.discarded) ? restored.discarded : [];
            restored.markerLines = Array.isArray(restored.markerLines) ? restored.markerLines : [];
            return restored;
        } catch (err) {
            return null;
        }
    }

    function findOpenOldMaidBlock(list, limit) {
        const rows = Array.isArray(list)
            ? (Number(limit) > 0 ? list.slice(-Number(limit)) : list.slice())
            : [];
        let open = null;
        rows.forEach(msg => {
            const text = contentText(msg && msg.content).replace(/\r\n?/g, '\n');
            text.split('\n').forEach(rawLine => {
                const line = rawLine.trim();
                if (line === START_MARKER) {
                    open = {
                        messageId: messageIdOf(msg),
                        messageKey: messageKey(msg)
                    };
                } else if (line === END_MARKER && open) {
                    open = null;
                }
            });
        });
        return open;
    }

    function attemptConversationRecovery() {
        if (state) return;
        const list = mainConversationMessages();
        if (!Array.isArray(list) || !list.length) return;
        const open = findOpenOldMaidBlock(list, CONVERSATION_LIMIT);
        if (!open) return;

        const sessionId = mainChatSessionId();
        const restored = loadSavedState(sessionId);
        if (restored) {
            state = restored;
            recoveryError = '';
            state.log.push('刷新后接回了上一局。');
            if (state.phase === 'playing' && state.turn === 'model') {
                // 刷新会切断当时那一手的 HTTP 流；牌局本身接回来了，但必须让用户
                // 明确点一次重试，不能假装那一手还在后台跑。
                state.error = '上一局已经接回来了，但助手那一手在刷新时断了；点「重试这一步」重新问。';
            }
            // 这里能走到恢复，说明对话里实际仍缺结束标记。即便快照的内存标志
            // 已经写成“结束”（刚排队就刷新），也要按对话事实补一句，别留下开口块。
            if (state.phase === 'finished') {
                state.blockStarted = true;
                state.blockEnded = false;
                emitBlockLine(END_MARKER, 'end');
            }
            persistState();
            render();
            renderConversation(true);
            return;
        }

        recoveryError = '上一局已经断掉了，要开新的吗？点「开一局新的」就从头来。';
        render();
    }

    function scheduleConversationRecovery() {
        if (recoveryQueued) return;
        recoveryQueued = true;
        global.setTimeout(() => {
            recoveryQueued = false;
            attemptConversationRecovery();
        }, 0);
    }

    // 结束的时候把结果告诉自己。
    // 原来只发一个 [[块结束]]，块里就没有结局——我一整天都是打完这局才
    // 回一句「谁赢的？」，问的都是我本来就该知道的事。
    // 更重要的是：块塌成摘要时，摘要里会缺失胜负结果，因此
    // 摘要停在「把轮次交回去让她抽」就断了。
    // 所以结束这一下必须往对话里发一条结果，让它在块里、在摘要里都在。
    function gameResultText(game) {
        if (!game || game.phase !== 'finished') return '';
        const cardsLeft = value => (Array.isArray(value) ? value.length : 0);
        const mine = cardsLeft(game.hands.model);
        const hers = cardsLeft(game.hands.user);
        // 修：这条消息是用 enqueueUserMessage 发的，也就是以用户的
        // 身份进对话。所以人称要从她那边说，不是从我这。
        const jokerSide = game.loser === 'user' ? '我' : '你';
        const verdict = game.winner === 'user' ? '我赢了' : '你赢了';
        return [
            `【抽鬼牌 · 结束】${verdict}。`,
            `鬼牌最后在${jokerSide}手上。`,
            `剩下：我 ${hers} 张，你 ${mine} 张。`
        ].join('');
    }

    function emitResultNote(game) {
        if (!game || game.resultSent) return;
        const text = gameResultText(game);
        if (!text) return;
        game.resultSent = true;
        if (typeof global.enqueueUserMessage !== 'function') {
            console.warn('[抽鬼牌] 主对话发消息函数还没准备好，结果没送出。');
            return;
        }
        try {
            // 结算一条、块闭合又一条，等于同一件事让模型回两次。
            // 把块结束并进结算消息里，一次说完。
            global.enqueueUserMessage(text + '\n\n' + END_MARKER);
            game.blockClosedByResult = true;
            // 块已经在这条消息里关掉了，游戏内部的状态也得同步记上，
            // 不然恢复逻辑（attemptConversationRecovery）或 emitBlockLine 会以为块还开着，再补发一次。
            game.blockEnded = true;
            if (state) state.blockEnded = true;
            // 结束消息发出后再异步上报战绩；不 await，服务端慢或断网都不会拖住牌局。
            reportGameResult(game);
        } catch (err) {
            console.warn('[抽鬼牌] 结果没送到网关：', err && err.message ? err.message : err);
        }
    }

    function reportGameResult(game) {
        if (!game || game.recordReported || reportingGames.has(game)) return;
        if (typeof global.fetch !== 'function') {
            console.warn('[抽鬼牌] 战绩上报失败：浏览器没有 fetch。');
            return;
        }
        const cardsLeft = value => (Array.isArray(value) ? value.length : 0);
        const payload = {
            game: 'oldmaid',
            winner: game.winner,
            loser: game.loser,
            detail: `你 ${cardsLeft(game.hands.user)} 张，我 ${cardsLeft(game.hands.model)} 张`
        };
        reportingGames.add(game);
        let request;
        try {
            request = global.fetch('/home/game-record', {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    'Content-Type': 'application/json',
                    'X-App-Home': '1'
                },
                body: JSON.stringify(payload)
            });
        } catch (err) {
            reportingGames.delete(game);
            console.warn('[抽鬼牌] 战绩上报失败：', err && err.message ? err.message : err);
            return;
        }
        request.then(async res => {
            const body = await res.json().catch(() => null);
            if (!res.ok || !body || body.ok !== true) {
                throw new Error((body && body.error) || `HTTP ${res.status}`);
            }
            game.recordReported = true;
            persistState(game);
            if (global.document && typeof global.CustomEvent === 'function') {
                global.document.dispatchEvent(new global.CustomEvent('oldmaid:game-recorded', {
                    detail: { total: body.total }
                }));
            }
        }).catch(err => {
            // 战绩只是附加记录，上报失败不能反过来打断游戏或弹出错误。
            console.warn('[抽鬼牌] 战绩上报失败：', err && err.message ? err.message : err);
        }).finally(() => {
            reportingGames.delete(game);
        });
    }

    function emitBlockLine(line, kind) {
        // 结束标记之前先把「谁赢了」发进对话，保证它在块里。
        if (kind === 'end' && state && state.phase === 'finished') emitResultNote(state);
        if (state) {
            if (kind === 'start') {
                if (state.blockStarted) return;
                state.blockStarted = true;
            } else {
                if (state.blockEnded || !state.blockStarted) return;
                state.blockEnded = true;
            }
            state.markerLines.push(line);
        }

        // 统一走事件，后续若主对话要接 blocks-hook，只需在页面层监听，
        // 游戏模块仍然不知道主对话内部结构。
        if (global.document && typeof global.CustomEvent === 'function') {
            global.document.dispatchEvent(new global.CustomEvent('oldmaid:block-line', {
                detail: { line, kind }
            }));
        }

        // 标记也只调用主对话已有的 enqueueUserMessage。它和普通消息共用一个队列，
        // 因而“先补结束、再开新块”的先后顺序会原样保留，不需要改 messages。
        if (typeof global.enqueueUserMessage !== 'function') {
            console.warn('[抽鬼牌] 主对话发消息函数还没准备好，起止标记没有送出。');
            return;
        }
        try {
            const markerMsg = global.enqueueUserMessage(line);
            if (!markerMsg || !markerMsg.id) {
                console.warn('[抽鬼牌] 起止标记没有进入主对话队列。');
            }
        } catch (err) {
            console.warn('[抽鬼牌] 起止标记没送到网关：', err && err.message ? err.message : err);
        }
        persistState();
    }

    function startGame() {
        // D 的恢复判断只看最近 30 条；E 的开新局检查则扫当前会话已经加载的全部消息，
        // 免得很早以前的开口块一直缠着这一局。
        const openBlock = findOpenOldMaidBlock(mainConversationMessages());
        const memoryOpen = !!(state && state.blockStarted && !state.blockEnded);
        // E：旧块没闭就先补结束。两次 enqueue 是同步排队的，所以网关看到的
        // 顺序一定是 [[块结束]] 在前、[[块开始]] 在后。
        if (openBlock || memoryOpen) emitBlockLine(END_MARKER, 'end');

        recoveryError = '';
        state = createGame();
        state.animation = null;
        emitBlockLine(START_MARKER, 'start');
        persistState();
        clearComposer();
        render();
        renderConversation(true);
        if (state.phase === 'finished') {
            // 块结束已并进结算消息（见 emitResultNote），这里不再单独发 [[块结束]]。
            emitResultNote(state);
            persistState();
            render();
        }
    }

    async function requestModelReply(game, spokenText) {
        return transport(game.hands.user.length, game.hands.model, String(spokenText || ''), game);
    }

    async function applyModelReply(reply, game) {
        if (!game || state !== game || game.phase !== 'playing' || game.turn !== 'model') return;
        game.modelReply = String(
            reply && typeof reply === 'object' && reply.text !== undefined
                ? reply.text
                : (reply || '')
        ).trim();
        const command = extractDrawCommand(game.modelReply);
        if (!command.line) {
            game.busy = false;
            game.error = '助手这条回复里没有独立一行的「抽第 N 张」，这一手先不执行。';
            persistState();
            render();
            return;
        }
        const handCount = game.hands.user.length;
        const index = parseDrawIndex(game.modelReply, handCount);
        if (index === null) {
            game.busy = false;
            game.error = `助手回了「${command.line}」，但当前只有 ${handCount} 张牌可选；这一手先不执行。`;
            persistState();
            render();
            return;
        }

        // 请求期间 busy 是锁；真正落状态前先松开，drawCard 的防重入检查
        // 才有机会执行。动画期间再锁回去，避免她连点。
        game.busy = false;
        const transition = drawCard(game, 'model', index);
        if (!transition.ok) {
            game.busy = false;
            persistState();
            render();
            return;
        }
        persistState();
        game.busy = true;
        await animateDraw(game, transition, 'model');
        if (state !== game) return;
        game.busy = false;
        // 块结束已并进结算消息（见 emitResultNote），这里不再单独发 [[块结束]]。
        if (game.phase === 'finished') emitResultNote(game);
        persistState();
        render();
    }

    async function runModelTurn() {
        const game = state;
        if (!game || game.phase !== 'playing' || game.turn !== 'model' || game.busy) return;
        game.busy = true;
        game.error = '';
        persistState();
        render();
        try {
            const reply = await requestModelReply(game, '');
            await applyModelReply(reply, game);
        } catch (err) {
            if (!game || state !== game) return;
            game.busy = false;
            game.error = err && err.message ? err.message : String(err);
            persistState();
            render();
        }
    }

    async function onDrawClick(index) {
        if (!state || state.phase !== 'playing' || state.turn !== 'user' || state.busy) return;
        const game = state;
        const spokenText = readComposer();
        const result = drawCard(game, 'user', index);
        if (!result.ok) return;

        game.busy = true;
        game.error = '';
        persistState();
        clearComposer();
        render();

        // 点击牌的同一刻就把“她的话 + 三行牌面”作为一条主对话消息发出去。
        // 请求和她的抽牌动画并行跑；等动画结束再执行模型那一手，画面不会互相抢。
        let replyTask = null;
        if (game.phase === 'playing') {
            replyTask = requestModelReply(game, spokenText)
                .then(value => ({ ok: true, value }), error => ({ ok: false, error }));
        } else if (spokenText && typeof global.enqueueUserMessage === 'function') {
            // 这一抽已经结束牌局，但她说的话仍要进主对话；这一点不与牌局指令混在一起。
            global.enqueueUserMessage(spokenText);
        }

        try {
            await animateDraw(game, result, 'user');
            if (state !== game) return;
            if (game.phase === 'finished') {
                // 块结束已并进结算消息（见 emitResultNote），这里不再单独发 [[块结束]]。
                emitResultNote(game);
                persistState();
            }
            render();
            if (!replyTask) return;

            const reply = await replyTask;
            if (state !== game) return;
            if (!reply.ok) throw reply.error;
            await applyModelReply(reply.value, game);
        } catch (err) {
            if (!game || state !== game) return;
            game.busy = false;
            game.error = err && err.message ? err.message : String(err);
            persistState();
            render();
        }
    }

    function animationFlags(card) {
        const animation = state && state.animation;
        if (!animation || !card) return { entering: false, pairing: false };
        const id = String(card.id || '');
        const drawnId = String(animation.card && animation.card.id || '');
        const matchedId = String(animation.matchedCard && animation.matchedCard.id || '');
        return {
            entering: animation.stage === 'in' && id === drawnId,
            pairing: animation.stage === 'pair' && (id === drawnId || id === matchedId)
        };
    }

    function cardElement(card) {
        const el = global.document.createElement('span');
        const flags = animationFlags(card);
        el.className = [
            'oldmaid-card',
            card.red ? 'is-red' : '',
            card.joker ? 'is-joker' : '',
            flags.entering ? 'is-entering' : '',
            flags.pairing ? 'is-pairing' : ''
        ].filter(Boolean).join(' ');
        el.dataset.cardId = String(card.id || '');
        el.setAttribute('aria-label', card.joker ? '鬼牌' : `${card.suitMark}${card.label}`);

        const corner = global.document.createElement('span');
        corner.className = 'oldmaid-card-corner';
        corner.textContent = card.label;
        const suit = global.document.createElement('span');
        suit.className = 'oldmaid-card-suit';
        suit.textContent = card.suitMark;
        el.appendChild(corner);
        el.appendChild(suit);
        return el;
    }

    function cardBack(index, card) {
        const button = global.document.createElement('button');
        button.type = 'button';
        const flags = animationFlags(card);
        button.className = [
            'oldmaid-card-back',
            flags.entering ? 'is-entering' : '',
            flags.pairing ? 'is-pairing' : ''
        ].filter(Boolean).join(' ');
        button.dataset.index = String(index);
        button.dataset.cardId = String(card && card.id || '');
        button.setAttribute('aria-label', `抽第 ${index + 1} 张`);
        button.disabled = !state || state.phase !== 'playing' || state.turn !== 'user' || state.busy;
        button.innerHTML = '<span></span>';
        return button;
    }

    function visualHand(actor) {
        const cards = state && state.hands[actor] ? state.hands[actor].slice() : [];
        const animation = state && state.animation;
        if (!animation || animation.actor !== actor) return cards;

        const extras = [];
        if (animation.matchedCard) extras.push(animation.matchedCard);
        if (animation.card) extras.push(animation.card);
        const extraIds = new Set(extras.map(card => String(card.id || '')));
        // 拔掉最终手牌里的同名对象再补到末尾，保证新牌是从“外面”插进来的；
        // 成对阶段再按成对的牌相邻摆，视觉上能看清是哪两张一起走。
        const visible = cards.filter(card => !extraIds.has(String(card.id || '')));
        return visible.concat(extras);
    }

    async function animateDraw(game, transition, actor) {
        if (!transition || !transition.ok || state !== game) return;
        game.animation = {
            actor,
            stage: 'in',
            card: transition.card,
            matchedCard: transition.matchedCard
        };
        render();

        // 先让新牌在手牌里停一下；成对时再单独亮一下，然后两张一起消失。
        await delay(620);
        if (state !== game) return;
        if (transition.paired) {
            game.animation.stage = 'pair';
            render();
            await delay(420);
            if (state !== game) return;
        }
        game.animation = null;
        render();
    }

    function statusText() {
        if (!state && recoveryError) return '上一局已经断掉了。';
        if (!state || state.phase === 'idle') return '翻开牌，看看谁会留下鬼牌。';
        if (state.animation) {
            const actor = state.animation.actor === 'user' ? '你' : '助手';
            if (state.animation.stage === 'pair') return `成对，${actor}刚抽到的牌和手里那张一起丢掉。`;
            return `${actor}抽到一张，先放进手牌…`;
        }
        if (state.phase === 'finished') {
            return state.winner === 'user' ? '你赢了，助手留下了鬼牌。' : '你输了，鬼牌留在你手里。';
        }
        if (state.busy) return '牌面已发进主对话，等助手回「抽第 N 张」…';
        return state.turn === 'user' ? '轮到你：点助手的一张牌背。' : '准备把牌面发进主对话…';
    }

    function render() {
        if (!root) return;
        const userHand = root.querySelector('[data-oldmaid-user-hand]');
        const modelHand = root.querySelector('[data-oldmaid-model-hand]');
        const userCount = root.querySelector('[data-oldmaid-user-count]');
        const modelCount = root.querySelector('[data-oldmaid-model-count]');
        const status = root.querySelector('[data-oldmaid-status]');
        const log = root.querySelector('[data-oldmaid-log]');
        const error = root.querySelector('[data-oldmaid-error]');
        const retry = root.querySelector('[data-oldmaid-retry]');
        const start = root.querySelector('[data-oldmaid-start]');
        const turn = root.querySelector('[data-oldmaid-turn]');

        const hands = {
            user: visualHand('user'),
            model: visualHand('model')
        };
        userHand.replaceChildren();
        modelHand.replaceChildren();
        hands.user.forEach(card => userHand.appendChild(cardElement(card)));
        hands.model.forEach((card, index) => modelHand.appendChild(cardBack(index, card)));
        userCount.textContent = `${hands.user.length} 张`;
        modelCount.textContent = `${hands.model.length} 张`;
        status.textContent = statusText();
        log.replaceChildren();
        (state ? state.log : []).slice(-1).forEach(line => {
            const row = global.document.createElement('div');
            row.textContent = line;
            log.appendChild(row);
        });

        const visibleError = (state && state.error) || recoveryError;
        error.textContent = visibleError;
        error.classList.toggle('hidden', !visibleError);
        retry.classList.toggle('hidden', !(state && state.error && state.turn === 'model'));
        start.textContent = recoveryError
            ? '开一局新的'
            : (state && state.phase === 'playing' ? '重新开局' : '开始一局');
        turn.textContent = !state || state.phase !== 'playing'
            ? ''
            : (state.turn === 'user' ? '你的回合' : '助手的回合');

        if (state && state.phase === 'finished') {
            root.dataset.phase = state.winner === 'user' ? 'won' : 'lost';
        } else {
            delete root.dataset.phase;
        }
        renderComposerState();
        renderConversation(false);
    }

    function ensureUI() {
        if (root || !global.document || !global.document.body) return;
        // 牌桌挂进主对话页，而不是整页 body：聊天页收起时它跟着收起，
        // 打开时也只占对话页里的一块浮动区域，不去接管主对话的 DOM。
        const host = global.document.getElementById('view-chat') || global.document.body;
        root = global.document.createElement('div');
        root.id = 'oldmaid-root';
        root.className = 'oldmaid-root hidden';
        root.setAttribute('role', 'dialog');
        // 这不是模态框：牌桌打开时聊天输入框仍要能打字、发送。
        root.setAttribute('aria-modal', 'false');
        root.setAttribute('aria-label', '抽鬼牌');
        root.innerHTML = [
            '<div class="oldmaid-shell">',
            '  <header class="oldmaid-head">',
            '    <div>',
            '      <div class="oldmaid-eyebrow">小游戏</div>',
            '      <h2>抽鬼牌</h2>',
            '    </div>',
            '    <button type="button" class="oldmaid-close" aria-label="关闭">×</button>',
            '  </header>',
            '  <main class="oldmaid-table">',
            '    <section class="oldmaid-seat">',
            '      <div class="oldmaid-seat-head"><span>助手</span><b data-oldmaid-model-count>0 张</b></div>',
            '      <div class="oldmaid-opponent-hand" data-oldmaid-model-hand></div>',
            '    </section>',
            '    <section class="oldmaid-center">',
            '      <div class="oldmaid-turn" data-oldmaid-turn></div>',
            '      <p data-oldmaid-status></p>',
            '      <div class="oldmaid-error hidden" data-oldmaid-error></div>',
            '      <button type="button" class="oldmaid-retry hidden" data-oldmaid-retry>重试这一步</button>',
            '    </section>',
            '    <section class="oldmaid-seat">',
            '      <div class="oldmaid-seat-head"><span>你</span><b data-oldmaid-user-count>0 张</b></div>',
            '      <div class="oldmaid-user-hand" data-oldmaid-user-hand></div>',
            '    </section>',
            '  </main>',
            '  <section class="oldmaid-log" data-oldmaid-log aria-live="polite"></section>',
            '  <section class="oldmaid-dialogue">',
            '    <div class="oldmaid-dialogue-head"><span>主对话</span><small>最近几条 · 可滚动</small></div>',
            '    <div class="oldmaid-conversation" data-oldmaid-conversation aria-live="polite"></div>',
            '  </section>',
            '  <footer class="oldmaid-actions">',
            '    <textarea class="oldmaid-input" data-oldmaid-input rows="1" aria-label="对助手说的话" placeholder="开始一局后，在这里说话"></textarea>',
            '    <button type="button" class="oldmaid-start" data-oldmaid-start>开始一局</button>',
            '  </footer>',
            '</div>'
        ].join('');
        host.appendChild(root);

        root.querySelector('.oldmaid-close').addEventListener('click', close);
        root.querySelector('[data-oldmaid-start]').addEventListener('click', startGame);
        root.querySelector('[data-oldmaid-retry]').addEventListener('click', runModelTurn);
        root.querySelector('[data-oldmaid-input]').addEventListener('input', autoGrowComposer);
        root.querySelector('[data-oldmaid-model-hand]').addEventListener('click', event => {
            const button = event.target.closest('.oldmaid-card-back');
            if (!button) return;
            onDrawClick(Number(button.dataset.index));
        });
        root.addEventListener('click', event => {
            if (event.target === root) close();
        });
        render();
    }

    function installEntry() {
        // 外部入口由主页面 + →「玩游戏」→ GAME_LIST 调 global.OldMaid.start()。
        // 不再向 #view-chat 挂 .oldmaid-launcher。
    }

    function openGame() {
        ensureUI();
        installEntry();
        root.classList.remove('hidden');
        if (launcher) launcher.setAttribute('aria-expanded', 'true');
        if (typeof global.togglePlusMenu === 'function') global.togglePlusMenu(false);
        startChatObserver();
        render();
        renderConversation(true);
        attemptConversationRecovery();
        scheduleConversationRecovery();
    }

    function close() {
        // 收起牌桌不等于放弃这一手：已经排队的模型回合继续跑，
        // 否则用户一边聊天一边把面板关掉，牌局就会停在“助手的回合”。
        if (root) root.classList.add('hidden');
        if (launcher) launcher.setAttribute('aria-expanded', 'false');
        stopChatObserver();
    }

    function boot() {
        installEntry();
    }

    global.OldMaid = {
        START_MARKER,
        END_MARKER,
        SUITS,
        RANK_LABELS,
        createDeck,
        shuffle,
        deal,
        discardPairs,
        createGame,
        drawCard,
        settleGame,
        extractDrawCommand,
        parseDrawIndex,
        makeModelPrompt,
        makeRoundMessage,
        requestModelMove,
        open: openGame,
        start: openGame,
        close,
        getState() {
            return state;
        },
        setTransport(fn) {
            transport = typeof fn === 'function' ? fn : fakeModelTransport;
        },
        startGame,
        runModelTurn,
        _internal: {
            fakeModelTransport,
            emitBlockLine,
            emitResultNote,
            waitForMainChatReply,
            findDrawReply,
            replyWindowStart,
            messageKey,
            replyIdentityKeys,
            findOpenOldMaidBlock,
            attemptConversationRecovery,
            persistState,
            loadSavedState,
            getRecoveryError() {
                return recoveryError;
            }
        }
    };

    // 正式玩法每一手都作为普通消息进入当前主对话，回复也从那条主对话消息里读。
    transport = requestModelMove;

    if (global.document) {
        if (global.document.readyState === 'loading') {
            global.document.addEventListener('DOMContentLoaded', boot, { once: true });
        } else {
            boot();
        }
    }
})(window);
