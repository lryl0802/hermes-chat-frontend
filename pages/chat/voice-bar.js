        // ╔══ 块：P4 · 公共件 · 语音条 ═════════════════════════════════════════════════════
        // ║ 管什么：正文里 [语音: …] 那一行认出来、换成自己画的播放条（按时长变长、点播点停、拖动、同时只放一条）。
        // ║ 入口：R7 buildMessageRow 的语音那一支 → getVoiceBar；R10 单条语音的气泡也用它。
        // ║ 依赖：主题变量（颜色走 Tailwind 类）。
        // ╚══════════════════════════════════════════════════════════════════════════════════
        // ── 语音（第 20 轮，）──────────────────────────────────────────
        // 后端 ElevenLabs 生成 mp3（自定义音色），落盘到 /var/lib/app-uploads/，正文里留一行
        // `[语音: /var/lib/app-uploads/xxxx.mp3]` —— 跟 `[图片: /path]` 并列的另一类占位行。
        // 跟图一样：那一行**本身就是地址**（nginx /upload/ 别名能 GET 回来），不用等留底、
        // 不用等 IndexedDB，直接就地摆一个 <audio controls>，并把这行从文字里吃掉。
        // ⚠️ 图片那条路（上面的 hasUploadImageLine / applyLocalImages / isImage）一行不碰。
        // ⚠️ 修：只认「自己占一整行」的语音行。
        //   原因：我在正文里**解释这套写法**（「正文里只写一行 `[语音: 路径]`」）时，
        //   旧正则把那段解释里的字也当成了一条真语音 → 她那边冒出一个「错误」气泡。
        //   两道闸：① 那行除了标记没别的东西 ② 路径得是 /var/lib/app-uploads/ 下
        //   真落过盘的音频（挡住「路径」这种占位词）。
        const UPLOAD_AUDIO_LINE_RE = /^[ \t]*\[语音:\s*([^\]\s]+)\s*\][ \t]*$/gim;
        const UPLOAD_AUDIO_PATH_RE = /\/var\/lib\/app-uploads\/[^\/\s]+\.(?:mp3|m4a|aac|ogg|wav|webm)$/i;
        function audiosFromUploadLines(text) {
            const out = [];
            if (typeof text !== 'string') return out;
            UPLOAD_AUDIO_LINE_RE.lastIndex = 0;
            let m;
            while ((m = UPLOAD_AUDIO_LINE_RE.exec(text)) !== null) {
                const p = String(m[1] || '').trim();
                if (!UPLOAD_AUDIO_PATH_RE.test(p)) continue;
                const name = p.split('/').filter(Boolean).pop() || '';
                if (!name) continue;
                out.push({
                    kind: 'audio',
                    url: UPLOAD.url + encodeURIComponent(name),  // 直接当 <audio src> 用
                    path: p,
                    name: name
                });
            }
            return out;
        }

        function attachLocalAudios(msg, atts) {
            if (!atts || !atts.length) return;
            msg.isAudio = true;
            msg.audioAttachments = atts;
            // 那行 `[语音: /path]` 从显示上抹掉（连同图 / screenshot 那几行，免得同一条里
            // 混着别的占位行时露出文字）；她配的那句话留着（正文本身不动）。
            msg.displayCaption = String(msg.content || '')
                .replace(SCREENSHOT_PLACEHOLDER_RE, '')
                .replace(IMAGE_ATTACHED_LINE_RE, '')
                .replace(LOCAL_IMAGE_LINE_RE, '')
                .replace(LOCAL_AUDIO_LINE_RE, '')
                .replace(/[ \t]+\n/g, '\n')
                .replace(/\n{3,}/g, '\n\n')
                .trim();
        }

        function applyLocalAudios(msg) {
            // 正文里那行 `[语音: /var/lib/app-uploads/…]` 就是全部依据 —— 不用 session、
            // 不用 gwId、不用等留底，刷新和换设备都成立。有它就挂上，没有就什么都不做。
            if (!(Array.isArray(msg.audioAttachments) && msg.audioAttachments.length)) {
                const fromText = audiosFromUploadLines(msg.content);
                if (fromText.length) attachLocalAudios(msg, fromText);
            }
        }

        // 第 21 轮：一条消息同时带正文和语音时，把「正文 + 播放条」拆成两个气泡。
        //
        // 为什么要拆：第 20 轮把 <audio> 和正文塞在同一个气泡里，而且那个位置的正文走的是
        // textContent（纯文本），她发的 markdown（`**粗体**`、反引号）会原样露出来。她自己给了
        // 答案——「分条的话，Markdown 就不是 bug 了吧？」：拆开之后正文走正常气泡那条路
        // （renderBubbleContent → markdown 照常解析），播放条单独一个气泡只管 <audio>。
        //
        // ⚠️ 判据是「正文里除了 `[语音: …]` 那行以外还有没有别的话」——有才拆。
        //    只带语音的（正文就那一行占位）**不拆**，保持第 20 轮那个「一个气泡、只有 <audio>」
        //    的样子。摘行跟 attachLocalAudios 里那套保持一致（图 / screenshot 占位行也一起摘）。
        // 返回拆出来的正文（markdown 原文）。空字符串 = 不拆。
        function audioBodyCaption(msg) {
            if (!msg || !msg.isAudio) return '';
            const base = (msg.displayCaption !== undefined ? msg.displayCaption : (msg.content || ''));
            return String(base)
                .replace(LOCAL_AUDIO_LINE_RE, '')
                .replace(LOCAL_IMAGE_LINE_RE, '')
                .replace(SCREENSHOT_PLACEHOLDER_RE, '')
                .replace(IMAGE_ATTACHED_LINE_RE, '')
                .replace(/[ \t]+\n/g, '\n')
                .replace(/\n{3,}/g, '\n\n')
                .trim();
        }

        // ===== 语音播放条（第 24 轮，）=====
        // 原生 <audio controls> 在手机上只剩一个小播放键，换成微信那种自己画的长条：
        //   · 条长按时长变（VOICE_BAR_MIN_W ~ VOICE_BAR_MAX_W，再被 max-width:100% 兜住，手机上不撑破）
        //   · 整条可点：点一下播、再点暂停；图标只听 <audio> 的 play / pause 事件，不靠点击猜
        //   · 进度条按住拖 = seek（拖过就吞掉这次 click，不会顺手切播放）；轻点进度条 = 跟点整条一样
        //   · 右边的时间：没在播 / 播完显示总时长，播放中和暂停在半路显示**剩余**（倒数，宽度不跳）；
        //     拿不到时长（录音 webm 常见 Infinity）显示 --:--，这时也拖不了
        //   · 同一时间只放一条：任何一条开播，上一条暂停并复位到 0
        //   · 取不到 → 整条换成「语音加载失败」；不自动播放
        // <audio> 还在（不带 controls、不显示），只是不再拿它的原生控件当界面。
        // 按「消息 id + 第几条 + 地址」缓存整条 DOM：列表重画时把同一条挪进新气泡，播放中不断、进度不丢。
        // 这两个常量不再用了，宽度算法写在 voiceBarWidth 里（微信那种）。
        const VOICE_BAR_MIN_W = 80;
        const VOICE_BAR_MAX_W = 230;
        const voiceBarCache = new Map();
        let currentVoiceAudio = null;
        // 微信语音条那种写法：3"、12"、1'05"。够短，不占地方。
        function voiceWxTime(sec) {
            if (!isFinite(sec) || sec < 0) return '';
            const n = Math.max(1, Math.round(sec));
            if (n < 60) return n + '"';
            const m = Math.floor(n / 60), r = n % 60;
            return m + "'" + String(r).padStart(2, '0') + '"';
        }
        function formatVoiceTime(sec) {
            if (!isFinite(sec) || sec < 0) return '--:--';
            const s = Math.floor(sec + 0.0001);
            return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
        }
        function voiceBarWidth(sec) {
            // 微信那种：短的很短，长的也长不到哪去。
            // 3 秒 → 90，30 秒 → 210，再长就封顶。看着像话，不占半屏。
            if (!isFinite(sec) || sec <= 0) return 150;
            return Math.round(Math.min(280, 120 + sec * 5));
        }
        const VOICE_ICON_PLAY = '<svg viewBox="0 0 24 24" class="w-3.5 h-3.5" fill="currentColor"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>';
        const VOICE_ICON_PAUSE = '<svg viewBox="0 0 24 24" class="w-3.5 h-3.5" fill="currentColor"><rect x="6.5" y="5" width="4" height="14" rx="1"/><rect x="13.5" y="5" width="4" height="14" rx="1"/></svg>';

        function getVoiceBar(key, url, isUser) {
            let bar = voiceBarCache.get(key);
            if (!bar || bar.dataset.voiceUser !== (isUser ? '1' : '0')) {
                bar = buildVoiceBar(url, isUser);
                voiceBarCache.set(key, bar);
            }
            return bar;
        }

        function buildVoiceBar(url, isUser) {
            const bar = document.createElement('div');
            bar.dataset.voiceBar = '1';
            bar.dataset.voiceUser = isUser ? '1' : '0';
            bar.dataset.voiceState = 'idle';
            bar.setAttribute('role', 'button');
            bar.setAttribute('tabindex', '0');
            bar.className = 'flex items-center gap-2 max-w-full min-h-[28px] cursor-pointer select-none';
            bar.style.width = voiceBarWidth(NaN) + 'px';

            // 语音条采用气泡式波形设计。
            // 改成气泡本身就是进度：左边三道声波长短不一，右边时长。
            // 播放时三道依次亮起（动画），时长从总长倒数。
            // 布局：左侧圆形播放键 + 中间可拖动波形条 + 右侧时长。
            const icon = document.createElement('span');
            icon.dataset.voiceIcon = 'play';
            icon.dataset.voiceWave = '1';
            icon.className = `vb-wave w-7 h-7 shrink-0 rounded-full flex items-center justify-center ${isUser ? 'bg-white/20 text-white' : 'bg-stone-200/70 text-stone-600'}`;
            icon.innerHTML = '<i></i><i></i><i></i>';
            icon.setAttribute('aria-label', '播放');

            // 音波：一排竖条，高低不一样（用固定序列，每次渲染都长这样，不会跳）
            const wave = document.createElement('div');
            wave.dataset.voiceWave = '1';
            wave.className = `relative flex-1 min-w-[52px] h-8 flex items-center gap-[2px] cursor-pointer ${isUser ? 'text-white' : 'text-stone-600'}`;
            wave.style.touchAction = 'none';
            const BARS = 22;
            const HEIGHTS = [.30,.55,.85,1,.72,.45,1,.62,.38,.88,.70,.95,.52,.80,.42,.90,.66,.34,.76,.58,.96,.48];
            const bars = [];
            for (let bi = 0; bi < BARS; bi++) {
                const b = document.createElement('i');
                b.className = 'vb-bar';
                b.style.height = Math.round(HEIGHTS[bi % HEIGHTS.length] * 22) + 'px';
                wave.appendChild(b);
                bars.push(b);
            }

            const time = document.createElement('span');
            time.dataset.voiceTime = '1';
            time.className = `shrink-0 text-mini tabular-nums ${isUser ? 'text-white/80' : 'text-stone-500'}`;
            time.textContent = "";

            const audio = document.createElement('audio');
            audio.preload = 'metadata';   // 只取时长，不自动播
            audio.className = 'hidden';

            bar.appendChild(icon);
            bar.appendChild(wave);
            bar.appendChild(time);
            bar.appendChild(audio);

            const dur = () => (isFinite(audio.duration) && audio.duration > 0 ? audio.duration : NaN);
            // 拖动 seek：按下记起点，挪过 4px 才算拖（轻点留给 click 去切播放）
            let drag = null;
            const seekTo = clientX => {
                const d = dur();
                if (!isFinite(d)) return;
                const r = wave.getBoundingClientRect();
                const p = Math.min(1, Math.max(0, (clientX - r.left) / Math.max(1, r.width)));
                try { audio.currentTime = p * d; } catch (e) {}
                paint();
            };
            wave.addEventListener('pointerdown', e => {
                if (bar.dataset.voiceState === 'error') return;
                drag = { x0: e.clientX, moved: false };
                try { wave.setPointerCapture(e.pointerId); } catch (err) {}
            });
            wave.addEventListener('pointermove', e => {
                if (!drag) return;
                if (!drag.moved && Math.abs(e.clientX - drag.x0) > 4) drag.moved = true;
                if (drag.moved) seekTo(e.clientX);
            });
            wave.addEventListener('pointerup', e => {
                if (drag && drag.moved) e.stopPropagation();
                drag = null;
            });
            wave.addEventListener('pointercancel', () => { drag = null; });

            const paint = () => {
                if (bar.dataset.voiceState === 'error') return;
                const d = dur();
                const t = audio.currentTime || 0;
                const mid = !audio.paused || t > 0;   // 播放中 / 停在半路 → 剩余；否则总时长
                const show = (mid && isFinite(d)) ? Math.max(0, d - t) : d;
                // 微信那种：3" 而不是 0:03。不到一秒的不显示小数，太长才进位到分
                time.textContent = isFinite(show) ? voiceWxTime(show) : '';
                const pct = (isFinite(d) && d > 0) ? Math.min(1, Math.max(0, t / d)) : 0;
                const lit = Math.round(pct * bars.length);
                for (let bi = 0; bi < bars.length; bi++) {
                    bars[bi].classList.toggle('is-lit', bi < lit);
                }
                bar.style.width = voiceBarWidth(d) + 'px';
            };
            const setState = st => {
                if (bar.dataset.voiceState === 'error') return;
                bar.dataset.voiceState = st;
                const playing = st === 'playing';
                icon.dataset.voiceIcon = playing ? 'pause' : 'play';
                icon.classList.toggle('is-playing', playing);
                icon.setAttribute('aria-label', playing ? '暂停' : '播放');
                bar.setAttribute('aria-pressed', playing ? 'true' : 'false');
            };
            const fail = () => {
                if (bar.dataset.voiceState === 'error') return;
                if (currentVoiceAudio === audio) currentVoiceAudio = null;
                bar.dataset.voiceState = 'error';
                bar.removeAttribute('role');
                bar.removeAttribute('tabindex');
                bar.className = `flex items-center gap-2 max-w-full min-h-[36px] text-xs ${isUser ? 'text-rose-200' : 'text-rose-600'}`;
                bar.style.width = '';
                bar.innerHTML = '';
                const msg = document.createElement('span');
                msg.dataset.voiceError = '1';
                msg.textContent = '语音加载失败';
                bar.appendChild(msg);
                bar.appendChild(audio);
            };

            audio.addEventListener('loadedmetadata', paint);
            audio.addEventListener('durationchange', paint);
            audio.addEventListener('timeupdate', paint);
            audio.addEventListener('play', () => {
                // 同时只放一条：别的那条停下并复位
                if (currentVoiceAudio && currentVoiceAudio !== audio) {
                    const prev = currentVoiceAudio;
                    prev.pause();
                    try { prev.currentTime = 0; } catch (e) {}
                    prev.dispatchEvent(new Event('timeupdate'));
                }
                currentVoiceAudio = audio;
                setState('playing');
                paint();
            });
            audio.addEventListener('pause', () => { setState(audio.currentTime > 0 ? 'paused' : 'idle'); paint(); });
            audio.addEventListener('ended', () => {
                try { audio.currentTime = 0; } catch (e) {}
                if (currentVoiceAudio === audio) currentVoiceAudio = null;
                setState('idle');
                paint();
            });
            audio.addEventListener('error', fail);

            const toggle = () => {
                if (bar.dataset.voiceState === 'error') return;
                if (audio.paused) {
                    let p;
                    try { p = audio.play(); } catch (e) { fail(); return; }
                    if (p && typeof p.catch === 'function') {
                        p.catch(err => {
                            if (err && err.name === 'NotSupportedError') fail();
                            else { setState(audio.currentTime > 0 ? 'paused' : 'idle'); paint(); }
                        });
                    }
                } else {
                    audio.pause();
                }
            };
            let swallowClick = false;
            bar.addEventListener('click', () => {
                if (swallowClick) { swallowClick = false; return; }
                toggle();
            });
            bar.addEventListener('keydown', e => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
            });


            if (!url) { fail(); return bar; }
            audio.src = url;
            paint();
            return bar;
        }
