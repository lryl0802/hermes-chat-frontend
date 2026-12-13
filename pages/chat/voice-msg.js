        // ╔══ 块：R10 · 主房间 · 单条语音 ════════════════════════════════════════════════════
        // ║ 管什么：麦克风 ↔「按住 说话」、录音（各种浏览器的退路）、上滑取消、转文字、进发送队列、录音浮层。
        // ║ 入口：输入栏麦克风 #chat-mic-btn → toggleVoiceMsgMode；按住 #vm-hold。
        // ║ 依赖：公共件 P4 语音条；R5 发送队列；后端 /voice-call?op=message。
        // ╚══════════════════════════════════════════════════════════════════════════════════
        // ── 单条语音（她按住说一句，发给他）──────────────────────────────────────
        //
        // 微信那样：点麦克风 → 输入框换成「按住 说话」；按住录、松手发、上滑取消；最长 60 秒，到点自动发。
        // 松手之后：整段音频 POST 给语音服务（VOICE_MSG.url，Node 8650 那个，见 voice-call/message.js）
        //   → 落盘 /var/lib/app-uploads/<时间>-<随机>-voicemsg.<ext> + ElevenLabs STT（language_code 钉死 zho）
        //   → 回文字和路径 → 这条照普通消息那条队列发进她**当前那条会话**：正文 = 「转写的字 + 一行 [语音: 路径]」。
        //   他收到的是字；她这边从那一行就地出播放条（第 24 轮那个），字摆在播放条下面。
        // 录音跟通话同一套（别再返工一轮 iPhone）：格式按 VC_MIME_ORDER 挑（mp4 打头）；
        //   旁边一直用 AudioWorklet / ScriptProcessor 攒一份 PCM —— MediaRecorder 没有 / 起不来 / 交白卷（0 字节）/
        //   stop 了不回 onstop，就把这份拼成 16k WAV 发；坏过一次，这一页后面都直接走 WAV。
        // 页面不许哑着：按住时那块浮层上有秒数、音量条、录音方式、异常原文；出了错原文进气泡 / 提示框。
        const VOICE_MSG = {
            url: '/voice-call?op=message',   // 走现成的 nginx `location = /voice-call`（不改 nginx）；自验会整个换掉
            maxMs: 60000,              // 最长 60 秒，到了自动发
            warnLastMs: 10000,         // 最后 10 秒提示「还能说 N 秒」
            minMs: 700,                // 短于这个当手滑：「说话时间太短」，不发
            cancelDy: 60,              // 手指往上滑过这么多 px = 松开取消
            recorder: 'auto',          // 'auto' | 'wav'（直接走 PCM→WAV，自验用）
            wavRate: 16000,
            stopTimeoutMs: 3000,       // MediaRecorder.stop() 之后这么久不回 onstop：当它坏了，用 WAV 那份
            deadMicMs: 2000,           // 按住这么久音量读数一直是 0：浮层上明说「声音没进来」
            sttTimeoutMs: 45000        // 上传 + 转写最多等这么久
        };

        const VM_MIC_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v3"/><path d="M8.5 21h7"/></svg>';
        const VM_KEYBOARD_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6.5 10h1M10.5 10h1M14.5 10h1M18 10h-.5M7 14h10"/></svg>';

        const vm = {
            mode: 'text',          // 'text' | 'voice'（输入栏现在是打字还是「按住 说话」）
            phase: 'idle',         // idle | opening（等麦克风）| recording | finishing
            holdId: 0,
            pointerId: null, startY: 0, cancel: false, released: false,
            actx: null, workletReady: false,
            stream: null, track: null, src: null, analyser: null, buf: null, tap: null,
            pcm: [], pcmFrames: 0,
            rec: null, chunks: [], kind: '', mime: '', why: '',
            mrBroken: '',          // MediaRecorder 在这一页上坏过的原因：之后直接走 WAV
            startedAt: 0, timer: null, levelMax: 0, deadWarned: false,
            micInfo: '', errors: [],
            last: null,            // 最近一条：{ bytes, mime, via, ms, status, result }（给自验看，没有内容）
            trace: []
        };

        function vmTrace(ev, extra) {
            vm.trace.push(Object.assign({ ev: ev, t: Date.now() }, extra || {}));
            if (vm.trace.length > 200) vm.trace.shift();
        }

        function vmError(where, e) {
            const line = e === undefined ? where : `${where}——${vcErrText(e)}`;
            vm.errors.push(line);
            if (vm.errors.length > 6) vm.errors.shift();
            vmTrace('error', { where: where });
            vmPaint();
        }

        function initVoiceMsg() {
            const hold = document.getElementById('vm-hold');
            if (!hold) return;
            hold.addEventListener('pointerdown', vmOnPointerDown);
            hold.addEventListener('pointermove', vmOnPointerMove);
            hold.addEventListener('pointerup', vmOnPointerUp);
            hold.addEventListener('pointercancel', vmOnPointerCancel);
            setVoiceMsgMode('text');
        }

        function toggleVoiceMsgMode() {
            setVoiceMsgMode(vm.mode === 'voice' ? 'text' : 'voice');
        }

        function setVoiceMsgMode(mode) {
            if (vm.phase !== 'idle' && mode === 'text') return;     // 正在录：别把按钮抽走
            vm.mode = mode;
            const voice = mode === 'voice';
            document.getElementById('chat-text-box').classList.toggle('hidden', voice);
            document.getElementById('vm-hold').classList.toggle('hidden', !voice);
            const btn = document.getElementById('chat-mic-btn');
            btn.innerHTML = voice ? VM_KEYBOARD_SVG : VM_MIC_SVG;
            btn.title = voice ? '切回打字' : '按住说话（单条语音）';
            btn.dataset.vmMode = mode;
            closePlusMenus();
        }

        // ── 手势：按下开始、上滑过 cancelDy 变「松开取消」、松手发 ─────────────
        function vmOnPointerDown(ev) {
            if (ev.pointerType === 'mouse' && ev.button !== 0) return;
            ev.preventDefault();                 // 别让长按选字 / 弹菜单 / 抢焦点
            if (vm.phase !== 'idle') return;
            if (vc.phase === 'dialing' || vc.phase === 'live') { showAttachmentNotice('正在通话，挂了再发语音。'); return; }
            try { ev.currentTarget.setPointerCapture(ev.pointerId); } catch (e) {}
            vm.pointerId = ev.pointerId;
            vm.startY = ev.clientY;
            vm.cancel = false;
            vm.released = false;
            voiceMsgStart();
        }
        function vmOnPointerMove(ev) {
            if (vm.pointerId === null || ev.pointerId !== vm.pointerId) return;
            const c = vm.startY - ev.clientY > VOICE_MSG.cancelDy;
            if (c !== vm.cancel) { vm.cancel = c; vmPaint(); }
        }
        function vmOnPointerUp(ev) {
            if (vm.pointerId === null || ev.pointerId !== vm.pointerId) return;
            vm.pointerId = null;
            voiceMsgRelease(vm.cancel ? 'cancel' : 'send');
        }
        // 系统把手势收走了（来电、弹权限框、滚动抢走）：当取消，别把半句发出去
        function vmOnPointerCancel(ev) {
            if (vm.pointerId === null || ev.pointerId !== vm.pointerId) return;
            vm.pointerId = null;
            vmTrace('pointercancel');
            voiceMsgRelease('cancel');
        }

        // ── 开始：先在手势里把 AudioContext 拉起来（iOS），再要麦克风 ─────────────
        async function voiceMsgStart() {
            const myHold = ++vm.holdId;
            vm.errors = [];
            vm.phase = 'opening';
            vmTrace('press');
            const AC = window.AudioContext || window.webkitAudioContext;
            try {                                // 同步、在手势里：第一个 await 之前
                if (!vm.actx && AC) vm.actx = new AC();
                if (vm.actx && vm.actx.state !== 'running' && vm.actx.state !== 'closed') {
                    vm.actx.resume().catch(e => vmError('AudioContext.resume() 失败', e));
                }
            } catch (e) { vmError('AudioContext 建不起来', e); vm.actx = null; }
            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
                vm.phase = 'idle';
                showVoiceCallAlert('要用 https 打开才能录语音（浏览器只在安全连接下给麦克风）。\n原文：navigator.mediaDevices 是 ' + typeof navigator.mediaDevices);
                return;
            }
            vmShowOverlay(true);
            vmPaint();
            let stream;
            try {
                stream = await navigator.mediaDevices.getUserMedia({
                    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
                });
            } catch (e) {
                if (myHold !== vm.holdId) return;
                vm.phase = 'idle';
                vmShowOverlay(false);
                const name = (e && e.name) || '';
                const raw = `\n原文：${vcErrText(e)}`;
                vmTrace('gum_failed', { name: name });
                if (name === 'NotAllowedError' || name === 'SecurityError') {
                    showVoiceCallAlert('麦克风被拒了，录不了语音。到浏览器的网站设置里给这个网站开麦克风，再按住说一次。' + raw);
                } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
                    showVoiceCallAlert('没找到麦克风，录不了语音。' + raw);
                } else {
                    showVoiceCallAlert(`麦克风打不开（${name || '不知道为什么'}），录不了语音。` + raw);
                }
                return;
            }
            if (myHold !== vm.holdId) { stream.getTracks().forEach(t => t.stop()); return; }
            if (vm.released) {
                // 麦克风来得比手松得晚（第一次弹授权框时一定是这样）：这次不录，说清楚
                stream.getTracks().forEach(t => t.stop());
                vm.phase = 'idle';
                vmShowOverlay(false);
                vmTrace('released_early');
                showAttachmentNotice('麦克风好了——要一直按着说，松手才发。再按住说一次。');
                return;
            }
            if (vm.actx && vm.actx.state !== 'running') {
                // iOS：要完麦克风 AudioContext 可能又被挂起；不在手势里的 resume() 可能一直不回，最多等 1 秒
                try { await Promise.race([vm.actx.resume(), new Promise(r => setTimeout(r, 1000))]); }
                catch (e) { vmError('拿到麦克风后 AudioContext.resume() 失败', e); }
                if (myHold !== vm.holdId) { stream.getTracks().forEach(t => t.stop()); return; }
            }
            vmBeginRecording(stream, myHold);
        }

        function vmBeginRecording(stream, myHold) {
            vm.stream = stream;
            vm.track = stream.getAudioTracks()[0] || null;
            if (vm.track) {
                const st = vm.track.getSettings ? vm.track.getSettings() : {};
                vm.micInfo = `${vm.track.label || '默认麦克风'}${st.sampleRate ? ' · ' + st.sampleRate + 'Hz' : ''}`;
                vm.track.addEventListener('ended', () => {
                    if (vm.stream === stream && vm.phase === 'recording') { vmError('麦克风断了（track ended）'); voiceMsgRelease('send', 'mic_lost'); }
                });
            } else {
                vm.micInfo = '拿到的流里没有音轨';
                vmError('getUserMedia 成功了，但 stream 里一条音轨都没有');
            }
            vm.src = null; vm.analyser = null;
            if (vm.actx) {
                try {
                    vm.src = vm.actx.createMediaStreamSource(stream);
                    vm.analyser = vm.actx.createAnalyser();
                    vm.analyser.fftSize = 1024;
                    vm.src.connect(vm.analyser);
                    vm.buf = new Float32Array(vm.analyser.fftSize);
                } catch (e) { vmError('音量读不到（AnalyserNode 建不起来）', e); vm.analyser = null; }
            }
            const plan = vm.mrBroken ? { kind: 'pcm', why: vm.mrBroken } : pickVoiceCallRecorder(VOICE_MSG.recorder);
            vm.kind = plan.kind;
            vm.mime = plan.kind === 'mr' ? plan.mime : 'audio/wav';
            vm.why = plan.kind === 'pcm' ? plan.why : '';
            vm.pcm = []; vm.pcmFrames = 0; vm.chunks = []; vm.rec = null;
            vm.phase = 'recording';
            vm.startedAt = Date.now();
            vm.levelMax = 0; vm.deadWarned = false;
            vmStartTap(myHold);                  // 异步；WAV 那条、以及 MediaRecorder 旁边那份备份都靠它
            if (vm.kind === 'mr') vmStartMediaRecorder();
            vm.timer = setInterval(vmTick, 50);
            vmTrace('rec_start', { kind: vm.kind, mime: vm.mime });
            vmPaint();
        }

        function vmStartMediaRecorder() {
            let rec;
            try { rec = new MediaRecorder(vm.stream, vm.mime ? { mimeType: vm.mime } : undefined); }
            catch (e) {
                vmError(`new MediaRecorder(${vm.mime || '不指定格式'}) 失败`, e);
                try { rec = new MediaRecorder(vm.stream); vm.mime = ''; }
                catch (e2) { vmError('new MediaRecorder() 也失败', e2); vmFallbackPcm('MediaRecorder 起不来'); return; }
            }
            const chunks = vm.chunks;
            rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
            rec.onerror = (ev) => vmError('MediaRecorder 出错', (ev && ev.error) || ev);
            try { rec.start(); }
            catch (e) { vmError('MediaRecorder.start() 失败', e); vmFallbackPcm('MediaRecorder.start() 失败'); return; }
            vm.rec = rec;
        }

        function vmFallbackPcm(why) {
            vm.kind = 'pcm';
            vm.mime = 'audio/wav';
            vm.why = why;
            vm.mrBroken = why;
            vm.rec = null;
            vmError(`录音改走 WAV：${why}`);
        }

        // PCM 采样（跟通话同一段 worklet 源码 VC_WORKLET_SRC）：按住期间一直攒，松手拼 WAV 或丢掉
        async function vmStartTap(myHold) {
            const ctx = vm.actx, src = vm.src;
            if (!ctx || !src) { if (vm.kind === 'pcm') vmError('没有 AudioContext，WAV 那条路走不了'); return; }
            let node = null, how = '';
            try {
                if (ctx.audioWorklet && typeof window.AudioWorkletNode === 'function') {
                    try {
                        if (!vm.workletReady) {
                            const url = URL.createObjectURL(new Blob([VC_WORKLET_SRC], { type: 'application/javascript' }));
                            try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
                            vm.workletReady = true;
                        }
                        node = new AudioWorkletNode(ctx, 'vc-tap', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
                        node.port.onmessage = (ev) => vmPcmIn(ev.data);
                        how = 'AudioWorklet';
                    } catch (e) { vmError('AudioWorklet 起不来，换 ScriptProcessor', e); node = null; }
                }
                if (!node) {
                    if (typeof ctx.createScriptProcessor !== 'function') throw new Error('也没有 ScriptProcessor');
                    node = ctx.createScriptProcessor(4096, 1, 1);
                    node.onaudioprocess = (ev) => vmPcmIn(new Float32Array(ev.inputBuffer.getChannelData(0)));
                    how = 'ScriptProcessor';
                }
                if (myHold !== vm.holdId || vm.src !== src) { try { node.disconnect(); } catch (e) {} return; }
                const sink = ctx.createGain();       // 接到 destination 才会被拉着跑；音量 0，不出声
                sink.gain.value = 0;
                src.connect(node);
                node.connect(sink);
                sink.connect(ctx.destination);
                vm.tap = { node: node, sink: sink, how: how, rate: ctx.sampleRate };
                vmTrace('tap', { how: how, rate: ctx.sampleRate });
            } catch (e) {
                if (myHold !== vm.holdId) return;
                vmError('采不了 PCM（WAV 那条路断了）', e);
            }
            vmPaint();
        }

        function vmPcmIn(f32) {
            if (vm.phase !== 'recording' || !vm.tap) return;
            const cap = Math.ceil(vm.tap.rate * (VOICE_MSG.maxMs + 1000) / 1000);
            if (vm.pcmFrames >= cap) return;
            vm.pcm.push(f32);
            vm.pcmFrames += f32.length;
        }

        function vmStopAll() {
            if (vm.timer) { clearInterval(vm.timer); vm.timer = null; }
            const t = vm.tap;
            vm.tap = null;
            if (t) {
                try { vm.src && vm.src.disconnect(t.node); } catch (e) {}
                try { t.node.disconnect(); } catch (e) {}
                try { t.sink.disconnect(); } catch (e) {}
                if (t.node.port) t.node.port.onmessage = null;
                t.node.onaudioprocess = null;
            }
            if (vm.rec && vm.rec.state !== 'inactive') { try { vm.rec.stop(); } catch (e) {} }
            try { if (vm.src) vm.src.disconnect(); } catch (e) {}
            if (vm.stream) vm.stream.getTracks().forEach(tr => { try { tr.stop(); } catch (e) {} });
            vm.stream = null; vm.track = null; vm.src = null; vm.analyser = null; vm.rec = null;
            vm.pcm = []; vm.pcmFrames = 0;
        }

        function vmTick() {
            if (vm.phase !== 'recording') return;
            const now = Date.now();
            let rms = 0;
            if (vm.analyser) {
                const a = vm.analyser, buf = vm.buf;
                if (a.getFloatTimeDomainData) a.getFloatTimeDomainData(buf);
                else {
                    const b = new Uint8Array(buf.length);
                    a.getByteTimeDomainData(b);
                    for (let i = 0; i < b.length; i++) buf[i] = (b[i] - 128) / 128;
                }
                let s = 0;
                for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
                rms = Math.sqrt(s / buf.length);
            }
            if (rms > vm.levelMax) vm.levelMax = rms;
            if (!vm.deadWarned && vm.analyser && vm.levelMax === 0 && now - vm.startedAt >= VOICE_MSG.deadMicMs) {
                vm.deadWarned = true;
                vmError(`按了 ${Math.round(VOICE_MSG.deadMicMs / 1000)} 秒，音量读数一直是 0——声音没进来（AudioContext: ${vm.actx ? vm.actx.state : 'none'}，track: ${vm.track ? (vm.track.muted ? 'muted' : vm.track.readyState) : 'none'}）`);
            }
            vmPaint(rms);
            if (now - vm.startedAt >= VOICE_MSG.maxMs) voiceMsgRelease('send', 'max');
        }

        // ── 松手：取消 / 太短 / 发 ─────────────────────────────────────────────
        async function voiceMsgRelease(action, why) {
            vm.released = true;
            if (action === 'cancel') vm.cancel = true;
            if (vm.phase === 'opening') return;          // 麦克风还没来：voiceMsgStart 那边收尾
            if (vm.phase !== 'recording') return;
            vm.pointerId = null;                         // 满 60 秒自动发了：之后那下松手不算数
            const ms = Date.now() - vm.startedAt;
            vm.phase = 'finishing';
            if (vm.timer) { clearInterval(vm.timer); vm.timer = null; }
            vmTrace('release', { action: action, why: why || '', ms: ms });
            if (action === 'cancel') {
                vmStopAll();
                vm.phase = 'idle';
                vmShowOverlay(false);
                showAttachmentNotice('取消了，这条没发。');
                return;
            }
            if (ms < VOICE_MSG.minMs) {
                vmStopAll();
                vm.phase = 'idle';
                vmShowOverlay(false);
                showAttachmentNotice('说话时间太短，没发。');
                return;
            }
            const got = await vmCollect();
            vmStopAll();
            vm.phase = 'idle';
            vmShowOverlay(false);
            if (why === 'max') showAttachmentNotice(`满 ${Math.round(VOICE_MSG.maxMs / 1000)} 秒了，先发出去了。`);
            if (!got.blob || got.blob.size <= 44) {
                const raw = vm.errors.length ? '\n' + vm.errors.join('\n') : '';
                vmTrace('rec_empty');
                showVoiceCallAlert(`这条没录上（${got.blob ? got.blob.size : 0} 字节），没发。再按住说一次。${raw}`);
                return;
            }
            voiceMsgSend(got.blob, got.mime, ms, got.via);
        }

        // 收尾：MediaRecorder 那份能用就用它；它交白卷 / 不回 onstop / 根本没有 → 用 PCM 拼的 WAV
        async function vmCollect() {
            const rate = (vm.tap && vm.tap.rate) || (vm.actx && vm.actx.sampleRate) || 48000;
            const pcm = vm.pcm, frames = vm.pcmFrames;
            const how = (vm.tap && vm.tap.how) || '?';
            const wav = () => (frames ? vcEncodeWav(pcm, rate, VOICE_MSG.wavRate) : null);
            if (vm.kind === 'mr' && vm.rec) {
                const rec = vm.rec, chunks = vm.chunks;
                const stopped = await new Promise((resolve) => {
                    const timer = setTimeout(() => resolve('timeout'), VOICE_MSG.stopTimeoutMs);
                    rec.onstop = () => { clearTimeout(timer); setTimeout(() => resolve('stop'), 0); };
                    try { rec.stop(); } catch (e) { clearTimeout(timer); vmError('MediaRecorder.stop() 失败', e); resolve('threw'); }
                });
                const type = rec.mimeType || vm.mime || 'audio/webm';
                const blob = new Blob(chunks, { type: type });
                if (stopped === 'timeout') vmError(`MediaRecorder stop 之后 ${VOICE_MSG.stopTimeoutMs}ms 没回 onstop`);
                if (blob.size && stopped !== 'timeout') return { blob: blob, mime: type, via: 'MediaRecorder' };
                if (!blob.size) vmError(`MediaRecorder 这一段是 0 字节（ondataavailable 没给数据，格式 ${type}）`);
                vm.mrBroken = blob.size ? 'MediaRecorder stop 了不回 onstop' : 'MediaRecorder 录出 0 字节';
                const w = wav();
                if (w) return { blob: w, mime: 'audio/wav', via: `WAV（${how}，替 MediaRecorder 补上这条）` };
                return { blob: blob.size ? blob : null, mime: type, via: 'MediaRecorder' };
            }
            return { blob: wav(), mime: 'audio/wav', via: `WAV（${how}）` };
        }

        // ── 发：先上屏（播放条 +「转文字中…」），转写回来了再排进发送队列 ──────────
        function voiceMsgSend(blob, mime, ms, via) {
            const url = URL.createObjectURL(blob);
            const msg = enqueueUserMessage('', {
                deferSend: true,
                isAudio: true,
                audioAttachments: [{ kind: 'audio', url: url, name: 'voicemsg' }],
                voiceMsg: { state: 'stt', ms: ms, mime: mime, bytes: blob.size, via: via, text: '', error: '' },
                voiceBlob: blob
            });
            vmTrace('sent', { bytes: blob.size, mime: mime, ms: ms, via: via });
            voiceMsgTranscribe(msg);
        }

        async function voiceMsgTranscribe(msg) {
            const v = msg.voiceMsg;
            v.state = 'stt'; v.error = '';
            msg.pending = true; msg.queueState = 'queued';
            renderMessages();
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), VOICE_MSG.sttTimeoutMs);
            let data = null, err = '', status = 0;
            const t0 = Date.now();
            try {
                const res = await fetch(VOICE_MSG.url, {
                    method: 'POST',
                    headers: { 'Content-Type': v.mime || 'application/octet-stream', 'X-Voice-Ms': String(v.ms || 0) },
                    body: msg.voiceBlob,
                    signal: ctrl.signal
                });
                status = res.status;
                const raw = await res.text();
                try { data = JSON.parse(raw); } catch (e) { data = null; }
                if (!res.ok || !data || !data.ok) {
                    err = (data && data.msg)
                        ? `${data.msg}${data.detail ? `（${data.detail}）` : ''}`
                        : `语音服务回了 HTTP ${res.status}${raw ? '：' + raw.replace(/\s+/g, ' ').slice(0, 160) : ''}`;
                }
            } catch (e) {
                err = (e && e.name === 'AbortError')
                    ? `等了 ${Math.round(VOICE_MSG.sttTimeoutMs / 1000)} 秒没回（转文字超时）`
                    : `连不上语音服务（${vcErrText(e)}）`;
            } finally { clearTimeout(timer); }
            vm.last = { bytes: v.bytes, mime: v.mime, via: v.via, ms: v.ms, status: status, sttMs: Date.now() - t0,
                result: err ? 'error' : (data.empty ? 'empty' : 'ok'), chars: data && data.text ? Array.from(data.text).length : 0 };
            if (err) {
                v.state = 'error'; v.error = err;
                msg.pending = false; msg.queueState = '';
                renderMessages();
                return;
            }
            if (data.empty) {
                v.state = 'empty';
                msg.pending = false; msg.queueState = '';
                renderMessages();
                return;
            }
            v.state = 'ok';
            v.text = data.text;
            v.path = data.path;
            msg.content = `${data.text}\n\n[语音: ${data.path}]`;   // 发给网关、落库的就是这个（他收到的是字）
            msg.voiceBlob = null;
            renderMessages();
            queueUserMessage(msg);
        }

        function voiceMsgRetry(msgId) {
            const msg = findMessage(msgId);
            if (!msg || !msg.voiceMsg) return;
            if (!msg.voiceBlob) { showAttachmentNotice('这段录音已经不在手里了（刷新过页面），重新说一次吧。'); return; }
            voiceMsgTranscribe(msg);
        }

        // 她按住说的那条：本地刚发的（带 voiceMsg），或从历史里来、语音那一行是 -voicemsg. 文件
        function isVoiceMsgNode(node) {
            if (!node) return false;
            if (node.voiceMsg) return true;
            const audios = Array.isArray(node.audioAttachments) ? node.audioAttachments : [];
            return audios.length > 0 && audios.every(a => /-voicemsg\.[a-z0-9]+$/i.test(String(a.path || a.name || '')));
        }

        function paintVoiceMsgBubble(bubble, node) {
            bubble.dataset.voiceMsg = '1';
            const audios = Array.isArray(node.audioAttachments) ? node.audioAttachments : [];
            audios.forEach((a, i) => {
                const vbar = getVoiceBar(`${node.id}|${i}|${a.url || ''}`, a.url || '', true);
                vbar.classList.toggle('mt-2', i > 0);
                bubble.appendChild(vbar);
            });
            const v = node.voiceMsg;
            const state = v ? v.state : 'ok';
            const line = document.createElement('div');
            line.dataset.voiceMsgText = state;
            line.className = 'mt-1.5 pt-1.5 border-t border-white/15 text-tree leading-relaxed whitespace-pre-wrap break-words';
            if (state === 'stt') {
                line.classList.add('text-white/60');
                line.textContent = '转文字中…';
            } else if (state === 'error' || state === 'empty') {
                line.classList.add('text-rose-200');
                line.textContent = state === 'empty' ? '没听清（转出来是空的），这条没发给他' : `没转出文字，这条没发给他：${v.error}`;
                const retry = document.createElement('button');
                retry.className = 'block mt-1 text-mini underline text-white/80 hover:text-white';
                retry.textContent = '再转一次';
                retry.onclick = () => voiceMsgRetry(node.id);
                line.appendChild(retry);
            } else {
                line.classList.add('text-white/90');
                line.textContent = v && v.text ? v.text : audioBodyCaption(node);
            }
            bubble.appendChild(line);
        }

        // ── 浮层 ──────────────────────────────────────────────────────────────
        function vmShowOverlay(on) {
            const el = document.getElementById('vm-overlay');
            if (el) el.classList.toggle('hidden', !on);
            const hold = document.getElementById('vm-hold');
            if (hold) {
                hold.textContent = on ? '松开 发送' : '按住 说话';
                hold.classList.toggle('bg-stone-200', on);
                hold.classList.toggle('bg-gray-50', !on);
            }
            if (!on) vmPaint(0);
        }

        function vmPaint(rms) {
            const set = (id, t) => { const el = document.getElementById(id); if (el) el.textContent = t; };
            const elapsed = vm.phase === 'recording' ? Date.now() - vm.startedAt : 0;
            const s = Math.floor(elapsed / 1000);
            set('vm-time', `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
            const bar = document.getElementById('vm-level-bar');
            if (bar) {
                const r = rms || 0;
                bar.style.width = Math.min(100, r / VC_LEVEL_FULL * 100).toFixed(1) + '%';
                bar.classList.toggle('bg-emerald-400', r >= VOICE_CALL.minRms);
                bar.classList.toggle('bg-white/60', r < VOICE_CALL.minRms);
            }
            set('vm-level-num', vm.phase === 'recording' ? (vm.analyser ? (rms || 0).toFixed(3) : '读不到') : '—');
            const hint = document.getElementById('vm-hint');
            if (hint) {
                const left = VOICE_MSG.maxMs - elapsed;
                hint.textContent = vm.phase === 'opening' ? '在开麦克风…'
                    : vm.cancel ? '松开手指，取消发送'
                    : left <= VOICE_MSG.warnLastMs ? `还能说 ${Math.max(0, Math.ceil(left / 1000))} 秒`
                    : '松开发送 · 上滑取消';
                hint.classList.toggle('text-rose-300', !!vm.cancel);
                hint.classList.toggle('text-white/90', !vm.cancel);
            }
            const card = document.getElementById('vm-card');
            if (card) { card.classList.toggle('bg-rose-700/90', !!vm.cancel); card.classList.toggle('bg-stone-800/90', !vm.cancel); }
            let rec = '录音：—';
            if (vm.phase === 'recording' || vm.phase === 'finishing') {
                rec = vm.kind === 'pcm'
                    ? `录音：WAV ${VOICE_MSG.wavRate / 1000}k 单声道（${vm.tap ? vm.tap.how + ' @' + vm.tap.rate + 'Hz' : '采样还没接上'}）${vm.why ? '——' + vm.why : ''}`
                    : `录音：MediaRecorder ${vm.mime || '（不指定格式）'}${vm.tap ? ' ＋ WAV 备份（' + vm.tap.how + '）' : ''}`;
                if (vm.micInfo) rec += ` · ${vm.micInfo}`;
            }
            set('vm-rec', rec);
            const err = document.getElementById('vm-err');
            if (err) {
                err.textContent = vm.errors.map(e => '⚠ ' + e).join('\n');
                err.classList.toggle('hidden', !vm.errors.length);
            }
        }

        // 给自验看的（没有她说的内容）
        function voiceMsgDebug() {
            return {
                mode: vm.mode, phase: vm.phase, kind: vm.kind, mime: vm.mime, why: vm.why, mrBroken: vm.mrBroken,
                tap: vm.tap ? vm.tap.how : null, actxState: vm.actx ? vm.actx.state : null, levelMax: vm.levelMax,
                errors: vm.errors.slice(), last: vm.last, trace: vm.trace.slice(),
                streamLive: !!(vm.stream && vm.stream.getTracks().some(t => t.readyState === 'live'))
            };
        }
