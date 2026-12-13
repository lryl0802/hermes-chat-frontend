/* 小剧场：/pages/theater/ 是电子书页，主对话里由 Theater.open() 打开弹窗。
 * 对话发送只调用主页面已有的 enqueueUserMessage，不另建会话，也不另跑模型请求。
 */
(function (global) {
    'use strict';

    const doc = global.document;
    if (!doc) return;

    const BLOCK_END = '[[块结束]]';
    const MAX_DIALOG_MESSAGES = 24;
    let dialog = null;
    let dialogBooks = [];
    let dialogBooksLoading = null;
    let selectedBook = null;
    let selectedMeta = null;
    let activeBlock = null;
    let conversationFloorTs = 0;
    let conversationSignature = '';
    let conversationTimer = 0;
    let chatObserver = null;
    let selectionToken = 0;
    const metaCache = new Map();
    const chapterCache = new Map();
    const chapterVoiceDurations = new Map();
    let currentTheaterVoiceAudio = null;

    function make(tag, className, text) {
        const node = doc.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    async function fetchJson(url) {
        const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
        const body = await response.json().catch(() => null);
        if (!response.ok) {
            throw new Error((body && body.error) || `服务器回了 ${response.status}`);
        }
        return body;
    }

    async function fetchText(url) {
        const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
        if (!response.ok) {
            const body = await response.json().catch(() => null);
            throw new Error((body && body.error) || `服务器回了 ${response.status}`);
        }
        return response.text();
    }

    function storyTitle(book) {
        return String(book && (book.title || book.id) || '未命名故事').trim() || '未命名故事';
    }

    function storyId(book) {
        return String(book && book.id || '').trim();
    }

    function updatedText(value) {
        const seconds = Number(value);
        if (!Number.isFinite(seconds) || seconds <= 0) return '';
        const date = new Date(seconds * 1000);
        if (Number.isNaN(date.getTime())) return '';
        try {
            return new Intl.DateTimeFormat('zh-CN', {
                timeZone: 'Asia/Shanghai',
                month: 'numeric',
                day: 'numeric'
            }).format(date);
        } catch (error) {
            return `${date.getMonth() + 1}月${date.getDate()}日`;
        }
    }

    function chapterNumber(chapter) {
        const value = Number(chapter && chapter.n);
        return Number.isInteger(value) && value > 0 ? value : null;
    }

    function chapterAudioUrl(chapter) {
        const value = chapter && chapter.audio;
        return typeof value === 'string' ? value.trim() : '';
    }

    function voiceWxTime(sec) {
        if (!isFinite(sec) || sec < 0) return '';
        const n = Math.max(1, Math.round(sec));
        if (n < 60) return `${n}"`;
        const m = Math.floor(n / 60);
        const r = n % 60;
        return `${m}'${String(r).padStart(2, '0')}"`;
    }

    function voiceBarWidth(sec) {
        if (!isFinite(sec) || sec <= 0) return 150;
        return Math.round(Math.min(280, 120 + sec * 5));
    }

    function makeChapterVoiceBar(chapter, reader) {
        const url = chapterAudioUrl(chapter);
        if (!url) return null;
        const number = chapterNumber(chapter);
        const title = String(chapter.title || `第 ${number} 章`).trim() || '本章';
        const bar = make('div', `theater-voice-bar${reader ? ' theater-voice-bar-reader' : ''}`);
        bar.dataset.voiceState = 'idle';
        bar.setAttribute('role', 'button');
        bar.setAttribute('tabindex', '0');
        bar.setAttribute('aria-pressed', 'false');
        bar.setAttribute('aria-label', `播放${title}的语音`);
        bar.style.setProperty('--voice-width', `${voiceBarWidth(NaN)}px`);

        const icon = make('span', 'theater-voice-icon vb-wave');
        icon.innerHTML = '<i></i><i></i><i></i>';
        icon.setAttribute('aria-hidden', 'true');

        const wave = make('div', 'theater-voice-wave');
        const BAR_COUNT = 22;
        const HEIGHTS = [.30, .55, .85, 1, .72, .45, 1, .62, .38, .88, .70, .95, .52, .80, .42, .90, .66, .34, .76, .58, .96, .48];
        const bars = [];
        for (let index = 0; index < BAR_COUNT; index++) {
            const barLine = make('i', 'vb-bar');
            barLine.style.height = `${Math.round(HEIGHTS[index % HEIGHTS.length] * 22)}px`;
            wave.appendChild(barLine);
            bars.push(barLine);
        }

        const time = make('span', 'theater-voice-time');
        const audio = make('audio', 'theater-voice-audio');
        audio.preload = 'metadata';

        bar.append(icon, wave, time, audio);

        const duration = () => {
            if (Number.isFinite(audio.duration) && audio.duration > 0) return audio.duration;
            const cached = Number(chapterVoiceDurations.get(url));
            return Number.isFinite(cached) && cached > 0 ? cached : NaN;
        };
        const paint = () => {
            if (bar.dataset.voiceState === 'error') return;
            const total = duration();
            const current = Number(audio.currentTime) || 0;
            const midway = !audio.paused || current > 0;
            const shown = midway && Number.isFinite(total) ? Math.max(0, total - current) : total;
            time.textContent = Number.isFinite(shown) ? voiceWxTime(shown) : '';
            const progress = Number.isFinite(total) && total > 0
                ? Math.min(1, Math.max(0, current / total))
                : 0;
            const lit = Math.round(progress * bars.length);
            bars.forEach((line, index) => line.classList.toggle('is-lit', index < lit));
            bar.style.setProperty('--voice-width', `${voiceBarWidth(total)}px`);
        };
        const rememberDuration = () => {
            if (Number.isFinite(audio.duration) && audio.duration > 0) {
                chapterVoiceDurations.set(url, audio.duration);
            }
            paint();
        };
        const setState = state => {
            if (bar.dataset.voiceState === 'error') return;
            bar.dataset.voiceState = state;
            const playing = state === 'playing';
            icon.classList.toggle('is-playing', playing);
            bar.setAttribute('aria-pressed', playing ? 'true' : 'false');
            bar.setAttribute('aria-label', `${playing ? '暂停' : '播放'}${title}的语音`);
        };
        const fail = () => {
            if (bar.dataset.voiceState === 'error') return;
            if (currentTheaterVoiceAudio === audio) currentTheaterVoiceAudio = null;
            bar.dataset.voiceState = 'error';
            bar.classList.add('is-error');
            bar.removeAttribute('role');
            bar.removeAttribute('tabindex');
            bar.removeAttribute('aria-pressed');
            bar.setAttribute('aria-label', `${title}的语音加载失败`);
            const message = make('span', '', '语音加载失败');
            bar.replaceChildren(message, audio);
        };
        const seekTo = clientX => {
            const total = duration();
            if (!Number.isFinite(total)) return;
            const rect = wave.getBoundingClientRect();
            const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
            try {
                audio.currentTime = ratio * total;
            } catch (error) {
                return;
            }
            paint();
        };

        let drag = null;
        let swallowClick = false;
        wave.addEventListener('pointerdown', event => {
            if (event.pointerType === 'mouse' && event.button !== 0) return;
            if (bar.dataset.voiceState === 'error') return;
            drag = { x0: event.clientX, moved: false };
            try {
                wave.setPointerCapture(event.pointerId);
            } catch (error) {
                // Pointer capture is a convenience; drag still works without it.
            }
        });
        wave.addEventListener('pointermove', event => {
            if (!drag) return;
            if (!drag.moved && Math.abs(event.clientX - drag.x0) > 4) drag.moved = true;
            if (drag.moved) seekTo(event.clientX);
        });
        wave.addEventListener('pointerup', event => {
            if (drag && drag.moved) {
                event.preventDefault();
                event.stopPropagation();
                swallowClick = true;
                global.setTimeout(() => { swallowClick = false; }, 0);
            }
            drag = null;
        });
        wave.addEventListener('pointercancel', () => {
            drag = null;
        });

        const toggle = () => {
            if (bar.dataset.voiceState === 'error') return;
            if (!audio.paused) {
                audio.pause();
                return;
            }
            let attempt;
            try {
                attempt = audio.play();
            } catch (error) {
                fail();
                return;
            }
            if (attempt && typeof attempt.catch === 'function') {
                attempt.catch(error => {
                    if (error && error.name === 'NotSupportedError') fail();
                    else {
                        setState(audio.currentTime > 0 ? 'paused' : 'idle');
                        paint();
                    }
                });
            }
        };

        audio.addEventListener('loadedmetadata', rememberDuration);
        audio.addEventListener('durationchange', rememberDuration);
        audio.addEventListener('timeupdate', paint);
        audio.addEventListener('play', () => {
            if (currentTheaterVoiceAudio && currentTheaterVoiceAudio !== audio) {
                const previous = currentTheaterVoiceAudio;
                previous.pause();
                try {
                    previous.currentTime = 0;
                } catch (error) {
                    // Some media engines do not expose writable currentTime until metadata loads.
                }
                previous.dispatchEvent(new global.Event('timeupdate'));
            }
            currentTheaterVoiceAudio = audio;
            setState('playing');
            paint();
        });
        audio.addEventListener('pause', () => {
            setState(audio.currentTime > 0 ? 'paused' : 'idle');
            paint();
        });
        audio.addEventListener('ended', () => {
            try {
                audio.currentTime = 0;
            } catch (error) {
                // Keep the ended state readable even when resetting is unavailable.
            }
            if (currentTheaterVoiceAudio === audio) currentTheaterVoiceAudio = null;
            setState('idle');
            paint();
        });
        audio.addEventListener('error', fail);
        bar.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            if (swallowClick) {
                swallowClick = false;
                return;
            }
            toggle();
        });
        bar.addEventListener('keydown', event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            toggle();
        });

        audio.src = url;
        paint();
        return bar;
    }

    function sortedChapters(meta) {
        return (meta && Array.isArray(meta.chapters) ? meta.chapters : [])
            .filter(chapter => chapterNumber(chapter) !== null)
            .slice()
            .sort((a, b) => chapterNumber(a) - chapterNumber(b));
    }

    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, char => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        })[char]);
    }

    function inlineMarkdown(value) {
        const codes = [];
        let text = escapeHtml(value);
        text = text.replace(/`([^`\n]+)`/g, (match, code) => {
            codes.push(code);
            return `\u0000C${codes.length - 1}\u0000`;
        });

        const links = [];
        const pushLink = (label, url) => {
            links.push({ label: label, url: url });
            return `\u0000L${links.length - 1}\u0000`;
        };
        text = text.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, (match, label, url) => pushLink(label, url));
        text = text.replace(/(https?:\/\/[A-Za-z0-9\-._~:\/?#\[\]@!$&()*+,;=%]+)/g, match => {
            const trailing = (match.match(/[.,:!?)\]}'"」’]+$/) || [''])[0];
            const url = trailing ? match.slice(0, -trailing.length) : match;
            return pushLink(url, url) + trailing;
        });

        text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
        text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
        text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>');
        text = text.replace(/\u0000L(\d+)\u0000/g, (match, index) => {
            const link = links[Number(index)];
            return `<a href="${link.url}" target="_blank" rel="noopener noreferrer">${link.label}</a>`;
        });
        text = text.replace(/\u0000C(\d+)\u0000/g, (match, index) =>
            `<code>${codes[Number(index)]}</code>`);
        return text;
    }

    // 只做故事正文需要的 Markdown：标题、段落、列表、引用、分隔线和围栏代码块。
    // 先转义再拼标签，数据里的 HTML 不会执行。
    function renderMarkdown(source) {
        const lines = String(source == null ? '' : source).replace(/\r\n?/g, '\n').split('\n');
        const output = [];
        let paragraph = [];
        let list = null;

        function flushParagraph() {
            if (!paragraph.length) return;
            output.push(`<p>${inlineMarkdown(paragraph.join('\n')).replace(/\n/g, '<br>')}</p>`);
            paragraph = [];
        }

        function flushList() {
            if (!list) return;
            output.push(`<${list.tag}>${list.items.map(item => `<li>${inlineMarkdown(item)}</li>`).join('')}</${list.tag}>`);
            list = null;
        }

        function flush() {
            flushParagraph();
            flushList();
        }

        for (let index = 0; index < lines.length; index++) {
            const line = lines[index];
            if (/^\s*```/.test(line)) {
                flush();
                const code = [];
                index++;
                while (index < lines.length && !/^\s*```/.test(lines[index])) {
                    code.push(lines[index]);
                    index++;
                }
                output.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
                continue;
            }
            if (!line.trim()) {
                flush();
                continue;
            }

            const heading = line.match(/^(#{1,6})\s+(.+)$/);
            if (heading) {
                flush();
                const level = Math.min(6, Math.max(2, heading[1].length));
                output.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`);
                continue;
            }

            if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
                flush();
                output.push('<hr>');
                continue;
            }

            if (/^&gt;\s?/.test(escapeHtml(line))) {
                flush();
                const quote = [];
                while (index < lines.length && /^>\s?/.test(lines[index])) {
                    quote.push(lines[index].replace(/^>\s?/, ''));
                    index++;
                }
                index--;
                output.push(`<blockquote>${inlineMarkdown(quote.join('\n')).replace(/\n/g, '<br>')}</blockquote>`);
                continue;
            }

            const unordered = line.match(/^\s*[-*・]\s+(.+)$/);
            const ordered = line.match(/^\s*\d+\.\s+(.+)$/);
            if (unordered || ordered) {
                flushParagraph();
                const tag = unordered ? 'ul' : 'ol';
                if (!list || list.tag !== tag) {
                    flushList();
                    list = { tag: tag, items: [] };
                }
                list.items.push((unordered || ordered)[1]);
                continue;
            }

            flushList();
            paragraph.push(line);
        }
        flush();
        return output.join('');
    }

    function paintMarkdown(host, source) {
        host.innerHTML = renderMarkdown(source);
    }

    function settingWithSummaries(meta) {
        const parts = [];
        const setting = String(meta && meta.setting || '').trim();
        if (setting) parts.push(setting);
        sortedChapters(meta).forEach(chapter => {
            const summary = String(chapter.summary || '').trim();
            if (!summary) return;
            const title = String(chapter.title || `第 ${chapterNumber(chapter)} 章`).trim();
            parts.push(`**${title}**\n${summary}`);
        });
        return parts.join('\n\n');
    }

    function buildPageBook(book, index, requestChapter) {
        const id = storyId(book);
        const title = storyTitle(book);
        if (!id) return null;

        const details = make('details', 'theater-book');
        details.dataset.storyId = id;
        const summary = make('summary');
        const summaryCopy = make('span', 'theater-book-summary');
        summaryCopy.appendChild(make('span', 'theater-book-title', title));
        const updated = updatedText(book.updated);
        summaryCopy.appendChild(make('span', 'theater-book-updated', updated ? `最近更新 ${updated}` : `第 ${index + 1} 本`));
        summary.appendChild(summaryCopy);
        details.appendChild(summary);

        const body = make('div', 'theater-book-body');
        details.appendChild(body);
        const reader = make('article', 'theater-reader');
        reader.hidden = true;
        let metaPromise = null;
        let meta = null;
        // 记录当前展开的章节，再次点击同一章可收起。
        let openChapterNo = null;

        async function loadMeta() {
            if (meta) return meta;
            if (metaPromise) return metaPromise;
            body.replaceChildren(make('p', 'theater-loading', '这本书正在打开…'));
            metaPromise = fetchJson(`/stories/${encodeURIComponent(id)}`).then(value => {
                if (!value || typeof value !== 'object' || !Array.isArray(value.chapters)) {
                    throw new Error('这本书的 meta.json 形状不对');
                }
                meta = value;
                paintBook();
                return meta;
            }).catch(error => {
                body.replaceChildren(make('p', 'theater-error', `这本书没打开：${error.message}`));
                metaPromise = null;
                throw error;
            });
            return metaPromise;
        }

        // 当前开着哪一章，就把那一行点亮，箭头转向下（提示再点会收）
        function markOpenChapter() {
            const buttons = global.document.querySelectorAll('.theater-chapter-button');
            buttons.forEach(btn => {
                btn.classList.toggle('is-open', Number(btn.dataset.chapter) === openChapterNo);
            });
        }

        function closeReader() {
            reader.hidden = true;
            reader.replaceChildren();
            openChapterNo = null;
            markOpenChapter();
            const url = new URL(global.location.href);
            url.searchParams.delete('chapter');
            global.history.replaceState(null, '', url);
        }

        async function openChapter(number) {
            const numeric = Number(number);
            if (!Number.isInteger(numeric) || !meta) return;
            const chapter = sortedChapters(meta).find(item => chapterNumber(item) === numeric);
            if (!chapter) return;

            // 支持点击同一章节标题切换展开与收起。
            // 同一章再点一次 = 收起；换一章 = 换正文。
            if (openChapterNo === numeric && !reader.hidden) {
                closeReader();
                return;
            }
            openChapterNo = numeric;
            markOpenChapter();

            reader.hidden = false;
            reader.replaceChildren(make('p', 'theater-loading', '正文取的路上…'));
            const cacheKey = `${id}/${numeric}`;
            try {
                let text = chapterCache.get(cacheKey);
                if (text === undefined) {
                    text = await fetchText(`/stories/${encodeURIComponent(id)}/${numeric}`);
                    chapterCache.set(cacheKey, text);
                }
                text = String(text || '').replace(/^\uFEFF/, '').replace(/^\s*#\s+([^\n]+)\n+/, (markdown, heading) => (
                    heading.trim() === String(chapter.title || '').trim() ? '' : markdown
                ));
                const head = make('header', 'theater-reader-head');
                head.appendChild(make('span', 'theater-chapter-kicker', `第 ${numeric} 章`));
                head.appendChild(make('h3', '', String(chapter.title || `第 ${numeric} 章`)));
                const prose = make('div', 'theater-prose');
                paintMarkdown(prose, text || '这一章还没有正文。');
                const readerParts = [head];
                const readerVoice = makeChapterVoiceBar(chapter, true);
                if (readerVoice) {
                    const listen = make('div', 'theater-reader-listen');
                    listen.appendChild(readerVoice);
                    readerParts.push(listen);
                }
                readerParts.push(prose);
                reader.replaceChildren(...readerParts);
                const url = new URL(global.location.href);
                url.searchParams.set('story', id);
                url.searchParams.set('chapter', String(numeric));
                global.history.replaceState(null, '', url);
                reader.scrollIntoView({ behavior: 'smooth', block: 'start' });
            } catch (error) {
                reader.replaceChildren(make('p', 'theater-error', `正文没取到：${error.message}`));
            }
        }

        function paintBook() {
            // 设定区块同样支持折叠，与分章列表保持一致样式，
            // 现在分章能折、设定还是摊开的，看着不太统一。」——加上，跟分章同一套。
            const settingSection = make('details', 'theater-setting');
            settingSection.open = true;
            const settingHead = make('summary', 'theater-setting-kicker theater-foldhead');
            settingHead.appendChild(make('span', '', '设定'));
            settingHead.appendChild(make('span', 'theater-foldmark', '⌄'));
            settingSection.appendChild(settingHead);
            const settingProse = make('div', 'theater-prose');
            const completeSetting = settingWithSummaries(meta);
            paintMarkdown(settingProse, completeSetting || '这本书还没有写设定。');
            settingSection.appendChild(settingProse);

            // 分章列表整体支持折叠。
            // 对分章列表区域添加折叠交互。
            // 之前只给书名做了折叠，分章这个卡片一直是摊开的。
            const chaptersSection = make('details', 'theater-chapters');
            chaptersSection.open = true;
            const chapterHead = make('summary', 'theater-chapter-kicker theater-foldhead');
            chapterHead.appendChild(make('span', '', '分章'));
            chapterHead.appendChild(make('span', 'theater-foldmark', '⌄'));
            chaptersSection.appendChild(chapterHead);
            const list = make('div', 'theater-chapter-list');
            const chapters = sortedChapters(meta);
            if (!chapters.length) {
                list.appendChild(make('p', 'theater-placeholder', '还没有章节。'));
            } else {
                chapters.forEach(chapter => {
                    const number = chapterNumber(chapter);
                    const row = make('div', 'theater-chapter-row');
                    const button = make('button', 'theater-chapter-button');
                    button.type = 'button';
                    button.appendChild(make('span', '', String(number).padStart(3, '0')));
                    button.appendChild(make('span', '', String(chapter.title || `第 ${number} 章`)));
                    button.dataset.chapter = String(number);
                    button.appendChild(make('span', '', '→'));
                    button.addEventListener('click', () => openChapter(number));
                    row.appendChild(button);
                    const voiceBar = makeChapterVoiceBar(chapter, false);
                    if (voiceBar) row.appendChild(voiceBar);
                    list.appendChild(row);
                });
            }
            chaptersSection.appendChild(list);
            body.replaceChildren(settingSection, chaptersSection, reader);
            markOpenChapter();
        }

        details.addEventListener('toggle', () => {
            if (!details.open) return;
            loadMeta().then(() => {
                if (requestChapter !== null && requestChapter !== undefined) {
                    const wanted = Number(requestChapter);
                    requestChapter = null;
                    openChapter(wanted);
                }
            }).catch(() => {});
        });
        // 删掉了这里原来的手动开合：
        //     summary.addEventListener('click', event => {
        //         event.preventDefault();
        //         details.open = !details.open;
        //     });
        // <details>/<summary> 原生就会开合，这里再手动切一次是打架。
        // 点击已展开章节的标题时收起正文——
        // 点过某一章之后再点书名，开合就失效了。
        // 交给浏览器原生行为最稳，这里什么都不用做。

        return {
            details: details,
            loadMeta: loadMeta,
            id: id,
            requestChapter: requestChapter
        };
    }

    async function bootPage() {
        const host = doc.querySelector('[data-theater-books]');
        if (!host) return;
        const reload = doc.querySelector('[data-theater-reload]');
        const params = new URLSearchParams(global.location.search);
        const requestedStory = params.get('story') || '';
        const requestedChapter = params.get('chapter');
        let pageBooks = [];

        async function load(force) {
            host.replaceChildren(make('p', 'theater-placeholder', '书单取的路上…'));
            try {
                if (force) metaCache.clear();
                const books = await fetchJson('/stories');
                if (!Array.isArray(books)) throw new Error('书单不是数组');
                pageBooks = [];
                host.replaceChildren();
                books.forEach((book, index) => {
                    const installed = buildPageBook(
                        book,
                        index,
                        requestedStory && storyId(book) === requestedStory ? requestedChapter : null
                    );
                    if (!installed) return;
                    pageBooks.push(installed);
                    host.appendChild(installed.details);
                });
                if (!pageBooks.length) {
                    host.appendChild(make('p', 'theater-placeholder', '书架上还没有书。'));
                    return;
                }
                const wanted = pageBooks.find(item => item.id === requestedStory);
                if (wanted) {
                    wanted.details.open = true;
                    await wanted.loadMeta();
                }
            } catch (error) {
                host.replaceChildren(make('p', 'theater-error', `书单没取到：${error.message}`));
            }
        }

        if (reload) reload.addEventListener('click', () => load(true));
        await load(false);
    }

    function ensureDialog() {
        if (dialog) return dialog;
        const root = make('div', 'theater-overlay hidden');
        root.id = 'theater-dialog';
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'true');
        root.setAttribute('aria-labelledby', 'theater-dialog-title');
        root.innerHTML = [
            '<div class="theater-dialog-backdrop" data-theater-close></div>',
            '<section class="theater-dialog-shell">',
            '  <header class="theater-dialog-head">',
            '    <div><span>STORY ROOM</span><h2 id="theater-dialog-title">小剧场</h2></div>',
            '    <button type="button" class="theater-dialog-close" data-theater-close aria-label="关掉小剧场">×</button>',
            '  </header>',
            '  <section class="theater-dialog-upper" aria-label="故事目录">',
            '    <span class="theater-dialog-label">书名目录</span>',
            '    <div class="theater-dialog-books" data-theater-dialog-books></div>',
            '    <button type="button" class="theater-dialog-latest" data-theater-latest disabled>看最新章节</button>',
            '    <div class="theater-dialog-status" data-theater-status>选一本书，我们就从这里接着写。</div>',
            '  </section>',
            '  <div class="theater-dialog-divider"></div>',
            '  <section class="theater-dialog-chat">',
            '    <div class="theater-dialog-chat-head"><b>对话</b><small>接着说，改哪里都行</small></div>',
            '    <div class="theater-dialog-conversation" data-theater-conversation aria-live="polite"></div>',
            '    <div class="theater-dialog-composer">',
            '      <textarea class="theater-dialog-input" data-theater-input rows="1" disabled aria-label="对小剧场说的话" placeholder="先选一本书，再接着说"></textarea>',
            '      <button type="button" class="theater-dialog-send" data-theater-send disabled aria-label="发送">↑</button>',
            '    </div>',
            '  </section>',
            '  <section class="theater-dialog-reader" data-theater-reader hidden>',
            '    <header class="theater-dialog-reader-head">',
            '      <button type="button" class="theater-dialog-reader-back" data-theater-reader-back aria-label="回到对话">←</button>',
            '      <b data-theater-reader-title></b>',
            '    </header>',
            '    <div class="theater-dialog-reader-body" data-theater-reader-body></div>',
            '  </section>',
            '</section>'
        ].join('');
        doc.body.appendChild(root);

        dialog = {
            root: root,
            booksHost: root.querySelector('[data-theater-dialog-books]'),
            latestButton: root.querySelector('[data-theater-latest]'),
            status: root.querySelector('[data-theater-status]'),
            conversation: root.querySelector('[data-theater-conversation]'),
            input: root.querySelector('[data-theater-input]'),
            sendButton: root.querySelector('[data-theater-send]'),
            reader: root.querySelector('[data-theater-reader]'),
            readerTitle: root.querySelector('[data-theater-reader-title]'),
            readerBody: root.querySelector('[data-theater-reader-body]'),
            readerBack: root.querySelector('[data-theater-reader-back]')
        };

        root.querySelectorAll('[data-theater-close]').forEach(button => {
            button.addEventListener('click', closeDialog);
        });
        dialog.latestButton.addEventListener('click', openLatestChapter);
        if (dialog.readerBack) {
            dialog.readerBack.addEventListener('click', () => {
                if (dialog.reader) dialog.reader.hidden = true;
            });
        }
        dialog.sendButton.addEventListener('click', sendDialogMessage);
        dialog.input.addEventListener('input', autoGrowDialogInput);
        dialog.input.addEventListener('keydown', event => {
            if (event.isComposing || event.keyCode === 229 || event.key !== 'Enter' || event.shiftKey) return;
            const coarse = typeof global.matchMedia === 'function'
                && global.matchMedia('(pointer: coarse)').matches;
            if (coarse) return;
            event.preventDefault();
            sendDialogMessage();
        });
        doc.addEventListener('keydown', event => {
            if (event.key === 'Escape' && !dialog.root.classList.contains('hidden')) closeDialog();
        });
        return dialog;
    }

    function setDialogStatus(text, isError) {
        if (!dialog) return;
        dialog.status.textContent = text;
        dialog.status.classList.toggle('is-error', !!isError);
    }

    function autoGrowDialogInput() {
        if (!dialog) return;
        const input = dialog.input;
        input.style.height = 'auto';
        input.style.height = `${Math.min(96, Math.max(42, input.scrollHeight || 42))}px`;
    }

    function setComposerEnabled(enabled) {
        if (!dialog) return;
        dialog.input.disabled = !enabled;
        dialog.sendButton.disabled = !enabled;
        dialog.input.placeholder = enabled
            ? `接着聊《${storyTitle(selectedBook)}》…`
            : '先选一本书，再接着说';
    }

    async function refreshDialogBooks() {
        if (!dialog) return;
        if (dialogBooksLoading) return dialogBooksLoading;
        const token = ++selectionToken;
        dialog.booksHost.replaceChildren(make('p', 'theater-loading', '书单取的路上…'));
        dialogBooksLoading = fetchJson('/stories').then(books => {
            if (token !== selectionToken) return;
            if (!Array.isArray(books)) throw new Error('书单不是数组');
            dialogBooks = books.filter(book => storyId(book));
            paintDialogBooks();
        }).catch(error => {
            if (token !== selectionToken) return;
            dialogBooks = [];
            dialog.booksHost.replaceChildren(make('p', 'theater-error', `书单没取到：${error.message}`));
        }).finally(() => {
            dialogBooksLoading = null;
        });
        return dialogBooksLoading;
    }

    function paintDialogBooks() {
        if (!dialog) return;
        dialog.booksHost.replaceChildren();
        if (!dialogBooks.length) {
            dialog.booksHost.appendChild(make('p', 'theater-placeholder', '书架上还没有书。'));
            return;
        }
        dialogBooks.forEach(book => {
            const button = make('button', 'theater-dialog-book');
            button.type = 'button';
            button.setAttribute('aria-pressed', selectedBook && storyId(selectedBook) === storyId(book) ? 'true' : 'false');
            const title = make('span', '', storyTitle(book));
            const updated = updatedText(book.updated);
            const note = make('small', '', updated || '翻开');
            button.append(title, note);
            button.addEventListener('click', () => selectDialogBook(book));
            dialog.booksHost.appendChild(button);
        });
    }

    function markerTitle(value) {
        return String(value || '').replace(/[\r\n]+/g, ' ').trim();
    }

    function endActiveBlock() {
        if (!activeBlock) return;
        if (typeof global.enqueueUserMessage === 'function') {
            try {
                global.enqueueUserMessage(BLOCK_END);
            } catch (error) {
                console.warn('[小剧场] 块结束没送出去：', error && error.message ? error.message : error);
            }
        }
        activeBlock = null;
        conversationFloorTs = 0;
        conversationSignature = '';
    }

    async function selectDialogBook(book) {
        if (!dialog) return;
        const id = storyId(book);
        if (!id) return;
        if (selectedBook && storyId(selectedBook) === id && activeBlock) {
            dialog.input.focus();
            return;
        }
        const token = ++selectionToken;
        setDialogStatus(`正在翻开《${storyTitle(book)}》…`);
        try {
            let meta = metaCache.get(id);
            if (!meta) {
                meta = await fetchJson(`/stories/${encodeURIComponent(id)}`);
                if (!meta || typeof meta !== 'object' || !Array.isArray(meta.chapters)) {
                    throw new Error('meta.json 形状不对');
                }
                metaCache.set(id, meta);
            }
            if (token !== selectionToken || dialog.root.classList.contains('hidden')) return;
            if (typeof global.ensureHermesSession === 'function') {
                try {
                    await global.ensureHermesSession();
                } catch (error) {
                    // 发送队列自己还会重试；这里不替它改状态。
                }
            }
            if (token !== selectionToken || dialog.root.classList.contains('hidden')) return;
            if (typeof global.enqueueUserMessage !== 'function') {
                throw new Error('主对话发消息函数还没准备好');
            }

            endActiveBlock();
            selectedBook = book;
            selectedMeta = meta;
            dialog.latestButton.disabled = sortedChapters(meta).length === 0;
            const title = markerTitle(meta.title || storyTitle(book));
            // 在开场消息中明确写出故事目录路径与续写步骤，防止上下文压缩后遗失约定。
            const marker = `[[块开始: 小剧场·${title} | theater]]`;
            const sid = storyId(book);
            const base = `/path/to/stories/${sid}`;
            const firstMessage = [
                marker,
                '',
                `续写《${title}》。`,
                '',
                '【动笔之前，按这个顺序读】',
                `1. ${base}/meta.json 里的 setting 字段——人物设定、关系、规矩、八年里已经发生过的事，全在那儿。不读完不要动笔。`,
                `2. ${base}/chapters/ 里编号最大的那一章，从它结尾往下接。`,
                '',
                '【写完一章要做的，一步都别省】',
                `3. 正文写成 ${base}/chapters/00N.md，N 接着往下排，三位数补零。`,
                '4. 往 meta.json 的 chapters[] 里加一条：{"n": 编号, "title": "章名", "summary": "第N章 · 章名：一句话摘要", "file": "00N.md"}。',
                '   摘要**开头要带章号**，格式为「第N章 · 章名：」，后面接一句话。',
                '   摘要要写清这一章到底发生了什么，不要写"推进了感情"这种空话——以后的我要靠它回忆。',
                '5. 如果这一章定了新人、新规矩，或者推翻了设定里已有的东西，**顺手把 setting 也改了**。不改的话后面几章会自相矛盾。',
                '',
                '【写法】',
                '一章 2000–3000 字。第三人称，遵循设定中约定的叙事视角。',
                '不留钩子，不写总结，不在正文里解释人物动机。',
            ].join('\n');
            const sent = global.enqueueUserMessage(firstMessage);
            if (!sent) throw new Error('这条没进主对话');
            activeBlock = { id: id, title: title };
            conversationFloorTs = Number(sent.ts) || Date.now();
            conversationSignature = '';
            setComposerEnabled(true);
            setDialogStatus(`正在聊《${title}》。`);
            paintDialogBooks();
            renderDialogConversation(true);
            autoGrowDialogInput();
            dialog.input.focus();
        } catch (error) {
            if (token !== selectionToken) return;
            setDialogStatus(`没翻开：${error.message}`, true);
        }
    }

    async function openLatestChapter() {
        if (!selectedBook) return;
        // 每次点击重新拉取最新 meta，确保能看到新写章节。
        // 原来用的是「点书名那一刻」缓存下来的 meta，之后新加的章节它当然不知道。
        // 所以点这个按钮的时候重新拉一次，拉不到才退回旧的。
        let fresh = selectedMeta;
        try {
            fresh = await fetchJson(`/stories/${encodeURIComponent(storyId(selectedBook))}`);
            if (fresh && Array.isArray(fresh.chapters)) {
                selectedMeta = fresh;
                dialog.latestButton.disabled = sortedChapters(fresh).length === 0;
            } else {
                fresh = selectedMeta;
            }
        } catch (error) {
            fresh = selectedMeta;
        }
        if (!fresh) return;
        const chapters = sortedChapters(fresh);
        const last = chapters[chapters.length - 1];
        if (!last) {
            setDialogStatus('这本书还没有章节。', true);
            return;
        }
        // 在当前弹窗内叠层阅读章节，避免打开新标签页导致会话块状态丢失。
        await showChapterInDialog(selectedBook, last);
    }

    async function showChapterInDialog(book, chapter) {
        if (!dialog || !dialog.reader) return;
        const sid = storyId(book);
        const n = chapterNumber(chapter);
        const cacheKey = `${sid}:${n}`;
        setDialogStatus('正在打开…');
        let text = chapterCache.get(cacheKey) || '';
        if (!text) {
            try {
                text = await fetchText(`/stories/${encodeURIComponent(sid)}/${n}`);
                if (text) chapterCache.set(cacheKey, text);
            } catch (error) {
                text = '';
            }
        }
        if (!text) {
            setDialogStatus('这一章没读出来。', true);
            return;
        }
        dialog.readerTitle.textContent = chapter.title || `第 ${n} 章`;
        dialog.readerBody.replaceChildren();
        paintMarkdown(dialog.readerBody, text);
        dialog.reader.hidden = false;
        dialog.readerBody.scrollTop = 0;
        setDialogStatus(`第 ${n} 章 · 读完了按左上角箭头回来。`);
    }

    function sendDialogMessage() {
        if (!dialog || !activeBlock) return;
        const text = String(dialog.input.value || '').trim();
        if (!text) return;
        if (typeof global.enqueueUserMessage !== 'function') {
            setDialogStatus('主对话发消息函数还没准备好。', true);
            return;
        }
        try {
            global.enqueueUserMessage(text);
            dialog.input.value = '';
            autoGrowDialogInput();
            renderDialogConversation(true);
        } catch (error) {
            setDialogStatus(`没发出去：${error.message}`, true);
        }
    }

    function mainMessages() {
        try {
            return Array.isArray(messages) ? messages : [];
        } catch (error) {
            return [];
        }
    }

    function contentText(content) {
        if (typeof content === 'string') return content;
        if (!Array.isArray(content)) return '';
        return content.map(part => {
            if (typeof part === 'string') return part;
            return part && typeof part.text === 'string' ? part.text : '';
        }).join('');
    }

    function stripMarkers(text) {
        return String(text || '')
            .split('\n')
            .filter(line => {
                const value = line.trim();
                return value !== BLOCK_END && !/^\[\[块开始: 小剧场·.* \| theater\]\]$/.test(value);
            })
            .join('\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }

    // 支持小剧场对话文本中的 Markdown 粗体/行内格式渲染。
    // 这里只处理最要紧的两样——**粗体** 和换行。不套完整的 markdown 渲染，
    // 那是给正文和设定用的，塞进气泡里排版会散。
    function formatBubble(host, text) {
        const raw = String(text == null ? '' : text);
        const parts = raw.split(/(\*\*[^*\n]+\*\*)/g);
        parts.forEach(part => {
            if (/^\*\*[^*\n]+\*\*$/.test(part)) {
                host.appendChild(make('strong', '', part.slice(2, -2)));
                return;
            }
            part.split('\n').forEach((line, index) => {
                if (index > 0) host.appendChild(make('br'));
                if (line) host.appendChild(global.document.createTextNode(line));
            });
        });
    }

    function renderDialogConversation(forceBottom) {
        if (!dialog) return;
        const host = dialog.conversation;
        const rows = [];
        mainMessages().forEach(message => {
            if (!message || (message.role !== 'user' && message.role !== 'assistant')) return;
            const timestamp = Number(message.ts);
            if (conversationFloorTs && Number.isFinite(timestamp) && timestamp < conversationFloorTs - 1000) return;
            const text = stripMarkers(contentText(message.content));
            if (!text) return;
            rows.push({
                id: String(message.id || message.gwId || ''),
                role: message.role,
                text: text
            });
        });
        const recent = rows.slice(-MAX_DIALOG_MESSAGES);
        const signature = recent.map(row => `${row.id}\u0000${row.role}\u0000${row.text}`).join('\u0001');
        if (!forceBottom && signature === conversationSignature) return;
        const nearBottom = host.scrollHeight - host.scrollTop - host.clientHeight <= 30;
        conversationSignature = signature;
        host.replaceChildren();
        if (!recent.length) {
            host.appendChild(make(
                'p',
                'theater-dialog-empty',
                activeBlock ? '这里的对话会跟着主聊天更新。' : '选一本书，这里就开始接着聊。'
            ));
            return;
        }
        recent.forEach(row => {
            const bubble = make('div', `theater-dialog-message is-${row.role}`);
            formatBubble(bubble, row.text);
            host.appendChild(bubble);
        });
        if (forceBottom || nearBottom) host.scrollTop = host.scrollHeight;
    }

    function scheduleConversationRender() {
        if (conversationTimer) return;
        conversationTimer = global.setTimeout(() => {
            conversationTimer = 0;
            renderDialogConversation(false);
        }, 45);
    }

    function startChatObserver() {
        if (typeof global.MutationObserver !== 'function') return;
        const chat = doc.getElementById('chat-messages');
        if (!chat) return;
        if (chatObserver) chatObserver.disconnect();
        chatObserver = new global.MutationObserver(scheduleConversationRender);
        chatObserver.observe(chat, { childList: true, subtree: true, characterData: true });
    }

    function stopChatObserver() {
        if (chatObserver) chatObserver.disconnect();
        chatObserver = null;
        if (conversationTimer) global.clearTimeout(conversationTimer);
        conversationTimer = 0;
    }

    function openDialog() {
        const host = ensureDialog();
        if (typeof global.toggleChat === 'function') global.toggleChat(true);
        if (typeof global.togglePlusMenu === 'function') global.togglePlusMenu(false);
        host.root.classList.remove('hidden');
        selectedBook = null;
        selectedMeta = null;
        activeBlock = null;
        conversationFloorTs = 0;
        conversationSignature = '';
        host.input.value = '';
        host.latestButton.disabled = true;
        setComposerEnabled(false);
        autoGrowDialogInput();
        setDialogStatus('选一本书，我们就从这里接着写。');
        paintDialogBooks();
        renderDialogConversation(true);
        startChatObserver();
        refreshDialogBooks();
        host.root.querySelector('.theater-dialog-close').focus();
    }

    function closeDialog() {
        if (!dialog) return;
        selectionToken++;
        endActiveBlock();
        if (dialog.root) dialog.root.classList.add('hidden');
        stopChatObserver();
        setComposerEnabled(false);
    }

    global.Theater = {
        open: openDialog,
        close: closeDialog
    };

    if (doc.body && doc.body.hasAttribute('data-theater-page')) {
        bootPage();
    }
})(window);
