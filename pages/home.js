// 块 V1 · 主页「今天的家」的脚本（日期 + 天气 / 纪念日 / 此刻 / 今天的日记 / 两个头像 / 大入口）。从 index.html 原样搬来，一个字没改（连缩进）。
// index.html 在主脚本结束后面用 script src 引这份（排在状态、日记那两份前面：它们要用这儿的 homeSetText / homeTodayKey / homeClock / HOME_* / homeLoad）；
// 全是常量 + 函数，载入时不调别人；homeInit() 由主脚本 B1 的 window.onload 调。
// 用到 index.html 主脚本里的：AVATAR_REMOTE / avatarSrcFor / SPEAKERS（P1）、switchView / toggleChat（N1）、startVoiceCall（R11）。
        // ╔══ 块：V1 · 主页「今天的家」══════════════════════════════════════════
        // ║ 管什么：主页四样 —— 日期 + 本地天气 / 纪念日（在一起第 N 天 + 距下一个纪念日）/ 此刻（状态）/ 今天的日记 + 大入口；
        // ║         两个头像（点了换）。原来那条假状态栏的走表（updateTime）也拿掉了，换成这儿每分钟看一眼日期。
        // ║ 数据：GET /home/today 一次拿齐（服务端 files-server.py 去取天气、读纪念日、请求状态服务 18110、读小屋 cabin.json）。
        // ║       天数是服务端按东八区的今天真算的（7/29 → 10/17 = 80），这儿只负责写出来，不自己估。
        // ║       哪一样 ok:false（或整个口不通）→ 那一样写「今天没取到」，不空着。
        // ║ 头像：GET /home/avatars → 有图就用图（avatarSrcFor 先看 AVATAR_REMOTE），没有就是原来那颗字；
        // ║       换：POST /home/avatars/<user|assistant>，带 X-App-Home: 1（跟表情柜一个规矩，挡跨站）。
        // ║       图和清单在服务器 /path/to/data/avatars/，后端直接修改该清单也可同步生效 —— 两边是同一份。
        // ║ 入口：B1 启动调 homeInit()；switchView('home') 时数据旧了就再拉；主页上的按钮 → homeEntry / homePickAvatar。
        // ║ 依赖：公共件 P1（avatarSrcFor / SPEAKERS）、N1 switchView、R11 startVoiceCall、:root。
        // ╚══════════════════════════════════════════════════════════════════════════════════
        const HOME = {
            todayUrl: '/home/today',
            avatarsUrl: '/home/avatars',
            writeHeader: 'X-App-Home',
            tz: 'Asia/Shanghai',            // 「今天」按配置时区计算（与服务端 APP_HOME_TZ 一致）
            refreshMs: 30 * 60 * 1000,      // 半小时再拉一次（天气服务端还有 20 分钟缓存）
            avatarPx: 56,                   // 主页上那两颗头像的直径
            avatarMaxSide: 512,             // 换头像前先在手机上裁成正方形、缩到这么大再传（原图常常好几 MB）
            data: null, loadedAt: 0, loading: null,
        };
        const HOME_WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
        const HOME_NUM_CN = ['零', '一', '两', '三', '四', '五', '六', '七', '八', '九', '十'];
        const HOME_MISSING = '今天没取到';

        // 东八区的今天 → 'YYYY-MM-DD'（en-CA 的日期格式正好是这个样子）
        function homeTodayKey(now) {
            try {
                return new Intl.DateTimeFormat('en-CA', { timeZone: HOME.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now || new Date());
            } catch (e) {
                const d = now || new Date();
                return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            }
        }
        function homeDateText(key) {
            const [y, m, d] = key.split('-').map(Number);
            const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
            return `${m}月${d}日 · 星期${HOME_WEEKDAYS[wd]}`;
        }
        function homeSetText(id, text) {
            const el = document.getElementById(id);
            if (el) el.textContent = text;
        }
        function homeClock(sec) {
            const d = new Date(sec * 1000);
            return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        }

        function homeRenderWeather(w) {
            if (!w || !w.ok) { homeSetText('home-weather-text', `本地 · 天气${HOME_MISSING}`); return; }
            const deg = (v) => (typeof v === 'number' ? `${Math.round(v)}°` : '');
            let s = `${w.city || '本地'} · ${w.text} ${deg(w.temp)}`;
            if (typeof w.low === 'number' && typeof w.high === 'number') s += `（${deg(w.low)}～${deg(w.high)}）`;
            s += w.snowing_now ? ' · 正在下雪' : (w.snow_today ? ' · 今天会下雪' : ' · 不下雪');
            if (w.stale && w.fetched_at) s += `（${homeClock(w.fetched_at)} 取的）`;
            homeSetText('home-weather-text', s);
        }

        function homeRenderAnniv(a) {
            if (!a || !a.ok) {
                homeSetText('home-days', '—');
                homeSetText('home-since', '');
                homeSetText('home-next', `纪念日${HOME_MISSING}${a && a.error ? `（${a.error}）` : ''}`);
                return;
            }
            homeSetText('home-days', `第 ${a.days_together} 天`);
            homeSetText('home-since', `${a.since.replace(/-/g, '.')} 起`);
            const n = a.next;
            if (!n) { homeSetText('home-next', '纪念日都过完了，加一个吧'); return; }
            const label = n.years ? `${n.name} · ${HOME_NUM_CN[n.years] || n.years}周年` : n.name;
            homeSetText('home-next', n.in_days === 0 ? `今天就是「${label}」` : `距「${label}」还有 ${n.in_days} 天`);
        }

        function homeRenderNow(x) {
            const el = document.getElementById('home-now');
            if (!el) return;
            if (!x || !x.ok) {
                el.textContent = HOME_MISSING;
                el.title = (x && x.error) || '';
                el.classList.add('text-stone-400');
                return;
            }
            el.classList.remove('text-stone-400');
            el.title = '';
            el.textContent = x.text + (x.stale && x.fetched_at ? `\n（${homeClock(x.fetched_at)} 取的）` : '');
        }

        function homeRenderDiary(d) {
            if (!d || !d.ok) { homeSetText('home-diary', `日记${HOME_MISSING}`); return; }
            if (d.today_count > 0) {
                homeSetText('home-diary', `今天有新日记：${d.today_count} 篇${d.latest_time ? ` · 最近一篇 ${d.latest_time}` : ''}`);
            } else {
                let s = '今天还没有新日记';
                if (d.last_date) { const [, m, dd] = d.last_date.split('-').map(Number); s += `（上一篇 ${m}月${dd}日）`; }
                homeSetText('home-diary', s);
            }
        }

        function homeRender() {
            const data = HOME.data;
            homeSetText('home-date', homeDateText((data && data.ok && data.date) || homeTodayKey()));
            if (!data) return;            // 还没拉回来：四样留着「取的路上…」
            const part = (k) => (data.ok ? data[k] : null);
            homeRenderWeather(part('weather'));
            homeRenderAnniv(part('anniversary'));
            homeRenderNow(part('xinchao'));
            homeRenderDiary(part('diary'));
        }

        // 拉一次 /home/today。整个口不通（还没上 nginx、服务没起）→ HOME.data = {ok:false}，四样都写「今天没取到」。
        function homeLoad() {
            if (HOME.loading) return HOME.loading;
            HOME.loading = (async () => {
                let data = null;
                try {
                    const res = await fetch(HOME.todayUrl, { cache: 'no-store', credentials: 'same-origin' });
                    const body = await res.json().catch(() => null);
                    data = res.ok && body && body.ok === true ? body : null;
                } catch (e) { data = null; }
                HOME.data = data || { ok: false };
                HOME.loadedAt = Date.now();
                homeRender();
                return HOME.data;
            })().finally(() => { HOME.loading = null; });
            return HOME.loading;
        }

        // 每分钟一次：日期跟着走；过了半夜（东八区换天）或者数据放了半小时，就再拉
        function homeTick() {
            const stale = Date.now() - HOME.loadedAt > HOME.refreshMs;
            const dayChanged = HOME.data && HOME.data.ok && HOME.data.date !== homeTodayKey();
            if (stale || dayChanged) homeLoad(); else homeSetText('home-date', homeDateText((HOME.data && HOME.data.ok && HOME.data.date) || homeTodayKey()));
        }

        // ── 头像 ──
        // 服务端给的图地址填进 AVATAR_REMOTE（块 P1）。只有图真加载成功了才填（加载不了就还是那颗字，不留一个空圈）。
        function homeApplyAvatars() {
            Object.keys(AVATAR_REMOTE).forEach(role => {   // 主页仅展示用户与主助手头像；副助手头像在独立对话页中显示（data-avatar="suxun"）
                const src = avatarSrcFor(role);
                const btn = document.getElementById(`home-avatar-${role}`);
                if (btn) {
                    btn.style.width = btn.style.height = HOME.avatarPx + 'px';
                    btn.style.backgroundImage = `url("${src}")`;
                    btn.style.backgroundSize = 'cover';
                    btn.style.backgroundPosition = 'center';
                    btn.setAttribute('aria-label', `换${SPEAKERS[role].label}的头像`);
                }
                // 聊天里已经画出来的那些头像也一起换（不用整屏重画）
                document.querySelectorAll(`[data-avatar="${role}"]`).forEach(el => { el.style.backgroundImage = `url("${src}")`; });
            });
        }

        function homeUseAvatarList(list) {
            const jobs = Object.keys(AVATAR_REMOTE).map(role => new Promise(resolve => {
                const url = list && list[role] && list[role].url;
                if (!url) { AVATAR_REMOTE[role] = null; return resolve(); }
                if (AVATAR_REMOTE[role] === url) return resolve();
                const img = new Image();
                img.onload = () => { AVATAR_REMOTE[role] = url; resolve(); };
                img.onerror = () => resolve();
                img.src = url;
            }));
            return Promise.all(jobs).then(homeApplyAvatars);
        }

        async function homeLoadAvatars() {
            try {
                const res = await fetch(HOME.avatarsUrl, { cache: 'no-store', credentials: 'same-origin' });
                const body = await res.json().catch(() => null);
                if (res.ok && body && body.ok === true) await homeUseAvatarList(body);
            } catch (e) { /* 口不通：就用那颗字 */ }
        }

        function homePickAvatar(role) {
            const input = document.getElementById('home-avatar-input');
            if (!input) return;
            input.dataset.role = role;
            input.value = '';
            input.click();
        }

        // 裁成正方形（取中间）、缩到 avatarMaxSide。PNG / WebP / GIF 出 PNG（留透明），别的出 JPEG。
        // 浏览器画不了（老机型 / 测试环境）就原图上传，服务端认文件头。
        async function homeShrinkAvatar(file) {
            try {
                const bmp = await createImageBitmap(file);
                const side = Math.min(bmp.width, bmp.height);
                const out = Math.min(side, HOME.avatarMaxSide);
                const canvas = document.createElement('canvas');
                canvas.width = canvas.height = out;
                canvas.getContext('2d').drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, out, out);
                const type = /png|webp|gif/.test(file.type) ? 'image/png' : 'image/jpeg';
                const blob = await new Promise(r => canvas.toBlob(r, type, 0.9));
                return blob || file;
            } catch (e) {
                return file;
            }
        }

        async function homeOnAvatarFile() {
            const input = document.getElementById('home-avatar-input');
            const role = input && input.dataset.role;
            const file = input && input.files && input.files[0];
            if (!file || !SPEAKERS[role]) return;
            const status = (t) => homeSetText('home-avatar-status', t);
            status('正在换…');
            try {
                const blob = await homeShrinkAvatar(file);
                const res = await fetch(`${HOME.avatarsUrl}/${role}`, {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { [HOME.writeHeader]: '1', 'Content-Type': blob.type || 'application/octet-stream' },
                    body: blob,
                });
                const body = await res.json().catch(() => null);
                if (!res.ok || !body || body.ok !== true) {
                    status(`没换成：${(body && body.error) || `服务器回了 ${res.status}`}`);
                    return;
                }
                await homeUseAvatarList(body);
                status(`${SPEAKERS[role].label}的头像换好了`);
            } catch (e) {
                status('没换成：连不上服务器');
            } finally {
                input.value = '';
            }
        }

        function homeEntry(name) {
            if (name === 'call') { toggleChat(true); startVoiceCall(); }   // 同一次点击里调：iOS 要在手势里开声音
            else if (name === 'todo') switchView('todo');
            else if (name === 'xinchao') switchView('xinchao');
            else if (name === 'diary') switchView('diary');
        }

        function homeInit() {
            homeRender();                 // 先把日期写上、四样写「取的路上」→ 拿到再填
            homeApplyAvatars();
            const input = document.getElementById('home-avatar-input');
            if (input) input.addEventListener('change', homeOnAvatarFile);
            homeLoad();
            homeLoadAvatars();
            setInterval(homeTick, 60000);
        }

