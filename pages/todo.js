// 块 V4 · 待办（文件夹，只读）的脚本（拉目录树、画树、点开读一个文件、手机上两层来回）。从 index.html 原样搬来，一个字没改（连行首 8 个空格的缩进）。
// index.html 在主脚本结束后面用 script src 引这份（排在主页后面、状态前面）；全是常量 + 函数，载入时不调别人、不挂监听、不打 /files/。
// 用到 index.html 主脚本里的：iconSvg（P0）。页面上的 #view-todo 还在 index.html 里；样式在 pages/todo.css。
// 别处用这儿的（都是点了才调）：N1 VIEWS.todo → filesEnsureTree；HTML「←」→ filesBackToList。
        // ══════════════════════════════════════════════════════════════════════
        // 块：V4 · 待办（文件夹）—— 入口：底部「待办」→ switchView('todo') → filesEnsureTree；依赖：后端 /files/
        // 第十轮：文件夹（底部那格「待办」）—— **只读**白名单浏览
        //   后端 = 仓库里的 files-server.py，nginx 把 /files/ 反代到它（跟前端同源，
        //   所以这儿只打相对路径）。前端只用下面这两个口，也只有这两个：
        //     GET /files/tree          列白名单里的目录树
        //     GET /files/read?path=…   读一个文件（服务端按白名单校验，防穿越）
        //   ⚠️ 只读：这儿没有任何写 / 删 / 改的调用。设计约束：
        //      我只要知道有什么东西，写了什么。
        // ══════════════════════════════════════════════════════════════════════
        const FILES_BASE = '/files/';
        let filesTree = null;             // 拉回来的树；null = 还没拉到
        let filesTreeError = '';          // 拉失败的原因（要明说，别画空白让人以为坏了）
        let filesLoading = false;
        let filesSelectedId = null;       // 此刻选中的文件 id（树上高亮用）
        const filesExpanded = new Set();  // 展开着的目录 id

        function filesSizeText(n) {
            const size = Number(n);
            if (!Number.isFinite(size)) return '';
            if (size < 1024) return size + ' B';
            if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB';
            return (size / 1024 / 1024).toFixed(1) + ' MB';
        }

        // 说一句人话的小条（空目录 / 读不到 / 正在读，都走它）
        function filesNotice(text, tone) {
            const el = document.createElement('div');
            el.className = 'rounded-xl px-3 py-2 text-xs leading-relaxed '
                + (tone === 'error' ? 'bg-red-50 text-red-600' : 'text-stone-400');
            el.textContent = text;
            return el;
        }

        // 第一次打开这一格才去拉（别一进首页就打 /files/）
        function filesEnsureTree() {
            if (filesTree || filesLoading) return;
            filesLoadTree();
        }

        async function filesLoadTree() {
            filesLoading = true;
            filesTreeError = '';
            filesRenderTree();
            try {
                const res = await fetch(FILES_BASE + 'tree', { headers: { 'Accept': 'application/json' } });
                const data = await filesJson(res);
                if (!res.ok || !data || data.ok === false) {
                    throw new Error(filesErrorText(data) || ('HTTP ' + res.status + '，回的还不是 JSON'));
                }
                filesTree = Array.isArray(data.tree) ? data.tree : [];
                // 头一次进来默认把目录全展开（树小，一眼看全；想收起点一下就行）
                const walk = list => (list || []).forEach(n => {
                    if (n && n.type === 'dir') { filesExpanded.add(n.id); walk(n.children); }
                });
                walk(filesTree);
            } catch (e) {
                filesTree = null;
                filesTreeError = '目录没读出来：' + ((e && e.message) ? e.message : String(e))
                    + '（文件服务没起来 / nginx 没把 /files/ 转过去？）';
            } finally {
                filesLoading = false;
                filesRenderTree();
            }
        }

        // 文件服务的回包都是 JSON。回的不是 JSON（比如 nginx 没配 /files/，把首页当 200 回了），
        // 这里给 null，让调用处说一句人话，别把「Unexpected token <」甩给她。
        async function filesJson(res) {
            try {
                return await res.json();
            } catch (e) {
                return null;
            }
        }

        // 错误原因也有两种形状：文件服务自己的 {error: '人话'}，和网关那套 {error: {message}}。
        // 都取出来，取不到就返回空串（调用处再给个兜底）。
        function filesErrorText(data) {
            if (!data) return '';
            if (typeof data.error === 'string') return data.error;
            if (data.error && typeof data.error.message === 'string') return data.error.message;
            if (typeof data.message === 'string') return data.message;
            return '';
        }

        function filesRenderTree() {
            const box = document.getElementById('files-tree');
            if (!box) return;
            box.textContent = '';

            if (filesTreeError) {
                box.appendChild(filesNotice(filesTreeError, 'error'));
                const retry = document.createElement('button');
                retry.type = 'button';
                retry.className = 'mt-2 px-3 py-1 rounded-lg bg-white border border-red-200 text-red-600 text-xs';
                retry.textContent = '再试一次';
                retry.onclick = () => { filesTreeError = ''; filesLoadTree(); };
                box.appendChild(retry);
                return;
            }
            if (filesLoading && !filesTree) {
                box.appendChild(filesNotice('正在读…', 'muted'));
                return;
            }
            if (!filesTree) return;
            if (!filesTree.length) {
                box.appendChild(filesNotice('（白名单里是空的）', 'muted'));
                return;
            }
            filesTree.forEach(node => box.appendChild(filesRow(node, 0)));
        }

        function filesRow(node, depth) {
            const wrap = document.createElement('div');
            const isDir = node.type === 'dir';
            const expanded = isDir && filesExpanded.has(node.id);

            const row = document.createElement('div');
            row.dataset.fileNode = String(node.id);
            row.dataset.fileKind = isDir ? 'dir' : 'file';
            row.className = 'flex items-start gap-1.5 rounded-lg px-2 py-1 cursor-pointer select-none '
                + (node.id === filesSelectedId
                    ? 'bg-stone-200/70 text-stone-900'
                    : 'hover:bg-stone-100 active:bg-stone-200');
            row.style.paddingLeft = (8 + depth * 14) + 'px';

            const icon = document.createElement('span');
            icon.className = 'shrink-0 text-note leading-5 h-5 inline-flex items-center text-stone-500';
            icon.innerHTML = iconSvg(isDir ? (expanded ? 'FolderOpen' : 'Folder') : 'FileText', 14);

            const name = document.createElement('span');
            name.className = 'flex-1 min-w-0 text-tree leading-5 break-words';
            name.textContent = node.name;

            row.appendChild(icon);
            row.appendChild(name);
            if (!isDir && node.size !== undefined && node.size !== null) {
                const meta = document.createElement('span');
                meta.className = 'shrink-0 text-tiny leading-5 text-stone-300';
                meta.textContent = filesSizeText(node.size);
                row.appendChild(meta);
            }
            row.onclick = () => {
                if (isDir) {
                    if (filesExpanded.has(node.id)) filesExpanded.delete(node.id);
                    else filesExpanded.add(node.id);
                    filesRenderTree();
                } else {
                    filesOpenFile(node);
                }
            };
            wrap.appendChild(row);

            if (isDir && expanded) {
                const kids = node.children || [];
                if (node.error) {
                    const n = filesNotice(node.error, 'error');
                    n.style.marginLeft = (8 + (depth + 1) * 14) + 'px';
                    wrap.appendChild(n);
                } else if (!kids.length) {
                    const n = filesNotice('（这个文件夹是空的）', 'muted');
                    n.style.marginLeft = (8 + (depth + 1) * 14) + 'px';
                    wrap.appendChild(n);
                } else {
                    kids.forEach(k => wrap.appendChild(filesRow(k, depth + 1)));
                    if (node.truncated) {
                        const n = filesNotice('（这个文件夹里的东西太多了，只列了前面 ' + node.truncated + ' 个）', 'muted');
                        n.style.marginLeft = (8 + (depth + 1) * 14) + 'px';
                        wrap.appendChild(n);
                    }
                }
            }
            return wrap;
        }

        async function filesOpenFile(node) {
            filesSelectedId = node.id;
            filesRenderTree();
            // 手机上这是「第二层」：把列表收起来，露出正文；桌面那条 class 不起作用（CSS 里只在窄屏认）
            const view = document.getElementById('view-todo');
            if (view) view.classList.add('files-showing-detail');
            const box = document.getElementById('files-detail');
            const title = document.getElementById('files-detail-title');
            if (title) title.textContent = node.name || '';
            if (!box) return;
            box.textContent = '';
            box.appendChild(filesNotice('正在读…', 'muted'));
            try {
                const res = await fetch(FILES_BASE + 'read?path=' + encodeURIComponent(node.id),
                    { headers: { 'Accept': 'application/json' } });
                const data = await filesJson(res);
                if (!data) throw new Error('HTTP ' + res.status + '，回的还不是 JSON');
                filesRenderFile(node, data || {});
            } catch (e) {
                filesRenderFile(node, { ok: false, error: '连不上文件服务 / 回包看不懂（' + ((e && e.message) || e) + '）' });
            }
        }

        function filesRenderFile(node, data) {
            const box = document.getElementById('files-detail');
            if (!box) return;
            const title = document.getElementById('files-detail-title');
            if (title) title.textContent = node.name || '';
            box.textContent = '';
            box.scrollTop = 0;

            if (!data || data.ok === false) {
                box.appendChild(filesNotice('读不到：' + ((data && data.error) || '文件服务没有回话'), 'error'));
                return;
            }

            const bits = [];
            if (data.path) bits.push(data.path);
            if (data.size !== undefined && data.size !== null) bits.push(filesSizeText(data.size));
            if (bits.length) {
                const meta = document.createElement('div');
                meta.className = 'mb-2 text-tiny text-stone-400 break-all';
                meta.textContent = bits.join(' · ');
                box.appendChild(meta);
            }
            if (data.message) box.appendChild(filesNotice(data.message, 'muted'));

            if (data.kind === 'text') {
                const pre = document.createElement('pre');
                pre.className = 'whitespace-pre-wrap break-words font-sans text-note-plus leading-relaxed text-stone-700';
                pre.textContent = data.text || '';
                box.appendChild(pre);
                if (data.truncated) {
                    box.appendChild(filesNotice('（文件太大，这儿只显示了前面 '
                        + filesSizeText(data.limit || 1048576) + '，剩下的没读进来）', 'muted'));
                }
            }
        }

        // 手机上从正文退回列表
        function filesBackToList() {
            const view = document.getElementById('view-todo');
            if (view) view.classList.remove('files-showing-detail');
        }

