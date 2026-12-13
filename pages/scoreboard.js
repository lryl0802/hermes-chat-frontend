// 结算板：把服务端战绩挂到主页。这里自己建 DOM，index.html 只引脚本和样式，
// 这样主页原有结构不用改动，也不会和 blocks 那套消息分组互相牵扯。
(function (global) {
    'use strict';

    const doc = global.document;
    if (!doc) return;

    const API = '/home/game-stats';
    const REFRESH_MS = 60 * 1000;
    const GAME_NAMES = {
        oldmaid: '抽鬼牌'
    };

    let root = null;
    let data = null;
    let loadedAt = 0;
    let loading = null;
    let expanded = false;

    function gameName(key) {
        return GAME_NAMES[key] || String(key || '小游戏');
    }

    function scoreText(stats) {
        const summary = stats && stats.summary;
        if (!summary) return '战绩取的路上…';
        return `你 ${Number(summary.user) || 0} : ${Number(summary.model) || 0} 我`;
    }

    function streakText(streak) {
        if (!streak || !streak.count || (streak.who !== 'user' && streak.who !== 'model')) {
            return '当前还没有连胜';
        }
        return `${streak.who === 'user' ? '你' : '我'}连胜 ${streak.count} 局`;
    }

    function mount() {
        if (root && root.isConnected) return root;
        const home = doc.getElementById('view-home');
        if (!home) return null;

        root = doc.createElement('section');
        root.id = 'scoreboard';
        root.className = 'scoreboard';
        root.dataset.home = 'scoreboard';
        root.dataset.open = 'false';
        root.setAttribute('aria-labelledby', 'scoreboard-title');
        root.innerHTML = [
            '<button type="button" class="scoreboard-toggle" aria-expanded="false">',
            '  <span id="scoreboard-title" class="scoreboard-score">战绩取的路上…</span>',
            '  <span class="scoreboard-chevron" aria-hidden="true"></span>',
            '</button>',
            '<div class="scoreboard-panel" hidden>',
            '  <ol class="scoreboard-recent" aria-label="最近战绩"></ol>',
            '  <div class="scoreboard-totals" aria-live="polite"></div>',
            '</div>'
        ].join('');

        const anniv = home.querySelector('[data-home="anniv"]');
        if (anniv) anniv.insertAdjacentElement('afterend', root);
        else home.prepend(root);

        root.querySelector('.scoreboard-toggle').addEventListener('click', () => {
            expanded = !expanded;
            root.dataset.open = String(expanded);
            root.querySelector('.scoreboard-toggle').setAttribute('aria-expanded', String(expanded));
            root.querySelector('.scoreboard-panel').hidden = !expanded;
            render();
            // 展开时顺手刷新；她通常刚打完才来看，三分钟内不重复请求。
            if (expanded && Date.now() - loadedAt > 3 * 60 * 1000) load();
        });
        return root;
    }

    function recentRow(record) {
        const item = doc.createElement('li');
        item.className = 'scoreboard-row';
        item.title = record.detail || '';

        const time = doc.createElement('time');
        time.className = 'scoreboard-row-time';
        time.textContent = record.time || '时间未知';

        const game = doc.createElement('span');
        game.className = 'scoreboard-row-game';
        game.textContent = gameName(record.game);

        const winner = doc.createElement('strong');
        winner.className = 'scoreboard-row-winner';
        winner.textContent = record.winner === 'user' ? '你赢' : '我赢';

        item.append(time, game, winner);
        return item;
    }

    function renderTotals(stats) {
        const box = root && root.querySelector('.scoreboard-totals');
        if (!box) return;
        box.replaceChildren();
        if (!stats) {
            box.textContent = '战绩没取到，过一会儿再点开看看。';
            return;
        }

        const summary = stats.summary || {};
        const total = doc.createElement('div');
        total.className = 'scoreboard-total-line';
        total.textContent = `打了 ${Number(summary.total) || 0} 局 · 你赢 ${Number(summary.user) || 0} 局 · 我赢 ${Number(summary.model) || 0} 局`;
        box.append(total);

        Object.keys(stats.byGame || {}).forEach(key => {
            const bucket = stats.byGame[key] || {};
            const line = doc.createElement('div');
            line.className = 'scoreboard-game-line';
            line.textContent = `${gameName(key)}：你 ${Number(bucket.user) || 0} · 我 ${Number(bucket.model) || 0}`;
            box.append(line);
        });

        const streak = doc.createElement('div');
        streak.className = 'scoreboard-streak';
        streak.textContent = streakText(stats.streak);
        box.append(streak);
    }

    function render() {
        if (!mount()) return;
        root.querySelector('.scoreboard-score').textContent = scoreText(data);
        if (!expanded) return;

        const list = root.querySelector('.scoreboard-recent');
        list.replaceChildren();
        if (!data) {
            const empty = doc.createElement('li');
            empty.className = 'scoreboard-empty';
            empty.textContent = '战绩没取到，清单暂时空着。';
            list.append(empty);
        } else if (!Array.isArray(data.recent) || !data.recent.length) {
            const empty = doc.createElement('li');
            empty.className = 'scoreboard-empty';
            empty.textContent = '还没有战绩，抽鬼牌分出胜负后会记在这里。';
            list.append(empty);
        } else {
            data.recent.forEach(record => list.append(recentRow(record || {})));
        }
        renderTotals(data);
    }

    function load() {
        if (loading) return loading;
        loading = fetch(API, { cache: 'no-store', credentials: 'same-origin' })
            .then(async res => {
                const body = await res.json().catch(() => null);
                if (!res.ok || !body || body.ok !== true) throw new Error(`HTTP ${res.status}`);
                data = body;
                loadedAt = Date.now();
                render();
                return body;
            })
            .catch(err => {
                // 战绩只是主页的附加信息，接口挂了不该弹错或挡住主页别的模块。
                console.warn('[结算板] 战绩没取到：', err && err.message ? err.message : err);
                data = null;
                loadedAt = Date.now();
                render();
                return null;
            })
            .finally(() => { loading = null; });
        return loading;
    }

    function init() {
        if (!mount()) return;
        render();
        load();
        global.setInterval(() => {
            if (!doc.hidden && Date.now() - loadedAt > REFRESH_MS) load();
        }, REFRESH_MS);

        // 抽鬼牌上报成功后发这个事件；不用等一分钟轮询，主页面当场就能变分。
        doc.addEventListener('oldmaid:game-recorded', () => load());
        doc.addEventListener('visibilitychange', () => {
            if (!doc.hidden && Date.now() - loadedAt > REFRESH_MS) load();
        });

        // 从别的页面切回主页时也刷一次。监听 class 比改主应用的导航函数更独立。
        const home = doc.getElementById('view-home');
        if (home && typeof global.MutationObserver === 'function') {
            new global.MutationObserver(() => {
                if (!home.classList.contains('view-hidden') && Date.now() - loadedAt > REFRESH_MS) load();
            }).observe(home, { attributes: true, attributeFilter: ['class'] });
        }
    }

    global.Scoreboard = { load, mount };
    if (doc.readyState === 'loading') {
        doc.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})(window);
