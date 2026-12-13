/* 二十一点（Blackjack）：主对话内的小游戏。
 *
 * 助手（AI）坐庄，她（玩家）为闲家；21 点按 1:1 简化结算，不设保险。
 * A 自动按 1 或 11 取不爆牌的最优值，JQK 算 10。
 * 开局双方各发一张明牌，随后轮流操作（她先手）：每轮各自选择「要牌」或「停牌」；
 * 谁停牌了就不再要牌，等对方继续一拍一拍操作，两边都停牌或有人爆牌才结算。
 * 双方操作指令均为独占一行的「要牌」或「停牌」，夹在句子里的不算。
 * 所有发进主对话的消息都走 enqueueUserMessage（以她的身份发出），
 * 因此提示和结算统一从她那边的人称说：我 = 她，你 = 助手。
 */
(function (global) {
    'use strict';

    const START_MARKER = '[[块开始: 二十一点 | game]]';
    const END_MARKER = '[[块结束]]';
    const SUITS = [
        { key: 'spade', mark: '♠', red: false },
        { key: 'heart', mark: '♥', red: true },
        { key: 'club', mark: '♣', red: false },
        { key: 'diamond', mark: '♦', red: true }
    ];
    const RANK_LABELS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
    // 只认独占一行的「要牌」或「停牌」。
    // 允许句末标点/空格/emoji（排除问号，避免“要牌？”被当成操作），
    // 行首行尾若夹带任何中英文或数字一律不认。
    const ACTION_LINE_RE = /^\s*(要牌|停牌)[^0-9A-Za-z\u4e00-\u9fa5?？]*$/;
    const PROMPT_HEADER_RE = /^【二十一点\s*·/;
    const DEALER_PROMPT_PATTERNS = [
        /^【二十一点\s*·\s*(?:继续)?轮到你（庄家）】/,
        /^我的手牌：/,
        /^你的手牌：/,
        /^轮到你操作，请单独一行回复「要牌」或「停牌」。$/
    ];
    const CONVERSATION_LIMIT = 30;
    const REPLY_TIMEOUT_MS = 120000;
    const STORAGE_PREFIX = 'app_blackjack_state_v1:';

    let state = null;
    let root = null;
    let collapsed = false;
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
                    label
                });
            });
        });
        return deck;
    }

    function shuffle(cards, random) {
        const rand = typeof random === 'function' ? random : Math.random;
        const copy = cards.slice();
        for (let i = copy.length - 1; i > 0; i--) {
            const j = Math.floor(rand() * (i + 1));
            const tmp = copy[i];
            copy[i] = copy[j];
            copy[j] = tmp;
        }
        return copy;
    }

    // A 算 1 或 11 自动取不超过 21 的最优值；J/Q/K 算 10。
    function evaluateHand(cards) {
        const list = Array.isArray(cards) ? cards : [];
        let total = 0;
        let aces = 0;
        for (let i = 0; i < list.length; i++) {
            const card = list[i];
            if (!card) continue;
            const rank = Number(card.rank);
            if (rank === 1) {
                aces += 1;
                total += 11;
            } else if (rank >= 10) {
                total += 10;
            } else if (rank >= 2 && rank <= 9) {
                total += rank;
            }
        }
        while (total > 21 && aces > 0) {
            total -= 10;
            aces -= 1;
        }
        const soft = aces > 0;
        const bust = total > 21;
        const isBlackjack = list.length === 2 && total === 21;
        return { total, soft, bust, isBlackjack };
    }

    function formatCard(card) {
        if (!card) return '?';
        return `${card.suitMark || ''}${card.label || '?'}`;
    }

    function formatHand(cards) {
        if (!Array.isArray(cards) || !cards.length) return '（空）';
        return cards.map(formatCard).join(' ');
    }

    // 指令必须独占一行：整行 trim 后正好是「要牌」或「停牌」才算数。
    function extractActionCommand(text) {
        const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
        for (let index = 0; index < lines.length; index++) {
            const line = lines[index].trim();
            const match = line.match(ACTION_LINE_RE);
            if (!match) continue;
            const raw = match[1];
            return {
                line,
                raw,
                action: raw === '要牌' ? 'hit' : 'stand',
                displayText: lines.filter((item, lineIndex) => lineIndex !== index).join('\n').trim()
            };
        }
        return { line: '', raw: '', action: '', displayText: lines.join('\n').trim() };
    }

    function parseAction(text) {
        const cmd = extractActionCommand(text);
        return cmd.action || null;
    }

    function drawFromDeck(game) {
        if (!game || !Array.isArray(game.deck) || !game.deck.length) return null;
        return game.deck.shift();
    }

    function createGame(random, presetDeck) {
        const deck = Array.isArray(presetDeck)
            ? presetDeck.slice()
            : shuffle(createDeck(), random);

        // 开局各发一张明牌，不一次性发满，后续双方轮流要牌/停牌。
        const userHand = [deck.shift()].filter(Boolean);
        const modelHand = [deck.shift()].filter(Boolean);

        const game = {
            phase: 'playing',
            turn: 'user',
            busy: false,
            deck,
            hands: {
                user: userHand,
                model: modelHand
            },
            stood: {
                user: false,
                model: false
            },
            dealerHoleRevealed: true,
            lastDrawn: null, // { actor, card }
            lastAction: null, // { actor, action, card?, autoStand?, bust? }
            unannouncedDealerCard: null,
            winner: '', // 'user' | 'model' | 'draw' | ''
            loser: '',
            reason: '', // 'user-bust' | 'dealer-bust' | 'compare'
            log: [],
            modelReply: '',
            resultSent: false,
            recordReported: false,
            error: '',
            blockStarted: false,
            blockEnded: false,
            markerLines: [],
            pendingReply: null,
            startedAt: Date.now(),
            userWaterlineKey: '',
            userWaterlineId: '',
            consumedReplyIds: new Set(),
            consumedUserIds: new Set()
        };

        const userEval = evaluateHand(game.hands.user);
        const modelEval = evaluateHand(game.hands.model);
        game.log.push(
            `开局各发一张明牌：你 ${formatCard(game.hands.user[0])}（${userEval.total} 点），助手 ${formatCard(game.hands.model[0])}（${modelEval.total} 点）。轮到你。`
        );

        return game;
    }

    function ensureStoodState(game) {
        if (!game) return { user: false, model: false };
        if (!game.stood || typeof game.stood !== 'object') {
            game.stood = { user: false, model: false };
        }
        return game.stood;
    }

    function playerHit(game) {
        if (!game || game.phase !== 'playing') return { ok: false, reason: 'not-playing' };
        if (game.turn !== 'user') return { ok: false, reason: 'not-your-turn' };
        if (game.busy) return { ok: false, reason: 'busy' };
        const stood = ensureStoodState(game);
        if (stood.user) return { ok: false, reason: 'already-stood' };

        const card = drawFromDeck(game);
        if (!card) return { ok: false, reason: 'empty-deck' };
        game.hands.user.push(card);
        game.lastDrawn = { actor: 'user', card };

        const evalRes = evaluateHand(game.hands.user);

        if (evalRes.bust) {
            game.dealerHoleRevealed = true;
            game.phase = 'finished';
            game.turn = '';
            game.busy = false;
            game.winner = 'model';
            game.loser = 'user';
            game.reason = 'user-bust';
            game.lastAction = { actor: 'user', action: 'hit', card, bust: true, autoStand: false };
            game.log.push(`你要牌，抽到 ${formatCard(card)}（${evalRes.total} 点），爆牌了，这局助手赢了。`);
            return { ok: true, card, eval: evalRes, bust: true, autoStand: false, finished: true, nextTurn: '' };
        }

        if (evalRes.total === 21) {
            stood.user = true;
            game.lastAction = { actor: 'user', action: 'hit', card, bust: false, autoStand: true };
            if (stood.model) {
                game.log.push(`你要牌，抽到 ${formatCard(card)}（21 点），自动停牌并比点。`);
                settleCompare(game);
                return { ok: true, card, eval: evalRes, bust: false, autoStand: true, finished: true, nextTurn: '' };
            }
            game.turn = 'model';
            game.log.push(`你要牌，抽到 ${formatCard(card)}（21 点），自动停牌，轮到助手（庄家）。`);
            return { ok: true, card, eval: evalRes, bust: false, autoStand: true, finished: false, nextTurn: 'model' };
        }

        game.lastAction = { actor: 'user', action: 'hit', card, bust: false, autoStand: false };
        if (!stood.model) {
            game.turn = 'model';
            game.log.push(`你要牌，抽到 ${formatCard(card)}（当前 ${evalRes.total} 点），轮到助手。`);
            return { ok: true, card, eval: evalRes, bust: false, autoStand: false, finished: false, nextTurn: 'model' };
        }

        game.turn = 'user';
        game.log.push(`你要牌，抽到 ${formatCard(card)}（当前 ${evalRes.total} 点）；助手已停牌，继续轮到你。`);
        return { ok: true, card, eval: evalRes, bust: false, autoStand: false, finished: false, nextTurn: 'user' };
    }

    function playerStand(game) {
        if (!game || game.phase !== 'playing') return { ok: false, reason: 'not-playing' };
        if (game.turn !== 'user') return { ok: false, reason: 'not-your-turn' };
        if (game.busy) return { ok: false, reason: 'busy' };
        const stood = ensureStoodState(game);
        if (stood.user) return { ok: false, reason: 'already-stood' };

        stood.user = true;
        game.lastAction = { actor: 'user', action: 'stand' };
        const userEval = evaluateHand(game.hands.user);
        const modelEval = evaluateHand(game.hands.model);

        if (stood.model) {
            game.log.push(`你选择停牌（${userEval.total} 点），双方都已停牌，进入比点。`);
            const compared = settleCompare(game);
            return Object.assign({ ok: true, finished: true, nextTurn: '' }, compared);
        }

        game.turn = 'model';
        game.log.push(`你选择停牌（${userEval.total} 点），轮到助手（庄家）。`);
        return { ok: true, userEval, modelEval, finished: false, nextTurn: 'model' };
    }

    function settleCompare(game) {
        const userEval = evaluateHand(game.hands.user);
        const modelEval = evaluateHand(game.hands.model);
        game.dealerHoleRevealed = true;
        game.phase = 'finished';
        game.turn = '';
        game.busy = false;
        game.reason = 'compare';

        if (userEval.total > modelEval.total) {
            game.winner = 'user';
            game.loser = 'model';
            game.log.push(`比点：你 ${userEval.total} 点胜过助手 ${modelEval.total} 点，你赢了！`);
        } else if (modelEval.total > userEval.total) {
            game.winner = 'model';
            game.loser = 'user';
            game.log.push(`比点：助手 ${modelEval.total} 点胜过你 ${userEval.total} 点，助手赢了。`);
        } else {
            game.winner = 'draw';
            game.loser = '';
            game.log.push(`比点：双方同为 ${userEval.total} 点，平局。`);
        }
        return { userEval, modelEval, winner: game.winner };
    }

    function dealerHit(game) {
        if (!game || game.phase !== 'playing') return { ok: false, reason: 'not-playing' };
        if (game.turn !== 'model') return { ok: false, reason: 'not-dealer-turn' };
        if (game.busy) return { ok: false, reason: 'busy' };
        const stood = ensureStoodState(game);
        if (stood.model) return { ok: false, reason: 'already-stood' };

        const card = drawFromDeck(game);
        if (!card) return { ok: false, reason: 'empty-deck' };
        game.hands.model.push(card);
        game.lastDrawn = { actor: 'model', card };
        game.unannouncedDealerCard = card;

        const evalRes = evaluateHand(game.hands.model);

        if (evalRes.bust) {
            game.dealerHoleRevealed = true;
            game.phase = 'finished';
            game.turn = '';
            game.busy = false;
            game.winner = 'user';
            game.loser = 'model';
            game.reason = 'dealer-bust';
            game.lastAction = { actor: 'model', action: 'hit', card, bust: true, autoStand: false };
            game.log.push(`助手要牌，抽到 ${formatCard(card)}（${evalRes.total} 点），爆牌了！这局你赢了！`);
            return { ok: true, card, eval: evalRes, bust: true, autoStand: false, finished: true, nextTurn: '' };
        }

        if (evalRes.total === 21) {
            stood.model = true;
            game.lastAction = { actor: 'model', action: 'hit', card, bust: false, autoStand: true };
            if (stood.user) {
                game.log.push(`助手要牌，抽到 ${formatCard(card)}（21 点），自动停牌并比点。`);
                settleCompare(game);
                return { ok: true, card, eval: evalRes, bust: false, autoStand: true, finished: true, nextTurn: '' };
            }
            game.turn = 'user';
            game.log.push(`助手要牌，抽到 ${formatCard(card)}（21 点），自动停牌；轮到你了。`);
            return { ok: true, card, eval: evalRes, bust: false, autoStand: true, finished: false, nextTurn: 'user' };
        }

        game.lastAction = { actor: 'model', action: 'hit', card, bust: false, autoStand: false };
        if (!stood.user) {
            game.turn = 'user';
            game.log.push(`助手要牌，抽到 ${formatCard(card)}（当前 ${evalRes.total} 点），轮到你了。`);
            return { ok: true, card, eval: evalRes, bust: false, autoStand: false, finished: false, nextTurn: 'user' };
        }

        game.turn = 'model';
        game.log.push(`助手要牌，抽到 ${formatCard(card)}（当前 ${evalRes.total} 点）；你已停牌，继续轮到助手。`);
        return { ok: true, card, eval: evalRes, bust: false, autoStand: false, finished: false, nextTurn: 'model' };
    }

    function dealerStand(game) {
        if (!game || game.phase !== 'playing') return { ok: false, reason: 'not-playing' };
        if (game.turn !== 'model') return { ok: false, reason: 'not-dealer-turn' };
        if (game.busy) return { ok: false, reason: 'busy' };
        const stood = ensureStoodState(game);
        if (stood.model) return { ok: false, reason: 'already-stood' };

        stood.model = true;
        game.lastAction = { actor: 'model', action: 'stand' };
        const userEval = evaluateHand(game.hands.user);
        const modelEval = evaluateHand(game.hands.model);

        if (stood.user) {
            game.log.push('助手选择停牌，双方都已停牌，进入比点。');
            const compared = settleCompare(game);
            return Object.assign({ ok: true, finished: true, nextTurn: '' }, compared);
        }

        game.turn = 'user';
        game.log.push(`助手选择停牌（${modelEval.total} 点），轮到你继续。`);
        return { ok: true, finished: false, nextTurn: 'user', userEval, modelEval };
    }

    // 发进主对话的牌局提示统一用她的口吻（enqueueUserMessage 以她的身份发出）：
    // 我 = 她（玩家），你 = 助手（庄家）。
    // 注意：提示本身绝不出现单独一行的「要牌」或「停牌」。
    function makeDealerPrompt(game, options) {
        const opts = options || {};
        const stood = (game && game.stood) || { user: false, model: false };
        const userEval = evaluateHand(game.hands.user);
        const modelEval = evaluateHand(game.hands.model);
        const lines = [];

        if (opts.afterDealerHit && game.lastDrawn && game.lastDrawn.actor === 'model') {
            lines.push(`【二十一点 · 继续轮到你（庄家）】你刚要到 ${formatCard(game.lastDrawn.card)}。`);
        } else if (opts.retry) {
            lines.push('【二十一点 · 轮到你（庄家）】继续这一步。');
        } else {
            const prevDealerNote = game.unannouncedDealerCard
                ? `你上一轮要到 ${formatCard(game.unannouncedDealerCard)}；`
                : '';
            const myDrawnCard = game.lastDrawn && game.lastDrawn.actor === 'user'
                ? formatCard(game.lastDrawn.card)
                : '';
            if (opts.autoStand) {
                const detail = myDrawnCard
                    ? `我要牌抽到 ${myDrawnCard}，凑到 21 点自动停牌了。`
                    : '我凑到 21 点自动停牌了。';
                lines.push(`【二十一点 · 轮到你（庄家）】${prevDealerNote}${detail}`);
            } else if (opts.afterUserHit || opts.action === 'hit') {
                const detail = myDrawnCard
                    ? `我要牌抽到 ${myDrawnCard}。`
                    : '我要了一张牌。';
                lines.push(`【二十一点 · 轮到你（庄家）】${prevDealerNote}${detail}`);
            } else if (opts.afterUserStand || opts.action === 'stand' || stood.user) {
                lines.push(`【二十一点 · 轮到你（庄家）】${prevDealerNote}我已停牌。`);
            } else {
                lines.push(`【二十一点 · 轮到你（庄家）】${prevDealerNote}轮到你决定是否要牌。`);
            }
        }

        const userTags = [];
        if (userEval.soft) userTags.push('软牌');
        if (stood.user) userTags.push('已停牌');
        const userMeta = userTags.length ? `，${userTags.join('，')}` : '';

        lines.push(`我的手牌：${formatHand(game.hands.user)}（${userEval.total} 点${userMeta}）`);
        lines.push(`你的手牌：${formatHand(game.hands.model)}（${modelEval.total} 点${modelEval.soft ? '，软牌' : ''}）`);
        lines.push('轮到你操作，请单独一行回复「要牌」或「停牌」。');
        return lines.join('\n');
    }

    function makeRoundMessage(spokenText, game, options) {
        const opts = options || {};
        const parts = [];
        const speech = String(spokenText == null ? '' : spokenText).trim();
        if (speech) parts.push(speech);
        if (!opts.skipCommandLine) {
            const cmdLine = opts.action === 'hit' || opts.afterUserHit || opts.autoStand ? '要牌' : '停牌';
            parts.push(cmdLine);
        }
        parts.push(makeDealerPrompt(game, opts));
        return parts.join('\n\n');
    }

    function makeStandRoundMessage(spokenText, game, options) {
        return makeRoundMessage(spokenText, game, options);
    }

    // 结算消息以她的身份发出：我 = 她（玩家），你 = 助手（庄家）。
    function gameResultText(game) {
        if (!game || game.phase !== 'finished') return '';
        const userEval = evaluateHand(game.hands.user);
        const modelEval = evaluateHand(game.hands.model);
        const myCards = formatHand(game.hands.user);
        const yourCards = formatHand(game.hands.model);

        if (game.winner === 'draw') {
            if (game.reason === 'natural-draw') {
                return `【二十一点 · 结束】平局。我们起手都是黑杰克 21 点（我：${myCards}，你：${yourCards}）。`;
            }
            return `【二十一点 · 结束】平局。我 ${userEval.total} 点（${myCards}），你 ${modelEval.total} 点（${yourCards}）。`;
        }

        if (game.winner === 'user') {
            if (game.reason === 'natural-user') {
                return `【二十一点 · 结束】我赢了。我起手黑杰克 21 点（${myCards}），你 ${modelEval.total} 点（${yourCards}）。`;
            }
            if (game.reason === 'dealer-bust') {
                return `【二十一点 · 结束】我赢了。你爆牌了（${modelEval.total} 点：${yourCards}），我 ${userEval.total} 点（${myCards}）。`;
            }
            return `【二十一点 · 结束】我赢了。我 ${userEval.total} 点（${myCards}），你 ${modelEval.total} 点（${yourCards}）。`;
        }

        if (game.reason === 'natural-model') {
            return `【二十一点 · 结束】你赢了。你起手黑杰克 21 点（${yourCards}），我 ${userEval.total} 点（${myCards}）。`;
        }
        if (game.reason === 'user-bust') {
            return `【二十一点 · 结束】你赢了。我爆牌了（${userEval.total} 点：${myCards}），你 ${modelEval.total} 点（${yourCards}）。`;
        }
        return `【二十一点 · 结束】你赢了。我 ${userEval.total} 点（${myCards}），你 ${modelEval.total} 点（${yourCards}）。`;
    }

    // ── 主对话桥接（与 oldmaid.js 同一套水位线 + 已消费 id 机制） ──────────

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

    function findActionReply(messagesNow, startIndex, consumed) {
        const rows = Array.isArray(messagesNow) ? messagesNow : [];
        let found = null;
        for (let i = Math.max(0, Number(startIndex) || 0); i < rows.length; i++) {
            const msg = rows[i];
            if (!msg || msg.role !== 'assistant') continue;
            const text = contentText(msg.content);
            if (!text.trim()) continue;
            const command = extractActionCommand(text);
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

    function delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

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
                throw new Error('这一步没发到主对话，牌局停在当前手；可以重试这一步。');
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
                    const hit = findActionReply(list, start, consumed);
                    if (hit) {
                        markReplyConsumed(list[hit.index], consumed);
                        return hit;
                    }
                }

                if (userMsg && userMsg.queueState === '' && !userMsg.pending) {
                    if (start < 0) {
                        throw new Error('本轮水位线已经找不到，牌局停在当前手；可以重试这一步。');
                    }
                    throw new Error('助手这条回复里没有独占一行的「要牌」或「停牌」，这一步先不执行。');
                }
            }
            await sleep(120);
        }
        throw new Error('等助手 120 秒没有等到独占一行的「要牌」或「停牌」，先停下；可以重试这一步。');
    }

    async function requestModelMove(prompt, game) {
        const send = global.enqueueUserMessage;
        if (typeof send !== 'function') throw new Error('主对话发消息函数还没准备好');
        if (game && state !== game) return '';

        if (typeof global.toggleChat === 'function') global.toggleChat(true);
        if (typeof global.ensureHermesSession === 'function') await global.ensureHermesSession();
        if (game && state !== game) return '';

        const beforeSend = mainConversationMessages();
        if (!beforeSend) throw new Error('读不到当前主对话的消息，这一步没有发送；可以重试这一步。');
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
            throw new Error(`牌局消息没发进主对话：${err && err.message ? err.message : String(err)}；可以重试这一步。`);
        }
        if (!userMsg || !userMsg.id) throw new Error('牌局消息没有进入主对话');
        if (game && game.consumedUserIds) markReplyConsumed(userMsg, game.consumedUserIds);

        const list = mainConversationMessages();
        if (!list) throw new Error('读不到当前主对话的消息');
        const promptIndex = list.findIndex(msg => msg && msg.id === userMsg.id);
        if (promptIndex < 0) throw new Error('牌局消息没有出现在当前主对话里');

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

    // 断网调试/测试替身：经典庄家策略（小于 17 点要牌，17 点及以上停牌）。
    async function fakeModelTransport(prompt, game) {
        const evalRes = evaluateHand(game && game.hands ? game.hands.model : []);
        return evalRes.total < 17 ? '要牌' : '停牌';
    }

    // ── 本地快照与刷新恢复 ────────────────────────────────────────────────

    function storageKey(sessionId) {
        return `${STORAGE_PREFIX}${String(sessionId || '')}`;
    }

    function persistState(game) {
        const target = game || state;
        const sessionId = mainChatSessionId();
        if (!target || !sessionId || !global.localStorage) return;
        try {
            const stored = Object.assign({}, target, {
                pendingReply: null,
                busy: false,
                consumedReplyIds: Array.from(target.consumedReplyIds || []),
                consumedUserIds: Array.from(target.consumedUserIds || [])
            });
            global.localStorage.setItem(storageKey(sessionId), JSON.stringify({
                version: 1,
                sessionId,
                savedAt: Date.now(),
                game: stored
            }));
        } catch (err) {
            // 隐私模式或配额满了不打断牌局
        }
    }

    function loadSavedState(sessionId) {
        if (!global.localStorage) return null;
        try {
            const raw = global.localStorage.getItem(storageKey(sessionId));
            const saved = raw ? JSON.parse(raw) : null;
            if (!saved || saved.version !== 1 || String(saved.sessionId || '') !== sessionId) return null;
            const game = saved.game;
            if (!game || (game.phase !== 'playing' && game.phase !== 'finished')) return null;
            if (!game.hands || !Array.isArray(game.hands.user) || !Array.isArray(game.hands.model)) return null;
            const restored = Object.assign({}, game, {
                pendingReply: null,
                busy: false,
                consumedReplyIds: new Set(
                    Array.isArray(game.consumedReplyIds) ? game.consumedReplyIds.map(String) : []
                ),
                consumedUserIds: new Set(
                    Array.isArray(game.consumedUserIds) ? game.consumedUserIds.map(String) : []
                )
            });
            restored.deck = Array.isArray(restored.deck) ? restored.deck : [];
            restored.log = Array.isArray(restored.log) ? restored.log : [];
            restored.markerLines = Array.isArray(restored.markerLines) ? restored.markerLines : [];
            restored.stood = game.stood && typeof game.stood === 'object'
                ? { user: Boolean(game.stood.user), model: Boolean(game.stood.model) }
                : { user: restored.turn === 'model', model: false };
            restored.dealerHoleRevealed = true;
            return restored;
        } catch (err) {
            return null;
        }
    }

    function findOpenBlackjackBlock(list, limit) {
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
        const open = findOpenBlackjackBlock(list, CONVERSATION_LIMIT);
        if (!open) return;

        const sessionId = mainChatSessionId();
        const restored = loadSavedState(sessionId);
        if (restored) {
            state = restored;
            recoveryError = '';
            state.log.push('刷新后接回了上一局二十一点。');
            if (state.phase === 'playing' && state.turn === 'model') {
                state.error = '上一局已接回，但助手那一步在刷新时断了；点「重试这一步」继续。';
            }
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

    // ── 块起止标记 + 结算 + 战绩上报 ────────────────────────────────────

    function emitResultNote(game) {
        if (!game || game.resultSent) return;
        const text = gameResultText(game);
        if (!text) return;
        game.resultSent = true;
        if (typeof global.enqueueUserMessage !== 'function') {
            console.warn('[二十一点] 主对话发消息函数还没准备好，结果没送出。');
            return;
        }
        try {
            // 结算一条、块闭合又一条，等于同一件事让模型回两次。
            // 把块结束并进结算消息里，一次说完。
            const msg = global.enqueueUserMessage(text + '\n\n' + END_MARKER);
            if (msg && game.consumedUserIds) markReplyConsumed(msg, game.consumedUserIds);
            game.blockClosedByResult = true;
            // 块已经在这条消息里关掉了，游戏内部的状态也得同步记上，
            // 不然恢复逻辑（attemptConversationRecovery）或 emitBlockLine 会以为块还开着，再补发一次。
            game.blockEnded = true;
            if (state) state.blockEnded = true;
            reportGameResult(game);
        } catch (err) {
            console.warn('[二十一点] 结果没送到网关：', err && err.message ? err.message : err);
        }
    }

    function reportGameResult(game) {
        if (!game || game.recordReported || reportingGames.has(game)) return;
        if (game.winner !== 'user' && game.winner !== 'model') return;
        if (typeof global.fetch !== 'function') return;

        const userEval = evaluateHand(game.hands.user);
        const modelEval = evaluateHand(game.hands.model);
        const payload = {
            game: 'blackjack',
            winner: game.winner,
            loser: game.loser,
            detail: `你 ${userEval.total} 点，我 ${modelEval.total} 点`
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
                global.document.dispatchEvent(new global.CustomEvent('blackjack:game-recorded', {
                    detail: { total: body.total }
                }));
            }
        }).catch(err => {
            console.warn('[二十一点] 战绩上报失败：', err && err.message ? err.message : err);
        }).finally(() => {
            reportingGames.delete(game);
        });
    }

    function emitBlockLine(line, kind) {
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

        if (global.document && typeof global.CustomEvent === 'function') {
            global.document.dispatchEvent(new global.CustomEvent('blackjack:block-line', {
                detail: { line, kind }
            }));
        }

        if (typeof global.enqueueUserMessage !== 'function') {
            console.warn('[二十一点] 主对话发消息函数还没准备好，起止标记没有送出。');
            return;
        }
        try {
            const markerMsg = global.enqueueUserMessage(line);
            if (markerMsg && state && state.consumedUserIds) {
                markReplyConsumed(markerMsg, state.consumedUserIds);
            }
        } catch (err) {
            console.warn('[二十一点] 起止标记没送到网关：', err && err.message ? err.message : err);
        }
        persistState();
    }

    // ── 主对话监听：支持她在主聊天直接发「要牌」或「停牌」 ────────────────

    function findManualUserAction(game, list) {
        if (!game || !Array.isArray(list) || !list.length) return null;
        let start = 0;
        if (game.userWaterlineKey || game.userWaterlineId) {
            const idx = findMessageIndexByIdentity(list, game.userWaterlineKey, game.userWaterlineId);
            if (idx >= 0) {
                start = idx + 1;
            } else {
                const earliest = Number(game.startedAt) - 2000;
                let fallback = -1;
                for (let j = list.length - 1; j >= 0; j--) {
                    const m = list[j];
                    if (!m || m.role !== 'user') continue;
                    const ts = Number(m.ts);
                    if (Number.isFinite(ts) && ts < earliest) break;
                    if (contentText(m.content).trim() === START_MARKER) {
                        fallback = j;
                        break;
                    }
                }
                if (fallback >= 0) start = fallback + 1;
                else return null;
            }
        }
        for (let i = start; i < list.length; i++) {
            const msg = list[i];
            if (!msg || msg.role !== 'user') continue;
            if (replyIsConsumed(msg, game.consumedUserIds)) continue;
            const text = contentText(msg.content);
            if (!text.trim()) continue;
            if (PROMPT_HEADER_RE.test(text.trim())) {
                markReplyConsumed(msg, game.consumedUserIds);
                continue;
            }
            const cmd = extractActionCommand(text);
            if (!cmd.line) continue;
            return { index: i, msg, text, command: cmd };
        }
        return null;
    }

    async function handleManualUserAction(hit, game) {
        if (!game || state !== game || game.phase !== 'playing' || game.turn !== 'user' || game.busy) return;
        markReplyConsumed(hit.msg, game.consumedUserIds);
        game.error = '';

        if (hit.command.action === 'hit') {
            const res = playerHit(game);
            if (!res.ok) return;
            persistState();
            render();
            if (res.finished) {
                // 块结束已并进结算消息（见 emitResultNote），这里不再单独发 [[块结束]]。
                emitResultNote(game);
                persistState();
                render();
                return;
            }
            if (game.turn === 'model') {
                const prompt = makeDealerPrompt(game, {
                    afterUserHit: true,
                    autoStand: res.autoStand
                });
                await runModelTurn(prompt);
            }
            return;
        }

        // 她在主对话发了「停牌」
        const res = playerStand(game);
        if (!res.ok) return;
        persistState();
        render();
        if (res.finished) {
            // 块结束已并进结算消息（见 emitResultNote），这里不再单独发 [[块结束]]。
            emitResultNote(game);
            persistState();
            render();
            return;
        }
        if (game.turn === 'model') {
            const prompt = makeDealerPrompt(game, { afterUserStand: true });
            await runModelTurn(prompt);
        }
    }

    function stripTrailingBlankLines(lines) {
        while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
        return lines;
    }

    // 面板只展示她真正说的话，去掉发给模型的牌局协议块。
    function stripBoardPrompt(text) {
        const lines = stripTrailingBlankLines(String(text || '').replace(/\r\n?/g, '\n').split('\n'));
        if (lines.length >= 4) {
            const tail = lines.slice(-4);
            const isBoard = DEALER_PROMPT_PATTERNS.every((pattern, index) => pattern.test(tail[index].trim()));
            if (isBoard) {
                const kept = stripTrailingBlankLines(lines.slice(0, -4));
                if (kept.length && ACTION_LINE_RE.test(kept[kept.length - 1].trim())) {
                    kept.pop();
                    stripTrailingBlankLines(kept);
                }
                return kept.join('\n').trim();
            }
        }
        return lines.join('\n').trim();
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
        else text = extractActionCommand(text).displayText;
        return stripMarkerLines(text);
    }

    function conversationIsNearBottom(host) {
        return host.scrollHeight - host.scrollTop - host.clientHeight <= 28;
    }

    function renderConversation(forceBottom) {
        if (!root) return;
        const host = root.querySelector('[data-blackjack-conversation]');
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
        if (!forceBottom && host.childNodes.length && signature === conversationSignature) {
            return;
        }

        const stick = forceBottom || conversationIsNearBottom(host);
        const oldTop = host.scrollTop;
        conversationSignature = signature;
        host.replaceChildren();
        if (!recent.length) {
            const empty = global.document.createElement('p');
            empty.className = 'bj-conversation-empty';
            empty.textContent = '这里的对话会跟着主聊天更新。';
            host.appendChild(empty);
            return;
        }

        recent.forEach(row => {
            const wrap = global.document.createElement('div');
            wrap.className = `bj-message is-${row.role}`;
            const name = global.document.createElement('div');
            name.className = 'bj-message-name';
            name.textContent = row.role === 'user' ? '你' : '助手';
            const bubble = global.document.createElement('div');
            bubble.className = 'bj-message-bubble';
            bubble.textContent = row.text;
            wrap.appendChild(name);
            wrap.appendChild(bubble);
            host.appendChild(wrap);
        });

        if (stick) host.scrollTop = host.scrollHeight;
        else host.scrollTop = oldTop;
    }

    function pollMainChat() {
        renderConversation(false);
        scheduleConversationRecovery();
        if (!state || state.phase !== 'playing' || state.turn !== 'user' || state.busy) return;
        const list = mainConversationMessages();
        const hit = findManualUserAction(state, list);
        if (hit) handleManualUserAction(hit, state);
    }

    function scheduleChatPoll() {
        if (conversationRefreshTimer) return;
        conversationRefreshTimer = global.setTimeout(() => {
            conversationRefreshTimer = 0;
            pollMainChat();
        }, 40);
    }

    function startChatObserver() {
        if (typeof global.MutationObserver !== 'function') return;
        const chatMessages = global.document && global.document.getElementById('chat-messages');
        if (!chatMessages) return;
        if (chatObserver) chatObserver.disconnect();
        chatObserver = new global.MutationObserver(scheduleChatPoll);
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

    // ── 对局流程控制 ──────────────────────────────────────────────────────

    function readComposer() {
        const input = root && root.querySelector('[data-blackjack-input]');
        return input ? String(input.value || '').trim() : '';
    }

    function clearComposer() {
        const input = root && root.querySelector('[data-blackjack-input]');
        if (!input) return;
        input.value = '';
    }

    async function applyModelReply(reply, game) {
        if (!game || state !== game || game.phase !== 'playing' || game.turn !== 'model') return false;
        game.modelReply = String(
            reply && typeof reply === 'object' && reply.text !== undefined
                ? reply.text
                : (reply || '')
        ).trim();

        const cmd = extractActionCommand(game.modelReply);
        if (!cmd.line) {
            game.busy = false;
            game.error = '助手这条回复里没有独立一行的「要牌」或「停牌」，这一步先不执行。';
            persistState();
            render();
            return false;
        }

        game.busy = false;
        game.unannouncedDealerCard = null;
        if (cmd.action === 'hit') {
            const res = dealerHit(game);
            if (!res.ok) {
                game.error = '发牌失败，可以点「重试这一步」。';
                persistState();
                render();
                return false;
            }
            game.error = '';
            if (game.phase === 'finished') {
                // 块结束已并进结算消息（见 emitResultNote），这里不再单独发 [[块结束]]。
                emitResultNote(game);
                persistState();
                render();
                return false;
            }
            persistState();
            render();
            // 若玩家还没停牌，dealerHit 已把回合交回给玩家，此处立刻停下等她操作；
            // 若玩家早已停牌且庄家未到 21 点，则一拍一拍继续询问庄家下一步。
            return game.turn === 'model';
        }

        const res = dealerStand(game);
        if (!res.ok) return false;
        game.error = '';
        if (game.phase === 'finished') {
            // 块结束已并进结算消息（见 emitResultNote），这里不再单独发 [[块结束]]。
            emitResultNote(game);
        }
        persistState();
        render();
        return false;
    }

    async function runModelTurn(initialPrompt) {
        const game = state;
        if (!game || game.phase !== 'playing' || game.turn !== 'model' || game.busy) return;

        let nextPrompt = typeof initialPrompt === 'string' && initialPrompt
            ? initialPrompt
            : makeDealerPrompt(game, { retry: true });

        while (state === game && game.phase === 'playing' && game.turn === 'model') {
            game.busy = true;
            game.error = '';
            persistState();
            render();
            try {
                const reply = await transport(nextPrompt, game);
                if (state !== game) return;
                const keepGoing = await applyModelReply(reply, game);
                if (!keepGoing) return;
                nextPrompt = makeDealerPrompt(game, { afterDealerHit: true });
            } catch (err) {
                if (!game || state !== game) return;
                game.busy = false;
                game.error = err && err.message ? err.message : String(err);
                persistState();
                render();
                return;
            }
        }
    }

    async function onHitClick() {
        if (!state || state.phase !== 'playing' || state.turn !== 'user' || state.busy) return;
        const game = state;
        const spokenText = readComposer();
        const res = playerHit(game);
        if (!res.ok) return;

        game.error = '';
        persistState();
        render();

        if (res.finished) {
            clearComposer();
            if (spokenText && typeof global.enqueueUserMessage === 'function') {
                const msg = global.enqueueUserMessage(`${spokenText}\n\n要牌`);
                if (msg && game.consumedUserIds) markReplyConsumed(msg, game.consumedUserIds);
            }
            // 块结束已并进结算消息（见 emitResultNote），这里不再单独发 [[块结束]]。
            emitResultNote(game);
            persistState();
            render();
            return;
        }

        if (game.turn === 'model') {
            clearComposer();
            const prompt = makeRoundMessage(spokenText, game, {
                action: 'hit',
                afterUserHit: true,
                autoStand: res.autoStand
            });
            await runModelTurn(prompt);
            return;
        }

        // 庄家已停牌、继续轮到玩家时，若输入框有附带说的话一并发出
        if (spokenText && typeof global.enqueueUserMessage === 'function') {
            clearComposer();
            const msg = global.enqueueUserMessage(`${spokenText}\n\n要牌`);
            if (msg && game.consumedUserIds) markReplyConsumed(msg, game.consumedUserIds);
        }
    }

    async function onStandClick() {
        if (!state || state.phase !== 'playing' || state.turn !== 'user' || state.busy) return;
        const game = state;
        const spokenText = readComposer();
        const res = playerStand(game);
        if (!res.ok) return;

        clearComposer();
        game.error = '';
        persistState();
        render();

        if (res.finished) {
            if (spokenText && typeof global.enqueueUserMessage === 'function') {
                const msg = global.enqueueUserMessage(`${spokenText}\n\n停牌`);
                if (msg && game.consumedUserIds) markReplyConsumed(msg, game.consumedUserIds);
            }
            // 块结束已并进结算消息（见 emitResultNote），这里不再单独发 [[块结束]]。
            emitResultNote(game);
            persistState();
            render();
            return;
        }

        if (game.turn === 'model') {
            const prompt = makeRoundMessage(spokenText, game, {
                action: 'stand',
                afterUserStand: true
            });
            await runModelTurn(prompt);
        }
    }

    function startGame() {
        const list = mainConversationMessages();
        const openBlock = findOpenBlackjackBlock(list);
        const memoryOpen = !!(state && state.blockStarted && !state.blockEnded);
        if (openBlock || memoryOpen) emitBlockLine(END_MARKER, 'end');

        recoveryError = '';
        state = createGame();
        emitBlockLine(START_MARKER, 'start');

        const afterStart = mainConversationMessages();
        if (Array.isArray(afterStart) && afterStart.length) {
            const tail = afterStart[afterStart.length - 1];
            state.userWaterlineKey = messageKey(tail);
            state.userWaterlineId = messageIdOf(tail);
        }

        clearComposer();
        persistState();
        render();
        renderConversation(true);

        if (state.phase === 'finished') {
            // 块结束已并进结算消息（见 emitResultNote），这里不再单独发 [[块结束]]。
            emitResultNote(state);
            persistState();
            render();
        }
    }

    // ── 界面渲染（非全屏悬浮面板 + 手机收起为单条状态条） ────────────────

    function scoreBadgeText(cards, hideHole, hasStood) {
        if (!Array.isArray(cards) || !cards.length) return '0 点';
        if (hideHole) {
            const upEval = evaluateHand([cards[0]]);
            return `明牌 ${upEval.total} 点`;
        }
        const ev = evaluateHand(cards);
        const stoodSuffix = hasStood && !ev.bust ? ' · 已停牌' : '';
        if (ev.bust) return `爆牌 ${ev.total} 点`;
        if (ev.isBlackjack) return `黑杰克 21 点${stoodSuffix}`;
        return `${ev.soft ? `软 ${ev.total} 点` : `${ev.total} 点`}${stoodSuffix}`;
    }

    function statusText() {
        if (!state && recoveryError) return '上一局已经断掉了。';
        if (!state) return '助手坐庄，你为闲家。点「开始一局」各发一张明牌。';
        if (state.phase === 'finished') {
            if (state.winner === 'draw') return '平局，点数打平。';
            if (state.winner === 'user') {
                if (state.reason === 'natural-user') return '黑杰克！你直接赢了。';
                if (state.reason === 'dealer-bust') return '助手爆牌，这局你赢了！';
                return '你点数更大，这局你赢了！';
            }
            if (state.reason === 'natural-model') return '助手起手黑杰克，这局你输了。';
            if (state.reason === 'user-bust') return '你爆牌了，这局助手赢了。';
            return '助手点数更大，这局你输了。';
        }
        if (state.busy) return '轮到助手，等他回「要牌」或「停牌」…';
        if (state.turn === 'user') {
            if (state.stood && state.stood.model) {
                return '助手已停牌，轮到你：点「要牌」或「停牌」（也可在对话单独发一行）。';
            }
            return '轮到你：点「要牌」或「停牌」（也可在对话单独发一行）。';
        }
        return '准备把牌面发给助手…';
    }

    function miniStatusText() {
        if (!state) return '二十一点 · 未开局';
        const userEval = evaluateHand(state.hands.user);
        const modelEval = evaluateHand(state.hands.model);
        if (state.phase === 'finished') {
            const verdict = state.winner === 'user' ? '你赢了' : (state.winner === 'draw' ? '平局' : '助手赢了');
            return `二十一点 · ${verdict}（${userEval.total}:${modelEval.total}）`;
        }
        if (state.busy) return `二十一点 · 你 ${userEval.total} / 助手 ${modelEval.total} · 等助手`;
        return state.turn === 'user'
            ? `二十一点 · 你 ${userEval.total} / 助手 ${modelEval.total} · 轮到你`
            : `二十一点 · 你 ${userEval.total} / 助手 ${modelEval.total} · 轮到助手`;
    }

    function cardElement(card) {
        const el = global.document.createElement('span');
        el.className = ['bj-card', card.red ? 'is-red' : ''].filter(Boolean).join(' ');
        el.setAttribute('aria-label', formatCard(card));

        const corner = global.document.createElement('span');
        corner.className = 'bj-card-corner';
        corner.textContent = card.label;
        const suit = global.document.createElement('span');
        suit.className = 'bj-card-suit';
        suit.textContent = card.suitMark;
        el.appendChild(corner);
        el.appendChild(suit);
        return el;
    }

    function holeCardElement() {
        const el = global.document.createElement('span');
        el.className = 'bj-card-back';
        el.setAttribute('aria-label', '庄家暗牌');
        return el;
    }

    function render() {
        if (!root) return;
        const modelHand = root.querySelector('[data-blackjack-model-hand]');
        const userHand = root.querySelector('[data-blackjack-user-hand]');
        const modelScore = root.querySelector('[data-blackjack-model-score]');
        const userScore = root.querySelector('[data-blackjack-user-score]');
        const turn = root.querySelector('[data-blackjack-turn]');
        const status = root.querySelector('[data-blackjack-status]');
        const miniStatus = root.querySelector('[data-blackjack-mini-status]');
        const log = root.querySelector('[data-blackjack-log]');
        const error = root.querySelector('[data-blackjack-error]');
        const retry = root.querySelector('[data-blackjack-retry]');
        const hitBtn = root.querySelector('[data-blackjack-hit]');
        const standBtn = root.querySelector('[data-blackjack-stand]');
        const startBtn = root.querySelector('[data-blackjack-start]');
        const input = root.querySelector('[data-blackjack-input]');
        const collapseBtn = root.querySelector('[data-blackjack-collapse]');
        const expandBtn = root.querySelector('[data-blackjack-expand]');

        modelHand.replaceChildren();
        userHand.replaceChildren();

        if (state) {
            const isPlaying = state.phase === 'playing';
            state.hands.model.forEach(card => modelHand.appendChild(cardElement(card)));
            state.hands.user.forEach(card => userHand.appendChild(cardElement(card)));
            modelScore.textContent = scoreBadgeText(
                state.hands.model,
                false,
                isPlaying && Boolean(state.stood && state.stood.model)
            );
            userScore.textContent = scoreBadgeText(
                state.hands.user,
                false,
                isPlaying && Boolean(state.stood && state.stood.user)
            );
        } else {
            modelScore.textContent = '0 点';
            userScore.textContent = '0 点';
        }

        status.textContent = statusText();
        miniStatus.textContent = miniStatusText();
        turn.textContent = !state || state.phase !== 'playing'
            ? ''
            : (state.turn === 'user' ? '你的回合' : '助手的回合');

        log.textContent = state && state.log.length ? state.log[state.log.length - 1] : '';

        const visibleError = (state && state.error) || recoveryError;
        error.textContent = visibleError;
        error.classList.toggle('hidden', !visibleError);
        retry.classList.toggle('hidden', !(state && state.error && state.turn === 'model' && !state.busy));

        const canAct = !!(state && state.phase === 'playing' && state.turn === 'user' && !state.busy);
        hitBtn.disabled = !canAct;
        standBtn.disabled = !canAct;
        input.disabled = !canAct;
        input.placeholder = canAct
            ? '顺带说一句… 这一步一起发出'
            : (state && state.phase === 'playing' ? '等助手操作…' : '开局后可边玩边聊');

        startBtn.textContent = recoveryError
            ? '开一局新的'
            : (state && state.phase === 'playing' ? '重开' : '开始一局');

        root.dataset.collapsed = collapsed ? 'true' : 'false';
        if (collapseBtn) collapseBtn.setAttribute('aria-expanded', String(!collapsed));
        if (expandBtn) expandBtn.setAttribute('aria-expanded', String(!collapsed));

        if (state && state.phase === 'finished') {
            root.dataset.phase = state.winner === 'user'
                ? 'won'
                : (state.winner === 'draw' ? 'draw' : 'lost');
        } else {
            delete root.dataset.phase;
        }
        renderConversation(false);
    }

    function setCollapsed(next) {
        collapsed = !!next;
        render();
        if (!collapsed) renderConversation(true);
    }

    function ensureUI() {
        if (root || !global.document || !global.document.body) return;
        const host = global.document.getElementById('view-chat') || global.document.body;
        root = global.document.createElement('div');
        root.id = 'blackjack-root';
        root.className = 'bj-root hidden';
        root.dataset.collapsed = 'false';
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'false');
        root.setAttribute('aria-label', '二十一点');

        root.innerHTML = [
            '<div class="bj-shell">',
            '  <div class="bj-mini-bar">',
            '    <span class="bj-mini-dot" aria-hidden="true"></span>',
            '    <span class="bj-mini-text" data-blackjack-mini-status>二十一点</span>',
            '    <button type="button" class="bj-mini-btn" data-blackjack-expand aria-expanded="false">展开</button>',
            '    <button type="button" class="bj-close is-mini" data-blackjack-close-mini aria-label="关闭">×</button>',
            '  </div>',
            '  <div class="bj-body">',
            '    <header class="bj-head">',
            '      <div class="bj-title-group">',
            '        <span class="bj-eyebrow">二十一点</span>',
            '        <span class="bj-meta">助手坐庄 · 你闲家 · 1:1 简规</span>',
            '      </div>',
            '      <div class="bj-head-btns">',
            '        <button type="button" class="bj-collapse" data-blackjack-collapse aria-label="收起为状态条" aria-expanded="true">收起</button>',
            '        <button type="button" class="bj-close" data-blackjack-close aria-label="关闭">×</button>',
            '      </div>',
            '    </header>',
            '    <main class="bj-table">',
            '      <section class="bj-seat">',
            '        <div class="bj-seat-head"><span>庄家 · 助手</span><b data-blackjack-model-score>0 点</b></div>',
            '        <div class="bj-hand" data-blackjack-model-hand></div>',
            '      </section>',
            '      <section class="bj-center">',
            '        <div class="bj-turn" data-blackjack-turn></div>',
            '        <p data-blackjack-status></p>',
            '        <div class="bj-error hidden" data-blackjack-error></div>',
            '        <button type="button" class="bj-retry hidden" data-blackjack-retry>重试这一步</button>',
            '      </section>',
            '      <section class="bj-seat">',
            '        <div class="bj-seat-head"><span>玩家 · 你</span><b data-blackjack-user-score>0 点</b></div>',
            '        <div class="bj-hand" data-blackjack-user-hand></div>',
            '      </section>',
            '    </main>',
            '    <div class="bj-log" data-blackjack-log aria-live="polite"></div>',
            '    <div class="bj-play-bar">',
            '      <button type="button" class="bj-btn is-hit" data-blackjack-hit disabled>要牌</button>',
            '      <button type="button" class="bj-btn is-stand" data-blackjack-stand disabled>停牌</button>',
            '    </div>',
            '    <section class="bj-dialogue">',
            '      <div class="bj-dialogue-head"><span>主对话</span><small>最近几条 · 可滚动</small></div>',
            '      <div class="bj-conversation" data-blackjack-conversation aria-live="polite"></div>',
            '    </section>',
            '    <footer class="bj-actions">',
            '      <input type="text" class="bj-input" data-blackjack-input aria-label="附带说的话" placeholder="开局后可边玩边聊" />',
            '      <button type="button" class="bj-start" data-blackjack-start>开始一局</button>',
            '    </footer>',
            '  </div>',
            '</div>'
        ].join('');

        host.appendChild(root);

        root.querySelector('[data-blackjack-close]').addEventListener('click', close);
        root.querySelector('[data-blackjack-close-mini]').addEventListener('click', close);
        root.querySelector('[data-blackjack-collapse]').addEventListener('click', () => setCollapsed(true));
        root.querySelector('[data-blackjack-expand]').addEventListener('click', () => setCollapsed(false));
        root.querySelector('[data-blackjack-hit]').addEventListener('click', onHitClick);
        root.querySelector('[data-blackjack-stand]').addEventListener('click', onStandClick);
        root.querySelector('[data-blackjack-start]').addEventListener('click', startGame);
        root.querySelector('[data-blackjack-retry]').addEventListener('click', () => runModelTurn());

        render();
    }

    function openGame() {
        // 样式改成开的时候才加载（理由同 gomoku，见那边的注释）。
        if (!global.document.querySelector('link[data-bj-css]')) {
            var css = global.document.createElement('link');
            css.rel = 'stylesheet';
            css.href = '/pages/blackjack.css?v=20261204c';
            css.setAttribute('data-bj-css', '1');
            global.document.head.appendChild(css);
        }
        ensureUI();
        collapsed = false;
        root.classList.remove('hidden');
        if (typeof global.togglePlusMenu === 'function') global.togglePlusMenu(false);
        startChatObserver();
        render();
        renderConversation(true);
        attemptConversationRecovery();
        scheduleConversationRecovery();
    }

    function close() {
        if (root) root.classList.add('hidden');
        stopChatObserver();
    }

    global.Blackjack = {
        START_MARKER,
        END_MARKER,
        SUITS,
        RANK_LABELS,
        createDeck,
        shuffle,
        evaluateHand,
        formatCard,
        formatHand,
        extractActionCommand,
        parseAction,
        createGame,
        playerHit,
        playerStand,
        dealerHit,
        dealerStand,
        settleCompare,
        makeDealerPrompt,
        makeRoundMessage,
        makeStandRoundMessage,
        gameResultText,
        requestModelMove,
        open: openGame,
        start: openGame,
        close,
        collapse: () => setCollapsed(true),
        expand: () => setCollapsed(false),
        startGame,
        runModelTurn,
        getState() {
            return state;
        },
        setTransport(fn) {
            transport = typeof fn === 'function' ? fn : fakeModelTransport;
        },
        _internal: {
            fakeModelTransport,
            emitBlockLine,
            emitResultNote,
            waitForMainChatReply,
            findActionReply,
            findManualUserAction,
            replyWindowStart,
            messageKey,
            replyIdentityKeys,
            findOpenBlackjackBlock,
            attemptConversationRecovery,
            conversationTextForMessage,
            renderConversation,
            persistState,
            loadSavedState,
            getRecoveryError() {
                return recoveryError;
            }
        }
    };

    transport = requestModelMove;
})(typeof window !== 'undefined' ? window : globalThis);
