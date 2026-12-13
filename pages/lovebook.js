// 情书卡片本：内容先按任务书写死，入口和纸本都由本文件挂到主页。
// 这样 index.html 只需要一行样式和一行脚本，不会把大段页面结构塞回主文件。
(function (global) {
    'use strict';

    const doc = global.document;
    if (!doc) return;

    // 示例卡片内容（可按需替换为自己的数据或接入后端接口）。
    const LETTERS = Object.freeze([
        {
            who: 'user',
            date: '2025-01-01',
            text: '这是一条来自用户的示例留言卡片，可以在这里记录想珍藏的句子。'
        },
        {
            who: 'assistant',
            date: '2025-01-02',
            text: '这是一条来自助手的示例回复卡片，支持多页自动排版与翻页浏览。'
        }
    ]);

    const PEOPLE = {
        user: { name: '用户', speaker: 'user', mark: '我' },
        assistant: { name: '助手', speaker: 'assistant', mark: '助' }
    };

    const TURN_MS = 620;
    const SWIPE_MIN = 44;
    const PAGE_CHAR_LIMIT = 90;
    const SENTENCE_END_CHARS = '。！？；';
    const SENTENCE_TRAILER_CHARS = '”’」』】）》 \t\r\n';
    const CLAUSE_END_CHARS = '，,、';

    // 分页必须在建卡片列表时一次算好；渲染时只取现成的一页，
    // 这样来回翻页不会因为临时切字而出现内容变化。
    const CARDS = buildCards(LETTERS);

    let entry = null;
    let overlay = null;
    let stage = null;
    let page = null;
    let pageIndex = 0;
    let turning = false;
    let turnTimer = 0;
    let returnFocus = null;
    let touchStart = null;
    let mouseStart = null;

    function avatarUrl(role) {
        try {
            return typeof global.avatarSrcFor === 'function' ? global.avatarSrcFor(role) : '';
        } catch (error) {
            // 头像只是卡片上的识别信息；取不到时仍保留字章，不能因此挡住整本信。
            return '';
        }
    }

    function splitAfter(text, boundaryChars) {
        const pieces = [];
        let current = '';

        Array.from(text).forEach(function (char) {
            current += char;
            if (boundaryChars.indexOf(char) !== -1) {
                pieces.push(current);
                current = '';
            }
        });

        if (current) pieces.push(current);
        return pieces;
    }

    function splitSentences(text) {
        const sentences = [];
        let current = '';
        let sentenceEnded = false;

        Array.from(text).forEach(function (char) {
            const isEnd = SENTENCE_END_CHARS.indexOf(char) !== -1;
            const isTrailer = SENTENCE_TRAILER_CHARS.indexOf(char) !== -1;
            if (sentenceEnded && !isEnd && !isTrailer) {
                sentences.push(current);
                current = '';
                sentenceEnded = false;
            }

            current += char;
            if (isEnd) sentenceEnded = true;
        });

        if (current) sentences.push(current);
        return sentences;
    }

    function paginateLetter(text) {
        const pages = [];
        let current = '';
        let currentLength = 0;

        function finishPage() {
            if (!currentLength) return;
            pages.push(current);
            current = '';
            currentLength = 0;
        }

        function appendWhole(piece) {
            const pieceLength = Array.from(piece).length;
            if (currentLength && currentLength + pieceLength > PAGE_CHAR_LIMIT) finishPage();
            current += piece;
            currentLength += pieceLength;
            if (currentLength === PAGE_CHAR_LIMIT) finishPage();
        }

        function appendHardCut(piece) {
            const remaining = Array.from(piece);
            while (remaining.length) {
                if (currentLength === PAGE_CHAR_LIMIT) finishPage();
                const chunk = remaining.splice(0, PAGE_CHAR_LIMIT - currentLength);
                current += chunk.join('');
                currentLength += chunk.length;
                if (currentLength === PAGE_CHAR_LIMIT) finishPage();
            }
        }

        splitSentences(text || '').forEach(function (sentence) {
            const sentenceLength = Array.from(sentence).length;
            if (sentenceLength <= PAGE_CHAR_LIMIT) {
                // 普通句子整句装页；装不下就整句挪到下一页，绝不在句中切开。
                appendWhole(sentence);
                return;
            }

            // 超长句先按逗号拆成可读的小段，只有单段仍超过 90 字时才硬切。
            splitAfter(sentence, CLAUSE_END_CHARS).forEach(function (clause) {
                if (Array.from(clause).length <= PAGE_CHAR_LIMIT) appendWhole(clause);
                else appendHardCut(clause);
            });
        });

        finishPage();
        return pages.length ? pages : [''];
    }

    function buildCards(letters) {
        return letters.reduce(function (cards, letter) {
            const letterPages = paginateLetter(letter.text);
            letterPages.forEach(function (text, letterPageIndex) {
                cards.push({
                    who: letter.who,
                    date: letter.date,
                    text: text,
                    letterPageIndex: letterPageIndex,
                    letterPageCount: letterPages.length
                });
            });
            return cards;
        }, []);
    }

    function buildEntry() {
        const section = doc.createElement('section');
        section.id = 'lovebook-home-entry';
        section.className = 'lovebook-home-entry';

        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'lovebook-launcher';
        button.setAttribute('aria-haspopup', 'dialog');
        button.innerHTML = [
            '<span class="lovebook-launcher-art" aria-hidden="true">',
            '  <span class="lovebook-mini-sheet lovebook-mini-sheet-back"></span>',
            '  <span class="lovebook-mini-sheet lovebook-mini-sheet-front">',
            '    <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">',
            '      <path d="M12 19.2S4.8 15.1 4.8 9.7A3.7 3.7 0 0 1 12 7.9a3.7 3.7 0 0 1 7.2 1.8c0 5.4-7.2 9.5-7.2 9.5Z"></path>',
            '    </svg>',
            '  </span>',
            '</span>',
            '<span class="lovebook-launcher-copy">',
            '  <span class="lovebook-launcher-title">情书卡片本</span>',
            '  <span class="lovebook-launcher-note">她写的，我写的 · ' + LETTERS.length + ' 封</span>',
            '</span>',
            '<span class="lovebook-launcher-arrow" aria-hidden="true">→</span>'
        ].join('');

        button.addEventListener('click', open);
        section.append(button);
        return section;
    }

    function buildOverlay() {
        const root = doc.createElement('div');
        root.id = 'lovebook-overlay';
        root.className = 'lovebook-overlay hidden';
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'true');
        root.setAttribute('aria-labelledby', 'lovebook-title');
        root.setAttribute('aria-hidden', 'true');
        root.innerHTML = [
            '<div class="lovebook-backdrop" data-lovebook-close></div>',
            '<section class="lovebook-book">',
            '  <header class="lovebook-toolbar">',
            '    <div class="lovebook-toolbar-copy">',
            '      <span class="lovebook-eyebrow">写给彼此</span>',
            '      <h2 id="lovebook-title">情书卡片本</h2>',
            '    </div>',
            '    <button type="button" class="lovebook-close" data-lovebook-close aria-label="合上卡片本">×</button>',
            '  </header>',
            '  <div class="lovebook-stage" aria-label="情书卡片">',
            '    <div class="lovebook-paper-stack" aria-hidden="true">',
            '      <span class="lovebook-stack-sheet lovebook-stack-sheet-back"></span>',
            '      <span class="lovebook-stack-sheet lovebook-stack-sheet-mid"></span>',
            '    </div>',
            '    <article class="lovebook-page" tabindex="0"></article>',
            '  </div>',
            '  <nav class="lovebook-controls" aria-label="翻页">',
            '    <button type="button" class="lovebook-arrow lovebook-arrow-prev" aria-label="上一页">',
            '      <span aria-hidden="true">↓</span><span>上一页</span>',
            '    </button>',
            '    <span class="lovebook-hint">上下滑动也能翻</span>',
            '    <button type="button" class="lovebook-arrow lovebook-arrow-next" aria-label="下一页">',
            '      <span>下一页</span><span aria-hidden="true">↑</span>',
            '    </button>',
            '  </nav>',
            '</section>'
        ].join('');

        root.querySelector('.lovebook-backdrop').addEventListener('click', close);
        root.querySelector('.lovebook-close').addEventListener('click', close);
        root.querySelector('.lovebook-arrow-prev').addEventListener('click', function () {
            turn(-1);
        });
        root.querySelector('.lovebook-arrow-next').addEventListener('click', function () {
            turn(1);
        });
        return root;
    }

    function makeAvatar(person) {
        const avatar = doc.createElement('span');
        avatar.className = 'lovebook-avatar';
        avatar.setAttribute('role', 'img');
        avatar.setAttribute('aria-label', person.name + '的头像');

        const mark = doc.createElement('span');
        mark.className = 'lovebook-avatar-mark';
        mark.setAttribute('aria-hidden', 'true');
        mark.textContent = person.mark;
        avatar.append(mark);

        const url = avatarUrl(person.speaker);
        if (url) {
            avatar.style.backgroundImage = 'url(' + JSON.stringify(url) + ')';
            // 有图就把字章藏掉（CSS 里 .has-image 控制）。原来图铺在背景、字在上面，
            // 两样叠在一起，看着像头像底下漏了一层。
            avatar.classList.add('has-image');
        }
        return avatar;
    }

    function renderPage(nextIndex) {
        if (!page || !CARDS.length) return;
        pageIndex = (nextIndex + CARDS.length) % CARDS.length;
        const card = CARDS[pageIndex];
        const person = PEOPLE[card.who] || PEOPLE.assistant;

        // 线圈属于纸页本身；放进页面节点后，翻页克隆时也能跟着纸一起掀动。
        const binding = doc.createElement('span');
        binding.className = 'lovebook-binding';
        binding.setAttribute('aria-hidden', 'true');

        const top = doc.createElement('div');
        top.className = 'lovebook-card-top';

        const byline = doc.createElement('div');
        byline.className = 'lovebook-byline';
        byline.append(makeAvatar(person));

        const identity = doc.createElement('div');
        identity.className = 'lovebook-identity';

        const name = doc.createElement('span');
        name.className = 'lovebook-name';
        name.textContent = person.name;

        const date = doc.createElement('time');
        date.className = 'lovebook-date';
        date.dateTime = card.date;
        date.textContent = card.date;

        identity.append(name, date);
        byline.append(identity);

        const counter = doc.createElement('span');
        counter.className = 'lovebook-counter';
        counter.setAttribute(
            'aria-label',
            '第 ' + (pageIndex + 1) + ' 页，共 ' + CARDS.length + ' 页；这封信第 ' +
                (card.letterPageIndex + 1) + ' 页，共 ' + card.letterPageCount + ' 页'
        );

        const letterPage = doc.createElement('span');
        letterPage.className = 'lovebook-letter-page';
        letterPage.textContent =
            '这封信第 ' + (card.letterPageIndex + 1) + ' 页 / 共 ' + card.letterPageCount + ' 页';

        const totalPage = doc.createElement('span');
        totalPage.className = 'lovebook-total-page';
        totalPage.textContent = (pageIndex + 1) + '/' + CARDS.length;
        counter.append(letterPage, totalPage);
        top.append(byline, counter);

        const copy = doc.createElement('div');
        copy.className = 'lovebook-copy';
        copy.setAttribute('aria-label', '信件正文');

        const text = doc.createElement('p');
        text.className = 'lovebook-text';
        text.textContent = card.text;
        copy.append(text);

        const signature = doc.createElement('p');
        signature.className = 'lovebook-signature';
        signature.textContent = person.name + ' 写';
        copy.append(signature);

        page.replaceChildren(binding, top, copy);
        page.setAttribute('aria-label', person.name + ' ' + card.date + ' 写的情书');
        page.scrollTop = 0;
        copy.scrollTop = 0;
    }

    function clearTurnState(extraNode) {
        if (extraNode && extraNode.parentNode) extraNode.parentNode.removeChild(extraNode);
        if (overlay) delete overlay.dataset.flip;
        turning = false;
        turnTimer = 0;
    }

    function turn(direction) {
        if (!overlay || overlay.classList.contains('hidden') || !page || turning || CARDS.length < 2) return;
        turning = true;

        const outgoing = page.cloneNode(true);
        outgoing.classList.add('lovebook-turn-page');
        outgoing.removeAttribute('tabindex');
        outgoing.querySelectorAll('[tabindex]').forEach(function (node) {
            node.removeAttribute('tabindex');
        });
        outgoing.setAttribute('aria-hidden', 'true');

        overlay.dataset.flip = direction > 0 ? 'next' : 'prev';
        stage.append(outgoing);
        renderPage(pageIndex + direction);

        turnTimer = global.setTimeout(function () {
            clearTurnState(outgoing);
        }, TURN_MS + 40);
    }

    function open() {
        if (!overlay) overlay = buildOverlay();
        if (!overlay.isConnected) doc.body.append(overlay);
        if (!page || !page.isConnected) {
            page = overlay.querySelector('.lovebook-page');
            stage = overlay.querySelector('.lovebook-stage');
        }

        returnFocus = doc.activeElement;
        renderPage(pageIndex);
        overlay.classList.remove('hidden');
        overlay.setAttribute('aria-hidden', 'false');
        global.setTimeout(function () {
            const closeButton = overlay.querySelector('.lovebook-close');
            if (closeButton) closeButton.focus({ preventScroll: true });
        }, 0);
    }

    function close() {
        if (!overlay || overlay.classList.contains('hidden')) return;
        overlay.classList.add('hidden');
        overlay.setAttribute('aria-hidden', 'true');
        clearTurnState(overlay.querySelector('.lovebook-turn-page'));
        const target = returnFocus;
        returnFocus = null;
        if (target && typeof target.focus === 'function' && target.isConnected) {
            target.focus({ preventScroll: true });
        }
    }

    function swipeDistance(start, end) {
        if (!start || !end) return 0;
        const dx = end.clientX - start.clientX;
        const dy = end.clientY - start.clientY;
        if (Math.abs(dy) < SWIPE_MIN || Math.abs(dy) < Math.abs(dx) * 1.15) return 0;
        return dy;
    }

    function bindGestures() {
        // 现在是上翻线圈本，只把明确的上/下滑认作翻页，横向移动不抢正文手势。
        stage.addEventListener('touchstart', function (event) {
            if (event.touches.length !== 1 || turning) return;
            const touch = event.touches[0];
            touchStart = { x: touch.clientX, y: touch.clientY };
        }, { passive: true });

        stage.addEventListener('touchend', function (event) {
            if (!touchStart || !event.changedTouches.length) {
                touchStart = null;
                return;
            }
            const touch = event.changedTouches[0];
            const dx = swipeDistance(
                { clientX: touchStart.x, clientY: touchStart.y },
                { clientX: touch.clientX, clientY: touch.clientY }
            );
            touchStart = null;
            if (dx) turn(dx < 0 ? 1 : -1);
        }, { passive: true });

        stage.addEventListener('pointerdown', function (event) {
            if (event.pointerType !== 'mouse' || event.button !== 0 || turning) return;
            mouseStart = { clientX: event.clientX, clientY: event.clientY, id: event.pointerId };
            try { stage.setPointerCapture(event.pointerId); } catch (error) { /* 旧浏览器不支持捕获也不影响点击 */ }
        });

        stage.addEventListener('pointerup', function (event) {
            if (!mouseStart || event.pointerId !== mouseStart.id) return;
            const dx = swipeDistance(mouseStart, event);
            mouseStart = null;
            try { stage.releasePointerCapture(event.pointerId); } catch (error) { /* 已经释放就不用管 */ }
            if (dx) turn(dx < 0 ? 1 : -1);
        });

        stage.addEventListener('pointercancel', function () {
            mouseStart = null;
            touchStart = null;
        });

        doc.addEventListener('keydown', function (event) {
            if (!overlay || overlay.classList.contains('hidden')) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                close();
            } else if (event.key === 'ArrowUp' || event.key === 'ArrowRight') {
                event.preventDefault();
                turn(1);
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') {
                event.preventDefault();
                turn(-1);
            }
        });
    }

    function init() {
        const home = doc.getElementById('view-home');
        if (!home) return;

        if (!entry || !entry.isConnected) {
            entry = buildEntry();
            const anniversary = home.querySelector('[data-home="anniv"]');
            if (anniversary) anniversary.insertAdjacentElement('afterend', entry);
            else home.prepend(entry);
        }

        if (!overlay) {
            overlay = buildOverlay();
            doc.body.append(overlay);
            page = overlay.querySelector('.lovebook-page');
            stage = overlay.querySelector('.lovebook-stage');
            bindGestures();
        }

        global.Lovebook = { open: open, close: close, turn: turn, mount: init };
    }

    if (doc.readyState === 'loading') {
        doc.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})(window);
