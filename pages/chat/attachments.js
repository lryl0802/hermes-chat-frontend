        // ╔══ 块：R12 · 主房间 · 附件 ════════════════════════════════════════════════════════
        // ║ 管什么：图 / 文件进来（选、拖、粘贴）→ 太大明说 → 上传 /upload/ → 拼成一条消息（图走 vision 数组）。
        // ║ 入口：＋菜单两格、输入框粘贴 onComposerPaste、拖进来。
        // ║ 依赖：R5 发送队列；公共件 P1 BUBBLE.image / BUBBLE.file（上屏长相）。
        // ╚══════════════════════════════════════════════════════════════════════════════════
        // ── 附件（第九轮第 1、2 条）────────────────────────────────────────────
        //
        // 图片：读成 base64 → 跟输入框里那句话拼成**同一个 content 数组** → POST 给网关。
        //       这是网关本来就有的原生 vision 口（`_normalize_multimodal_content`），
        //       不落盘、不中转；文字段和图段在同一个数组里，顺序就是她发出去时的顺序。
        //       以前那句 `[发送了图片: 文件名]` 是这轮要拆掉的占位符——模型只看见文件名，看不见图。
        // 文件：传 nginx 上传口 → 落盘 → 消息里加一行 `[发送了文件: <路径>]`。
        //       与后端统一的文件路径消息格式保持一致。
        //
        // ⚠️ 入方向的大小上限（任务书让顺手验的那条）：网关唯一的闸是 aiohttp 的
        //    MAX_REQUEST_BYTES = 10_000_000（api_server.py:268；body_limit_middleware 按
        //    Content-Length 早拒 → 413 `body_too_large`）。base64 是 4/3 膨胀，
        //    所以原图 ≳7.4MB 必被拒（8MB 的图 ≈ 10.7MB base64 → 413；3MB ≈ 4.0MB → 过）。
        //    前端因此：超过 ATTACH.imageInlineMaxBytes 的图**先缩一档再发**，并在气泡上写明。
        const ATTACH = {
            imageMaxBytes: 20 * 1024 * 1024,        // 单张图本地硬上限（超过直接说「太大」）
            imageInlineMaxBytes: 4 * 1024 * 1024,   // 超过这个就先缩：保住 10MB 那道闸
            imageMaxDataUrlBytes: 6 * 1024 * 1024,  // 缩完的 data URL 还不小于这个数 = 发不出去
            imageMaxDimension: 2000,
            imageQuality: 0.85,
            imageMaxPerMessage: 6                  // 第十一轮：一条消息最多带几张图（超了明说，不悄悄丢）
        };

        // nginx 上传口。url = 地址（同源相对路径），serverDir = 磁盘上那一头。
        // 前端拿到的是 URL，塞进消息里给助手的必须是**磁盘路径**，所以这两个必须跟 nginx 里那处对上。
        // 默认按「nginx 原生写盘」那一版配：`location /upload/ { alias /var/lib/app-uploads/; dav_methods PUT; }`
        //   → PUT /upload/<文件名> 落到 /var/lib/app-uploads/<文件名>
        // 为什么使用独立上传目录：nginx 通常以 www-data 权限运行，无法访问受限的个人主目录。
        // /var/lib/app-uploads 归属 www-data，后端服务可直接读取。
        // 要是上线换成了带后端的上传口（POST multipart，回 JSON {path}），下面 uploadAttachment()
        // 两条路都认：先 PUT，404/405 再退回 POST multipart。地址换了他只改这两个常量。
        const UPLOAD = {
            url: '/upload/',
            serverDir: '/var/lib/app-uploads',
            method: 'PUT',
            maxBytes: 20 * 1024 * 1024   // 提议的上限（默认 20MB）；nginx 的 client_max_body_size 要对上
        };

        let attachNoticeTimer = null;

        function formatBytes(n) {
            const b = Number(n) || 0;
            if (b < 1024) return `${b} B`;
            if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
            return `${(b / 1024 / 1024).toFixed(1)} MB`;
        }

        // 附件出问题就说一句人话（不弹窗、不静默），几秒后自己收起来。
        function showAttachmentNotice(text) {
            const el = document.getElementById('chat-attach-notice');
            if (!el) return;
            el.textContent = text;
            el.classList.remove('hidden');
            if (attachNoticeTimer) clearTimeout(attachNoticeTimer);
            attachNoticeTimer = setTimeout(() => {
                attachNoticeTimer = null;
                el.classList.add('hidden');
            }, 7000);
        }

        function isImageFile(file) {
            if (!file) return false;
            const type = String(file.type || '');
            if (type.startsWith('image/')) return true;
            return /\.(png|jpe?g|gif|webp|bmp|heic|heif|avif)$/i.test(String(file.name || ''));
        }

        // 选到文件（＋ 菜单 / 粘贴 / 拖拽 都走这儿；📎 那个重复入口第十二轮撤掉了）。
        // mode 只是「从哪个门进来的」，认的是文件本身：图走 vision，别的走上传口。
        // 第十一轮：一次可以选**多张**（`#plus-image-input` 带 multiple），所以这儿收的是一串。
        function handlePickedAttachment(event, mode) {
            const input = event && event.target;
            const files = input && input.files ? Array.from(input.files) : [];
            if (input) input.value = '';    // 同一个文件连选两次也要能再触发一次 change
            if (!files.length) return;
            closePlusMenus();
            return ingestAttachmentFiles(files, mode);
        }

        // 一串文件按顺序分流：连着的好几张图拼成**一条**消息（顺序 = 选中顺序），
        // 别的文件各自走上传口（单文件独立上传）。
        // 连着 await：先选的那一批先上屏，别让后面那张小图抢到前面去。
        async function ingestAttachmentFiles(files, mode) {
            const list = Array.from(files || []).filter(Boolean);
            let imageBatch = [];
            const flushImages = async () => {
                if (!imageBatch.length) return;
                const batch = imageBatch;
                imageBatch = [];
                await sendImageAttachments(batch);
            };
            for (const file of list) {
                if (isImageFile(file)) { imageBatch.push(file); continue; }
                await flushImages();
                sendFileAttachment(file);
            }
            await flushImages();
        }

        // 单个文件的老入口（粘贴 / 拖拽还在用）
        function ingestAttachmentFile(file, mode) {
            return ingestAttachmentFiles([file], mode);
        }

        function readFileAsDataUrl(file) {
            return new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = e => resolve(String((e && e.target && e.target.result) || ''));
                reader.onerror = () => reject(new Error('读文件失败'));
                reader.readAsDataURL(file);
            });
        }

        // 大图先缩一档：最长边 ≤ imageMaxDimension、JPEG 质量往下压，压进 maxBytes 为止。
        // 缩不动（没有 canvas / 图解不开 / 超时）就回 null，交给长度检查去说「太大」——
        // **不许假装缩成功**。
        function shrinkImageDataUrl(dataUrl, maxBytes) {
            return new Promise(resolve => {
                if (typeof Image !== 'function' || !document.createElement) return resolve(null);
                let settled = false;
                const done = v => { if (!settled) { settled = true; resolve(v); } };
                const timer = setTimeout(() => done(null), 2000);
                const img = new Image();
                img.onerror = () => { clearTimeout(timer); done(null); };
                img.onload = () => {
                    clearTimeout(timer);
                    try {
                        const w0 = img.naturalWidth || img.width || 0;
                        const h0 = img.naturalHeight || img.height || 0;
                        if (!w0 || !h0) return done(null);
                        let scale = Math.min(1, ATTACH.imageMaxDimension / Math.max(w0, h0));
                        let quality = ATTACH.imageQuality;
                        let out = dataUrl;
                        for (let i = 0; i < 5; i++) {
                            const canvas = document.createElement('canvas');
                            canvas.width = Math.max(1, Math.round(w0 * scale));
                            canvas.height = Math.max(1, Math.round(h0 * scale));
                            const ctx = canvas.getContext && canvas.getContext('2d');
                            if (!ctx) return done(null);
                            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                            out = canvas.toDataURL('image/jpeg', quality);
                            if (out.length <= maxBytes) return done({ dataUrl: out, changed: true });
                            scale *= 0.75;
                            quality = Math.max(0.5, quality - 0.1);
                        }
                        done({ dataUrl: out, changed: out !== dataUrl });
                    } catch (e) {
                        done(null);
                    }
                };
                img.src = dataUrl;
            });
        }

        // 一张图 → **上传落盘**，返回 { ok:true, path, url, name, mime, size }，或 { ok:false, reason }。
        //
        // ⚠️ 改：以前这里是「读成 data URL + 该缩的先缩」，直接内联进消息。
        // 代价是整张图进历史、之后每轮请求都背着它（见 messageToGatewayInput 上面那段注释）。
        // 现在走第九轮那套文件上传口（nginx `PUT /upload/` → `/var/lib/app-uploads/`），
        // 消息正文里只留磁盘路径；`url` 只给缩略图用（同一个 alias，能 GET）。
        // 上限也用 UPLOAD.maxBytes（20MB），比内联那会儿宽松得多。
        async function prepareImageAttachment(file) {
            if (!file) return { ok: false, reason: '没拿到这张图。' };
            if (file.size > UPLOAD.maxBytes) {
                return { ok: false, reason: `图片太大（${formatBytes(file.size)}，上限 ${formatBytes(UPLOAD.maxBytes)}），没发出去。` };
            }
            const res = await uploadAttachment(file);
            if (!res || !res.ok) {
                return {
                    ok: false,
                    reason: (res && res.tooLarge)
                        ? `图片太大（${formatBytes(file.size)}），服务器没接（上限 ${formatBytes(UPLOAD.maxBytes)}）。`
                        : `上传失败${res && res.error ? `：${res.error}` : ''}`
                };
            }
            const path = res.path;
            const baseName = String(path).split('/').filter(Boolean).pop() || '';
            // 两份，各走各的路。
            //   ① 落盘那份 → path / url（给前端贴缩略图、也留在服务器上）
            //   ② 给模型那份 → base64 data URL（visionUrl）
            // ⚠️ 为什么不能直接把 /upload/ 那个 http 地址给模型：网关在**外面**，
            //    它拉不到我们这台机器（DeepSeek 回过 400：Failed to download image）。
            //    与多模态视觉输入约定保持一致。
            let visionUrl = '';
            try {
                visionUrl = await readFileAsDataUrl(file);
            } catch (e) {
                visionUrl = '';
            }
            if (visionUrl && visionUrl.length > ATTACH.imageMaxDataUrlBytes) {
                const shrunk = await shrinkImageDataUrl(visionUrl, ATTACH.imageMaxDataUrlBytes);
                visionUrl = shrunk || '';   // 缩不动就不硬塞：宁可只留路径，也别把请求撑爆
            }
            return {
                ok: true,
                path: path,
                url: UPLOAD.url + encodeURIComponent(baseName),
                visionUrl: visionUrl,
                name: file.name || '图片',
                mime: file.type || 'image/jpeg',
                size: Number(file.size) || 0
            };
        }

        // 图片：跟输入框里那句话一起发出去（**一条消息可以带好几张**，顺序就是她选中的顺序）。
        // 文字在前、每张图一段，全在同一个 content 数组里（原生 vision，见 messageToGatewayInput）。
        // 第十一轮之前是「一条消息带一个附件」；现在这条路口子收一串，单张只是这一串的特例。
        //
        // ⚠️ 图改成"先上传再发"之后，这一步不再瞬间完成 —— 两张 100KB 的图
        //    要走一次网络往返。原来这里是「先 await 传完，再上屏」，那几秒屏幕上**什么都没发生**，
        //    她会以为没点上、再按一次，于是同一条发出去两遍（那天 19:57/19:58 就是这么来的）。
        //    现在照 `sendFileAttachment` 的样子：**先上屏（标着"正在上传"），传完再发**。
        async function sendImageAttachments(files) {
            const list = (Array.isArray(files) ? files : [files]).filter(Boolean);
            if (!list.length) return;
            const inputEl = document.getElementById('chat-input');
            const caption = inputEl ? inputEl.value.trim() : '';
            const max = ATTACH.imageMaxPerMessage || 6;
            const overflow = Math.max(0, list.length - max);
            const picked = list.slice(0, max);      // 超上限的**明说**只发前 max 张，绝不悄悄丢
            if (inputEl) { inputEl.value = ''; autoGrowChatInput(); }
            if (overflow > 0) {
                showAttachmentNotice(`一次最多带 ${max} 张图，这条只发了前 ${max} 张（还有 ${overflow} 张没发）。`);
            }
            const totalSize = picked.reduce((n, f) => n + (Number(f.size) || 0), 0);
            const msg = enqueueUserMessage(caption, {
                isImage: true,
                fileName: picked.length > 1 ? `${picked.length} 张图片` : (picked[0].name || '图片'),
                fileSize: formatBytes(totalSize),
                uploading: true,
                queueState: '',         // 还在上传，别在时间戳那行写「排队中」
                deferSend: true         // 路径还没拿到，先别发
            });
            return performImageUpload(msg, picked);
        }

        // 图片上传那一段（跟 `performFileUpload` 是一对）。
        async function performImageUpload(msg, files) {
            if (!msg) return;
            const prepared = [];
            const problems = [];
            for (const file of files) {
                const r = await prepareImageAttachment(file);
                if (r.ok) prepared.push(r);
                else problems.push(r.reason);
            }
            msg.uploading = false;
            if (!prepared.length) {
                msg.pending = false;
                msg.queueState = '';
                msg.uploadError = problems[0] || '这些图没发出去。';
                renderMessages();
                showAttachmentNotice(msg.uploadError);
                return;
            }
            if (problems.length) showAttachmentNotice(problems[0]);
            msg.imageUrl = prepared[0].url;      // 第一张：缩略图用
            msg.fileName = prepared.length > 1 ? `${prepared.length} 张图片` : prepared[0].name;
            msg.attachments = prepared.map(p => ({
                kind: 'image',
                dataUrl: p.url,     // ⚠️ 字段名保留（渲染那边拿它当 <img src>），值现在是 URL 不再是 base64
                visionUrl: p.visionUrl || '',   // 给模型那份（base64）—— 见 messageToGatewayInput
                path: p.path,       // 落盘路径 —— 发正文时用它（见 messageToGatewayInput）
                name: p.name, mime: p.mime
            }));
            msg.queueState = 'queued';
            msg.pending = true;
            renderMessages();
            queueUserMessage(msg);
        }

        // 单张的老入口（第九轮那批调用点 / 粘贴 / 拖拽都还走这儿）——收一个 File，也收一数组。
        function sendImageAttachment(fileOrFiles) {
            return sendImageAttachments(fileOrFiles);
        }

        // 文件：先上屏（「正在上传…」），传完拿到落盘路径，这一轮才发得出去。
        function sendFileAttachment(file) {
            const inputEl = document.getElementById('chat-input');
            const caption = inputEl ? inputEl.value.trim() : '';
            if (inputEl) { inputEl.value = ''; autoGrowChatInput(); }
            const msg = enqueueUserMessage(caption, {
                isFile: true,
                fileName: file.name || '文件',
                fileSize: formatBytes(file.size),
                fileRef: file,          // 留着给「重试」用（刷新页面就没了，那时也重试不了）
                uploading: true,
                queueState: '',         // 还在上传，别在时间戳那行写「排队中」——那一步还没轮到它
                deferSend: true         // 路径还没拿到，先别发
            });
            return performFileUpload(msg, file);
        }

        async function performFileUpload(msg, file) {
            if (!msg) return;
            if (file && file.size > UPLOAD.maxBytes) {
                msg.uploading = false;
                msg.pending = false;
                msg.queueState = '';
                msg.uploadError = `文件太大（${formatBytes(file.size)}，上限 ${formatBytes(UPLOAD.maxBytes)}），没上传。`;
                renderMessages();
                showAttachmentNotice(msg.uploadError);
                return;
            }
            const res = await uploadAttachment(file);
            msg.uploading = false;
            if (!res || !res.ok) {
                msg.pending = false;
                msg.queueState = '';
                msg.uploadError = (res && res.tooLarge)
                    ? `文件太大（${formatBytes(file.size)}），服务器没接（上限 ${formatBytes(UPLOAD.maxBytes)}）。`
                    : `上传失败${res && res.error ? `：${res.error}` : ''}`;
                renderMessages();
                showAttachmentNotice(msg.uploadError);
                return;
            }
            msg.uploadError = '';
            msg.filePath = res.path;
            if (!msg.fileName || msg.fileName === '文件') msg.fileName = res.path.split('/').filter(Boolean).pop() || '文件';
            msg.queueState = 'queued';
            msg.pending = true;
            renderMessages();
            queueUserMessage(msg);
        }

        // 上传口那两条路（见 UPLOAD 上面那段注释）
        function uploadFileName(original) {
            const base = String(original || 'file').split(/[\\/]/).pop() || 'file';
            const safe = base.replace(/[^\w.\-\u4e00-\u9fa5]+/g, '_').slice(-120) || 'file';
            const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
            return `${stamp}-${Math.random().toString(36).slice(2, 6)}-${safe}`;
        }

        async function uploadPathFromResponse(res, fallbackName) {
            let data = null;
            try {
                const text = await res.text();
                data = text ? JSON.parse(text) : null;
            } catch (e) { data = null; }
            if (data && typeof data === 'object') {
                const p = data.path || data.file_path || data.saved_path;
                if (typeof p === 'string' && p.trim()) return p.trim();
            }
            // nginx 原生写盘（dav）不回正文：按约定的映射拼出磁盘路径
            return `${UPLOAD.serverDir.replace(/\/$/, '')}/${fallbackName}`;
        }

        async function uploadErrorText(res) {
            try {
                const t = await res.text();
                if (t) return `：${t.slice(0, 200)}`;
            } catch (e) { /* 读不出来就算了 */ }
            return '';
        }

        async function uploadAttachment(file) {
            const name = uploadFileName(file && file.name);
            let putErr = null;
            try {
                const res = await fetch(UPLOAD.url + encodeURIComponent(name), {
                    method: UPLOAD.method || 'PUT',
                    headers: { 'Content-Type': (file && file.type) || 'application/octet-stream' },
                    body: file
                });
                if (res.ok) return { ok: true, path: await uploadPathFromResponse(res, name) };
                if (res.status === 413) return { ok: false, tooLarge: true, error: 'HTTP 413' };
                putErr = `HTTP ${res.status}`;
                // 404/405/400 = 这个口不认 PUT（还没配 dav，或者换成了带后端的上传口）→ 退 POST
                if (res.status !== 404 && res.status !== 405 && res.status !== 400) {
                    return { ok: false, error: putErr + await uploadErrorText(res) };
                }
            } catch (e) {
                putErr = (e && e.message) ? e.message : String(e);
            }
            try {
                const form = new FormData();
                form.append('session_id', hermesSessionId || '');
                form.append('file', file, name);
                const res = await fetch(UPLOAD.url, { method: 'POST', body: form });
                if (res.ok) return { ok: true, path: await uploadPathFromResponse(res, name) };
                if (res.status === 413) return { ok: false, tooLarge: true, error: 'HTTP 413' };
                return { ok: false, error: `HTTP ${res.status}` + await uploadErrorText(res) };
            } catch (e) {
                const msg = (e && e.message) ? e.message : String(e);
                return { ok: false, error: (putErr ? `${putErr} / ` : '') + msg };
            }
        }

        // 上传失败后点「重试」：原文件还在手里就重来一遍；刷新过页面就没有了，直说。
        function retryFileUpload(msgId) {
            const msg = findMessage(msgId);
            if (!msg) return;
            if (!msg.fileRef) {
                showAttachmentNotice('这个文件已经不在手里了（刷新过页面），重新选一次吧。');
                return;
            }
            msg.uploading = true;
            msg.uploadError = '';
            msg.pending = true;
            msg.queueState = 'queued';
            renderMessages();
            performFileUpload(msg, msg.fileRef);
        }

        // 粘贴：剪贴板里带图就按图片走（跟选图同一条路；第十一轮起连着粘几张也一起发）
        function onComposerPaste(event) {
            const files = event && event.clipboardData && event.clipboardData.files;
            if (!files || !files.length) return;
            const pics = Array.from(files).filter(isImageFile);
            if (!pics.length) return;
            event.preventDefault();
            ingestAttachmentFiles(pics, 'paste');
        }
