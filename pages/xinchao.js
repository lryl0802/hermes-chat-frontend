// 块 V6 · 状态页的脚本（此刻 / 内在张力）。从 index.html 原样搬来，一个字没改（连缩进：温度带那几段模板字符串里的空白是页面内容）。
// index.html 在主脚本结束后面用 script src 引这份（排在日记那份前面）；全是函数 + 几个常量 + 一个 document 点击委托，载入时不调别人。
// 用到 index.html 主脚本里的：homeSetText / homeClock（V1）、escapeHtml（P2）、iconSvg（P0）。
        // ╔══ 块：V6 · 状态══════════════════════════════════════════════════
        // ║ 管什么：状态详情页，上下排、跟着页面滚：
        // ║         ① 此刻 —— 主页那张卡的完整版：驱力 / 情绪 / 底色 / 挂念 / 矛盾 / 黑匣子条数（+ 期待 / 别扭，有就画）
        // ║         ② 内在张力 —— 现在什么在拉扯（写成一句人话）+ 近 24 小时的温度带（一样驱力一排，涨的鼓起来）
        // ║            + 底下一句从数据算出来的总结（xcTrailSummary）；具体的数收在「看细节」里
        // ║         原来的 ③ 小屋 搬去日记页（块 V5 diaryRenderLetters），这儿不再画。
        // ║ 数据：同源 GET /home/xinchao（后端服务转发请求至本地状态服务 18110 /v1/now 并读取 transitions.jsonl）。页面不直打 18110。
        // ║       结构化字段服务端已经摊好了；它缺的那几样服务端从 text 里认（now.from_text 记着哪几样是这么来的）。
        // ║       哪块 ok:false（或整个口不通）→ 那块写「取不到」，别的块照画。
        // ║ 入口：N1 switchView('xinchao') → xcEnter()；右上角「再取一次」→ xcLoad(true)。
        // ║ 依赖：公共件 P0 图标（iconSvg / mountIcons）、escapeHtml（P2）、:root（.xc-* 那几条 CSS 都读变量）。
        // ╚══════════════════════════════════════════════════════════════════════════════════
        const XC = {
            url: '/home/xinchao',
            tz: 'Asia/Shanghai',
            freshMs: 60 * 1000,        // 一分钟内再进来不重拉（服务端「此刻」也是一分钟）
            data: null, loadedAt: 0, loading: null,
            ridge: null,               // 温度带现在画的那份：{ slots, series }（点哪一小时写数用）
            ridgeRows: 3,              // 温度带最多画几排（其余的只在「看细节」里）
        };
        const XC_MISSING = '取不到';

        function xcEnter() {
            if (!XC.data || Date.now() - XC.loadedAt > XC.freshMs) xcLoad(false);
        }

        function xcLoad(force) {
            if (XC.loading) return XC.loading;
            if (force) homeSetText('xc-status', '取的路上…');
            XC.loading = (async () => {
                let data = null;
                try {
                    const res = await fetch(XC.url, { cache: 'no-store', credentials: 'same-origin' });
                    const body = await res.json().catch(() => null);
                    data = res.ok && body && body.ok === true ? body : null;
                } catch (e) { data = null; }
                XC.data = data || { ok: false };
                XC.loadedAt = Date.now();
                xcRender();
                return XC.data;
            })().finally(() => { XC.loading = null; });
            return XC.loading;
        }

        function xcClock(sec) {
            try {
                return new Intl.DateTimeFormat('zh-CN', { timeZone: XC.tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(sec * 1000));
            } catch (e) { return homeClock(sec); }
        }
        // 0~1 的数 → 百分比宽度；服务端万一给的是 0~100，也认
        function xcPct(v) {
            if (typeof v !== 'number' || !isFinite(v)) return 0;
            const x = Math.abs(v) > 1 ? Math.abs(v) / 100 : Math.abs(v);
            return Math.max(3, Math.min(100, Math.round(x * 100)));
        }
        function xcNum(v) { return (typeof v === 'number' && isFinite(v)) ? (Math.abs(v) > 1 ? String(Math.round(v)) : v.toFixed(2)) : ''; }
        function xcMissing(what, err) {
            return `<p class="text-stone-400">${escapeHtml(what)}${XC_MISSING}${err ? `<span class="block text-xs mt-1">（${escapeHtml(err)}）</span>` : ''}</p>`;
        }
        function xcRow(label, inner) {
            return `<div data-xc-row="${escapeHtml(label)}"><div class="xc-label">${escapeHtml(label)}</div>${inner}</div>`;
        }
        function xcItems(list) {
            return `<ul class="space-y-1.5">${list.map(i => `<li class="leading-relaxed">${escapeHtml(i.text)}${typeof i.level === 'number' ? `<span class="text-xs text-stone-400 ml-1.5">${xcNum(i.level)}</span>` : ''}</li>`).join('')}</ul>`;
        }
        // 挂念 / 期待 / 别扭：{level?, items?} → 一条（或一串话）
        function xcLevelOrItems(v, warm) {
            if (!v) return '';
            let s = '';
            if (v.items && v.items.length) s += xcItems(v.items);
            if (typeof v.level === 'number') s += `<div class="flex items-center gap-2 ${s ? 'mt-2' : ''}"><div class="xc-bar flex-1 ${warm ? 'is-warm' : ''}"><i style="width:${xcPct(v.level)}%"></i></div><span class="text-xs text-stone-400 w-9 text-right">${xcNum(v.level)}</span></div>`;
            return s;
        }

        function xcRenderNow(n) {
            const body = document.getElementById('xc-now-body');
            if (!body) return;
            homeSetText('xc-now-time', n && n.ok && n.fetched_at ? `${xcClock(n.fetched_at)}${n.stale ? ' 的（没取到新的）' : ''}` : '');
            if (!n || !n.ok) { body.innerHTML = xcMissing('此刻', n && n.error); return; }
            const rows = [];
            const e = n.emotion;
            if (e) {
                const bits = [];
                if (typeof e.valence === 'number') bits.push(`<span class="xc-chip">心里 ${e.valence >= 0 ? '+' : ''}${e.valence.toFixed(2)}${e.valence > 0.15 ? ' · 偏暖' : (e.valence < -0.15 ? ' · 偏沉' : '')}</span>`);
                if (typeof e.arousal === 'number') bits.push(`<span class="xc-chip">劲儿 ${xcNum(e.arousal)}</span>`);
                if (typeof e.intensity === 'number') bits.push(`<span class="xc-chip">浓度 ${xcNum(e.intensity)}</span>`);
                rows.push(xcRow('情绪', `${e.label ? `<p class="text-base text-stone-800">${escapeHtml(e.label)}</p>` : ''}${bits.length ? `<div class="flex flex-wrap gap-2 ${e.label ? 'mt-2' : ''}">${bits.join('')}</div>` : ''}`));
            }
            if (n.undertone) rows.push(xcRow('底色', `<p class="leading-relaxed">${escapeHtml(n.undertone)}</p>`));
            if (n.drives && n.drives.length) {
                rows.push(xcRow('驱力', `<ul class="space-y-2">${n.drives.map(d => `<li>
                    <div class="flex items-baseline justify-between"><span class="text-stone-700">${escapeHtml(d.label)}</span>${typeof d.value === 'number' ? `<span class="text-xs text-stone-400">${xcNum(d.value)}</span>` : ''}</div>
                    ${typeof d.value === 'number' ? `<div class="xc-bar mt-1"><i style="width:${xcPct(d.value)}%"></i></div>` : ''}
                    ${d.note ? `<p class="text-xs text-stone-400 mt-1">${escapeHtml(d.note)}</p>` : ''}</li>`).join('')}</ul>`));
            }
            if (n.longing) rows.push(xcRow('挂念', xcLevelOrItems(n.longing, true)));
            if (n.anticipation) rows.push(xcRow('期待', xcLevelOrItems(n.anticipation, true)));
            if (n.grudge) rows.push(xcRow('别扭', xcLevelOrItems(n.grudge, false)));
            if (n.contradictions && n.contradictions.length) rows.push(xcRow('矛盾', xcItems(n.contradictions)));
            rows.push(xcRow('黑匣子', n.blackbox && typeof n.blackbox.count === 'number'
                ? `<span class="xc-chip">${iconSvg('Archive', 14)}${n.blackbox.count} 条</span>`
                : `<span class="text-stone-400">条数${XC_MISSING}</span>`));
            if (n.text) {
                rows.push(`<details data-xc-raw class="pt-1"><summary class="text-xs text-stone-400 py-1 cursor-pointer select-none">状态服务原文</summary>
                    <div class="xc-scroll mt-2 whitespace-pre-line leading-relaxed text-stone-600">${escapeHtml(n.text)}</div></details>`);
            }
            body.innerHTML = rows.join('');
        }

        // ── 内在张力（可视化样式优化）──────────────────────────
        // 在拉扯的：「A ↔ B」照样画一对，底下写一句人话；有多紧（level）写成「拉得挺紧」这种，数收进「看细节」。
        // 近 24 小时：24 个小时格（最后一格 = 现在这一小时），一样驱力一排（涨得最多的 XC.ridgeRows 样），
        //            涨 = 往上鼓、落 = 往下凹，几排同一把尺子；底下那句总结是 xcTrailSummary 从这些数算的，不是写死的。
        function xcHour(sec) {
            try { return Number(new Intl.DateTimeFormat('en-US', { timeZone: XC.tz, hour: 'numeric', hourCycle: 'h23' }).format(new Date(sec * 1000))) % 24; }
            catch (e) { return new Date(sec * 1000).getHours(); }
        }
        function xcRange(slots, a, b) { return `${xcHour(slots[a])} 点到 ${(xcHour(slots[b]) + 1) % 24} 点`; }
        function xcPullWord(level) {
            if (typeof level !== 'number' || !isFinite(level)) return '';
            const x = Math.abs(level) > 1 ? Math.abs(level) / 100 : Math.abs(level);
            return x >= 0.66 ? '拉得挺紧' : (x >= 0.33 ? '拉得不轻不重' : '轻轻地拉着');
        }
        function xcPullSentence(p) {
            const sides = String(p.text).split(' ↔ ').map(s => s.trim()).filter(Boolean);
            const word = xcPullWord(p.level);
            let s = sides.length === 2 ? `一边${sides[0]}，一边又${sides[1]}` : String(p.text).replace(/[。.！!]+$/, '');
            s += word ? `，${word}。` : '。';
            if (p.derived) s += '（由当前状态指标综合推算得出）';
            return s;
        }

        // 走向 → { kind, slots[24]（每格那一小时的开头，秒）, all（动过的每一样，涨得多的在前）, series（画的那几排）}
        // 每样：{ key, label, values[24]（drives = 那一小时涨落的和；emotion = 那一小时 valence 的平均；没动 = 0）, n[24] }
        function xcTrailSeries(tr, nowSec) {
            const cur = Math.floor(nowSec / 3600) * 3600;
            const slots = Array.from({ length: 24 }, (_, i) => cur - (23 - i) * 3600);
            const at = (ts) => { const i = Math.round((Math.floor(ts / 3600) * 3600 - slots[0]) / 3600); return i >= 0 && i < 24 ? i : -1; };
            const by = {};
            const add = (key, label, i, v) => {
                if (!by[key]) by[key] = { key, label, values: Array(24).fill(0), n: Array(24).fill(0) };
                by[key].values[i] += v; by[key].n[i] += 1;
            };
            if (tr.kind === 'drives') {
                const labels = tr.labels || {};
                for (const h of tr.hours || []) {
                    const i = at(h.ts);
                    if (i < 0) continue;
                    // 新服务端给 sums（每样的和）；老的只给 up / down 两样，也认
                    const ud = [h.up, h.down].filter(Boolean);
                    const sums = h.sums || Object.fromEntries(ud.map(x => [x.key, x.delta]));
                    for (const [k, v] of Object.entries(sums)) {
                        if (typeof v !== 'number' || !isFinite(v)) continue;
                        const named = ud.find(x => x.key === k);
                        add(k, labels[k] || (named && named.label) || k, i, v);
                    }
                }
            } else if (tr.kind === 'emotion') {
                for (const p of tr.points || []) { const i = at(p.ts); if (i >= 0 && typeof p.valence === 'number') add('valence', '心里冷暖', i, p.valence); }
                if (by.valence) by.valence.values = by.valence.values.map((v, i) => (by.valence.n[i] ? v / by.valence.n[i] : 0));
            }
            const rise = (s) => s.values.reduce((a, v) => a + Math.max(0, v), 0);
            const swing = (s) => Math.max(...s.values.map(Math.abs));
            const all = Object.values(by).filter(s => swing(s) > 0.0005).sort((a, b) => rise(b) - rise(a) || swing(b) - swing(a));
            return { kind: tr.kind, slots, all, series: all.slice(0, XC.ridgeRows) };
        }

        function xcPeak(vals) { return vals.reduce((a, v, i) => (v > vals[a] ? i : a), 0); }
        function xcRuns(vals, thr) {
            const runs = [];
            let s = -1;
            vals.forEach((v, i) => {
                if (v >= thr && s < 0) s = i;
                if (s >= 0 && (v < thr || i === vals.length - 1)) { runs.push([s, v >= thr ? i : i - 1]); s = -1; }
            });
            return runs;
        }
        // 那句人话：{ text, a, b }（a..b = 说的那一段，温度带上浅浅铺一层底）
        function xcTrailSummary(R) {
            const { slots, series } = R;
            if (!series.length) return { text: '这 24 小时很平，没什么起落。' };
            if (R.kind === 'emotion') {
                const s = series[0], idx = s.values.map((_, i) => i).filter(i => s.n[i]);
                const hi = idx.reduce((a, i) => (s.values[i] > s.values[a] ? i : a), idx[0]);
                const lo = idx.reduce((a, i) => (s.values[i] < s.values[a] ? i : a), idx[0]);
                const last = idx[idx.length - 1];
                if (hi === lo) return { text: `${xcRange(slots, hi, hi)}，心里${s.values[hi] >= 0 ? '偏暖' : '偏沉'}；别的时候没记下来。`, a: hi, b: hi };
                const now = last === lo ? '到现在还沉着' : (last === hi ? '现在是最暖的时候' : (s.values[last] >= 0 ? '现在偏暖' : '现在偏沉'));
                return { text: `${xcRange(slots, hi, hi)}心里最暖，${xcRange(slots, lo, lo)}最沉；${now}。`, a: hi, b: hi };
            }
            const ranked = series.map(s => ({ s, p: xcPeak(s.values) })).sort((x, y) => y.s.values[y.p] - x.s.values[x.p]);
            const top = ranked[0], v = top.s.values, P = v[top.p];
            if (!(P > 0.0005)) {
                // 只落不涨：说落得最多的那一样
                const low = series.map(s => ({ s, i: s.values.reduce((a, x, i) => (x < s.values[a] ? i : a), 0) }))
                    .sort((x, y) => x.s.values[x.i] - y.s.values[y.i])[0];
                return { text: `这 24 小时没什么往上走的；${xcRange(slots, low.i, low.i)}，${low.s.label}落得最多。`, a: low.i, b: low.i };
            }
            let a = top.p, b = top.p;
            while (a > 0 && v[a - 1] >= P * 0.5) a--;
            while (b < 23 && v[b + 1] >= P * 0.5) b++;
            const after = v.slice(b + 1);
            const afterSum = after.reduce((x, y) => x + y, 0);
            const tail = b === 23 ? '到现在还在往上'
                : after.some(x => x >= P * 0.5) ? '之后又抬过几回'
                : afterSum <= -P * 0.3 ? '之后一路落下来'
                : after.some(x => x >= P * 0.2) ? '之后还零零星星往上冒'
                : '之后就没再怎么动';
            let text = `${xcRange(slots, a, b)}，${top.s.label}爬到最高，${tail}`;
            const second = ranked[1];
            if (second && second.s.values[second.p] >= P * 0.35) {
                const runs = xcRuns(second.s.values, second.s.values[second.p] * 0.5);
                text += runs.length >= 2
                    ? `；${second.s.label}抬了 ${runs.length} 回（${runs.slice(0, 3).map(r => `${xcHour(slots[r[0]])} 点`).join('、')}${runs.length > 3 ? '…' : ''}）`
                    : `；${second.s.label}在 ${xcRange(slots, runs[0][0], runs[0][1])}也抬了起来`;
            }
            return { text: text + '。', a, b };
        }

        // 一排的山脊：点在每格中间，两点之间用水平切线的三次曲线连（圆的、不会冲过头），两头落回基线
        function xcRidgePath(vals, base, k, W) {
            const pts = [[0, base]].concat(vals.map((v, i) => [(i + 0.5) * W / 24, base - v * k]), [[W, base]]);
            let d = `M${pts[0][0]},${pts[0][1]}`;
            for (let i = 1; i < pts.length; i++) {
                const [x0, y0] = pts[i - 1], [x1, y1] = pts[i], mx = ((x0 + x1) / 2).toFixed(1);
                d += ` C${mx},${y0.toFixed(1)} ${mx},${y1.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
            }
            return d + ' Z';
        }
        const XC_RIDGE = { W: 240, H: 44, base: 30, up: 28, down: 12 };
        function xcRidgeHtml(R, sum) {
            const { W, H, base } = XC_RIDGE;
            const M = Math.max(...R.series.flatMap(s => s.values.map(Math.abs))) || 1;      // 几排同一把尺子
            const hl = typeof sum.a === 'number' ? `<rect class="hl" x="${(sum.a * W / 24).toFixed(1)}" y="0" width="${((sum.b - sum.a + 1) * W / 24).toFixed(1)}" height="${H}"/>` : '';
            const rows = R.series.map(s => {
                const up = s.values.map(v => Math.max(0, v)), dn = s.values.map(v => Math.min(0, v));
                const peak = xcPeak(s.values);
                return `<div class="xc-ridge-row" data-xc-series="${escapeHtml(s.key)}" data-xc-peak="${peak}" data-xc-peak-hour="${xcHour(R.slots[peak])}">
                    <span class="xc-ridge-name">${escapeHtml(s.label)}</span>
                    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${hl}
                        ${dn.some(v => v < -0.0005) ? `<path class="down" vector-effect="non-scaling-stroke" d="${xcRidgePath(dn, base, XC_RIDGE.down / M, W)}"/>` : ''}
                        ${up.some(v => v > 0.0005) ? `<path class="up" vector-effect="non-scaling-stroke" d="${xcRidgePath(up, base, XC_RIDGE.up / M, W)}"/>` : ''}
                        <line class="base" vector-effect="non-scaling-stroke" x1="0" x2="${W}" y1="${base}" y2="${base}"/>
                        <line class="pick hidden" data-xc-pick vector-effect="non-scaling-stroke" x1="0" x2="0" y1="0" y2="${H}"/></svg></div>`;
            }).join('');
            // 底下的钟点：0 / 6 / 12 / 18 点落在哪格写哪格，最右写「现在」（太挨着「现在」的不写）
            const ticks = R.slots.map((ts, i) => [i, xcHour(ts)]).filter(([i, h]) => h % 6 === 0 && i < 20)
                .map(([i, h]) => `<span style="left:${((i + 0.5) / 24 * 100).toFixed(2)}%">${h} 点</span>`).join('');
            const sign = R.kind === 'emotion' ? ['往上鼓 = 暖', '往下凹 = 沉'] : ['往上鼓 = 涨', '往下凹 = 落'];
            return `<div class="flex items-center gap-4 text-xs text-stone-400 mb-2">
                    <span class="flex items-center gap-1"><i class="inline-block w-3 h-2 rounded-sm bg-amber-300"></i>${sign[0]}</span>
                    <span class="flex items-center gap-1"><i class="inline-block w-3 h-2 rounded-sm bg-gray-300"></i>${sign[1]}</span></div>
                <div class="xc-ridge" data-xc-ridge>${rows}
                    <div class="xc-ridge-row"><span></span><div class="xc-ridge-axis">${ticks}<span style="left:100%">现在</span></div></div>
                    <div class="xc-ridge-hit" data-xc-ridge-hit role="button" aria-label="点哪一小时，看那一小时的数"></div></div>`;
        }
        // 点温度带上某一小时：那一格画一道虚线，底下那行写那一小时每样的数
        function xcRidgePick(i) {
            const R = XC.ridge;
            if (!R) return;
            const x = ((i + 0.5) * XC_RIDGE.W / 24).toFixed(1);
            document.querySelectorAll('#xc-tension-body [data-xc-pick]').forEach(l => { l.setAttribute('x1', x); l.setAttribute('x2', x); l.classList.remove('hidden'); });
            const moved = R.all.map(s => [s, s.values[i]]).filter(([, v]) => Math.abs(v) > 0.0005).sort((p, q) => Math.abs(q[1]) - Math.abs(p[1]));
            const fmt = ([s, v]) => (R.kind === 'emotion' ? `${s.label} ${v >= 0 ? '+' : ''}${v.toFixed(2)}` : `${s.label} ${v >= 0 ? '↑' : '↓'}${Math.abs(v).toFixed(2)}`);
            homeSetText('xc-ridge-tip', `${xcRange(R.slots, i, i)}：${moved.length ? moved.map(fmt).join('、') : '没什么动静'}`);
        }
        // 「看细节」：原来那张一行行的数（每小时每样涨落）＋ 拉扯有多紧；点开才看
        function xcDetailHtml(tr, pulls) {
            const parts = [];
            if (tr && tr.ok && tr.kind === 'drives' && tr.hours && tr.hours.length) {
                const labels = tr.labels || {};
                const dl = ([label, v]) => `<span class="${v > 0 ? 'text-stone-700' : 'text-stone-500'}">${escapeHtml(label)} ${v > 0 ? '↑' : '↓'}${Math.abs(v).toFixed(2)}</span>`;
                parts.push(`<div><p class="text-xs text-stone-400 mb-2">每小时里每样涨落的和</p><ol class="xc-trail space-y-2.5">${tr.hours.map(h => {
                    const sums = h.sums ? Object.entries(h.sums).map(([k, v]) => [labels[k] || k, v]) : [h.up, h.down].filter(Boolean).map(x => [x.label, x.delta]);
                    sums.sort((p, q) => Math.abs(q[1]) - Math.abs(p[1]));
                    return `<li class="flex items-baseline gap-3"><span class="text-xs text-stone-400 w-10 shrink-0">${xcClock(h.ts)}</span><span class="flex flex-wrap gap-x-3 gap-y-0.5">${sums.map(dl).join('')}</span></li>`;
                }).join('')}</ol></div>`);
            } else if (tr && tr.ok && tr.kind === 'emotion' && tr.points && tr.points.length) {
                parts.push(`<ol class="xc-trail space-y-2.5">${tr.points.map(p => `<li class="flex items-baseline gap-3">
                    <span class="text-xs text-stone-400 w-10 shrink-0">${xcClock(p.ts)}</span>
                    <span class="text-stone-700">${escapeHtml(p.label || '')}${typeof p.valence === 'number' ? `<span class="text-xs text-stone-400 ml-1.5">${p.valence >= 0 ? '+' : ''}${p.valence.toFixed(2)}</span>` : ''}</span></li>`).join('')}</ol>`);
            }
            const lv = (pulls || []).filter(p => typeof p.level === 'number');
            if (lv.length) parts.push(`<div><p class="text-xs text-stone-400 mb-1">在拉扯的，有多紧（0~1）</p><ul class="space-y-1">${lv.map(p => `<li>${escapeHtml(String(p.text).replace(' ↔ ', ' ⇄ '))}<span class="text-xs text-stone-400 ml-2">${xcNum(p.level)}</span></li>`).join('')}</ul></div>`);
            if (!parts.length) return '';
            return `<details data-xc-detail class="pt-1"><summary class="text-xs text-stone-400 py-1 cursor-pointer select-none">看细节（具体的数）</summary><div class="mt-2 space-y-4">${parts.join('')}</div></details>`;
        }

        function xcRenderTension(t) {
            const body = document.getElementById('xc-tension-body');
            if (!body) return;
            XC.ridge = null;
            if (!t) { body.innerHTML = xcMissing('内在张力'); return; }
            const rows = [];
            if (t.pulls_error || (!t.ok && t.error)) rows.push(xcRow('在拉扯的', xcMissing('', t.pulls_error || t.error)));
            else if (t.pulls && t.pulls.length) {
                rows.push(xcRow('在拉扯的', `<ul class="space-y-2">${t.pulls.map(p => {
                    const sides = String(p.text).split(' ↔ ');
                    // 一对：上面「A ⇄ B」，底下那句人话；不是一对的：就那一句人话（不再把同一句写两遍）
                    if (sides.length !== 2) return `<li class="xc-note text-base leading-relaxed" data-xc-pull><p class="text-stone-800" data-xc-pull-say>${escapeHtml(xcPullSentence(p))}</p></li>`;
                    const pair = `<span class="text-stone-800">${escapeHtml(sides[0])}</span><span class="text-stone-400 mx-2" aria-hidden="true">⇄</span><span class="text-stone-800">${escapeHtml(sides[1])}</span>`;
                    return `<li class="xc-note text-base leading-relaxed" data-xc-pull>${pair}<p class="text-sm text-stone-500 mt-1" data-xc-pull-say>${escapeHtml(xcPullSentence(p))}</p></li>`;
                }).join('')}</ul>`));
            } else rows.push(xcRow('在拉扯的', '<p class="text-stone-500">这会儿没什么在拉扯</p>'));

            const tr = t.trail;
            let trail;
            if (!tr || !tr.ok) trail = xcMissing('近 24 小时的走向', tr && tr.error);
            else if (tr.kind === 'text' && tr.text) trail = `<p class="leading-relaxed whitespace-pre-line" data-xc-summary>${escapeHtml(tr.text)}</p>`;
            else {
                const R = xcTrailSeries(tr, Date.now() / 1000);
                if (!R.series.length) trail = '<p class="text-stone-500" data-xc-summary>这 24 小时很平，没什么起落。</p>';
                else {
                    const sum = xcTrailSummary(R);
                    XC.ridge = R;
                    trail = xcRidgeHtml(R, sum)
                        + `<p class="mt-3 text-base leading-relaxed text-stone-800" data-xc-summary>${escapeHtml(sum.text)}</p>`
                        + '<p id="xc-ridge-tip" class="mt-1 text-xs text-stone-400 min-h-[16px]">点一下温度带上哪一小时，这儿写那一小时的数</p>';
                }
            }
            rows.push(xcRow('近 24 小时', trail));
            const detail = xcDetailHtml(tr, t.pulls);
            if (detail) rows.push(detail);
            body.innerHTML = rows.join('');
        }

        function xcRender() {
            const d = XC.data;
            if (!d) return;
            const part = (k) => (d.ok ? d[k] : null);
            homeSetText('xc-status', d.ok ? `${xcClock(Date.now() / 1000)} 取的 · 再取一次` : `${XC_MISSING} · 再取一次`);
            xcRenderNow(part('now'));
            xcRenderTension(part('tension'));
        }

        // 温度带上点一下：按手指落在第几格算那一小时（委托，重画不掉绑定）
        document.addEventListener('click', (e) => {
            const hit = e.target.closest && e.target.closest('[data-xc-ridge-hit]');
            if (!hit || !XC.ridge) return;
            const r = hit.getBoundingClientRect();
            xcRidgePick(Math.max(0, Math.min(23, Math.floor((e.clientX - r.left) / r.width * 24))));
        });

