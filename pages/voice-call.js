// 块 R11 · 语音通话的脚本（入口、断句、拨号接通、收发、麦克风闸门、暂停 / 打住、录音两条路、放他的声音、挂断、通话页画面、诊断条）。从 index.html 原样搬来，一个字没改（连缩进：VC_WORKLET_SRC 那段模板字符串里的空白是 worklet 源码）。
// index.html 在主脚本结束后面用 script src 引这份（排在主页、状态、日记那几份前面）；全是常量 + 函数，载入时不调别人、不挂监听；mountVoiceCallEntry() 由主脚本 B1 的 window.onload 调。
// 用到 index.html 主脚本里的：loadGatewayHistory（R4，关通话页时重拉历史）、closePlusMenus（R9）。通话页的 HTML（#voice-call-view、#vc-alert）还在 index.html 里。
// 别处用这儿的（都是点了才调 / onload 里才调）：R5 sendChatMessage 看 vc.phase；R10 单条语音借 VOICE_CALL / vc / pickVoiceCallRecorder / vcErrText / showVoiceCallAlert / VC_WORKLET_SRC / vcEncodeWav / VC_LEVEL_FULL；pages/home.js 的「打电话」。
        // ╔══ 块：R11 · 主房间 · 语音通话 ════════════════════════════════════════════════════
        // ║ 管什么：通话页（拨号 / 常开麦自动断句 / 他出声 / 打断 / 打住 / 挂断 / 诊断条）。
        // ║ 入口：mountVoiceCallEntry 放的那颗「通话」按钮 → startVoiceCall。
        // ║ 依赖：后端 /voice-call（WebSocket）；跟 R5 共用她那条主会话（通话中不让打字发）。
        // ╚══════════════════════════════════════════════════════════════════════════════════
        // ── 语音通话（第二版：麦克风常开 + 自动断句）──────────────────────────────
        //
        // 采用免按住的全双工通话体验（停顿自动发送），区别于按住说话的对讲模式。
        // 所以这一版：拨通后麦克风一直开着，本地看能量（AnalyserNode）判断她在不在说话，
        // 说完静音约 800ms 就把这一句（MediaRecorder 录的 webm/opus）发上去，不用按任何东西。
        // **他出声的时候、等他回话的时候，麦克风都关着**——不然手机外放的声音又被录回去，变成他自己跟自己说话。
        // 关得快、开得慢：句子一到立刻关；最后一句放完再等 resumeAfterPlayMs 才重新开（宁可多关一会儿也别回采）。
        // 打断（§7，采用暂停而非强制打断）：A 自动——VOICE_CALL.autoPause 开着时他说话麦也开着，她出声就暂停他，
        // 没下文从那句开头接着放、真说了（STT 出字）才丢掉剩下的；B 手动——「打住」按钮，按了就停 + 开麦。
        // 连续误判 bargeFalseMax 次，A 自己关掉、回到上面「他出声时麦关着」的老样子，页面上明说。
        // 协议没变（docs/voice-call-design.md §4），变的只是「什么时候发 audio」：从松手变成了静音。
        //
        // iOS 那一轮（她 iPhone Safari 真机：通的、页面没报错、0 轮上来）补了三样：
        //   · 录音格式按浏览器挑（VC_MIME_ORDER，mp4 打头）；没有 MediaRecorder / 它起不来 / 录出 0 字节 →
        //     自己采 PCM（AudioWorklet，不行就 ScriptProcessor）拼 16k 单声道 WAV。ElevenLabs STT 这几种都认（tools/voicecall-stt-formats.mjs）。
        //   · 出声：一个 <audio> 在「通话」那一下解锁、整通复用；它放不出来就退回 WebAudio；两条都不行就亮一颗「点一下」。
        //   · 页面上的诊断条（#vc-diag）：音量条、授权结果、录音方式、每次上行字节数和格式、异常原文、断的是服务还是麦。

        const VOICE_CALL = {
            // ⚠️ 入口放哪儿还没定（她在选）。**只改这一处**：
            //   'plus-menu'   ＋ 面板里一格「通话」
            //   'chat-header' 聊天顶栏右边一颗电话图标
            //   'composer'    输入栏里麦克风旁边一颗电话键
            entry: 'plus-menu',
            wsPath: '/voice-call',
            wsUrl: '',                 // 留空 = 跟页面同域；真浏览器自验（tools/voicecall-browser.py）会整个换掉
            silenceMs: 800,            // 说完静音这么久就发
            startMs: 120,              // 持续超过阈值这么久才算开口（防咔哒声、碰一下桌子）
            minSpeechMs: 300,          // 真出声的时长不到这个，当噪声丢掉、不发
            maxSegmentMs: 30000,       // 一句最长 30 秒，到了自动发
            idleRestartMs: 10000,      // 一直没人说话：每 10 秒换一段新录音，别把一长段静音传上去
            resumeAfterPlayMs: 300,    // 他最后一句放完，再等这么久才开麦
            tickMs: 50,
            minRms: 0.012,             // 开口阈值的下限（波形 RMS，0~1）
            floorRatio: 3,             // 开口阈值 = max(minRms, 底噪 × 这个)；底噪只在没人说话时跟着环境慢慢变
            recorder: 'auto',          // 'auto' = 有能用的 MediaRecorder 就用；'wav' = 直接走 PCM→WAV（自验用）
            wavRate: 16000,            // WAV 那条：16k 单声道 16bit，STT 够用
            wavMaxMs: 20000,           // WAV 一句最长 20 秒（20 秒 ≈ 640KB，base64 后还在服务端 1MB 一条的限里）
            stopTimeoutMs: 3000,       // MediaRecorder.stop() 之后这么久还没 onstop：当它坏了，改用 WAV
            deadMicMs: 3000,           // 麦开着这么久、音量读数一直是 0：在页面上明说「声音没进来」
            // §7 打断（采用暂停模式而非打断模式）——见下面「打断」那一节
            autoPause: true,           // A：他说话时麦也开着（靠 echoCancellation 滤掉他自己的声音），她一出声就暂停他
            bargeMs: 400,              // 他出声时，她的音量压过阈值持续这么久 → 暂停（0.3~0.5 秒那档）
            bargeMinRms: 0.02,         // 他出声时判「她出声」的阈值下限（比平时开口阈值高一点：回声残留别一碰就停）
            bargeFollowMs: 800,        // 暂停之后她这么久之内就没声了（应一声 / 咳一下）→ 从断的那句开头接着放；说过这么久 → 当真在说，录完发上去
            bargeFalseMax: 3,          // 连续这么多次「停了又接着放」→ 多半是把他自己的声音当成她了：A 自动关掉，页面上明说
            heHangupMaxMs: 90000       // 他挂了（bye he_hangup）之后最多再放这么久就收尾（防最后几句卡住不结束）
        };

        // 录音格式：逐档试，取第一个支持的；一个都不认就不传 mimeType 让它自己挑。别把 webm 写死（iPhone Safari 只出 mp4）。
        const VC_MIME_ORDER = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];

        const VC_PHONE_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/></svg>';

        // 入口的几种摆法。修改上面 VOICE_CALL.entry 即可切换入口位置；这里不用动。
        const VOICE_CALL_ENTRY_PLACES = {
            'plus-menu': () => {
                const grid = document.getElementById('plus-menu');
                if (!grid) return null;
                const cell = document.createElement('div');
                cell.className = 'flex flex-col items-center gap-1.5 cursor-pointer active:scale-95 transition-transform';
                cell.innerHTML = '<div class="w-12 h-12 bg-stone-50 hover:bg-stone-100 border border-stone-200/60 rounded-2xl flex items-center justify-center text-stone-600 shadow-sm">'
                    + VC_PHONE_SVG + '</div><span class="text-tiny text-stone-500 font-medium">通话</span>';
                grid.appendChild(cell);
                return cell;
            },
            'chat-header': () => {
                const right = document.querySelector('#view-chat header > div:last-child');
                if (!right) return null;
                const btn = document.createElement('button');
                btn.title = '通话';
                btn.className = 'w-8 h-8 rounded-full hover:bg-stone-100 flex items-center justify-center text-stone-500 transition-colors';
                btn.innerHTML = VC_PHONE_SVG;
                right.insertBefore(btn, right.firstChild);
                return btn;
            },
            'composer': () => {
                const mic = document.getElementById('chat-mic-btn');
                if (!mic) return null;
                const btn = document.createElement('button');
                btn.title = '通话';
                btn.className = 'w-10 h-10 bg-stone-50 border border-stone-200 hover:bg-stone-100 text-stone-600 rounded-xl flex items-center justify-center transition-colors select-none';
                btn.innerHTML = VC_PHONE_SVG;
                mic.parentNode.insertBefore(btn, mic.nextSibling);
                return btn;
            }
        };

        function mountVoiceCallEntry() {
            const old = document.getElementById('voice-call-entry');
            if (old) old.remove();
            const make = VOICE_CALL_ENTRY_PLACES[VOICE_CALL.entry] || VOICE_CALL_ENTRY_PLACES['plus-menu'];
            const el = make();
            if (!el) return null;
            el.id = 'voice-call-entry';
            el.dataset.voiceCallEntry = VOICE_CALL.entry;
            el.addEventListener('click', () => { closePlusMenus(); startVoiceCall(); });
            return el;
        }

        // 断句器：每 tickMs 喂一次 RMS，返回 null | 'start'（开口了）| 'end'（说完了，发）| 'discard'（太短，当噪声）。
        // 只看能量、不认人：所以他出声时麦必须关着（见 vcWantMic），不能靠它分辨是谁在说。
        function createVoiceVad(opts) {
            const o = Object.assign({}, VOICE_CALL, opts || {});
            let floor, speaking, aboveSince, speechStart, lastVoice, voicedMs, lastT;
            function reset() {
                floor = o.minRms / o.floorRatio;
                speaking = false; aboveSince = null;
                speechStart = 0; lastVoice = 0; voicedMs = 0; lastT = null;
            }
            function feed(rms, t) {
                const dt = lastT === null ? 0 : Math.max(0, t - lastT);
                lastT = t;
                const on = Math.max(o.minRms, floor * o.floorRatio);
                if (!speaking) {
                    if (rms >= on) {
                        if (aboveSince === null) aboveSince = t;
                        if (t - aboveSince >= o.startMs) {
                            speaking = true;
                            speechStart = aboveSince;
                            lastVoice = t;
                            voicedMs = t - aboveSince;
                            return 'start';
                        }
                    } else {
                        aboveSince = null;
                        floor = Math.min(0.05, floor * 0.95 + rms * 0.05);
                    }
                    return null;
                }
                if (rms >= on * 0.7) { lastVoice = t; voicedMs += dt; }     // 0.7：句中音量往下掉一点不算停
                if (t - speechStart >= o.maxSegmentMs) { speaking = false; aboveSince = null; return 'end'; }
                if (t - lastVoice >= o.silenceMs) {
                    speaking = false; aboveSince = null;
                    return voicedMs >= o.minSpeechMs ? 'end' : 'discard';
                }
                return null;
            }
            reset();
            return {
                feed, reset,
                get speaking() { return speaking; },
                get rising() { return aboveSince !== null; },
                get floor() { return floor; },
                get threshold() { return Math.max(o.minRms, floor * o.floorRatio); }
            };
        }

        const vc = {
            phase: 'idle',       // idle | dialing | live | ended
            callId: 0,
            ws: null, seqOut: 0, lastSeqIn: 0, turn: 0, srvState: '',
            stream: null, track: null, actx: null, src: null, analyser: null, buf: null,
            vad: null, tickTimer: null, micOpen: false, resumeTimer: null,
            rec: null, recStartedAt: 0, mime: '',
            recKind: 'mr',       // 'mr' = MediaRecorder；'pcm' = 自己采 PCM 拼 WAV
            pcmShadow: false,    // MediaRecorder 还没证明自己录得出东西之前，旁边同时攒一份 WAV（它交白卷就发这份，这句不丢）
            tap: null, workletReady: false,
            awaiting: false,     // 一句刚发出去、服务端还没回 thinking：这段空档麦也关着
            queue: [], playing: false, curSrc: null, curStop: null, lastPlayEnd: 0,
            audioEl: null, audioUnlocked: null, playVia: '',
            startedAt: 0, clockTimer: null, fatalMsg: '',
            micInfo: '', errors: [], ups: [], upN: 0, levelMax: 0, micOpenedAt: 0, deadMicWarned: false,
            wsClose: null,
            // 打断（§7）
            autoPause: true,     // 这一通 A 开着没有（连续误判 bargeFalseMax 次就关，这一通不再开）
            paused: null,        // 暂停着：{ at, idx, why }——idx 是停在的那一句（恢复从它的开头放）
            bargeWait: false,    // 插话那段发上去了，等 STT 定是「应一声」还是「真在说」
            bargeAbove: 0, bargeT: 0, bargeLoudAt: 0, bargeFalse: 0,
            forceListen: false,  // 她按了「打住」：不管服务端走到哪，麦先开着听
            cutTurn: 0,          // 这一轮（及以前）被打住了：路上还没到的句子到了也不要
            curItem: null, lastIdx: -1, micMode: '',
            heHungUp: false, heHangupTimer: null,
            trace: []            // 给自验看的：麦开/关、放音起止、发出去的句子（只有时间和长度，没有内容）
        };

        function vcTrace(ev, extra) {
            vc.trace.push(Object.assign({ ev: ev, t: Date.now() }, extra || {}));
            if (vc.trace.length > 500) vc.trace.shift();
        }

        function voiceCallWsUrl() {
            return VOICE_CALL.wsUrl || ((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + VOICE_CALL.wsPath);
        }

        // 这个浏览器用什么录：{ kind: 'mr', mime } 或 { kind: 'pcm', why }。单条语音也用它（传自己的 recorder 设定）
        function pickVoiceCallRecorder(mode) {
            if ((mode || VOICE_CALL.recorder) === 'wav') return { kind: 'pcm', why: '设定成直接录 WAV' };
            if (typeof window.MediaRecorder !== 'function') return { kind: 'pcm', why: '这个浏览器没有 MediaRecorder' };
            let mime = '';
            if (typeof MediaRecorder.isTypeSupported === 'function') {
                mime = VC_MIME_ORDER.find(t => { try { return MediaRecorder.isTypeSupported(t); } catch (e) { return false; } }) || '';
            }
            return { kind: 'mr', mime: mime };
        }

        // 异常原文：上页面（#vc-diag-err），不吞
        function vcErrText(e) {
            if (!e) return '（没有错误对象）';
            if (typeof e === 'string') return e;
            const name = e.name || (e.constructor && e.constructor.name) || 'Error';
            return e.message ? `${name}: ${e.message}` : name;
        }
        function vcError(where, e) {
            const line = e === undefined ? where : `${where}——${vcErrText(e)}`;
            vc.errors.push(line);
            if (vc.errors.length > 8) vc.errors.shift();
            vcTrace('error', { where: where });
            vcDiag();
        }

        function showVoiceCallAlert(text) {
            document.getElementById('vc-alert-text').textContent = text;
            document.getElementById('vc-alert').classList.remove('hidden');
        }

        // 一小段静音 WAV：在「通话」那一下拿去 play()，把 <audio> 解锁（iOS 只认用户手势里的第一次 play）
        function vcSilentWavUrl() {
            return URL.createObjectURL(vcEncodeWav([new Float32Array(1600)], 16000, 16000));
        }

        // 必须在用户手势里同步调用（第一个 await 之前）
        function vcUnlockAudio() {
            const AC = window.AudioContext || window.webkitAudioContext;
            try {
                if (!vc.actx && AC) {
                    vc.actx = new AC();
                    vc.actx.onstatechange = () => { vcCheckAudioState(); vcDiag(); };
                }
                if (vc.actx && vc.actx.state !== 'running' && vc.actx.state !== 'closed') {
                    vc.actx.resume().catch(e => vcError('AudioContext.resume() 失败', e));
                }
            } catch (e) { vcError('AudioContext 建不起来', e); vc.actx = null; }
            try {
                if (!vc.audioEl && typeof window.Audio === 'function') {
                    const a = new Audio();
                    a.setAttribute('playsinline', '');
                    a.setAttribute('webkit-playsinline', '');
                    a.preload = 'auto';
                    vc.audioEl = a;
                }
                const a = vc.audioEl;
                if (a) {
                    const url = vcSilentWavUrl();
                    a.onended = null; a.onerror = null;
                    a.src = url;
                    const p = a.play();
                    const ok = () => { vc.audioUnlocked = true; URL.revokeObjectURL(url); vcDiag(); };
                    if (p && typeof p.then === 'function') {
                        p.then(ok, (e) => { vc.audioUnlocked = false; URL.revokeObjectURL(url); vcError('<audio> 解锁失败', e); });
                    } else ok();
                }
            } catch (e) { vc.audioUnlocked = false; vcError('<audio> 解锁失败', e); }
        }

        // 那颗「点一下」：她点 = 用户手势，在这里重新解锁两条出声通道
        function vcUnlockFromButton() {
            vcUnlockAudio();
            document.getElementById('vc-unlock').classList.add('hidden');
            setTimeout(vcCheckAudioState, 500);
        }

        // AudioContext 不在 running（iOS：suspended / interrupted）→ 音量读不到、WAV 采不到、WebAudio 放不出：亮按钮
        function vcCheckAudioState() {
            if (vc.phase !== 'dialing' && vc.phase !== 'live') return;
            const st = vc.actx ? vc.actx.state : 'none';
            if (st !== 'running') vcShowUnlock(`声音通道没开（AudioContext: ${st}）——点这里打开`);
        }
        function vcShowUnlock(text) {
            const b = document.getElementById('vc-unlock');
            b.textContent = text;
            b.classList.remove('hidden');
        }

        // 点「通话」：① 先在这次点击里把出声的通道建好（iOS 要手势才放得出声）② 要麦克风 ③ 拿到了才开连接
        async function startVoiceCall() {
            if (vc.phase === 'dialing' || vc.phase === 'live') return;
            vc.errors = [];
            vcUnlockAudio();                     // 同步、在手势里：第一个 await 之前
            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
                showVoiceCallAlert('要用 https 打开才能通话（浏览器只在安全连接下给麦克风）。');
                return;
            }
            if (!vc.actx) {
                showVoiceCallAlert('这个浏览器没有 AudioContext，听不了音量也放不了声音，打不了电话。');
                return;
            }
            vc.phase = 'dialing';
            let stream;
            try {
                stream = await navigator.mediaDevices.getUserMedia({
                    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
                });
            } catch (e) {
                vc.phase = 'idle';
                const name = (e && e.name) || '';
                const raw = `\n原文：${vcErrText(e)}`;
                if (name === 'NotAllowedError' || name === 'SecurityError') {
                    showVoiceCallAlert('麦克风被拒了，打不了电话。到浏览器的网站设置里给这个网站开麦克风，再点一次「通话」。' + raw);
                } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
                    showVoiceCallAlert('没找到麦克风，打不了电话。' + raw);
                } else {
                    showVoiceCallAlert(`麦克风打不开（${name || '不知道为什么'}），打不了电话。` + raw);
                }
                return;
            }
            // iOS：要完麦克风，AudioContext 可能又被挂起 / 打断——再拉一次，拉不起来就在页面上说
            if (vc.actx.state !== 'running') {
                try {        // 不在手势里的 resume() 在 iOS 上可能一直不回：最多等 1 秒
                    await Promise.race([vc.actx.resume(), new Promise(r => setTimeout(r, 1000))]);
                } catch (e) { vcError('拿到麦克风后 AudioContext.resume() 失败', e); }
            }
            vcBeginCall(stream);
        }

        function vcBeginCall(stream) {
            vc.callId++;
            Object.assign(vc, {
                seqOut: 0, lastSeqIn: 0, turn: 0, srvState: '', awaiting: false,
                queue: [], playing: false, curSrc: null, curStop: null, lastPlayEnd: 0, fatalMsg: '',
                micOpen: false, rec: null, startedAt: 0, trace: [],
                ups: [], upN: 0, levelMax: 0, micOpenedAt: 0, deadMicWarned: false, wsClose: null, tap: null,
                autoPause: !!VOICE_CALL.autoPause, paused: null, bargeWait: false, bargeAbove: 0, bargeT: 0, bargeLoudAt: 0, bargeFalse: 0,
                forceListen: false, cutTurn: 0, curItem: null, lastIdx: -1, micMode: '', heHungUp: false, heHangupTimer: null
            });
            vc.stream = stream;
            vc.track = stream.getAudioTracks()[0] || null;
            if (vc.track) {
                vc.track.enabled = false;            // 先关着：服务端说 listening 了再开
                vc.track.addEventListener('ended', () => {
                    if (vc.stream === stream && (vc.phase === 'dialing' || vc.phase === 'live')) vcEndCall('mic_lost', { sendHangup: true });
                });
                // iOS 来电话 / 别的 App 抢麦：track 先 mute（不一定 ended）——页面上说出来
                vc.track.addEventListener('mute', () => { if (vc.stream === stream) vcError('麦克风被系统静音了（track mute：来电 / 别的 App 在用麦？）'); });
                vc.track.addEventListener('unmute', () => { if (vc.stream === stream) vcError('麦克风恢复了（track unmute）'); });
                const st = vc.track.getSettings ? vc.track.getSettings() : {};
                vc.micInfo = `已授权 · ${vc.track.label || '默认麦克风'}${st.sampleRate ? ' · ' + st.sampleRate + 'Hz' : ''}`;
            } else {
                vc.micInfo = '已授权，但拿到的流里没有音轨';
                vcError('getUserMedia 成功了，但 stream 里一条音轨都没有');
            }
            try {
                vc.src = vc.actx.createMediaStreamSource(stream);
                vc.analyser = vc.actx.createAnalyser();
                vc.analyser.fftSize = 1024;
                vc.src.connect(vc.analyser);
                vc.buf = new Float32Array(vc.analyser.fftSize);
            } catch (e) {
                stream.getTracks().forEach(t => t.stop());
                vc.phase = 'idle';
                showVoiceCallAlert('听不了麦克风的音量（AnalyserNode 建不起来），打不了电话。\n原文：' + vcErrText(e));
                return;
            }
            const plan = pickVoiceCallRecorder();
            vc.recKind = plan.kind;
            vc.mime = plan.kind === 'mr' ? plan.mime : 'audio/wav';
            vc.pcmShadow = plan.kind === 'mr';
            vc.recWhy = plan.kind === 'pcm' ? plan.why : '';
            vc.vad = createVoiceVad(plan.kind === 'pcm' ? { maxSegmentMs: VOICE_CALL.wavMaxMs } : undefined);
            vcStartPcmTap();                     // 异步；WAV 那条、以及 MediaRecorder 旁边那份「影子」都靠它

            document.getElementById('vc-lines').innerHTML = '';
            document.getElementById('vc-notice').classList.add('hidden');
            document.getElementById('vc-ended').classList.add('hidden');
            document.getElementById('vc-controls').classList.remove('hidden');
            document.getElementById('vc-timer').textContent = '00:00';
            document.getElementById('voice-call-view').classList.remove('hidden');
            const sendBtn = document.getElementById('chat-send-btn');
            if (sendBtn) sendBtn.disabled = true;      // 同一会话两条流并发会打架，通话中不让发
            vcTrace('dial', { mime: vc.mime, kind: vc.recKind });
            vcCheckAudioState();
            vcDiag();

            let ws;
            try { ws = new WebSocket(voiceCallWsUrl()); }
            catch (e) { vcError('WebSocket 建不起来', e); vcEndCall('connect_failed'); return; }
            vc.ws = ws;
            ws.onmessage = (ev) => { if (vc.ws === ws) vcOnMessage(ev); };
            ws.onclose = (ev) => {
                if (vc.ws !== ws) return;
                vc.wsClose = { code: ev && ev.code, reason: (ev && ev.reason) || '' };
                if (vc.heHungUp) { vc.ws = null; return; }   // 他挂的：服务端发完 bye 就关了，本地把他的话放完再收尾
                // 握手就没过：可能是登录过期被 nginx 挡了（浏览器不给 WebSocket 看状态码），问一句 /auth
                if (vc.phase === 'dialing' && window.appCheckLogin) window.appCheckLogin();
                vcEndCall(vc.phase === 'dialing' ? 'connect_failed' : 'dropped');
            };
            // 浏览器给 WebSocket 的 error 事件不带细节；记一笔，原因看紧接着的断开 code
            ws.onerror = () => { if (vc.ws === ws) vcError('WebSocket 出错（浏览器不给细节，看断开时的 code）'); };
            vcRender();
        }

        function vcSend(obj) {
            if (!vc.ws || vc.ws.readyState !== 1) return false;
            obj.seq = ++vc.seqOut;
            vc.ws.send(JSON.stringify(obj));
            return true;
        }

        function vcOnMessage(ev) {
            let m;
            try { m = JSON.parse(ev.data); } catch (e) { return; }
            if (!m || !(Number(m.seq) > vc.lastSeqIn)) return;     // 旧的 / 重复的：丢
            vc.lastSeqIn = Number(m.seq);
            if (typeof m.turn === 'number') {
                if (m.turn < vc.turn) return;                       // 上一轮的残留：丢
                vc.turn = m.turn;
            }
            if (m.type === 'state') {
                vc.srvState = m.value;
                if (m.value !== 'listening') vc.awaiting = false;
                if (m.value === 'listening') vc.forceListen = false;       // 服务端在听了：「打住」那道临时开麦交回给老闸门
                if (vc.phase === 'dialing' && m.value === 'listening') {
                    vc.phase = 'live';
                    vc.startedAt = Date.now();
                    vc.clockTimer = setInterval(vcTickClock, 1000);
                }
            } else if (m.type === 'stt') {
                vcUpNote(m.empty ? 'STT 空转写' : `STT 认出 ${Array.from(m.text || '').length} 字`);
                if (m.barge && m.empty) {
                    // 插话那段只是应一声 / 咳一下：不显示「没听清」，从停的那句开头接着放
                    vc.bargeWait = false;
                    vcTrace('barge_empty');
                    if (vc.paused) vcResumeHim('stt_empty');
                } else {
                    if (!m.empty && (vc.bargeWait || vc.paused)) {
                        // 她真在说：升级成打断——上一轮剩下的不放了（服务端也停发了，路上的按 turn 丢）
                        vc.bargeWait = false;
                        vc.bargeFalse = 0;
                        vcCutHim('barge', m.turn - 1);
                    }
                    vc.lastIdx = -1;
                    if (m.empty) vcAddLine('note', '没听清，再说一遍');
                    else vcAddLine('me', m.text || '');
                }
            } else if (m.type === 'sentence') {
                if (vc.cutTurn && m.turn <= vc.cutTurn) return;           // 打住之后路上才到的：不要
                const el = vcAddLine('him', m.text || '');
                if (typeof m.idx === 'number' && m.idx > vc.lastIdx) vc.lastIdx = m.idx;
                if (m.audio_error) vcNoteOnLine(el, '这句没出声');
                if (m.b64) {
                    vc.queue.push({ b64: m.b64, el: el, idx: m.idx });
                    vcUpdateMic();                                  // 先关麦（A 开着时不关），再去放
                    vcPlayNext();
                }
            } else if (m.type === 'error') {
                vcError(`服务端报错 ${m.code || '?'}${m.fatal ? '（致命）' : ''}：${m.msg || ''}`);
                if (vc.awaiting) vcUpNote(`服务端 ${m.code || 'error'}`);
                if (m.code === 'tts_down' || m.code === 'tts_auth') {
                    const n = document.getElementById('vc-notice');
                    n.textContent = m.msg || '他的声音出不来，先看文字';
                    n.classList.remove('hidden');
                } else if (m.fatal) {
                    vc.fatalMsg = m.msg || '';
                } else {
                    vcAddLine('note', m.msg || '出了点问题');
                }
                // busy / too_large / bad_message 时服务端状态没变（还在 listening），刚发的那句等于没收：放开麦
                if (!m.fatal && vc.awaiting) vc.awaiting = false;
                // 插话那段被拒了（busy 之类）：别卡在暂停里，接着放
                if (!m.fatal && vc.bargeWait) { vc.bargeWait = false; if (vc.paused) vcResumeHim('barge_rejected', false); }
            } else if (m.type === 'bye') {
                if (m.reason === 'he_hangup') { vcHeHungUp(); return; }
                const reason = m.reason === 'max_duration' ? 'max_duration' : (m.reason === 'hangup' ? 'remote_hangup' : 'fatal');
                vcEndCall(reason);
                return;
            }
            vcUpdateMic();
        }

        // ── 麦克风闸门：只有「服务端在听 + 没在等回话 + 他一句都没在放」才开 ─────────
        // 打断那一轮加了两条：A 开着时他说话麦也开着（vcHeIsOn）；她按了「打住」麦立刻开（forceListen）。
        function vcWantMic() {
            if (vc.phase !== 'live' || vc.awaiting || vc.bargeWait || vc.heHungUp) return false;
            if (vc.srvState === 'listening' && !vc.playing && vc.queue.length === 0 && !vc.paused) return true;
            if (vc.forceListen) return true;
            return vc.autoPause && vcHeIsOn();
        }

        // 他这会儿算不算「在说」：在放 / 有排着的 / 暂停着 / 服务端还在出句子
        function vcHeIsOn() {
            return !!(vc.paused || vc.playing || vc.queue.length > 0 || vc.srvState === 'speaking');
        }

        // ── 打断（§7）────────────────────────────────────────────────────────
        // 「暂停」= 停住正在放的那句、它放回队头；「接着放」从它的**开头**放（句子边界就是接缝，不从句子中间续）。
        // 「打断」= 这一轮剩下的（正在放的 + 排着的 + 路上的）全丢，告诉服务端她听到第几句为止。

        // 她完整听到了第 0…n-1 句：返回 n（停在 / 正在放的那句不算听完）
        function vcPlayedIdx() {
            if (vc.paused) return vc.paused.idx;
            if (vc.curItem) return vc.curItem.idx;
            if (vc.queue.length) return vc.queue[0].idx;
            return vc.lastIdx + 1;
        }

        function vcPauseHim(why) {
            if (vc.paused) return;
            vc.paused = { at: Date.now(), idx: vcPlayedIdx(), why: why };
            vc.bargeLoudAt = vc.paused.at;
            if (vc.curItem) { vc.curItem.__requeue = true; if (vc.curStop) vc.curStop(); }
            vcTrace('pause', { why: why, idx: vc.paused.idx });
            vcRender();
        }

        // countFalse：这次暂停算不算一次「误判」（停了、她却没真说）
        function vcResumeHim(why, countFalse) {
            if (!vc.paused) return;
            vcTrace('resume', { why: why, idx: vc.paused.idx });
            vc.paused = null;
            vc.bargeAbove = 0;
            if (countFalse !== false) {
                vc.bargeFalse++;
                if (vc.autoPause && vc.bargeFalse >= VOICE_CALL.bargeFalseMax) vcAutoPauseOff();
            }
            // 刚才录的那段（应一声 / 回声）不发，换一段新的
            if (vc.micOpen && !vc.bargeWait) { vcDropRecorder(); vc.vad.reset(); vcStartRecorder(); }
            vcUpdateMic();
            vcPlayNext();
        }

        function vcAutoPauseOff() {
            vc.autoPause = false;
            vcTrace('autopause_off', { falses: vc.bargeFalse });
            vcAddLine('note', '自动暂停关了，用按钮');
            const n = document.getElementById('vc-notice');
            n.textContent = `自动暂停关了：连着 ${vc.bargeFalse} 次停下来又没人接着说，多半是把他自己的声音当成你了。他说话时要打断，按左下角「打住」。`;
            n.classList.remove('hidden');
        }

        // 丢掉这一轮剩下的；turn = 被打断的那一轮（默认当前轮）。返回她听到第几句为止
        function vcCutHim(why, turn) {
            const played = vcPlayedIdx();
            vc.cutTurn = Math.max(vc.cutTurn, turn === undefined ? vc.turn : turn);
            vc.paused = null;
            vc.bargeAbove = 0;
            const dropped = vc.queue.slice();
            vc.queue = [];
            if (vc.curItem) { dropped.unshift(vc.curItem); vc.curItem.__cut = true; if (vc.curStop) vc.curStop(); }
            dropped.forEach(it => vcMarkCut(it.el));
            vcTrace('cut', { why: why, played: played, dropped: dropped.length });
            return played;
        }

        // 没念出来的那几句：字留着（她能看到他本来要说什么），划掉、变淡
        function vcMarkCut(el) {
            if (!el || el.dataset.vcCut) return;
            el.dataset.vcCut = '1';
            vcSetLineActive(el, false);
            el.classList.add('line-through', 'opacity-50');
        }

        // B：「打住」——立刻停住他的声音 + 开麦听她说。不靠任何自动判断。
        function vcStopHim() {
            if (vc.phase !== 'live') return;
            const played = vcCutHim('button');
            vcTrace('stop_button', { played: played, mic: vc.micOpen });
            if (vc.heHungUp) { vcEndCall('he_hangup'); return; }
            vc.bargeWait = false;
            vc.forceListen = true;
            vcSend({ type: 'interrupt', played: played });
            vcUpdateMic();
        }

        // 他挂了（bye he_hangup）：他的话放完再收尾；麦先关
        function vcHeHungUp() {
            if (vc.heHungUp) return;
            vc.heHungUp = true;
            vcTrace('he_hangup', { queue: vc.queue.length, playing: vc.playing });
            if (vc.paused) { vc.paused = null; vc.bargeWait = false; }
            vc.heHangupTimer = setTimeout(() => vcEndCall('he_hangup'), VOICE_CALL.heHangupMaxMs);
            vcUpdateMic();
            vcPlayNext();
        }

        // 他说话时麦开着（A）：每一拍判断她是不是出声了。返回 true = 这一拍归这里管
        function vcBargeTick(rms, now, ev) {
            const dt = vc.bargeT ? Math.max(0, now - vc.bargeT) : 0;
            vc.bargeT = now;
            const th = Math.max(VOICE_CALL.bargeMinRms, vc.vad.threshold);
            if (!vc.paused) {
                if (rms >= th) vc.bargeAbove += dt;
                else if (rms < th * 0.7) vc.bargeAbove = 0;
                if (vc.bargeAbove >= VOICE_CALL.bargeMs) { vcPauseHim('auto'); return; }
                // 他放音时麦里零零碎碎的（没压过阈值 0.4 秒）：不发，换段新录音
                if (ev === 'end' || ev === 'discard'
                    || (!vc.vad.speaking && !vc.vad.rising && now - vc.recStartedAt >= VOICE_CALL.idleRestartMs)) {
                    vcDropRecorder(); vcStartRecorder();
                }
                return;
            }
            // 暂停着：她还有没有下文
            if (rms >= vc.vad.threshold * 0.7) vc.bargeLoudAt = now;
            const quiet = now - vc.bargeLoudAt >= VOICE_CALL.silenceMs;
            if (ev === 'end' || ev === 'discard' || (quiet && !vc.vad.speaking)) {
                const follow = vc.bargeLoudAt - vc.paused.at;
                if (ev === 'end' && follow >= VOICE_CALL.bargeFollowMs) {
                    vcTrace('barge_send', { follow: follow });
                    vcFinishSegment({ barge: true, played: vc.paused.idx });   // 真在说：录完发上去，STT 出字才算打断
                } else {
                    vcResumeHim('no_followup');                                 // 应一声 / 咳一下 / 回声：接着放
                }
            }
        }

        function vcUpdateMic() {
            if (!vcWantMic()) {
                if (vc.resumeTimer) { clearTimeout(vc.resumeTimer); vc.resumeTimer = null; }
                if (vc.micOpen) vcCloseMic();
                vcRender();
                return;
            }
            if (vc.micOpen || vc.resumeTimer) { vcRender(); return; }
            // 「打住」要的是立刻开麦；A 开着时他说话本来就开着麦，也不用等
            const wait = vc.forceListen || (vc.autoPause && vcHeIsOn()) ? 0
                : vc.lastPlayEnd ? Math.max(0, VOICE_CALL.resumeAfterPlayMs - (Date.now() - vc.lastPlayEnd)) : 0;
            vc.resumeTimer = setTimeout(() => {
                vc.resumeTimer = null;
                if (vcWantMic()) vcOpenMic();
            }, wait);
            vcRender();
        }

        function vcOpenMic() {
            if (vc.track) vc.track.enabled = true;
            vc.micOpen = true;
            vc.micOpenedAt = Date.now();
            vc.levelMax = 0;
            vc.vad.reset();
            vcStartRecorder();
            vc.tickTimer = setInterval(vcTick, VOICE_CALL.tickMs);
            vcShowLevel(0);                      // 音量条从「闭麦」换成读数（第一拍之前也别还写着闭麦）
            vcTrace('mic_open');
            vcRender();
        }

        function vcCloseMic() {
            vc.micOpen = false;
            if (vc.track) vc.track.enabled = false;
            if (vc.tickTimer) { clearInterval(vc.tickTimer); vc.tickTimer = null; }
            vcDropRecorder();
            vcShowLevel(0);
            vcTrace('mic_close');
        }

        // ── PCM → WAV（没有 / 用不了 MediaRecorder 时的那条路）────────────────────
        // 采样点从 AudioWorklet（攒满 4096 个才往主线程送一次，省 CPU）或 ScriptProcessor 来，
        // 只在「这段在录」的时候存；说完了再降到 16k、拼 WAV。
        const VC_WORKLET_SRC = `class VcTap extends AudioWorkletProcessor {
    constructor() { super(); this.buf = new Float32Array(4096); this.n = 0; }
    process(inputs) {
        const ch = inputs[0] && inputs[0][0];
        if (ch) {
            let off = 0;
            while (off < ch.length) {
                const k = Math.min(ch.length - off, this.buf.length - this.n);
                this.buf.set(ch.subarray(off, off + k), this.n);
                this.n += k; off += k;
                if (this.n === this.buf.length) {
                    this.port.postMessage(this.buf, [this.buf.buffer]);
                    this.buf = new Float32Array(4096); this.n = 0;
                }
            }
        }
        return true;
    }
}
registerProcessor('vc-tap', VcTap);`;

        async function vcStartPcmTap() {
            const myCall = vc.callId, ctx = vc.actx, src = vc.src;
            if (!ctx || !src) return;
            let node = null, how = '';
            try {
                if (ctx.audioWorklet && typeof window.AudioWorkletNode === 'function') {
                    try {
                        if (!vc.workletReady) {
                            const url = URL.createObjectURL(new Blob([VC_WORKLET_SRC], { type: 'application/javascript' }));
                            try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
                            vc.workletReady = true;
                        }
                        node = new AudioWorkletNode(ctx, 'vc-tap', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
                        node.port.onmessage = (ev) => vcPcmIn(ev.data);
                        how = 'AudioWorklet';
                    } catch (e) {
                        vcError('AudioWorklet 起不来，换 ScriptProcessor', e);
                        node = null;
                    }
                }
                if (!node) {
                    if (typeof ctx.createScriptProcessor !== 'function') throw new Error('也没有 ScriptProcessor');
                    node = ctx.createScriptProcessor(4096, 1, 1);
                    node.onaudioprocess = (ev) => vcPcmIn(new Float32Array(ev.inputBuffer.getChannelData(0)));
                    how = 'ScriptProcessor';
                }
                if (myCall !== vc.callId) { try { node.disconnect(); } catch (e) {} return; }
                const sink = ctx.createGain();       // 接到 destination 才会被拉着跑；音量 0，不出声
                sink.gain.value = 0;
                src.connect(node);
                node.connect(sink);
                sink.connect(ctx.destination);
                vc.tap = { node: node, sink: sink, how: how, rate: ctx.sampleRate };
                vcTrace('tap', { how: how, rate: ctx.sampleRate });
                // 采样比麦先开晚接上：正在录的那段 MediaRecorder 现在补挂影子（不然第一句它交白卷就没得补）
                const r = vc.rec;
                if (r && !r.__pcm && vc.pcmShadow && !r.__shadow) { r.__shadow = createPcmRecorder(); r.__shadow.start(); }
            } catch (e) {
                if (myCall !== vc.callId) return;
                vcError('采不了 PCM（WAV 那条路断了）', e);
                if (vc.recKind === 'pcm') vcEndCall('rec_failed', { sendHangup: true });
                else vc.pcmShadow = false;
            }
            vcDiag();
        }

        function vcStopPcmTap() {
            const t = vc.tap;
            vc.tap = null;
            if (!t) return;
            try { vc.src && vc.src.disconnect(t.node); } catch (e) {}
            try { t.node.disconnect(); } catch (e) {}
            try { t.sink.disconnect(); } catch (e) {}
            if (t.node.port) t.node.port.onmessage = null;
            t.node.onaudioprocess = null;
        }

        function vcPcmIn(f32) {
            const r = vc.rec;
            if (!r) return;
            if (r.__pcm) r.push(f32);
            else if (r.__shadow) r.__shadow.push(f32);
        }

        // 长得像 MediaRecorder 的 PCM 录音机（start / stop / ondataavailable / onstop / state / mimeType），后面的代码不用分两套
        function createPcmRecorder() {
            const rate = (vc.tap && vc.tap.rate) || (vc.actx && vc.actx.sampleRate) || 48000;
            const maxFrames = Math.ceil(rate * VOICE_CALL.wavMaxMs / 1000);
            const rec = { __pcm: true, mimeType: 'audio/wav', state: 'inactive', chunks: [], frames: 0, ondataavailable: null, onstop: null, onerror: null };
            rec.push = (f32) => {
                if (rec.state !== 'recording' || rec.frames >= maxFrames) return;
                rec.chunks.push(f32);
                rec.frames += f32.length;
            };
            rec.start = () => { rec.state = 'recording'; };
            rec.stop = () => {
                if (rec.state === 'inactive') return;
                rec.state = 'inactive';
                const chunks = rec.chunks;
                rec.chunks = [];
                setTimeout(() => {
                    // 扔掉的那段不拼（省 CPU）
                    const blob = rec.__drop ? null : vcEncodeWav(chunks, rate, VOICE_CALL.wavRate);
                    if (blob && rec.ondataavailable) rec.ondataavailable({ data: blob });
                    if (rec.onstop) rec.onstop();
                }, 0);
            };
            rec.wav = () => vcEncodeWav(rec.chunks, rate, VOICE_CALL.wavRate);   // 影子那份：不 stop，直接拿
            return rec;
        }

        // Float32 块 → 16bit 单声道 WAV；降采样按区间取平均（顺带滤掉一点高频）
        function vcEncodeWav(chunks, inRate, outRate) {
            if (!(inRate > outRate)) outRate = inRate;
            let n = 0;
            for (const c of chunks) n += c.length;
            const ratio = inRate / outRate;
            const outLen = Math.floor(n / ratio);
            const view = new DataView(new ArrayBuffer(44 + outLen * 2));
            const str = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };
            str(0, 'RIFF'); view.setUint32(4, 36 + outLen * 2, true); str(8, 'WAVE');
            str(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
            view.setUint32(24, outRate, true); view.setUint32(28, outRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
            str(36, 'data'); view.setUint32(40, outLen * 2, true);
            let ci = 0, co = 0, pos = 0;
            for (let i = 0; i < outLen; i++) {
                const end = Math.floor((i + 1) * ratio);
                let sum = 0, cnt = 0;
                while (pos < end && ci < chunks.length) {
                    if (co >= chunks[ci].length) { ci++; co = 0; continue; }
                    sum += chunks[ci][co++]; pos++; cnt++;
                }
                let s = cnt ? sum / cnt : 0;
                s = s > 1 ? 1 : (s < -1 ? -1 : s);
                view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
            }
            return new Blob([view], { type: 'audio/wav' });
        }

        // MediaRecorder 不行了 → 这通电话剩下的都走 WAV
        function vcSwitchToPcm(why) {
            if (vc.recKind === 'pcm') return;
            vc.recKind = 'pcm';
            vc.mime = 'audio/wav';
            vc.recWhy = why;
            vc.pcmShadow = false;
            vc.vad = createVoiceVad({ maxSegmentMs: VOICE_CALL.wavMaxMs });
            vcError(`录音改走 WAV：${why}`);
            if (!vc.tap) vcStartPcmTap();
        }

        function vcStartRecorder() {
            let rec = null;
            if (vc.recKind === 'mr') {
                try { rec = new MediaRecorder(vc.stream, vc.mime ? { mimeType: vc.mime } : undefined); }
                catch (e) {
                    vcError(`new MediaRecorder(${vc.mime || '不指定格式'}) 失败`, e);
                    try { rec = new MediaRecorder(vc.stream); vc.mime = ''; }
                    catch (e2) { vcError('new MediaRecorder() 也失败', e2); rec = null; vcSwitchToPcm('MediaRecorder 起不来'); }
                }
            }
            if (!rec) rec = createPcmRecorder();
            const chunks = [];
            rec.__chunks = chunks;
            rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
            rec.onstop = () => { vcOnRecorderStop(rec, chunks); };
            if (!rec.__pcm) rec.onerror = (ev) => vcError('MediaRecorder 出错', (ev && ev.error) || ev);
            try { rec.start(); }
            catch (e) {
                vcError('MediaRecorder.start() 失败', e);
                vcSwitchToPcm('MediaRecorder.start() 失败');
                rec = createPcmRecorder();
                rec.__chunks = chunks;
                rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
                rec.onstop = () => { vcOnRecorderStop(rec, chunks); };
                rec.start();
            }
            if (!rec.__pcm && vc.pcmShadow && vc.tap) {
                rec.__shadow = createPcmRecorder();
                rec.__shadow.start();
            }
            vc.rec = rec;
            vc.recStartedAt = Date.now();
        }

        // 扔掉当前这段录音（不发）
        function vcDropRecorder() {
            const r = vc.rec;
            vc.rec = null;
            if (!r) return;
            r.__drop = true;
            if (r.__shadow) { r.__shadow.chunks = []; r.__shadow.state = 'inactive'; }
            try { if (r.state !== 'inactive') r.stop(); } catch (e) {}
        }

        // 她说完了：这段录音收尾、发出去；从这一刻到服务端回 thinking，麦关着
        // opts.barge：这段是她在他说话时插进来的（他暂停着）——发上去等 STT，出字才算打断，空的就接着放
        function vcFinishSegment(opts) {
            const r = vc.rec;
            vc.rec = null;
            if (!r) return;
            r.__send = true;
            r.__ms = Date.now() - vc.recStartedAt;
            // 影子那份先拍下来（之后不再往里存）
            if (r.__shadow) { r.__shadowWav = r.__shadow.frames ? r.__shadow.wav() : null; r.__shadow.state = 'inactive'; r.__shadow.chunks = []; }
            if (opts && opts.barge) { r.__barge = true; r.__played = opts.played; vc.bargeWait = true; }
            else { vc.awaiting = true; vc.forceListen = false; }
            vcTrace('speech_end', { ms: r.__ms, barge: !!(opts && opts.barge) });
            try { r.stop(); }
            catch (e) { vcError('录音收尾（stop）失败', e); vcOnRecorderStop(r, r.__chunks || [], 'stop-threw'); }
            // MediaRecorder 说 stop 了却一直不回 onstop（有的浏览器会这样）：别干等
            if (!r.__pcm) r.__stopTimer = setTimeout(() => vcOnRecorderStop(r, r.__chunks || [], 'timeout'), VOICE_CALL.stopTimeoutMs);
            vcUpdateMic();
        }

        async function vcOnRecorderStop(rec, chunks, how) {
            if (rec.__drop || !rec.__send || rec.__handled) return;
            rec.__handled = true;
            if (rec.__stopTimer) { clearTimeout(rec.__stopTimer); rec.__stopTimer = null; }
            const myCall = vc.callId;
            let type = rec.mimeType || vc.mime || (rec.__pcm ? 'audio/wav' : 'audio/webm');
            let blob = new Blob(chunks, { type: type });
            let via = rec.__pcm ? `WAV（${(vc.tap && vc.tap.how) || '?'}）` : 'MediaRecorder';
            if (!rec.__pcm) {
                if (how === 'timeout') vcError(`MediaRecorder stop 之后 ${VOICE_CALL.stopTimeoutMs}ms 没回 onstop`);
                if (!blob.size) {
                    vcError(`MediaRecorder 这一段是 0 字节（ondataavailable 没给数据，格式 ${type}）`);
                    if (rec.__shadowWav && rec.__shadowWav.size > 44) {
                        blob = rec.__shadowWav; type = 'audio/wav'; via = `WAV（${(vc.tap && vc.tap.how) || '?'}，替 MediaRecorder 补上这句）`;
                    }
                    vcSwitchToPcm('MediaRecorder 录出 0 字节');
                } else if (vc.pcmShadow) {
                    // 证明录得出来了：影子收掉，别白占 CPU
                    vc.pcmShadow = false;
                    if (vc.recKind === 'mr') vcStopPcmTap();
                }
            }
            let b64 = '';
            if (blob.size) {
                b64 = await new Promise((resolve) => {
                    const fr = new FileReader();
                    fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
                    fr.onerror = () => { vcError('读录音（FileReader）失败', fr.error); resolve(''); };
                    fr.readAsDataURL(blob);
                });
            }
            if (myCall !== vc.callId || vc.phase !== 'live') return;
            const msg = { type: 'audio', mime: type, ms: rec.__ms, b64: b64 };
            // 插话那段：带上「插话」和「她听到第几句为止」；这期间她按了「打住」就当普通一句发（服务端已经停了）
            if (rec.__barge && vc.bargeWait) { msg.barge = true; msg.played = rec.__played; }
            else if (rec.__barge) { vc.awaiting = true; vc.forceListen = false; vcUpdateMic(); }
            const sent = b64 ? vcSend(msg) : false;
            vcTrace(sent ? 'sent' : 'send_failed', { bytes: blob.size, ms: rec.__ms, mime: type, via: via, barge: !!msg.barge });
            vcUpLine(blob.size, type, rec.__ms, via, sent ? (msg.barge ? '已发（插话）' : '已发') : (b64 ? '没发出去（连接不在）' : '没录上，没发'));
            if (!sent) {
                if (rec.__barge) {
                    vc.bargeWait = false;
                    if (vc.paused) vcResumeHim('barge_unsent', false);
                    return;
                }
                if (!b64) vcAddLine('note', '这句没录上（0 字节），再说一遍');
                vc.awaiting = false;
                vcUpdateMic();
            }
        }

        // 每次上行一行：第几句、多少字节、什么格式、录了多久、走的哪条
        function vcUpLine(bytes, mime, ms, via, result) {
            vc.upN++;
            vc.ups.push({ n: vc.upN, text: `#${vc.upN} ${bytes.toLocaleString()} 字节 · ${mime} · ${((ms || 0) / 1000).toFixed(1)} 秒 · ${via} → ${result}` });
            if (vc.ups.length > 3) vc.ups.shift();
            vcDiag();
        }
        function vcUpNote(text) {
            const last = vc.ups[vc.ups.length - 1];
            if (!last || last.noted) return;
            last.noted = true;
            last.text += ` → ${text}`;
            vcDiag();
        }

        function vcReadRms() {
            const a = vc.analyser, buf = vc.buf;
            if (a.getFloatTimeDomainData) {
                a.getFloatTimeDomainData(buf);
            } else {
                const b = new Uint8Array(buf.length);
                a.getByteTimeDomainData(b);
                for (let i = 0; i < b.length; i++) buf[i] = (b[i] - 128) / 128;
            }
            let s = 0;
            for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
            return Math.sqrt(s / buf.length);
        }

        function vcTick() {
            if (!vc.micOpen || !vc.analyser || !vc.rec) return;
            const rms = vcReadRms();
            vcShowLevel(rms);
            const now = Date.now();
            // 真麦克风总有一点底噪；读数一直是精确的 0 = 声音根本没进到这条管子（iOS 上多半是 AudioContext 没在跑）
            if (rms > vc.levelMax) vc.levelMax = rms;
            if (!vc.deadMicWarned && vc.levelMax === 0 && now - vc.micOpenedAt >= VOICE_CALL.deadMicMs) {
                vc.deadMicWarned = true;
                vcError(`麦克风开了 ${Math.round(VOICE_CALL.deadMicMs / 1000)} 秒，音量读数一直是 0——声音没进来（AudioContext: ${vc.actx ? vc.actx.state : 'none'}，track: ${vc.track ? (vc.track.muted ? 'muted' : vc.track.readyState) : 'none'}）`);
                vcCheckAudioState();
            }
            const ev = vc.vad.feed(rms, now);
            // A：他在说（或暂停着）时这一拍归打断那边管；她按了「打住」就走下面的老路（录完就发）
            const mode = vc.autoPause && !vc.forceListen && vcHeIsOn() ? 'barge' : 'listen';
            const was = vc.micMode;
            vc.micMode = mode;
            if (mode === 'barge') { vcBargeTick(rms, now, ev); return; }
            vc.bargeT = 0; vc.bargeAbove = 0;
            if (was === 'barge' && !vc.vad.speaking) {
                // 他刚说完、换回「录完就发」：他说话那段录音（回声消除后的残留）不发，从这一拍起录新的
                vc.vad.reset(); vcDropRecorder(); vcStartRecorder();
                return;
            }
            if (ev === 'start') {
                vcTrace('speech_start');
                vcRender();
            } else if (ev === 'end') {
                vcFinishSegment();
            } else if (ev === 'discard') {
                vcTrace('speech_discard');
                vcDropRecorder();
                vcStartRecorder();
                vcRender();
            } else if (!vc.vad.speaking && !vc.vad.rising && now - vc.recStartedAt >= VOICE_CALL.idleRestartMs) {
                vcDropRecorder();
                vcStartRecorder();
            }
        }

        // ── 放他的声音：按到达顺序一句接一句（服务端已经按 idx 排好了）────────────
        async function vcPlayNext() {
            if (vc.playing || !vc.queue.length || vc.phase !== 'live' || vc.paused) {
                // 他挂了、他的话也放完了：收尾
                if (vc.heHungUp && !vc.playing && !vc.queue.length && vc.phase === 'live') { vcEndCall('he_hangup'); return; }
                vcUpdateMic();
                return;
            }
            vc.playing = true;
            const myCall = vc.callId;
            const item = vc.queue.shift();
            vc.curItem = item;
            vcSetLineActive(item.el, true);
            vcTrace('play_start', { idx: item.idx, mic: vc.micOpen });
            vcRender();
            let u8 = null;
            try {
                const bin = atob(item.b64);
                u8 = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
            } catch (e) { vcError('他这句的音频解不开（base64）', e); }
            // 先走那个解锁过的 <audio>（整通复用一个）；它放不出来，退回 WebAudio；都不行才说「放不出来」
            let played = false;
            if (u8 && vc.audioEl) {
                try { await vcPlayOnElement(u8, myCall); played = true; vc.playVia = '<audio>'; }
                catch (e) { if (myCall !== vc.callId) return; vcError('<audio> 放不出来，换 WebAudio', e); }
            }
            if (!played && u8 && myCall === vc.callId) {
                try { await vcPlayOnWebAudio(u8, myCall); played = true; vc.playVia = 'WebAudio'; }
                catch (e) {
                    if (myCall !== vc.callId) return;
                    vcError('WebAudio 也放不出来', e);
                    vcShowUnlock('他的声音被浏览器挡住了——点这里放出来');
                }
            }
            if (myCall !== vc.callId) return;
            if (vc.curItem === item) vc.curItem = null;
            if (item.__requeue && !item.__cut) {
                // 暂停：这句放回队头，接着放时从它的开头放
                item.__requeue = false;
                vc.queue.unshift(item);
            } else if (!played) vcNoteOnLine(item.el, '这句放不出来');
            vcDiag();
            vcSetLineActive(item.el, false);
            vc.curSrc = null;
            vc.curStop = null;
            vc.playing = false;
            vc.lastPlayEnd = Date.now();
            vcTrace('play_end', { idx: item.idx, via: played ? vc.playVia : 'none', cut: item.__cut ? 'cut' : (vc.queue[0] === item ? 'pause' : '') });
            vcPlayNext();
        }

        // 用那一个 <audio> 放一句。没开始放就失败 → reject（外面退回 WebAudio）；开始放了以后的问题 → 记一笔、当放完
        function vcPlayOnElement(u8, myCall) {
            return new Promise((resolve, reject) => {
                const a = vc.audioEl;
                const url = URL.createObjectURL(new Blob([u8], { type: 'audio/mpeg' }));
                let started = false, done = false, guard = null;
                const finish = (err) => {
                    if (done) return;
                    done = true;
                    clearTimeout(guard);
                    a.onended = null; a.onerror = null; a.onplaying = null; a.onloadedmetadata = null;
                    URL.revokeObjectURL(url);
                    if (vc.curStop === stop) vc.curStop = null;
                    if (err && !started) reject(err);
                    else { if (err) vcError('<audio> 放到一半出问题', err); resolve(); }
                };
                const stop = () => { try { a.pause(); } catch (e) {} finish(); };
                const arm = (ms) => { clearTimeout(guard); guard = setTimeout(() => finish(new Error(`放了 ${Math.round(ms / 1000)} 秒还没等到 ended`)), ms); };
                a.onended = () => finish();
                a.onerror = () => finish(new Error(`MediaError ${a.error ? a.error.code : '?'} ${(a.error && a.error.message) || ''}`.trim()));
                a.onplaying = () => { started = true; };
                a.onloadedmetadata = () => { if (isFinite(a.duration) && a.duration > 0) arm(a.duration * 1000 + 4000); };
                vc.curStop = stop;
                arm(60000);
                a.src = url;
                let p;
                try { p = a.play(); } catch (e) { finish(e); return; }
                if (p && typeof p.then === 'function') p.then(() => { started = true; }, (e) => finish(e));
                else started = true;
                if (myCall !== vc.callId) stop();
            });
        }

        async function vcPlayOnWebAudio(u8, myCall) {
            const ctx = vc.actx;
            if (!ctx) throw new Error('没有 AudioContext');
            if (ctx.state !== 'running') {
                await Promise.race([ctx.resume(), new Promise(r => setTimeout(r, 800))]);
                if (ctx.state !== 'running') throw new Error(`AudioContext 是 ${ctx.state}，放不出声`);
            }
            const audio = await ctx.decodeAudioData(u8.slice(0).buffer);
            if (myCall !== vc.callId) return;
            if (vc.curItem && (vc.curItem.__requeue || vc.curItem.__cut)) return;     // 解码那会儿被暂停 / 打住了：不放
            await new Promise((resolve) => {
                const src = ctx.createBufferSource();
                src.buffer = audio;
                src.connect(ctx.destination);
                src.onended = resolve;
                vc.curSrc = src;
                vc.curStop = () => { try { src.stop(); } catch (e) {} resolve(); };
                src.start();
            });
        }

        // ── 结束 ──────────────────────────────────────────────────────────────
        const VC_END_TEXT = {
            connect_failed: '打不通（语音服务没开）',
            dropped: '服务断了（跟语音服务的连接断开了，不是麦克风的事）',
            max_duration: '通话满 30 分钟了，先挂了',
            mic_lost: '麦克风断了（系统把麦克风收走了：来电 / 别的 App / 拔了耳机？），电话先挂了',
            rec_failed: '这个浏览器录不了音，电话先挂了',
            remote_hangup: '电话挂了',
            he_hangup: '他挂了电话',
            fatal: '出错了，电话先挂了'
        };

        function vcTeardown(sendHangup) {
            if (sendHangup) vcSend({ type: 'hangup' });
            if (vc.tickTimer) { clearInterval(vc.tickTimer); vc.tickTimer = null; }
            if (vc.resumeTimer) { clearTimeout(vc.resumeTimer); vc.resumeTimer = null; }
            if (vc.clockTimer) { clearInterval(vc.clockTimer); vc.clockTimer = null; }
            if (vc.heHangupTimer) { clearTimeout(vc.heHangupTimer); vc.heHangupTimer = null; }
            vc.paused = null; vc.bargeWait = false; vc.forceListen = false; vc.curItem = null;
            vc.micOpen = false;
            vcDropRecorder();
            vcStopPcmTap();
            if (vc.stream) vc.stream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
            try { if (vc.src) vc.src.disconnect(); } catch (e) {}
            try { if (vc.curStop) vc.curStop(); } catch (e) {}
            try { if (vc.curSrc) vc.curSrc.stop(); } catch (e) {}
            vc.stream = null; vc.track = null; vc.src = null; vc.analyser = null;
            vc.curSrc = null; vc.curStop = null; vc.queue = []; vc.playing = false;
            document.getElementById('vc-unlock').classList.add('hidden');
            const ws = vc.ws;
            vc.ws = null;
            if (ws) { try { ws.close(); } catch (e) {} }
            vc.callId++;                         // 还在路上的解码 / 播放 / 录音回调认出自己过期了，自己停
            const sendBtn = document.getElementById('chat-send-btn');
            if (sendBtn) sendBtn.disabled = false;
            vcShowLevel(0);
        }

        function vcEndCall(reason, opts) {
            if (vc.phase !== 'dialing' && vc.phase !== 'live') return;
            const o = opts || {};
            vcTrace('end', { reason: reason });
            vcTeardown(reason === 'hangup' || o.sendHangup);
            vc.phase = 'ended';
            if (reason === 'hangup') { closeVoiceCallView(); return; }
            let text = (reason === 'fatal' && vc.fatalMsg) || VC_END_TEXT[reason] || VC_END_TEXT.fatal;
            if ((reason === 'dropped' || reason === 'connect_failed') && vc.wsClose) {
                text += `\n连接断开 code ${vc.wsClose.code}${vc.wsClose.reason ? '：' + vc.wsClose.reason : ''}`;
            }
            if (reason !== 'remote_hangup' && reason !== 'max_duration' && reason !== 'he_hangup') vcError(`通话结束：${reason}`);
            if (reason === 'he_hangup') vcAddLine('note', '他挂了电话');
            document.getElementById('vc-ended-text').textContent = text;
            document.getElementById('vc-ended').classList.remove('hidden');
            document.getElementById('vc-controls').classList.add('hidden');
            vcRender();
        }

        function hangupVoiceCall() {
            if (vc.phase === 'dialing' || vc.phase === 'live') vcEndCall('hangup');
            else closeVoiceCallView();
        }

        // 关掉通话页回聊天区；通话里有过来回就重拉一次历史（通话写进的是网关会话，聊天记录里要看得到）
        function closeVoiceCallView() {
            if (vc.phase === 'dialing' || vc.phase === 'live') { vcEndCall('hangup'); return; }
            document.getElementById('voice-call-view').classList.add('hidden');
            const hadTurns = vc.turn > 0;
            vc.phase = 'idle';
            if (hadTurns) loadGatewayHistory({ toBottom: true });
        }

        function voiceCallRedial() {
            document.getElementById('voice-call-view').classList.add('hidden');
            vc.phase = 'idle';
            startVoiceCall();
        }

        // ── 画面 ──────────────────────────────────────────────────────────────
        function vcAddLine(kind, text) {
            const box = document.getElementById('vc-lines');
            const row = document.createElement('div');
            row.dataset.vcLine = kind;
            if (kind === 'me') {
                row.className = 'self-end max-w-[80%] px-4 py-2.5 rounded-2xl rounded-tr-none bg-stone-800 text-white text-sm leading-relaxed shadow-sm mt-2';
            } else if (kind === 'him') {
                row.className = 'self-start max-w-[85%] text-sm leading-relaxed text-stone-500';
            } else {
                row.className = 'self-center text-mini text-stone-400';
            }
            row.textContent = text;
            box.appendChild(row);
            box.scrollTop = box.scrollHeight;
            return row;
        }

        function vcNoteOnLine(el, text) {
            if (!el) return;
            const s = document.createElement('span');
            s.className = 'ml-1.5 text-tiny text-stone-400';
            s.dataset.vcNote = '1';
            s.textContent = text;
            el.appendChild(s);
        }

        function vcSetLineActive(el, on) {
            if (!el) return;
            el.classList.toggle('text-stone-800', on);
            el.classList.toggle('text-stone-500', !on);
            el.dataset.playing = on ? '1' : '';
        }

        // 音量条：0~0.15 的 RMS 铺满一条；竖线是这会儿的开口阈值；过了阈值变绿
        const VC_LEVEL_FULL = 0.15;
        function vcShowLevel(rms) {
            const el = document.getElementById('vc-mic-level');
            if (el) el.style.transform = `scale(${(1 + Math.min(0.5, (rms || 0) * 6)).toFixed(3)})`;
            const bar = document.getElementById('vc-level-bar');
            const mark = document.getElementById('vc-level-mark');
            const num = document.getElementById('vc-level-num');
            if (!bar) return;
            const th = vc.vad ? vc.vad.threshold : VOICE_CALL.minRms;
            const pct = v => Math.min(100, (v || 0) / VC_LEVEL_FULL * 100).toFixed(1) + '%';
            bar.style.width = pct(rms);
            mark.style.left = pct(th);
            const over = vc.micOpen && rms >= th;
            bar.classList.toggle('bg-emerald-500', over);
            bar.classList.toggle('bg-stone-400', !over);
            num.textContent = vc.micOpen ? `${(rms || 0).toFixed(3)} / 阈 ${th.toFixed(3)}` : '闭麦';
        }

        // 诊断条（#vc-diag）：每一行都是「它这会儿真实的样子」
        function vcDiag() {
            const set = (id, t) => { const el = document.getElementById(id); if (el) el.textContent = t; };
            set('vc-diag-mic', `麦克风：${vc.micInfo || '还没要'}`);
            let rec;
            if (vc.recKind === 'pcm') {
                rec = `录音：WAV ${VOICE_CALL.wavRate / 1000}k 单声道（${vc.tap ? vc.tap.how + ' @' + vc.tap.rate + 'Hz' : '采样还没接上'}）${vc.recWhy ? '——' + vc.recWhy : ''}`;
            } else {
                rec = `录音：MediaRecorder ${vc.mime || '（不指定格式，浏览器自己挑）'}${vc.pcmShadow ? (vc.tap ? ' ＋ WAV 影子（' + vc.tap.how + '）' : ' ＋ WAV 影子（还没接上）') : ''}`;
            }
            set('vc-diag-rec', rec);
            const st = vc.actx ? vc.actx.state : '没有';
            const el = vc.audioUnlocked === true ? '已解锁' : (vc.audioUnlocked === false ? '解锁失败' : '解锁中');
            set('vc-diag-out', `出声：AudioContext ${st}${vc.actx ? ' @' + vc.actx.sampleRate + 'Hz' : ''} · <audio> ${el}${vc.playVia ? ' · 上一句走 ' + vc.playVia : ''}`);
            set('vc-diag-up', vc.ups.length ? '上行：' + vc.ups.map(u => u.text).join('\n　　　') : '上行：还没发过');
            const up = document.getElementById('vc-diag-up');
            if (up) up.classList.add('whitespace-pre-line');
            const err = document.getElementById('vc-diag-err');
            if (err) {
                err.textContent = vc.errors.map(e => '⚠ ' + e).join('\n');
                err.classList.toggle('hidden', !vc.errors.length);
            }
        }

        function vcTickClock() {
            if (!vc.startedAt) return;
            const s = Math.floor((Date.now() - vc.startedAt) / 1000);
            document.getElementById('vc-timer').textContent =
                String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
        }

        function vcRender() {
            const status = document.getElementById('vc-status');
            const mic = document.getElementById('vc-mic');
            const micText = document.getElementById('vc-mic-text');
            if (!status || !mic) return;
            const speech = vc.micOpen && vc.vad && vc.vad.speaking;
            let s;
            const heOn = vcHeIsOn();
            if (vc.phase === 'dialing') s = '拨号中…';
            else if (vc.phase === 'ended') s = '已挂断';
            else if (vc.heHungUp) s = '他要挂了，在说最后几句';
            else if (vc.bargeWait) s = '他停下来了，在听你说的是什么…';
            else if (vc.paused) s = '他停下来了，在听你说';
            else if (heOn && vc.micOpen) s = '他说话中（你一出声他就停）';
            else if (heOn) s = '他说话中（已闭麦）';
            else if (vc.awaiting) s = '在发…';
            else if (vc.srvState === 'thinking') s = '他在想…（已闭麦）';
            else s = '在听…';
            status.textContent = s;
            mic.dataset.mic = vc.micOpen ? (speech ? 'speech' : 'on') : 'off';
            mic.classList.toggle('bg-stone-800', vc.micOpen);
            mic.classList.toggle('text-white', vc.micOpen);
            mic.classList.toggle('bg-stone-200', !vc.micOpen);
            mic.classList.toggle('text-stone-400', !vc.micOpen);
            // 「打住」：他在说 / 暂停着 / 等插话结果时亮（invisible 而不是 hidden：亮不亮挂断键都不挪位置）
            const stopOn = vc.phase === 'live' && (heOn || vc.bargeWait);
            const stop = document.getElementById('vc-stop');
            if (stop) {
                stop.disabled = !stopOn;
                stop.classList.toggle('invisible', !stopOn);
                const st = document.getElementById('vc-stop-text');
                if (st) st.classList.toggle('invisible', !stopOn);
            }
            let t;
            if (vc.micOpen && heOn && !vc.paused && !vc.forceListen) t = '麦开着：你一出声他就停';
            else if (vc.micOpen) t = speech ? '在听你说…' : '麦克风开着，说完停一下就发';
            else if (vc.phase !== 'live') t = '麦克风关着';
            else if (s === '他说话中（已闭麦）') t = '他在说，麦先关着';
            else if (s === '在发…') t = '在发你这句，麦先关着';
            else if (s === '他在想…（已闭麦）') t = '他在想，麦先关着';
            else t = '马上开麦…';
            micText.textContent = t;
            vcDiag();
        }

        // 给自验用的快照（只有状态和时间，没有对话内容）
        function voiceCallDebug() {
            return {
                phase: vc.phase, srvState: vc.srvState, micOpen: vc.micOpen, awaiting: vc.awaiting,
                playing: vc.playing, queue: vc.queue.length, turn: vc.turn, mime: vc.mime,
                recKind: vc.recKind, pcmShadow: vc.pcmShadow, tap: vc.tap ? vc.tap.how : null,
                actxState: vc.actx ? vc.actx.state : null, audioUnlocked: vc.audioUnlocked, playVia: vc.playVia,
                errors: vc.errors.slice(), ups: vc.ups.map(u => u.text),
                trackEnabled: vc.track ? vc.track.enabled : null,
                recState: vc.rec ? vc.rec.state : null,
                autoPause: vc.autoPause, paused: vc.paused ? { idx: vc.paused.idx, why: vc.paused.why } : null,
                bargeWait: vc.bargeWait, bargeFalse: vc.bargeFalse, forceListen: vc.forceListen, cutTurn: vc.cutTurn,
                heHungUp: vc.heHungUp, curIdx: vc.curItem ? vc.curItem.idx : null, queueIdx: vc.queue.map(q => q.idx),
                trace: vc.trace.slice()
            };
        }

