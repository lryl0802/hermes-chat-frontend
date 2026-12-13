// 游戏与小剧场弹窗触发器（轮询模式）。
//
// **现在不再靠对话里的标记了。**
// 以前我在正文里发 [[开游戏: 五子棋]]，前端扫到就开——但前端每次重画历史
// （刷新页面、切换视图、气泡重绘）都会把它当成新指令，反复弹窗：
//   一、扫整个 #chat-messages → 历史全中
//   二、只看新增节点 → 刷新时历史也算新增
//   三、加启动静默期 → 挡不住切换视图（主对话区块会重建）
//   四、sessionStorage 做「一次会话只开一局」→ 换个标签页就是空
//
// 由助手向本地交互服务投递待开启的目标信号，前端定时拉取并消费。
// 取走就清掉，天然只触发一次，重画多少次都无所谓。
//
// 那个信号怎么投：
//   curl -X POST http://127.0.0.1:8896/game-pending -d '{"game":"五子棋"}'  # 本地交互服务端口
//   对外是 /picker/game-pending

(function () {
    'use strict';

    var ENDPOINT = String(window.APP_PICKER_ENDPOINT || '/picker').replace(/\/+$/, '');
    var POLL_MS = 2500;          // 多久问一次
    var RE_ANY = /\[\[\s*开游戏\s*[:：]\s*[^\]\n]{1,20}\]\]/g;

    function openTarget(name) {
        var n = String(name || '').trim();
        if (!n) return false;

        if (n.indexOf('抽鬼牌') >= 0 || n === 'oldmaid') {
            if (window.OldMaid && typeof window.OldMaid.open === 'function') {
                window.OldMaid.open();
                return true;
            }
            return false;
        }
        if (n.indexOf('五子棋') >= 0 || n === 'gomoku') {
            if (window.Gomoku && typeof window.Gomoku.start === 'function') {
                window.Gomoku.start();
                return true;
            }
            return false;
        }
        if (n.indexOf('二十一点') >= 0 || n === 'blackjack') {
            if (window.Blackjack && typeof window.Blackjack.start === 'function') {
                window.Blackjack.start();
                return true;
            }
            return false;
        }
        if (n.indexOf('小剧场') >= 0 || n === 'theater') {
            window.location.href = '/pages/theater/';
            return true;
        }
        return false;
    }

    function poll() {
        fetch(ENDPOINT + '/game-pending', { cache: 'no-store', credentials: 'same-origin' })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (data) {
                var g = data && data.game;
                if (!g) return;
                var name = String(g.game || g || '').trim();
                if (name) openTarget(name);
            })
            .catch(function () { /* 服务没起或者网络抖，下一轮再问 */ });
    }

    // 只擦历史里的旧标记——以前那些 [[开游戏: X]] 还在对话里，
    // 留着难看。擦掉就再也不会有东西被误触发了。
    function scrub(node) {
        if (!node) return;
        if (node.nodeType === 3) {
            var v = node.nodeValue || '';
            if (v.indexOf('开游戏') >= 0) {
                var nv = v.replace(RE_ANY, '').replace(/[ \t]+\n/g, '\n');
                if (nv !== v) node.nodeValue = nv;
            }
            return;
        }
        if (node.nodeType !== 1) return;
        var tag = (node.tagName || '').toLowerCase();
        if (tag === 'textarea' || tag === 'input' || tag === 'pre' || tag === 'code') return;
        for (var i = 0; i < node.childNodes.length; i++) scrub(node.childNodes[i]);
    }

    function boot() {
        if (!document.body) return;

        // 一、轮询开游戏
        poll();
        setInterval(poll, POLL_MS);

        // 二、把历史里的旧标记擦掉（只擦，不触发）
        new MutationObserver(function (muts) {
            for (var i = 0; i < muts.length; i++) {
                var an = muts[i].addedNodes;
                if (!an) continue;
                for (var j = 0; j < an.length; j++) scrub(an[j]);
            }
        }).observe(document.body, { childList: true, subtree: true });

        setTimeout(function () {
            var root = document.getElementById('chat-messages');
            if (root) scrub(root);
        }, 1200);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();
