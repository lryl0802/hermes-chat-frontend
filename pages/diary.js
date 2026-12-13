// 块 V5 · 日记本的脚本。从 index.html 原样搬来，一个字没改（连缩进：来信那两段模板字符串里的空白是页面内容）。
// index.html 在主脚本结束后面用 script src 引这份；全是函数 + 两个常量 + 一个 document 点击委托，载入时不调别人。
// 用到 index.html 主脚本里的：homeTodayKey / HOME_WEEKDAYS / HOME_MISSING / homeSetText / homeLoad（V1）、escapeHtml（P2）、iconSvg（P0）。
        // ╔══ 块：V5 · 日记本═══════════════════════════════════════════════════
        // ║ 管什么：翻页日记本视图。第 0 页是月历（能翻月），有内容的日子打三种标记：
        // ║         纪念日（★）/ 随笔（•）/ 经期（浅玫瑰底 + 底边一道）。点一天 → 小菜单：记一条纪念日 / 写一句随笔 /
        // ║         翻到这天的日记。存完立刻再拉一次这一屏，那格马上有标记。
        // ║         往后翻：一页一封日记（新的在前，最后一页是第一封，写「这是第一封」）。
        // ║         改：翻页只靠底下那行两个按钮（原来点左右半边 / 左右划也翻，跟上下滚正文打架，拿掉了）；
        // ║         每页自己上下滚；页码只在底下那行一处：「第 N 封 · 共 M 封」，只数信，日历那页写「日历」不算一封。
        // ║         加：顶上两个字（#diary-title）写「你在哪儿」—— 日历页「日历」、日记页「日记」，
        // ║         点一下换到另一边（日记 → 日历；日历 → 最新那一封）。页码点开 → 选页面板（#diary-jump），一封一行，点哪封翻到哪封。
        // ║ 数据：GET /home/calendar?from&to（一屏 42 天）、GET /home/diary（小屋 cabin.json，跟主页「今天有没有新日记」同一份）。
        // ║       写：POST /home/calendar/anniv → /path/to/data/anniversaries.json；POST /home/calendar/essay → /path/to/data/essays.json；
        // ║       都带 X-App-Home: 1（同换头像）。经期（cycle.json）只读：这儿没有任何写它的调用。日记只读。
        // ║       加：纪念日能改 / 删 —— 还是 POST /home/calendar/anniv，正文带 op: update | delete + match{date 原样, name}
        // ║       （nginx 的 /home/ 只放 GET / POST，不加 DELETE）。菜单里点那条 →「改」「删」，删要再点「删掉」。
        // ║       用户来信（/home/diary 的 letters，from: human）展示在日历页下方，
        // ║       只列最近 DIARY_LETTERS_SHOW 封 +「看全部」（#diary-letters-sheet）；翻页本展示助手日记，用户来信区为只读展示。
        // ║ 入口：switchView('diary') → diaryEnter()（头一次进来才去拉）。
        // ║ 依赖：V1 的 homeTodayKey / HOME_WEEKDAYS / HOME_MISSING、N1 switchView、P0 iconSvg、:root（.diary-* / .cal-* 样式）。
        // ╚══════════════════════════════════════════════════════════════════════════════════
        const DIARY = {
            calUrl: '/home/calendar',
            diaryUrl: '/home/diary',
            writeHeader: 'X-App-Home',
            turnMs: 700,                 // 跟 .diary-page 的 transition 一样长
            month: null,                 // 'YYYY-MM'：日历现在翻到哪个月
            cal: null,                   // 这一屏的数据（/home/calendar 回的）；整个口不通 → { ok: false }
            byDate: {},                  // 'YYYY-MM-DD' → { anniv: [], essays: [], period: null | { ongoing } }
            notes: null,                 // /home/diary 的 notes（旧的在前）；null = 还没拉回来
            notesError: '',
            letters: null,               // /home/diary 的 letters：{ items（新的在前）, total, locked }；null = 还没拉回来 / 取不到
            page: 0,                   // 现在翻在第几页（0 = 日历；1 = 最新一封 … N = 第一封）
            menuDate: null, formMode: null, repeat: true, saving: false,
            annivPick: null, annivStep: null,   // 点了哪条纪念日（GET 回的那条，带 raw）；'menu' = 改/删，'confirm' = 真删吗
            calSeq: 0,
        };

        // ── 日期小工具（一律当「日历上的日子」算，用 UTC 免得被时区挪一天）──
        function calParse(key) { const [y, m, d] = key.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); }
        function calKey(dt) { return dt.toISOString().slice(0, 10); }
        function calShift(key, n) { const dt = calParse(key); dt.setUTCDate(dt.getUTCDate() + n); return calKey(dt); }
        function calHuman(key) { const dt = calParse(key); return `${dt.getUTCMonth() + 1}月${dt.getUTCDate()}日 · 星期${HOME_WEEKDAYS[dt.getUTCDay()]}`; }
        // 这个月那一屏：从 1 号所在那周的星期一起，6 周 42 天
        function calScreen(month) {
            const first = `${month}-01`;
            const from = calShift(first, -((calParse(first).getUTCDay() + 6) % 7));
            return { from, to: calShift(from, 41) };
        }

        const DIARY_LETTERS_SHOW = 4;    // 日历页上只列最近几封用户来信，其余点「看全部」

        function diaryEnter() {
            diaryFitNav();
            diaryJumpClose();
            diaryLettersClose();
            if (!DIARY.month) DIARY.month = homeTodayKey().slice(0, 7);
            calRender();
            if (!DIARY.cal) calLoad();
            if (DIARY.notes === null) diaryLoadNotes();
        }

        // 拉这一屏。翻月翻得快时只认最后一次（calSeq）。
        async function calLoad() {
            const seq = ++DIARY.calSeq;
            const { from, to } = calScreen(DIARY.month);
            let data = null;
            try {
                const res = await fetch(`${DIARY.calUrl}?from=${from}&to=${to}`, { cache: 'no-store', credentials: 'same-origin' });
                const body = await res.json().catch(() => null);
                data = res.ok && body && body.ok === true ? body : null;
            } catch (e) { data = null; }
            if (seq !== DIARY.calSeq) return;
            DIARY.cal = data || { ok: false };
            calIndex();
            calRender();
            if (DIARY.menuDate) calMenuRender();
        }

        function calIndex() {
            const by = {};
            const at = (k) => (by[k] = by[k] || { anniv: [], essays: [], period: null });
            const c = DIARY.cal;
            if (c && c.ok) {
                if (c.anniv && c.anniv.ok) c.anniv.items.forEach(i => at(i.date).anniv.push(i));
                if (c.essays && c.essays.ok) c.essays.items.forEach(i => at(i.date).essays.push(i));
                if (c.period && c.period.ok) c.period.days.forEach(i => { at(i.date).period = { ongoing: !!i.ongoing }; });
            }
            DIARY.byDate = by;
        }

        function calRender() {
            if (!DIARY.month) return;
            const [y, m] = DIARY.month.split('-').map(Number);
            homeSetText('cal-title', `${y}年${m}月`);
            const today = homeTodayKey();
            const todayBtn = document.getElementById('cal-today');
            if (todayBtn) todayBtn.classList.toggle('hidden', today.slice(0, 7) === DIARY.month);
            const grid = document.getElementById('cal-grid');
            if (!grid) return;
            const { from } = calScreen(DIARY.month);
            const frag = document.createDocumentFragment();
            for (let i = 0; i < 42; i++) {
                const key = calShift(from, i);
                const info = DIARY.byDate[key];
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'cal-cell';
                b.dataset.calDate = key;
                if (key.slice(0, 7) !== DIARY.month) b.classList.add('is-other');
                if (key === today) b.classList.add('is-today');
                if (key === DIARY.menuDate) b.classList.add('is-picked');
                const num = document.createElement('span');
                num.className = 'cal-num';
                num.textContent = String(Number(key.slice(8)));
                b.appendChild(num);
                const marks = [];
                if (info && info.anniv.length) {
                    const s = document.createElement('span'); s.className = 'cal-star'; s.textContent = '★'; s.dataset.mark = 'anniv'; b.appendChild(s);
                    marks.push('纪念日：' + info.anniv.map(a => a.name).join('、'));
                }
                if (info && info.essays.length) {
                    const s = document.createElement('span'); s.className = 'cal-dot'; s.dataset.mark = 'essay'; b.appendChild(s);
                    marks.push(`随笔 ${info.essays.length} 条`);
                }
                if (info && info.period) {
                    b.classList.add('has-period');
                    if (info.period.ongoing) b.classList.add('is-ongoing');
                    b.dataset.mark = 'period';
                    marks.push(info.period.ongoing ? '经期（这一轮还没完）' : '经期');
                }
                b.setAttribute('aria-label', `${calHuman(key)}${marks.length ? '：' + marks.join('；') : ''}`);
                frag.appendChild(b);
            }
            grid.replaceChildren(frag);
            calRenderStatus();
        }

        function calRenderStatus() {
            const c = DIARY.cal;
            let s = '';
            if (!c) s = '标记取的路上…';
            else if (!c.ok) s = `日历上的标记${HOME_MISSING}（日子照样能点）`;
            else {
                const miss = [['anniv', '纪念日'], ['essays', '随笔'], ['period', '经期']].filter(([k]) => !(c[k] && c[k].ok)).map(([, n]) => n);
                if (miss.length) s = `${miss.join('、')}${HOME_MISSING}`;
            }
            homeSetText('cal-status', s);
        }

        function calMonth(delta) {
            const [y, m] = DIARY.month.split('-').map(Number);
            const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
            DIARY.month = calKey(dt).slice(0, 7);
            DIARY.cal = null;
            DIARY.byDate = {};
            calCloseMenu();
            calRender();
            calLoad();
        }
        function calGoToday() {
            const now = homeTodayKey().slice(0, 7);
            if (now === DIARY.month) return;
            const [y, m] = DIARY.month.split('-').map(Number), [ny, nm] = now.split('-').map(Number);
            calMonth((ny - y) * 12 + (nm - m));
        }

        // ── 点一天弹出来的小菜单 ──
        function calOpenMenu(key) {
            DIARY.menuDate = key;
            DIARY.formMode = null;
            DIARY.annivPick = DIARY.annivStep = null;
            document.querySelectorAll('#cal-grid .cal-cell').forEach(c => c.classList.toggle('is-picked', c.dataset.calDate === key));
            calMenuRender();
            calPlaceMenu();
        }
        function calCloseMenu() {
            DIARY.menuDate = null;
            DIARY.formMode = null;
            DIARY.annivPick = DIARY.annivStep = null;
            const menu = document.getElementById('cal-menu');
            if (menu) menu.classList.add('hidden');
            document.querySelectorAll('#cal-grid .cal-cell.is-picked').forEach(c => c.classList.remove('is-picked'));
        }
        // 挨着那一格放：上面三行的格子 → 菜单在那一行下面；下面三行 → 菜单在那一行上面
        function calPlaceMenu() {
            const menu = document.getElementById('cal-menu');
            const cell = document.querySelector(`#cal-grid [data-cal-date="${DIARY.menuDate}"]`);
            if (!menu || !cell) return;
            const face = menu.offsetParent;
            const row = Math.floor([...cell.parentNode.children].indexOf(cell) / 7);
            menu.style.top = menu.style.bottom = '';
            if (row < 3) menu.style.top = `${cell.offsetTop + cell.offsetHeight + 4}px`;
            else menu.style.bottom = `${(face ? face.clientHeight : 0) - cell.offsetTop + 4}px`;
        }
        function calDiariesOn(key) {
            return (DIARY.notes || []).map((n, i) => ({ n, page: DIARY.notes.length - i })).filter(x => x.n.date === key);
        }
        function calMenuRender() {
            const key = DIARY.menuDate;
            const menu = document.getElementById('cal-menu');
            if (!menu || !key) return;
            menu.classList.remove('hidden');
            homeSetText('cal-menu-title', calHuman(key));
            const info = DIARY.byDate[key] || { anniv: [], essays: [], period: null };
            const list = document.getElementById('cal-menu-items');
            const rows = [];
            const li = (mark, cls, text) => {
                const el = document.createElement('li');
                el.className = 'flex gap-1.5';
                const m = document.createElement('span'); m.className = cls; m.textContent = mark;
                const t = document.createElement('span'); t.className = 'min-w-0 break-words'; t.textContent = text;
                el.append(m, t);
                return el;
            };
            // 纪念日那几行点得动：点一下 → 下面出「改 / 删」
            info.anniv.forEach((a, i) => {
                const el = li('★', 'text-amber-500 shrink-0', `${a.name}${a.every_year ? '（每年）' : ''}${a.note ? ' · ' + a.note : ''}`);
                const picked = calAnnivSame(DIARY.annivPick, a);
                const b = document.createElement('button');
                b.type = 'button';
                b.dataset.calAnniv = String(i);
                b.className = `w-full min-h-[32px] -mx-1.5 px-1.5 flex items-center gap-1.5 text-left rounded-lg active:bg-stone-100 ${picked ? 'bg-amber-50' : ''}`;
                b.setAttribute('aria-label', `${a.name}（点一下：改 / 删）`);
                if (picked) b.setAttribute('aria-expanded', 'true');
                const more = document.createElement('span'); more.className = 'ml-auto shrink-0 text-stone-300'; more.textContent = '⋯';
                b.append(...el.childNodes, more);
                b.onclick = () => calAnnivPick(a);
                el.replaceChildren(b);
                rows.push(el);
            });
            info.essays.forEach(e => { const el = li('•', 'text-stone-500 shrink-0', e.text); el.dataset.calEssay = e.id; rows.push(el); });
            if (info.period) rows.push(li('—', 'text-rose-300 shrink-0', info.period.ongoing ? '经期（这一轮还没完）' : '经期'));
            const ds = calDiariesOn(key);
            if (!rows.length && !ds.length) rows.push(li('', 'hidden', '这天还什么都没记'));
            list.replaceChildren(...rows);
            const dBtn = menu.querySelector('[data-cal-action="diary"]');
            dBtn.classList.toggle('hidden', !ds.length);
            dBtn.textContent = ds.length ? `翻到这天的日记（${ds.length} 封）` : '';
            const form = document.getElementById('cal-form');
            const actions = document.getElementById('cal-menu-actions');
            form.classList.toggle('hidden', !DIARY.formMode);
            actions.classList.toggle('hidden', !!DIARY.formMode || !!DIARY.annivPick);
            calAnnivRender();
        }
        // mode：'anniv' 记一条 / 'essay' 写一句 / 'anniv-edit' 改选中那条纪念日（框里先填好原来的名字、每年 / 只一次）
        function calStartForm(mode) {
            const edit = mode === 'anniv-edit' ? DIARY.annivPick : null;
            if (mode === 'anniv-edit' && !edit) return;
            DIARY.formMode = mode;
            const anniv = mode !== 'essay';
            const input = document.getElementById('cal-input');
            input.value = edit ? edit.name : '';
            input.placeholder = anniv ? '叫什么（一行）' : '写一句';
            input.maxLength = anniv ? 40 : 500;
            document.getElementById('cal-repeat').classList.toggle('hidden', !anniv);
            calSetRepeat(edit ? !!edit.every_year : true);
            homeSetText('cal-form-status', '');
            calMenuRender();
            calPlaceMenu();
            input.focus();
        }
        function calSetRepeat(on) {
            DIARY.repeat = on;
            document.querySelectorAll('#cal-repeat [data-cal-repeat]').forEach(b => {
                const picked = (b.dataset.calRepeat === '1') === on;
                b.className = `flex-1 h-9 rounded-lg border ${picked ? 'border-stone-800 bg-stone-800 text-white' : 'border-stone-200 text-stone-500'}`;
            });
        }
        function calCancelForm() {
            DIARY.formMode = null;
            if (DIARY.annivPick) DIARY.annivStep = 'menu';
            calMenuRender();
            calPlaceMenu();
        }
        async function calSave() {
            if (DIARY.saving || !DIARY.formMode || !DIARY.menuDate) return;
            const text = document.getElementById('cal-input').value.trim();
            if (!text) { homeSetText('cal-form-status', '还没写字'); return; }
            const mode = DIARY.formMode, date = DIARY.menuDate, pick = DIARY.annivPick;
            const body = mode === 'essay' ? { date, text }
                : mode === 'anniv-edit' ? { op: 'update', match: { date: pick.raw, name: pick.name }, date, name: text, every_year: DIARY.repeat }
                : { date, name: text, every_year: DIARY.repeat };
            DIARY.saving = true;
            homeSetText('cal-form-status', '存的路上…');
            const { res, out } = await calPost(mode === 'essay' ? 'essay' : 'anniv', body);
            DIARY.saving = false;
            if (!res || !res.ok || !out || out.ok !== true) {
                homeSetText('cal-form-status', (out && out.error) ? `没存上：${out.error}` : '没存上（连不上家里那台）');
                return;
            }
            DIARY.formMode = null;
            if (mode === 'anniv-edit') DIARY.annivPick = DIARY.annivStep = null;
            if (mode !== 'essay' && typeof homeLoad === 'function') homeLoad();   // 主页「距下一个纪念日」跟着变
            await calLoad();                      // 再拉这一屏：那格的标记立刻有
            calMenuRender();
            calPlaceMenu();
            homeSetText('cal-form-status', '');
            const list = document.getElementById('cal-menu-items');
            if (list) list.dataset.saved = mode;
        }
        // 写日历那两份：一律 POST + X-App-Home: 1（nginx 的 /home/ 只放 GET / POST；改 / 删也走这个，正文里带 op）
        async function calPost(kind, body) {
            let res = null, out = null;
            try {
                res = await fetch(`${DIARY.calUrl}/${kind}`, {
                    method: 'POST', credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json', [DIARY.writeHeader]: '1' },
                    body: JSON.stringify(body),
                });
                out = await res.json().catch(() => null);
            } catch (e) { res = null; }
            return { res, out };
        }

        // ── 纪念日改 / 删：点那一条 →「改」「删」；「删」再点一次「删掉」才真删 ──
        function calAnnivSame(a, b) { return !!a && !!b && a.raw === b.raw && a.name === b.name; }
        function calAnnivPick(a) {
            if (DIARY.saving) return;
            const same = calAnnivSame(DIARY.annivPick, a);
            DIARY.formMode = null;
            DIARY.annivPick = same ? null : a;          // 再点一下同一条 = 收起
            DIARY.annivStep = same ? null : 'menu';
            homeSetText('cal-anniv-status', '');
            calMenuRender();
            calPlaceMenu();
        }
        function calAnnivRender() {
            const box = document.getElementById('cal-anniv-edit');
            if (!box) return;
            const a = DIARY.annivPick;
            box.classList.toggle('hidden', !a || !!DIARY.formMode);
            if (!a) return;
            const confirm = DIARY.annivStep === 'confirm';
            box.dataset.step = confirm ? 'confirm' : 'menu';
            homeSetText('cal-anniv-ask', confirm ? `删掉「${a.name}」？删了日历上、主页上都没有了。` : `「${a.name}」`);
            const A = document.getElementById('cal-anniv-a'), B = document.getElementById('cal-anniv-b');
            A.textContent = confirm ? '不删' : '改';
            B.textContent = confirm ? '删掉' : '删';
            A.className = 'flex-1 h-10 rounded-lg border border-stone-200 bg-white text-sm text-stone-700 active:scale-95 transition-transform';
            B.className = `flex-1 h-10 rounded-lg border text-sm active:scale-95 transition-transform ${confirm ? 'border-rose-500 bg-rose-500 text-white' : 'border-rose-200 bg-white text-rose-600'}`;
            A.dataset.calAnnivOp = confirm ? 'keep' : 'edit';
            B.dataset.calAnnivOp = confirm ? 'delete-yes' : 'delete';
        }
        function calAnnivA() {
            if (!DIARY.annivPick || DIARY.saving) return;
            if (DIARY.annivStep === 'confirm') { DIARY.annivStep = 'menu'; homeSetText('cal-anniv-status', ''); calMenuRender(); calPlaceMenu(); return; }
            calStartForm('anniv-edit');
        }
        async function calAnnivB() {
            const a = DIARY.annivPick;
            if (!a || DIARY.saving) return;
            if (DIARY.annivStep !== 'confirm') { DIARY.annivStep = 'confirm'; calMenuRender(); calPlaceMenu(); return; }
            DIARY.saving = true;
            homeSetText('cal-anniv-status', '删的路上…');
            const { res, out } = await calPost('anniv', { op: 'delete', match: { date: a.raw, name: a.name } });
            DIARY.saving = false;
            if (!res || !res.ok || !out || out.ok !== true) {
                homeSetText('cal-anniv-status', (out && out.error) ? `没删掉：${out.error}` : '没删掉（连不上家里那台）');
                return;
            }
            DIARY.annivPick = DIARY.annivStep = null;
            homeSetText('cal-anniv-status', '');
            if (typeof homeLoad === 'function') homeLoad();
            await calLoad();
            calMenuRender();
            calPlaceMenu();
        }
        function calOpenDiaryOfDay() {
            const ds = calDiariesOn(DIARY.menuDate);
            if (!ds.length) return;
            calCloseMenu();
            diaryGo(ds[ds.length - 1].page);       // 这天最晚写的那封（新的在前：再往后翻是同一天早些写的）
        }

        // ── 日记页 ──
        async function diaryLoadNotes() {
            let body = null, ok = false;
            try {
                const res = await fetch(DIARY.diaryUrl, { cache: 'no-store', credentials: 'same-origin' });
                body = await res.json().catch(() => null);
                ok = res.ok && body && body.ok === true && Array.isArray(body.notes);
            } catch (e) { ok = false; }
            DIARY.notes = ok ? body.notes : [];
            DIARY.notesError = ok ? '' : ((body && body.error) || '连不上');
            DIARY.letters = ok && body.letters && Array.isArray(body.letters.items) ? body.letters : null;
            diaryBuildPages();
            diaryRenderLetters();
            if (DIARY.menuDate) calMenuRender();
        }

        // ── 用户来信：日历页底下最近几封（一行日期 + 两行开头）；锁着的只写「已锁定」，正文本来就没回来 ──
        function diaryLetterWhen(l) { return `${l.date.slice(0, 4) === homeTodayKey().slice(0, 4) ? '' : l.date.slice(0, 4) + '年'}${calHuman(l.date)}${l.time ? ' · ' + l.time : ''}`; }
        function diaryLetterLock(l) { return `她锁了一条${l.unlock_date ? `<span class="text-xs text-stone-400 ml-1.5">${escapeHtml(calHuman(l.unlock_date))}开</span>` : ''}`; }
        function diaryRenderLetters() {
            const list = document.getElementById('diary-letters-list');
            const all = document.getElementById('diary-letters-all');
            if (!list || !all) return;
            const L = DIARY.letters;
            if (!L) {
                homeSetText('diary-letters-count', '');
                all.classList.add('hidden');
                list.innerHTML = `<li class="text-xs text-stone-400">来信取不到${DIARY.notesError ? `（${escapeHtml(DIARY.notesError)}）` : ''}</li>`;
                return;
            }
            homeSetText('diary-letters-count', L.total ? ` · ${L.total} 封` : '');
            all.classList.toggle('hidden', L.total <= DIARY_LETTERS_SHOW);
            if (!L.items.length) { list.innerHTML = '<li class="text-xs text-stone-400">她还没在小屋里写过信</li>'; return; }
            list.innerHTML = L.items.slice(0, DIARY_LETTERS_SHOW).map(l => `<li><button type="button" class="diary-letter" data-diary-letter="${escapeHtml(l.id)}"${l.locked ? ' data-locked="1"' : ''}>
                <span class="flex items-center gap-1.5 text-xs text-stone-500">${iconSvg(l.locked ? 'Lock' : 'Mail', 13)}${escapeHtml(diaryLetterWhen(l))}</span>
                <span class="diary-letter-snip mt-0.5 text-sm text-stone-700">${l.locked ? diaryLetterLock(l) : escapeHtml((l.text || '').trim())}</span></button></li>`).join('');
        }
        // 「看全部」/ 点日历页上某一封：弹出来全文一封封列，停在点的那一封
        function diaryLettersOpen(id) {
            const L = DIARY.letters;
            if (!L || !L.items.length) return;
            calCloseMenu();
            diaryJumpClose();
            const box = document.getElementById('diary-letters-full');
            box.innerHTML = L.items.map(l => `<article class="diary-letter-card" data-diary-letter-full="${escapeHtml(l.id)}"${l.locked ? ' data-locked="1"' : ''}>
                <div class="flex items-center gap-1.5 mb-1.5 text-xs text-stone-500">${iconSvg(l.locked ? 'Lock' : 'Mail', 14)}<span class="text-stone-600">用户来信</span><span>· ${escapeHtml(diaryLetterWhen(l))}</span></div>
                ${l.locked ? `<p class="text-base text-stone-500">${diaryLetterLock(l)}</p>` : `<div class="diary-letter-text">${escapeHtml(l.text || '')}</div>`}</article>`).join('')
                + (L.total > L.items.length ? `<p class="text-xs text-stone-400 text-center">更早的 ${L.total - L.items.length} 封这儿没列</p>` : '');
            homeSetText('diary-letters-title', `用户来信（共 ${L.total} 封）`);
            document.getElementById('diary-letters-sheet').classList.remove('hidden');
            const at = id && [...box.querySelectorAll('[data-diary-letter-full]')].find(a => a.dataset.diaryLetterFull === id);
            box.scrollTop = at ? at.offsetTop - box.offsetTop - 12 : 0;
        }
        function diaryLettersClose() {
            const s = document.getElementById('diary-letters-sheet');
            if (s) s.classList.add('hidden');
        }
        document.addEventListener('click', (e) => {
            const b = e.target.closest && e.target.closest('[data-diary-letter]');
            if (b) diaryLettersOpen(b.dataset.diaryLetter);
        });

        function diaryMakePage(index) {
            const sec = document.createElement('section');
            sec.className = 'diary-page';
            sec.dataset.diaryPage = String(index);
            const face = document.createElement('div');
            face.className = 'diary-face pt-3 pb-6';
            const back = document.createElement('div'); back.className = 'diary-back';
            const shade = document.createElement('div'); shade.className = 'diary-shade';
            sec.append(face, back, shade);
            return { sec, face };
        }

        // 新的在前：第 1 页 = 最新一封 … 最后一页 = 第一封
        function diaryBuildPages() {
            const book = document.getElementById('diary-book');
            if (!book) return;
            book.querySelectorAll('.diary-page:not(#diary-page-cal)').forEach(p => p.remove());
            const notes = DIARY.notes || [];
            const total = notes.length;
            if (!total) {
                const { sec, face } = diaryMakePage(1);
                face.classList.add('items-center', 'justify-center', 'text-sm', 'text-stone-400');
                face.textContent = DIARY.notesError ? `日记${HOME_MISSING}` : '还没有日记';
                if (DIARY.notesError) face.title = DIARY.notesError;
                book.appendChild(sec);
            }
            for (let i = total - 1; i >= 0; i--) {
                const n = notes[i];
                const { sec, face } = diaryMakePage(total - i);
                sec.dataset.diaryNo = String(i + 1);
                sec.dataset.diaryDate = n.date;
                // 日期行就在滚动框里，跟着正文一起滚（不悬停）。封号不在纸上写：页码只在底下那行一处。
                const head = document.createElement('div');
                head.className = 'shrink-0 border-b border-stone-100 pb-2';
                const date = document.createElement('div');
                date.className = 'text-sm font-medium text-stone-700';
                date.dataset.diaryDateLabel = '1';
                const [yy] = n.date.split('-');
                date.textContent = `${yy}年${calHuman(n.date)}${n.time ? ' · ' + n.time : ''}`;
                head.append(date);
                const text = document.createElement('div');
                text.className = 'diary-text shrink-0 mt-4 text-note-plus leading-7 text-stone-700';
                if (n.locked) {
                    text.classList.add('text-stone-400');
                    text.textContent = n.unlock_date ? `这封还锁着，${calHuman(n.unlock_date)}才能拆。` : '这封还锁着。';
                } else text.textContent = n.text || '';
                face.append(head, text);
                // 头尾两封在正文末尾落一句（不是页码）；中间的不写
                if (i === 0 || i === total - 1) {
                    const foot = document.createElement('div');
                    foot.className = 'shrink-0 pt-6 text-tiny text-stone-400 text-center';
                    foot.dataset.diaryFoot = '1';
                    foot.textContent = i === 0 ? '这是第一封' : '最新一封';
                    face.append(foot);
                }
                book.appendChild(sec);
            }
            if (DIARY.page > diaryPageCount() - 1) DIARY.page = diaryPageCount() - 1;
            diaryLayout(null);
        }

        function diaryPages() { return [...document.querySelectorAll('#diary-book .diary-page')]; }
        function diaryPageCount() { return diaryPages().length; }

        // 叠放：没翻的页，页号小的在上面；翻过去的，页号大的在上面。离当前页远的不画（57 页都开 3D 手机会卡）。
        // turning：正在翻的那一页，翻的那 0.7 秒里放到最上面。
        function diaryLayout(turning) {
            const pages = diaryPages();
            const n = pages.length, cur = DIARY.page;
            pages.forEach((p, i) => {
                p.classList.toggle('is-flipped', i < cur);
                p.classList.toggle('is-far', i < cur - 1 || i > cur + 1);
                p.style.zIndex = String(p === turning ? n + 1 : (i < cur ? i : n - i));
            });
            // 页码只这一处，只数信：第 cur 页（新的在前）= 第 total - cur + 1 封；日历那页不算一封，写「日历」
            const total = DIARY.notes ? DIARY.notes.length : 0;
            homeSetText('diary-pager', cur === 0 ? '日历' : (total ? `第 ${total - cur + 1} 封 · 共 ${total} 封` : ''));
            // 顶上两个字写「你在哪儿」：日历页「日历」，日记页「日记」
            homeSetText('diary-title-text', cur === 0 ? '日历' : '日记');
            const title = document.getElementById('diary-title');
            if (title) title.setAttribute('aria-label', cur === 0 ? '日历（点一下回到最新一封日记）' : '日记（点一下回到日历）');
            // 页码点开能选页：只在日记页、有信的时候；日历那页没有封号，纯字
            const pager = document.getElementById('diary-pager');
            if (pager) pager.disabled = cur === 0 || !total;
            const prev = document.getElementById('diary-prev'), next = document.getElementById('diary-next');
            if (prev) prev.disabled = cur <= 0;
            if (next) next.disabled = cur >= n - 1;
        }

        function diaryTurnEffect(page) {
            const book = document.getElementById('diary-book');
            if (!page || !book) return;
            page.classList.add('is-turning');
            book.classList.add('is-turning');
            clearTimeout(DIARY.turnTimer);
            DIARY.turnTimer = setTimeout(() => {
                document.querySelectorAll('#diary-book .is-turning').forEach(p => p.classList.remove('is-turning'));
                book.classList.remove('is-turning');
                diaryLayout(null);
            }, DIARY.turnMs + 30);
        }

        function diaryFlip(dir) {
            const target = DIARY.page + dir;
            if (target < 0 || target > diaryPageCount() - 1) return;
            diaryGo(target);
        }

        // 翻到第 index 页。一页一页翻有动画；跳好几页（从日历翻到某天的日记）：中间的页直接放好，只动最后那一页。
        function diaryGo(index) {
            const pages = diaryPages();
            index = Math.max(0, Math.min(pages.length - 1, index));
            diaryJumpClose();
            if (index === DIARY.page) {
                const same = pages[index].querySelector('.diary-face');
                if (same && index > 0) same.scrollTop = 0;     // 选的就是这一封：回到开头
                return;
            }
            calCloseMenu();
            const forward = index > DIARY.page;
            const turning = forward ? pages[index - 1] : pages[index];
            const face = pages[index].querySelector('.diary-face');
            if (face && index > 0) face.scrollTop = 0;      // 翻到哪封都从开头看起（日历那页不动）
            pages.forEach(p => { if (p !== turning) p.classList.add('no-anim'); });
            if (Math.abs(index - DIARY.page) > 1) {
                // 先摆到「差一页」的位置，再让最后一页带动画翻
                DIARY.page = forward ? index - 1 : index + 1;
                turning.classList.add('no-anim');
                diaryLayout(turning);
                void turning.offsetWidth;          // 让浏览器先落一次版，下面那一翻才有过渡
                turning.classList.remove('no-anim');
            }
            DIARY.page = index;
            diaryLayout(turning);
            diaryTurnEffect(turning);
            void turning.offsetWidth;              // 别的页的新位置先落版（不带动画），再把 no-anim 摘掉
            pages.forEach(p => { if (p !== turning) p.classList.remove('no-anim'); });
        }

        // 顶上「日记 / 日历」：日记页点 → 回日历；日历页点 → 最新那一封（第 1 页）
        function diaryToggleCal() {
            diaryGo(DIARY.page === 0 ? 1 : 0);
        }

        // ── 选页：点底下页码弹出来，一封一封列（新的在上，跟翻页顺序一样），点哪封翻到哪封 ──
        // 每封一行：日期 + 正文开头几个字（跳过开头那行光写日期的、去掉 ** # 这些记号）；锁着的写「还锁着」
        function diaryJumpSnippet(n) {
            if (n.locked) return '这封还锁着';
            const line = (n.text || '').split('\n').map(l => l.replace(/[*#>_`~]+/g, '').trim())
                .find(l => l && !/^[\d\s年月日.\-/:：·]+$/.test(l));
            return line ? line.slice(0, 40) : '';
        }
        function diaryJumpOpen() {
            const notes = DIARY.notes || [];
            if (DIARY.page === 0 || !notes.length) return;
            calCloseMenu();
            const total = notes.length;
            const list = document.getElementById('diary-jump-list');
            const rows = [];
            for (let i = total - 1; i >= 0; i--) {
                const n = notes[i], page = total - i;
                const li = document.createElement('li');
                const b = document.createElement('button');
                b.type = 'button';
                b.dataset.diaryJump = String(page);
                b.className = 'w-full min-h-[52px] px-4 py-2 flex items-center gap-3 text-left active:bg-stone-100';
                if (page === DIARY.page) { b.classList.add('bg-stone-50'); b.setAttribute('aria-current', 'true'); }
                const no = document.createElement('span');
                no.className = `w-7 shrink-0 text-right text-xs tabular-nums ${page === DIARY.page ? 'text-stone-800 font-medium' : 'text-stone-400'}`;
                no.textContent = String(i + 1);
                const body = document.createElement('span');
                body.className = 'min-w-0 flex-1';
                const d = document.createElement('span');
                d.className = 'block text-sm text-stone-700';
                d.textContent = `${n.date.slice(0, 4)}年${calHuman(n.date)}${n.time ? ' · ' + n.time : ''}`;
                const t = document.createElement('span');
                t.className = 'block text-xs text-stone-400 truncate';
                t.textContent = diaryJumpSnippet(n);
                body.append(d, t);
                b.append(no, body);
                b.onclick = () => diaryGo(page);
                li.appendChild(b);
                rows.push(li);
            }
            list.replaceChildren(...rows);
            homeSetText('diary-jump-title', `选一封（共 ${total} 封）`);
            document.getElementById('diary-jump').classList.remove('hidden');
            // 现在这封放到列表中间
            const cur = list.querySelector('[aria-current]');
            if (cur) list.scrollTop = Math.max(0, list.scrollTop + cur.getBoundingClientRect().top - list.getBoundingClientRect().top - (list.clientHeight - cur.offsetHeight) / 2);
        }
        function diaryJumpClose() {
            const jump = document.getElementById('diary-jump');
            if (jump) jump.classList.add('hidden');
        }

        // 底部导航浮在纸上：量它（连中间那颗凸出来的对话按钮）离屏幕底多高，底下那行翻页按钮就让开这么多。
        function diaryFitNav() {
            const view = document.getElementById('view-diary');
            const nav = document.querySelector('[data-ui="nav"]');
            if (!view || !nav || view.classList.contains('hidden')) return;
            const tops = [nav, ...nav.querySelectorAll('button')].map(el => el.getBoundingClientRect().top);
            const gap = Math.round(window.innerHeight - Math.min(...tops)) + 6;
            if (gap > 0 && gap < window.innerHeight / 2) view.style.setProperty('--diary-bottom', `${gap}px`);
        }

        // 纸上只认点日历格子。翻页只靠底下那行两个按钮：不认点左右半边、不认左右划（手指一划就是上下滚正文）。
        function diaryInitBook() {
            const book = document.getElementById('diary-book');
            if (!book) return;
            book.addEventListener('click', (e) => {
                const cell = e.target.closest('.cal-cell');
                if (cell) calOpenMenu(cell.dataset.calDate);
            });
            // 横着划：不翻页，但也别让浏览器当成「后退」把整页带走 —— 横向为主的那一下拦掉。竖着划一律不拦（滚正文）。
            let sx = null, sy = 0;
            book.addEventListener('touchstart', (e) => { const t = e.touches[0]; sx = t.clientX; sy = t.clientY; }, { passive: true });
            book.addEventListener('touchmove', (e) => {
                if (sx === null || e.target.closest('#cal-menu')) return;
                const t = e.touches[0], dx = t.clientX - sx, dy = t.clientY - sy;
                if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) && e.cancelable) e.preventDefault();
            }, { passive: false });
            book.addEventListener('touchend', () => { sx = null; }, { passive: true });
            window.addEventListener('resize', diaryFitNav);
            window.addEventListener('scroll', diaryFitNav, { passive: true });
            document.getElementById('cal-input').addEventListener('keydown', (e) => { if (e.key === 'Escape') calCancelForm(); });
            diaryLayout(null);
        }

