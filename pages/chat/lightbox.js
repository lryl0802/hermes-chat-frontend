// 图片灯箱：点聊天图看大图、双指缩放、收进游记。
// 从 index.html 原样搬出来（拆分方案第一步）。一个字没改。
        (function () {
            const lightbox = document.getElementById('chat-image-lightbox');
            const stage = document.getElementById('chat-lightbox-stage');
            const viewer = document.getElementById('chat-lightbox-image');
            const closeButton = document.getElementById('chat-lightbox-close');
            const caption = document.getElementById('chat-lightbox-caption');
            const actions = document.getElementById('chat-lightbox-actions');
            const collectButton = document.getElementById('chat-lightbox-collect');
            const placesPanel = document.getElementById('chat-lightbox-places');
            const placeList = document.getElementById('chat-lightbox-place-list');
            const collectStatus = document.getElementById('chat-lightbox-collect-status');
            const placesCancel = document.getElementById('chat-lightbox-places-cancel');
            if (!lightbox || !stage || !viewer || !closeButton || !actions || !collectButton ||
                !placesPanel || !placeList || !collectStatus || !placesCancel) return;
            let zoom = 1, panX = 0, panY = 0;
            let pointers = new Map(), pinchDistance = 0, pinchZoom = 1, panStart = null;
            let suppressClickUntil = 0;
            let currentUploadPath = '';
            let collecting = false;

            function paint() {
                viewer.style.transform = `translate3d(${panX}px, ${panY}px, 0) scale(${zoom})`;
            }
            function reset() {
                zoom = 1; panX = 0; panY = 0; pointers = new Map();
                pinchDistance = 0; panStart = null; paint();
            }
            function hidePlaceList() {
                placesPanel.classList.add('hidden');
                collectStatus.textContent = '';
            }
            function resetCollect() {
                currentUploadPath = '';
                collecting = false;
                actions.classList.add('hidden');
                collectButton.disabled = false;
                collectButton.textContent = '收进游记';
                placeList.replaceChildren();
                hidePlaceList();
            }
            function closeLightbox() {
                lightbox.classList.add('hidden');
                document.body.style.overflow = '';
                viewer.removeAttribute('src');
                resetCollect();
                reset();
            }
            function uploadPathFor(image) {
                // 上传图在气泡里用 /upload/<文件名> 显示；这个文件名来自正文那行
                // `[图片: /var/lib/app-uploads/<文件名>]`。别的来源（表情 / 远程图）不给收藏入口。
                let url;
                try {
                    url = new URL(image.currentSrc || image.src, location.href);
                } catch (error) {
                    return '';
                }
                if (url.origin !== location.origin) return '';
                const match = /^\/upload\/([^/]+)$/.exec(url.pathname);
                if (!match) return '';
                let name = '';
                try { name = decodeURIComponent(match[1]); } catch (error) { return ''; }
                if (!name || name !== name.split('/').pop() || !/\.(?:jpe?g|png|webp)$/i.test(name)) return '';
                return `/var/lib/app-uploads/${name}`;
            }
            function openLightbox(image) {
                if (!image || !image.currentSrc && !image.src) return;
                resetCollect();
                viewer.src = image.currentSrc || image.src;
                viewer.alt = image.alt || '聊天图片';
                caption.textContent = image.alt || '';
                currentUploadPath = uploadPathFor(image);
                actions.classList.toggle('hidden', !currentUploadPath);
                lightbox.classList.remove('hidden');
                document.body.style.overflow = 'hidden';
                reset();
                closeButton.focus({ preventScroll: true });
            }
            function pointerDistance(a, b) {
                return Math.hypot(a.x - b.x, a.y - b.y);
            }

            document.addEventListener('click', event => {
                const image = event.target && event.target.closest
                    ? event.target.closest('#chat-scroll-inner img')
                    : null;
                if (!image) return;
                event.preventDefault();
                event.stopPropagation();
                openLightbox(image);
            }, true);

            stage.addEventListener('pointerdown', event => {
                pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
                try { stage.setPointerCapture(event.pointerId); } catch (error) { /* 老浏览器 */ }
                if (pointers.size === 2) {
                    const [a, b] = [...pointers.values()];
                    pinchDistance = pointerDistance(a, b);
                    pinchZoom = zoom;
                } else if (pointers.size === 1) {
                    panStart = { x: event.clientX, y: event.clientY, panX, panY };
                }
            });
            stage.addEventListener('pointermove', event => {
                if (!pointers.has(event.pointerId)) return;
                pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
                if (pointers.size >= 2 && pinchDistance) {
                    const [a, b] = [...pointers.values()];
                    zoom = Math.min(5, Math.max(1, pinchZoom * pointerDistance(a, b) / pinchDistance));
                    suppressClickUntil = performance.now() + 350;
                    event.preventDefault();
                    paint();
                } else if (panStart && zoom > 1) {
                    const dx = event.clientX - panStart.x;
                    const dy = event.clientY - panStart.y;
                    if (Math.abs(dx) + Math.abs(dy) > 4) suppressClickUntil = performance.now() + 350;
                    panX = panStart.panX + dx;
                    panY = panStart.panY + dy;
                    event.preventDefault();
                    paint();
                }
            });
            function endPointer(event) {
                pointers.delete(event.pointerId);
                if (pointers.size < 2) pinchDistance = 0;
                if (pointers.size === 1) {
                    const point = [...pointers.values()][0];
                    panStart = { x: point.x, y: point.y, panX, panY };
                } else if (!pointers.size) {
                    panStart = null;
                }
                if (zoom <= 1.01) {
                    zoom = 1; panX = 0; panY = 0; paint();
                }
            }
            stage.addEventListener('pointerup', endPointer);
            stage.addEventListener('pointercancel', endPointer);
            stage.addEventListener('click', () => {
                if (performance.now() < suppressClickUntil) return;
                closeLightbox();
            });
            closeButton.addEventListener('click', event => {
                event.stopPropagation();
                closeLightbox();
            });
            placesCancel.addEventListener('click', event => {
                event.stopPropagation();
                hidePlaceList();
            });
            collectButton.addEventListener('click', async event => {
                event.stopPropagation();
                if (collecting || !currentUploadPath) return;
                if (!placesPanel.classList.contains('hidden')) {
                    hidePlaceList();
                    return;
                }
                collecting = true;
                collectButton.disabled = true;
                collectButton.textContent = '正在找地点…';
                hidePlaceList();
                try {
                    const response = await fetch('/trip-data/places.json', {
                        cache: 'no-store',
                        credentials: 'same-origin'
                    });
                    if (!response.ok) throw new Error(`地点列表没取到（HTTP ${response.status}）`);
                    const places = await response.json();
                    if (!Array.isArray(places)) throw new Error('地点列表格式不对');
                    const usable = places.filter(place =>
                        place && typeof place.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(place.id));
                    placeList.replaceChildren();
                    if (!usable.length) {
                        collectStatus.textContent = '还没有可以去的地方。';
                    } else {
                        usable.forEach(place => {
                            const item = document.createElement('button');
                            item.type = 'button';
                            item.className = 'flex w-full min-h-12 items-center justify-between gap-4 rounded-xl px-4 py-3 text-left text-white hover:bg-white/10 active:bg-white/15';
                            const name = document.createElement('span');
                            name.className = 'text-sm font-medium';
                            name.textContent = place.name || place.id;
                            const date = document.createElement('span');
                            date.className = 'shrink-0 text-tiny text-white/45';
                            date.textContent = place.visitedAt || '';
                            item.append(name, date);
                            item.addEventListener('click', () => collectInto(place));
                            placeList.appendChild(item);
                        });
                        collectStatus.textContent = '选一个地方，照片就放进那篇游记。';
                    }
                    placesPanel.classList.remove('hidden');
                    collectButton.textContent = '收进游记';
                } catch (error) {
                    collectStatus.textContent = error.message || '地点列表这会儿取不到。';
                    placesPanel.classList.remove('hidden');
                    collectButton.textContent = '收进游记';
                } finally {
                    collecting = false;
                    collectButton.disabled = false;
                }
            });
            async function collectInto(place) {
                if (collecting || !currentUploadPath) return;
                collecting = true;
                collectButton.disabled = true;
                collectButton.textContent = `正在收进 ${place.name || place.id}…`;
                collectStatus.textContent = '';
                placeList.querySelectorAll('button').forEach(button => { button.disabled = true; });
                try {
                    const response = await fetch('/home/trip/collect', {
                        method: 'POST',
                        credentials: 'same-origin',
                        headers: {
                            'Content-Type': 'application/json',
                            'X-App-Home': '1'
                        },
                        body: JSON.stringify({
                            src: currentUploadPath,
                            place: place.id,
                            favorite: true
                        })
                    });
                    let data = null;
                    try { data = await response.json(); } catch (error) { data = null; }
                    if (!response.ok || !data || !data.ok) {
                        throw new Error((data && data.error) || `这回没存进去（HTTP ${response.status}）`);
                    }
                    hidePlaceList();
                    collectButton.textContent = `已收进 ${place.name || place.id}`;
                } catch (error) {
                    collectStatus.textContent = error.message || '这回没存进去，等一下再试。';
                    placesPanel.classList.remove('hidden');
                    placeList.querySelectorAll('button').forEach(button => { button.disabled = false; });
                    collectButton.textContent = '收进游记';
                    collecting = false;
                    collectButton.disabled = false;
                    return;
                }
                collecting = false;
                collectButton.disabled = true;
            }
            document.addEventListener('keydown', event => {
                if (event.key === 'Escape' && !lightbox.classList.contains('hidden')) closeLightbox();
            });
        })();
