/* 五子棋：主对话内的小游戏。
 *
 * 15×15 棋盘，助手（AI）执黑先手，她（玩家）执白后手。
 * 棋局状态活在这个文件里，另用本会话的 localStorage 快照支持刷新恢复。
 * 落子指令「落子 H8」（列 A-O，行 1-15）只认整行，夹在句子里的不算。
 * 所有发进主对话的消息都走主对话现有的 enqueueUserMessage（以她的身份发出），
 * 因此提示和结算统一从她那边的人称说：我 = 她，你 = 助手。
 */
(function (global) {
    'use strict';

    const BOARD_SIZE = 15;
    const COL_LABELS = 'ABCDEFGHIJKLMNO'.split('');
    const STAR_POINTS = [
        [3, 3], [3, 11], [7, 7], [11, 3], [11, 11]
    ];
    const START_MARKER = '[[块开始: 五子棋 | game]]';
    const END_MARKER = '[[块结束]]';
    // 只认独占一行的「落子 列行」（列 A-O，行 1-15）。
    // 末尾允许标点/空格/emoji（但排除问号，避免“落子 H8？”被当成落子），
    // 行首行尾若夹带任何中英文或数字一律不认。
    const MOVE_LINE_RE = /^\s*落子\s*([A-Oa-o])\s*(1[0-5]|[1-9])[^0-9A-Za-z\u4e00-\u9fa5?？]*$/;
    const PROMPT_HEADER_RE = /^【五子棋\s*·/;
    const BOARD_PROMPT_START_RE = /^【五子棋\s*·\s*(?:开局|第\s*\d+\s*手)】/;
    const BOARD_PROMPT_END_RE = /^请单独一行回复：落子\s*列行/;
    const CONVERSATION_LIMIT = 30;
    const REPLY_TIMEOUT_MS = 120000;
    const STORAGE_PREFIX = 'app_gomoku_state_v1:';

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

    function createEmptyBoard() {
        const board = [];
        for (let r = 0; r < BOARD_SIZE; r++) {
            board.push(new Array(BOARD_SIZE).fill(0));
        }
        return board;
    }

    function posToCoord(row, col) {
        const r = Number(row);
        const c = Number(col);
        if (!Number.isInteger(r) || !Number.isInteger(c)) return '';
        if (r < 0 || r >= BOARD_SIZE || c < 0 || c >= BOARD_SIZE) return '';
        return `${COL_LABELS[c]}${r + 1}`;
    }

    function coordToPos(coord) {
        const text = String(coord == null ? '' : coord).trim().toUpperCase();
        const match = text.match(/^([A-O])(1[0-5]|[1-9])$/);
        if (!match) return null;
        const col = COL_LABELS.indexOf(match[1]);
        const row = parseInt(match[2], 10) - 1;
        return { row, col, coord: `${match[1]}${row + 1}` };
    }

    // 指令必须独占一行。正文里夹着“落子 H8”只当聊天，不能推进棋局。
    function extractMoveCommand(text) {
        const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
        for (let index = 0; index < lines.length; index++) {
            const line = lines[index].trim();
            const match = line.match(MOVE_LINE_RE);
            if (!match) continue;
            const colLetter = match[1].toUpperCase();
            const rowNum = parseInt(match[2], 10);
            const col = COL_LABELS.indexOf(colLetter);
            const row = rowNum - 1;
            if (col < 0 || row < 0 || row >= BOARD_SIZE) continue;
            return {
                line,
                coord: `${colLetter}${rowNum}`,
                row,
                col,
                displayText: lines.filter((item, lineIndex) => lineIndex !== index).join('\n').trim()
            };
        }
        return { line: '', coord: '', row: -1, col: -1, displayText: lines.join('\n').trim() };
    }

    function parseMoveCoord(text) {
        const cmd = extractMoveCommand(text);
        if (!cmd.line) return null;
        return { row: cmd.row, col: cmd.col, coord: cmd.coord };
    }

    function colorOf(actor) {
        // 规则：AI（model）执黑先行（1），她（user）执白（2）
        return actor === 'model' ? 1 : 2;
    }

    function createGame() {
        const game = {
            phase: 'playing',
            turn: 'model', // 助手执黑先行
            busy: false,
            board: createEmptyBoard(),
            moves: [], // [{ actor, color, row, col, coord }]
            lastMove: null,
            winLine: [],
            winner: '', // 'user' | 'model' | 'draw' | ''
            loser: '',
            log: ['开局：助手执黑先手，你执白后手。'],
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
        return game;
    }

    function findWinLine(board, row, col, color) {
        const dirs = [
            [0, 1],
            [1, 0],
            [1, 1],
            [1, -1]
        ];
        for (let d = 0; d < dirs.length; d++) {
            const dr = dirs[d][0];
            const dc = dirs[d][1];
            const cells = [[row, col]];

            let r = row + dr;
            let c = col + dc;
            while (r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE && board[r][c] === color) {
                cells.push([r, c]);
                r += dr;
                c += dc;
            }

            r = row - dr;
            c = col - dc;
            while (r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE && board[r][c] === color) {
                cells.unshift([r, c]);
                r -= dr;
                c -= dc;
            }

            if (cells.length >= 5) return cells;
        }
        return null;
    }

    function placeStone(game, actor, row, col) {
        if (!game || game.phase !== 'playing') return { ok: false, reason: 'not-playing' };
        if (actor !== 'user' && actor !== 'model') return { ok: false, reason: 'bad-actor' };
        if (game.turn !== actor) return { ok: false, reason: 'not-your-turn' };
        if (game.busy) return { ok: false, reason: 'busy' };

        const r = Number(row);
        const c = Number(col);
        if (!Number.isInteger(r) || !Number.isInteger(c)
            || r < 0 || r >= BOARD_SIZE || c < 0 || c >= BOARD_SIZE) {
            return { ok: false, reason: 'out-of-bounds' };
        }
        if (game.board[r][c] !== 0) {
            return { ok: false, reason: 'occupied', coord: posToCoord(r, c) };
        }

        const color = colorOf(actor);
        const coord = posToCoord(r, c);
        game.board[r][c] = color;
        const move = { actor, color, row: r, col: c, coord };
        game.moves.push(move);
        game.lastMove = move;

        const actorLabel = actor === 'user' ? '你（白）' : '助手（黑）';
        game.log.push(`第 ${game.moves.length} 手：${actorLabel}落子 ${coord}。`);

        const winLine = findWinLine(game.board, r, c, color);
        if (winLine) {
            game.phase = 'finished';
            game.busy = false;
            game.turn = '';
            game.winLine = winLine;
            game.winner = actor;
            game.loser = actor === 'user' ? 'model' : 'user';
            game.log.push(actor === 'user' ? `你在 ${coord} 连成五子，这局你赢了。` : `助手在 ${coord} 连成五子，这局助手赢了。`);
            return { ok: true, move, finished: true, winner: game.winner, winLine };
        }

        if (game.moves.length >= BOARD_SIZE * BOARD_SIZE) {
            game.phase = 'finished';
            game.busy = false;
            game.turn = '';
            game.winner = 'draw';
            game.loser = '';
            game.log.push('棋盘下满 225 子，和棋。');
            return { ok: true, move, finished: true, winner: 'draw', winLine: [] };
        }

        game.turn = actor === 'user' ? 'model' : 'user';
        return { ok: true, move, finished: false, winner: '', winLine: [] };
    }

    function placeStoneByCoord(game, actor, coord) {
        const pos = coordToPos(coord);
        if (!pos) return { ok: false, reason: 'bad-coord' };
        return placeStone(game, actor, pos.row, pos.col);
    }

    function formatAsciiBoard(board) {
        const rows = [`   ${COL_LABELS.join(' ')}`];
        for (let r = 0; r < BOARD_SIZE; r++) {
            const label = String(r + 1).padStart(2, '0');
            const cells = [];
            for (let c = 0; c < BOARD_SIZE; c++) {
                const v = board[r][c];
                cells.push(v === 1 ? '●' : (v === 2 ? '○' : '·'));
            }
            rows.push(`${label} ${cells.join(' ')}`);
        }
        // 原来直接返回纯文本，网页会把连续空格折叠，
        // 结果格子挤成一串、列标却是完整空格，两行宽度对不上——
        // 使用等宽排布确保文本棋盘对齐不错位。
        // 包进代码块，等宽 + 空格保留，就对齐了。
        return '```\n' + rows.join('\n') + '\n```';
    }

    function formatMoveSummary(moves) {
        const blacks = [];
        const whites = [];
        (moves || []).forEach(m => {
            if (m.color === 1) blacks.push(m.coord);
            else if (m.color === 2) whites.push(m.coord);
        });
        const bText = blacks.length ? blacks.join(' ') : '无';
        const wText = whites.length ? whites.join(' ') : '无';
        return `黑(●/你)：${bText} ｜ 白(○/我)：${wText}`;
    }

    // 发进主对话的牌局/棋局提示统一用她的口吻（enqueueUserMessage 是以她的身份发出的）：
    // 我 = 她（白子），你 = 助手（黑子）。
    // 注意：提示模板本身绝不出现单独一行的「落子 列行」，避免被解析器误当成落子指令。
    function makeModelPrompt(game, options) {
        const opts = options || {};
        if (!game || !game.moves.length) {
            return [
                '【五子棋 · 开局】15×15 棋盘（列 A-O，行 1-15）。你执黑先手，我执白后手。',
                '当前空盘，轮到你落第一子。',
                '请单独一行回复：落子 列行（例如 落子 H8）'
            ].join('\n');
        }

        const stepNum = game.moves.length;
        const last = game.lastMove;
        const header = opts.retry
            ? `【五子棋 · 第 ${stepNum} 手】目前轮到你（黑）落子${last ? `，上一手在 ${last.coord}` : ''}。`
            : `【五子棋 · 第 ${stepNum} 手】我（白）刚落子 ${last ? last.coord : ''}，轮到你（黑）。`;

        return [
            header,
            formatMoveSummary(game.moves),
            formatAsciiBoard(game.board),
            '请单独一行回复：落子 列行（列 A-O，行 1-15）'
        ].join('\n');
    }

    function makeRoundMessage(spokenText, moveCoord, game) {
        const parts = [];
        const speech = String(spokenText == null ? '' : spokenText).trim();
        if (speech) parts.push(speech);
        if (moveCoord) parts.push(`落子 ${moveCoord}`);
        parts.push(makeModelPrompt(game));
        return parts.join('\n\n');
    }

    // 结算消息以她的身份发出：我 = 她，你 = 助手。
    function gameResultText(game) {
        if (!game || game.phase !== 'finished') return '';
        const total = game.moves.length;
        const lastCoord = game.lastMove ? game.lastMove.coord : '';
        if (game.winner === 'draw') {
            return `【五子棋 · 结束】和棋。棋盘下满 ${total} 手，平局收场。`;
        }
        if (game.winner === 'user') {
            return `【五子棋 · 结束】我赢了。我（白）在 ${lastCoord} 连成五子，共 ${total} 手。`;
        }
        return `【五子棋 · 结束】你赢了。你（黑）在 ${lastCoord} 连成五子，共 ${total} 手。`;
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

    function findMoveReply(messagesNow, startIndex, consumed) {
        const rows = Array.isArray(messagesNow) ? messagesNow : [];
        let found = null;
        for (let i = Math.max(0, Number(startIndex) || 0); i < rows.length; i++) {
            const msg = rows[i];
            if (!msg || msg.role !== 'assistant') continue;
            const text = contentText(msg.content);
            if (!text.trim()) continue;
            const command = extractMoveCommand(text);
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
                throw new Error('这一步没发到主对话，棋局停在当前手；可以重试这一步。');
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
                    const hit = findMoveReply(list, start, consumed);
                    if (hit) {
                        markReplyConsumed(list[hit.index], consumed);
                        return hit;
                    }
                }

                if (userMsg && userMsg.queueState === '' && !userMsg.pending) {
                    if (start < 0) {
                        throw new Error('本轮水位线已经找不到，棋局停在当前手；可以重试这一步。');
                    }
                    throw new Error('助手这条回复里没有独占一行的「落子 列行」，这一手先不执行。');
                }
            }
            await sleep(120);
        }
        throw new Error('等助手 120 秒没有等到独占一行的「落子 列行」，这一手先停下；可以重试这一步。');
    }

    async function requestModelMove(prompt, game) {
        const send = global.enqueueUserMessage;
        if (typeof send !== 'function') throw new Error('主对话发消息函数还没准备好');
        if (game && state !== game) return '';

        if (typeof global.toggleChat === 'function') global.toggleChat(true);
        if (typeof global.ensureHermesSession === 'function') await global.ensureHermesSession();
        if (game && state !== game) return '';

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
            throw new Error(`棋局消息没发进主对话：${err && err.message ? err.message : String(err)}；可以重试这一步。`);
        }
        if (!userMsg || !userMsg.id) throw new Error('棋局消息没有进入主对话');
        // 标记这条自己发出的 user 消息已消费，防止聊天监听器重复当作手动落子。
        if (game && game.consumedUserIds) markReplyConsumed(userMsg, game.consumedUserIds);

        const list = mainConversationMessages();
        if (!list) throw new Error('读不到当前主对话的消息');
        const promptIndex = list.findIndex(msg => msg && msg.id === userMsg.id);
        if (promptIndex < 0) throw new Error('棋局消息没有出现在当前主对话里');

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

    // 断网调试/测试替身：挑一个离天元或上一手最近的空位。
    async function fakeModelTransport(prompt, game) {
        const board = (game && game.board) || createEmptyBoard();
        if (board[7][7] === 0) return '落子 H8';
        for (let radius = 1; radius < BOARD_SIZE; radius++) {
            for (let r = Math.max(0, 7 - radius); r <= Math.min(BOARD_SIZE - 1, 7 + radius); r++) {
                for (let c = Math.max(0, 7 - radius); c <= Math.min(BOARD_SIZE - 1, 7 + radius); c++) {
                    if (board[r][c] === 0) return `落子 ${posToCoord(r, c)}`;
                }
            }
        }
        return '';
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
            // 隐私模式或配额满了不打断棋局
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
            if (!Array.isArray(game.board) || game.board.length !== BOARD_SIZE) return null;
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
            restored.moves = Array.isArray(restored.moves) ? restored.moves : [];
            restored.winLine = Array.isArray(restored.winLine) ? restored.winLine : [];
            restored.log = Array.isArray(restored.log) ? restored.log : [];
            restored.markerLines = Array.isArray(restored.markerLines) ? restored.markerLines : [];
            return restored;
        } catch (err) {
            return null;
        }
    }

    function findOpenGomokuBlock(list, limit) {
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
        const open = findOpenGomokuBlock(list, CONVERSATION_LIMIT);
        if (!open) return;

        const sessionId = mainChatSessionId();
        const restored = loadSavedState(sessionId);
        if (restored) {
            state = restored;
            recoveryError = '';
            state.log.push('刷新后接回了上一局五子棋。');
            if (state.phase === 'playing' && state.turn === 'model') {
                state.error = '上一局已接回，但助手那一手在刷新时断了；点「重试这一步」重新问。';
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
            console.warn('[五子棋] 主对话发消息函数还没准备好，结果没送出。');
            return;
        }
        try {
            // 将块结束标记合并进结算消息，避免重复触发助手回复。
            // 把块结束并进结算消息里，一次说完。
            const msg = global.enqueueUserMessage(text + '\n\n' + END_MARKER);
            if (msg && game.consumedUserIds) markReplyConsumed(msg, game.consumedUserIds);
            game.blockClosedByResult = true;
            // 块已经在这条消息里关掉了，游戏内部的状态也得同步记上，
            // 不然恢复逻辑（attemptConversationRecovery）会以为块还开着，再补发一次。
            if (state) state.blockEnded = true;
            reportGameResult(game);
        } catch (err) {
            console.warn('[五子棋] 结果没送到网关：', err && err.message ? err.message : err);
        }
    }

    function reportGameResult(game) {
        if (!game || game.recordReported || reportingGames.has(game)) return;
        if (game.winner !== 'user' && game.winner !== 'model') return;
        if (typeof global.fetch !== 'function') return;

        const payload = {
            game: 'gomoku',
            winner: game.winner,
            loser: game.loser,
            detail: `共 ${game.moves.length} 手，终局 ${game.lastMove ? game.lastMove.coord : ''}`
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
                global.document.dispatchEvent(new global.CustomEvent('gomoku:game-recorded', {
                    detail: { total: body.total }
                }));
            }
        }).catch(err => {
            console.warn('[五子棋] 战绩上报失败：', err && err.message ? err.message : err);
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
            global.document.dispatchEvent(new global.CustomEvent('gomoku:block-line', {
                detail: { line, kind }
            }));
        }

        if (typeof global.enqueueUserMessage !== 'function') {
            console.warn('[五子棋] 主对话发消息函数还没准备好，起止标记没有送出。');
            return;
        }
        try {
            const markerMsg = global.enqueueUserMessage(line);
            if (markerMsg && state && state.consumedUserIds) {
                markReplyConsumed(markerMsg, state.consumedUserIds);
            }
        } catch (err) {
            console.warn('[五子棋] 起止标记没送到网关：', err && err.message ? err.message : err);
        }
        persistState();
    }

    // ── 主对话监听：支持她在主聊天直接发「落子 H8」 ───────────────────────

    function findManualUserMove(game, list) {
        if (!game || !Array.isArray(list) || !list.length) return null;
        let start = 0;
        if (game.userWaterlineKey || game.userWaterlineId) {
            const idx = findMessageIndexByIdentity(list, game.userWaterlineKey, game.userWaterlineId);
            if (idx >= 0) {
                start = idx + 1;
            } else {
                // 网关对账替换本地占位时，按本局开始标记退回定位水位线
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
                else return null; // 水位线找不到了，宁可不动也不误扫历史
            }
        }
        for (let i = start; i < list.length; i++) {
            const msg = list[i];
            if (!msg || msg.role !== 'user') continue;
            if (replyIsConsumed(msg, game.consumedUserIds)) continue;
            const text = contentText(msg.content);
            if (!text.trim()) continue;
            // 跳过本模块发出的棋盘提示消息
            if (PROMPT_HEADER_RE.test(text.trim())) {
                markReplyConsumed(msg, game.consumedUserIds);
                continue;
            }
            const cmd = extractMoveCommand(text);
            if (!cmd.line) continue;
            return { index: i, msg, text, command: cmd };
        }
        return null;
    }

    async function handleManualUserMove(hit, game) {
        if (!game || state !== game || game.phase !== 'playing' || game.turn !== 'user' || game.busy) return;
        markReplyConsumed(hit.msg, game.consumedUserIds);
        const res = placeStone(game, 'user', hit.command.row, hit.command.col);
        if (!res.ok) {
            game.error = res.reason === 'occupied'
                ? `${hit.command.coord} 已经有棋子了，请换一个位置落子。`
                : `坐标 ${hit.command.coord} 无法落子，请检查后再试。`;
            persistState();
            render();
            return;
        }

        game.error = '';
        if (game.phase === 'finished') {
            emitBlockLine(END_MARKER, 'end');
            persistState();
            render();
            return;
        }

        // 她直接在主对话发了「落子 XX」，主对话已经把这条消息发给助手了。
        // 直接挂到这条 userMsg 后面等助手回复，不再重复 enqueue 一条，避免双发。
        game.busy = true;
        persistState();
        render();

        const list = mainConversationMessages() || [];
        const receipt = {
            userMsg: hit.msg,
            waterlineKey: messageKey(hit.msg),
            waterlineId: messageIdOf(hit.msg),
            waterlineIndex: hit.index,
            promptKey: messageKey(hit.msg),
            promptId: messageIdOf(hit.msg),
            promptText: hit.text,
            promptIndex: hit.index,
            startedAt: Date.now()
        };
        game.pendingReply = receipt;
        try {
            const reply = await waitForMainChatReply(hit.msg, receipt, {
                consumed: game.consumedReplyIds
            });
            if (state !== game) return;
            await applyModelReply(reply, game);
        } catch (err) {
            if (!game || state !== game) return;
            game.busy = false;
            game.error = err && err.message ? err.message : String(err);
            persistState();
            render();
        } finally {
            if (game && game.pendingReply === receipt) game.pendingReply = null;
        }
    }

    function stripTrailingBlankLines(lines) {
        while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
        return lines;
    }

    // 面板只展示她真正说的话，去掉发给模型的棋盘协议块。
    function stripBoardPrompt(text) {
        const lines = stripTrailingBlankLines(String(text || '').replace(/\r\n?/g, '\n').split('\n'));
        if (lines.length >= 3 && BOARD_PROMPT_END_RE.test(lines[lines.length - 1].trim())) {
            let headerIndex = -1;
            for (let i = lines.length - 2; i >= 0; i--) {
                if (BOARD_PROMPT_START_RE.test(lines[i].trim())) {
                    headerIndex = i;
                    break;
                }
            }
            if (headerIndex >= 0) {
                const kept = stripTrailingBlankLines(lines.slice(0, headerIndex));
                if (kept.length && MOVE_LINE_RE.test(kept[kept.length - 1].trim())) {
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
        else text = extractMoveCommand(text).displayText;
        return stripMarkerLines(text);
    }

    function conversationIsNearBottom(host) {
        return host.scrollHeight - host.scrollTop - host.clientHeight <= 28;
    }

    function renderConversation(forceBottom) {
        if (!root) return;
        const host = root.querySelector('[data-gomoku-conversation]');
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
            empty.className = 'gomoku-conversation-empty';
            empty.textContent = '这里的对话会跟着主聊天更新。';
            host.appendChild(empty);
            return;
        }

        recent.forEach(row => {
            const wrap = global.document.createElement('div');
            wrap.className = `gomoku-message is-${row.role}`;
            const name = global.document.createElement('div');
            name.className = 'gomoku-message-name';
            name.textContent = row.role === 'user' ? '你' : '助手';
            const bubble = global.document.createElement('div');
            bubble.className = 'gomoku-message-bubble';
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
        const hit = findManualUserMove(state, list);
        if (hit) handleManualUserMove(hit, state);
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
        const input = root && root.querySelector('[data-gomoku-input]');
        return input ? String(input.value || '').trim() : '';
    }

    function clearComposer() {
        const input = root && root.querySelector('[data-gomoku-input]');
        if (!input) return;
        input.value = '';
    }

    async function applyModelReply(reply, game) {
        if (!game || state !== game || game.phase !== 'playing' || game.turn !== 'model') return;
        game.modelReply = String(
            reply && typeof reply === 'object' && reply.text !== undefined
                ? reply.text
                : (reply || '')
        ).trim();

        const cmd = extractMoveCommand(game.modelReply);
        if (!cmd.line) {
            game.busy = false;
            game.error = '助手这条回复里没有独立一行的「落子 列行」，这一手先不执行。';
            persistState();
            render();
            return;
        }

        game.busy = false;
        const res = placeStone(game, 'model', cmd.row, cmd.col);
        if (!res.ok) {
            game.busy = false;
            game.error = res.reason === 'occupied'
                ? `助手回了「${cmd.line}」，但 ${cmd.coord} 已经有子了；点「重试这一步」让他重下。`
                : `助手回了「${cmd.line}」，坐标无效；点「重试这一步」让他重下。`;
            persistState();
            render();
            return;
        }

        game.error = '';
        // 块结束改成跟结算消息一起发（见 emitResultNote），这里不再单独发。
        // 以前这里发一条、结算又发一条，等于同一局让模型回两次。
        persistState();
        render();
    }

    async function runModelTurn(customPrompt, options) {
        const game = state;
        if (!game || game.phase !== 'playing' || game.turn !== 'model' || game.busy) return;
        game.busy = true;
        game.error = '';
        persistState();
        render();
        try {
            const prompt = typeof customPrompt === 'string' && customPrompt
                ? customPrompt
                : makeModelPrompt(game, options || { retry: game.moves.length > 0 });
            const reply = await transport(prompt, game);
            if (state !== game) return;
            await applyModelReply(reply, game);
        } catch (err) {
            if (!game || state !== game) return;
            game.busy = false;
            game.error = err && err.message ? err.message : String(err);
            persistState();
            render();
        }
    }

    async function onCellClick(row, col) {
        if (!state || state.phase !== 'playing' || state.turn !== 'user' || state.busy) return;
        const game = state;
        const spokenText = readComposer();
        const res = placeStone(game, 'user', row, col);
        if (!res.ok) return;

        clearComposer();
        game.error = '';

        if (game.phase === 'finished') {
            if (spokenText && typeof global.enqueueUserMessage === 'function') {
                const msg = global.enqueueUserMessage(`${spokenText}\n\n落子 ${res.move.coord}`);
                if (msg && game.consumedUserIds) markReplyConsumed(msg, game.consumedUserIds);
            } else if (typeof global.enqueueUserMessage === 'function') {
                const msg = global.enqueueUserMessage(`落子 ${res.move.coord}`);
                if (msg && game.consumedUserIds) markReplyConsumed(msg, game.consumedUserIds);
            }
            emitBlockLine(END_MARKER, 'end');
            persistState();
            render();
            return;
        }

        const prompt = makeRoundMessage(spokenText, res.move.coord, game);
        await runModelTurn(prompt);
    }

    function startGame(options) {
        const opts = options || {};
        const list = mainConversationMessages();
        const openBlock = findOpenGomokuBlock(list);
        const memoryOpen = !!(state && state.blockStarted && !state.blockEnded);
        if (openBlock || memoryOpen) emitBlockLine(END_MARKER, 'end');

        recoveryError = '';
        state = createGame();
        emitBlockLine(START_MARKER, 'start');

        // 记下开局水位线（含刚入队的 START_MARKER），之后才认她在主对话发的「落子 XX」
        const afterStart = mainConversationMessages();
        if (Array.isArray(afterStart) && afterStart.length) {
            const tail = afterStart[afterStart.length - 1];
            state.userWaterlineKey = messageKey(tail);
            state.userWaterlineId = messageIdOf(tail);
        }

        persistState();
        clearComposer();
        render();
        renderConversation(true);

        // 助手执黑先行：开局后立即发开局提示等他落第一子
        if (opts.autoRequest !== false) {
            runModelTurn(makeModelPrompt(state), { retry: false });
        }
    }

    // ── 界面渲染（非全屏悬浮面板 + 手机收起为单条状态条） ────────────────

    function statusText() {
        if (!state && recoveryError) return '上一局已经断掉了。';
        if (!state) return '助手执黑先行，你执白。点「开始一局」开盘。';
        if (state.phase === 'finished') {
            if (state.winner === 'draw') return `和棋（共 ${state.moves.length} 手）。`;
            return state.winner === 'user'
                ? `你赢了！白子在 ${state.lastMove ? state.lastMove.coord : ''} 五连。`
                : `助手赢了，黑子在 ${state.lastMove ? state.lastMove.coord : ''} 五连。`;
        }
        if (state.busy) return '已发进主对话，等助手回「落子 列行」…';
        if (state.turn === 'user') {
            const prev = state.lastMove ? `上一手助手落 ${state.lastMove.coord}，` : '';
            return `${prev}轮到你落白子（点棋盘或发「落子 H8」）。`;
        }
        return '准备请助手落黑子…';
    }

    function miniStatusText() {
        if (!state) return '五子棋 · 未开局';
        if (state.phase === 'finished') {
            if (state.winner === 'draw') return `五子棋 · 和棋（${state.moves.length}手）`;
            return state.winner === 'user' ? '五子棋 · 你赢了' : '五子棋 · 助手赢了';
        }
        const last = state.lastMove ? `上:${state.lastMove.coord}` : '开局';
        if (state.busy) return `五子棋 · 等助手落子（${last}）`;
        return state.turn === 'user'
            ? `五子棋 · 轮到你白子（${last}）`
            : `五子棋 · 轮到助手黑子（${last}）`;
    }

    function buildBoardSvg() {
        const lines = [];
        for (let i = 0; i < BOARD_SIZE; i++) {
            const p = 5 + i * 10;
            lines.push(`<line x1="5" y1="${p}" x2="145" y2="${p}" />`);
            lines.push(`<line x1="${p}" y1="5" x2="${p}" y2="145" />`);
        }
        const stars = STAR_POINTS.map(([r, c]) => {
            const cx = 5 + c * 10;
            const cy = 5 + r * 10;
            return `<circle cx="${cx}" cy="${cy}" r="1.45" />`;
        });
        return `<svg class="gomoku-grid-svg" viewBox="0 0 150 150" aria-hidden="true">${lines.join('')}${stars.join('')}</svg>`;
    }

    function renderBoard() {
        if (!root) return;
        const cellsHost = root.querySelector('[data-gomoku-cells]');
        if (!cellsHost) return;

        const board = state ? state.board : createEmptyBoard();
        const last = state && state.lastMove;
        const winSet = new Set((state && state.winLine || []).map(([r, c]) => `${r},${c}`));
        const canPlace = !!(state && state.phase === 'playing' && state.turn === 'user' && !state.busy);

        const buttons = cellsHost.querySelectorAll('.gomoku-cell');
        if (buttons.length !== BOARD_SIZE * BOARD_SIZE) {
            cellsHost.replaceChildren();
            const frag = global.document.createDocumentFragment();
            for (let r = 0; r < BOARD_SIZE; r++) {
                for (let c = 0; c < BOARD_SIZE; c++) {
                    const btn = global.document.createElement('button');
                    btn.type = 'button';
                    btn.className = 'gomoku-cell';
                    btn.dataset.row = String(r);
                    btn.dataset.col = String(c);
                    btn.dataset.coord = posToCoord(r, c);
                    frag.appendChild(btn);
                }
            }
            cellsHost.appendChild(frag);
        }

        const all = cellsHost.querySelectorAll('.gomoku-cell');
        for (let i = 0; i < all.length; i++) {
            const btn = all[i];
            const r = Number(btn.dataset.row);
            const c = Number(btn.dataset.col);
            const v = board[r][c];
            const coord = btn.dataset.coord;
            const isLast = !!(last && last.row === r && last.col === c);
            const isWin = winSet.has(`${r},${c}`);

            btn.classList.toggle('has-black', v === 1);
            btn.classList.toggle('has-white', v === 2);
            btn.classList.toggle('is-last', isLast);
            btn.classList.toggle('is-win', isWin);
            btn.disabled = !canPlace || v !== 0;

            const stoneLabel = v === 1 ? '黑子' : (v === 2 ? '白子' : '空位');
            btn.setAttribute('aria-label', `${coord} ${stoneLabel}`);
        }
    }

    function render() {
        if (!root) return;
        const status = root.querySelector('[data-gomoku-status]');
        const miniStatus = root.querySelector('[data-gomoku-mini-status]');
        const turn = root.querySelector('[data-gomoku-turn]');
        const count = root.querySelector('[data-gomoku-count]');
        const error = root.querySelector('[data-gomoku-error]');
        const retry = root.querySelector('[data-gomoku-retry]');
        const start = root.querySelector('[data-gomoku-start]');
        const input = root.querySelector('[data-gomoku-input]');
        const collapseBtn = root.querySelector('[data-gomoku-collapse]');
        const expandBtn = root.querySelector('[data-gomoku-expand]');

        renderBoard();

        status.textContent = statusText();
        miniStatus.textContent = miniStatusText();
        count.textContent = state ? `第 ${state.moves.length} 手` : '15×15';
        turn.textContent = !state || state.phase !== 'playing'
            ? ''
            : (state.turn === 'user' ? '你的回合（白）' : '助手回合（黑）');

        const visibleError = (state && state.error) || recoveryError;
        error.textContent = visibleError;
        error.classList.toggle('hidden', !visibleError);
        retry.classList.toggle('hidden', !(state && state.error && state.turn === 'model' && !state.busy));
        start.textContent = recoveryError
            ? '开一局新的'
            : (state && state.phase === 'playing' ? '重新开局' : '开始一局');

        const canTalk = !!(state && state.phase === 'playing' && state.turn === 'user' && !state.busy);
        input.disabled = !canTalk;
        input.placeholder = canTalk
            ? '顺带说一句… 点棋盘一起发出'
            : (state && state.phase === 'playing' ? '等助手落子…' : '开局后可边下边聊');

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
        root.id = 'gomoku-root';
        root.className = 'gomoku-root hidden';
        root.dataset.collapsed = 'false';
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'false');
        root.setAttribute('aria-label', '五子棋');

        const colAxis = COL_LABELS.map(l => `<span>${l}</span>`).join('');
        const rowAxis = Array.from({ length: BOARD_SIZE }, (_, i) => `<span>${i + 1}</span>`).join('');

        root.innerHTML = [
            '<div class="gomoku-shell">',
            '  <div class="gomoku-mini-bar">',
            '    <span class="gomoku-mini-dot" aria-hidden="true"></span>',
            '    <span class="gomoku-mini-text" data-gomoku-mini-status>五子棋</span>',
            '    <button type="button" class="gomoku-mini-btn" data-gomoku-expand aria-expanded="false">展开</button>',
            '    <button type="button" class="gomoku-close is-mini" data-gomoku-close-mini aria-label="关闭">×</button>',
            '  </div>',
            '  <div class="gomoku-body">',
            '    <header class="gomoku-head">',
            '      <div class="gomoku-title-group">',
            '        <span class="gomoku-eyebrow">五子棋</span>',
            '        <span class="gomoku-meta"><i class="gomoku-dot-black"></i>助手黑 · <i class="gomoku-dot-white"></i>你白 · <b data-gomoku-count>15×15</b></span>',
            '      </div>',
            '      <div class="gomoku-head-btns">',
            '        <button type="button" class="gomoku-collapse" data-gomoku-collapse aria-label="收起为状态条" aria-expanded="true">收起</button>',
            '        <button type="button" class="gomoku-close" data-gomoku-close aria-label="关闭">×</button>',
            '      </div>',
            '    </header>',
            '    <section class="gomoku-status-strip">',
            '      <span class="gomoku-turn" data-gomoku-turn></span>',
            '      <span class="gomoku-status-text" data-gomoku-status></span>',
            '    </section>',
            '    <div class="gomoku-error-bar hidden" data-gomoku-error></div>',
            '    <div class="gomoku-retry-wrap"><button type="button" class="gomoku-retry hidden" data-gomoku-retry>重试这一步</button></div>',
            '    <main class="gomoku-board-wrap">',
            '      <div class="gomoku-board-frame">',
            `        <div class="gomoku-axis-top" aria-hidden="true">${colAxis}</div>`,
            '        <div class="gomoku-board-mid">',
            `          <div class="gomoku-axis-left" aria-hidden="true">${rowAxis}</div>`,
            '          <div class="gomoku-board-surface">',
            `            ${buildBoardSvg()}`,
            '            <div class="gomoku-cells" data-gomoku-cells></div>',
            '          </div>',
            '        </div>',
            '      </div>',
            '    </main>',
            '    <section class="gomoku-dialogue">',
            '      <div class="gomoku-dialogue-head"><span>主对话</span><small>最近几条 · 可滚动</small></div>',
            '      <div class="gomoku-conversation" data-gomoku-conversation aria-live="polite"></div>',
            '    </section>',
            '    <footer class="gomoku-actions">',
            '      <input type="text" class="gomoku-input" data-gomoku-input aria-label="落子时顺带说的话" placeholder="开局后可边下边聊" />',
            '      <button type="button" class="gomoku-start" data-gomoku-start>开始一局</button>',
            '    </footer>',
            '  </div>',
            '</div>'
        ].join('');

        host.appendChild(root);

        root.querySelector('[data-gomoku-close]').addEventListener('click', close);
        root.querySelector('[data-gomoku-close-mini]').addEventListener('click', close);
        root.querySelector('[data-gomoku-collapse]').addEventListener('click', () => setCollapsed(true));
        root.querySelector('[data-gomoku-expand]').addEventListener('click', () => setCollapsed(false));
        root.querySelector('[data-gomoku-start]').addEventListener('click', () => startGame());
        root.querySelector('[data-gomoku-retry]').addEventListener('click', () => runModelTurn());
        root.querySelector('[data-gomoku-cells]').addEventListener('click', event => {
            const btn = event.target.closest('.gomoku-cell');
            if (!btn || btn.disabled) return;
            onCellClick(Number(btn.dataset.row), Number(btn.dataset.col));
        });

        render();
    }

    function openGame() {
        // 样式改成开的时候才加载。
        // 之前两个 css 全局挂在主页上，结果把别的地方（思考面板）的排版带坏了；
        // 改成按需注入，平时完全不碰。
        if (!global.document.querySelector('link[data-gomoku-css]')) {
            var css = global.document.createElement('link');
            css.rel = 'stylesheet';
            css.href = '/pages/gomoku.css?v=20261204c';
            css.setAttribute('data-gomoku-css', '1');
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

    global.Gomoku = {
        BOARD_SIZE,
        COL_LABELS,
        START_MARKER,
        END_MARKER,
        posToCoord,
        coordToPos,
        extractMoveCommand,
        parseMoveCoord,
        createGame,
        placeStone,
        placeStoneByCoord,
        findWinLine,
        formatAsciiBoard,
        makeModelPrompt,
        makeRoundMessage,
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
            findMoveReply,
            findManualUserMove,
            replyWindowStart,
            messageKey,
            replyIdentityKeys,
            findOpenGomokuBlock,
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
