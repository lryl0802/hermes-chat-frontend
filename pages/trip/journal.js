(function () {
    'use strict';

    const journal = document.getElementById('journal');
    const status = document.getElementById('journal-status');
    const lightbox = document.getElementById('photo-lightbox');
    const stage = document.getElementById('lightbox-stage');
    const lightboxImage = document.getElementById('lightbox-image');
    const lightboxCaption = document.getElementById('lightbox-caption');
    const closeButton = document.getElementById('lightbox-close');
    let zoom = 1;
    let panX = 0;
    let panY = 0;
    let pointers = new Map();
    let pinchStartDistance = 0;
    let pinchStartZoom = 1;
    let panStart = null;
    let moved = false;
    let suppressClickUntil = 0;

    function dateText(value) {
        const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
        if (!match) return value ? String(value) : '某一天';
        return `${Number(match[1])}年${Number(match[2])}月${Number(match[3])}日`;
    }

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function resetZoom() {
        zoom = 1;
        panX = 0;
        panY = 0;
        pointers = new Map();
        panStart = null;
        moved = false;
        suppressClickUntil = 0;
        paintTransform();
    }

    function paintTransform() {
        lightboxImage.style.transform = `translate3d(${panX}px, ${panY}px, 0) scale(${zoom})`;
    }

    function closeLightbox() {
        lightbox.hidden = true;
        document.body.style.overflow = '';
        lightboxImage.removeAttribute('src');
        resetZoom();
    }

    function openLightbox(photo) {
        if (!photo || !photo.path) {
            lightboxCaption.textContent = '这张图还没有收进来。';
            return;
        }
        lightboxImage.src = photo.path;
        lightboxImage.alt = photo.alt || photo.credit || '旅行照片';
        lightboxCaption.textContent = photo.credit || '';
        lightbox.hidden = false;
        document.body.style.overflow = 'hidden';
        resetZoom();
        closeButton.focus({ preventScroll: true });
    }

    function addStory(container, story) {
        const section = el('section', 'journal-story');
        const paragraphs = String(story || '').trim().split(/\n\s*\n/).filter(Boolean);
        if (!paragraphs.length) paragraphs.push('这一页还没有写正文。');
        paragraphs.forEach(text => section.appendChild(el('p', '', text)));
        container.appendChild(section);
    }

    function addStops(container, stops) {
        if (!Array.isArray(stops) || !stops.length) return;
        const section = el('section', 'journal-section');
        section.appendChild(el('h2', 'journal-section-title', '一路停过'));
        const list = el('div', 'stops');
        stops.forEach(stop => {
            const card = el('article', 'stop-card');
            card.appendChild(el('span', 'stop-dot'));
            card.appendChild(el('h3', '', stop.title || '一站'));
            if (stop.said) card.appendChild(el('p', '', stop.said));
            if (stop.at) card.appendChild(el('p', 'stop-at', stop.at));
            list.appendChild(card);
        });
        section.appendChild(list);
        container.appendChild(section);
    }

    function addPhotos(container, photos) {
        const section = el('section', 'journal-section');
        section.appendChild(el('h2', 'journal-section-title', '收藏的照片'));
        const usable = Array.isArray(photos) ? photos.filter(photo => photo && photo.path) : [];
        if (!usable.length) {
            section.appendChild(el('p', 'journal-empty', '这一趟还没有收照片。'));
            container.appendChild(section);
            return;
        }
        const grid = el('div', 'photo-grid');
        usable.forEach(photo => {
            const button = el('button', 'photo-button');
            button.type = 'button';
            button.setAttribute('aria-label', `放大照片${photo.credit ? `：${photo.credit}` : ''}`);
            const image = el('img');
            image.src = photo.path;
            image.alt = photo.alt || `旅行照片，${photo.credit || '未署名'}`;
            image.loading = 'lazy';
            image.decoding = 'async';
            button.appendChild(image);
            if (photo.favorite) button.appendChild(el('span', 'favorite-mark', '收藏'));
            button.appendChild(el('span', 'photo-credit', photo.credit || '未署名'));
            button.addEventListener('click', () => openLightbox(photo));
            grid.appendChild(button);
        });
        section.appendChild(grid);
        container.appendChild(section);
    }

    function render(data) {
        journal.replaceChildren();
        const top = el('div', 'trip-topbar');
        const mapLink = el('a', 'trip-back', '← 回地图');
        mapLink.href = '/pages/trip/';
        const homeLink = el('a', 'trip-back', '主页');
        homeLink.href = '/';
        top.append(mapLink, homeLink);

        const head = el('header', 'journal-head');
        head.appendChild(el('p', 'trip-kicker', 'TRAVEL JOURNAL'));
        head.appendChild(el('h1', 'trip-title', data.name || '旅行游记'));
        head.appendChild(el('p', 'journal-place', `${data.country ? `${data.country} · ` : ''}${dateText(data.visitedAt)}`));
        head.appendChild(el('p', 'trip-lead', '那天走过的路，和留下来的话。'));
        journal.append(top, head);
        addStory(journal, data.story);
        addStops(journal, data.stops);
        addPhotos(journal, data.photos);
    }

    function errorPage(message) {
        journal.replaceChildren();
        const top = el('div', 'trip-topbar');
        const mapLink = el('a', 'trip-back', '← 回地图');
        mapLink.href = '/pages/trip/';
        top.appendChild(mapLink);
        journal.append(top, el('p', 'trip-load-error', message));
    }

    async function loadJournal() {
        const id = new URLSearchParams(location.search).get('id');
        if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) {
            errorPage('这条游记的地址里没有一个地方 id。回地图上点一枚红钉试试。');
            return;
        }
        try {
            const response = await fetch(`/trip-data/journals/${encodeURIComponent(id)}.json`, {
                cache: 'no-store',
                credentials: 'same-origin',
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            if (!data || typeof data !== 'object') throw new Error('游记格式不对');
            render(data);
            document.title = `${data.name || '旅行游记'} · 助手`;
        } catch (error) {
            errorPage('这一页游记暂时没取到。可能是还在写，也可能是数据那头没打开。');
            console.warn('[trip] journal:', error);
        }
    }

    function distance(a, b) {
        return Math.hypot(a.x - b.x, a.y - b.y);
    }

    stage.addEventListener('pointerdown', event => {
        if (lightbox.hidden) return;
        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        moved = false;
        try { stage.setPointerCapture(event.pointerId); } catch (error) { /* old browser */ }
        if (pointers.size === 2) {
            const [a, b] = [...pointers.values()];
            pinchStartDistance = distance(a, b);
            pinchStartZoom = zoom;
        } else if (pointers.size === 1) {
            panStart = { x: event.clientX, y: event.clientY, panX, panY };
        }
    });

    stage.addEventListener('pointermove', event => {
        if (!pointers.has(event.pointerId)) return;
        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (pointers.size >= 2) {
            const [a, b] = [...pointers.values()];
            if (pinchStartDistance) {
                zoom = Math.min(5, Math.max(1, pinchStartZoom * distance(a, b) / pinchStartDistance));
                paintTransform();
                moved = true;
                suppressClickUntil = performance.now() + 350;
            }
            return;
        }
        if (panStart && zoom > 1) {
            const dx = event.clientX - panStart.x;
            const dy = event.clientY - panStart.y;
            if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
            if (moved) suppressClickUntil = performance.now() + 350;
            panX = panStart.panX + dx;
            panY = panStart.panY + dy;
            paintTransform();
        }
    });

    function endPointer(event) {
        pointers.delete(event.pointerId);
        if (pointers.size < 2) pinchStartDistance = 0;
        if (pointers.size === 1) {
            const point = [...pointers.values()][0];
            panStart = { x: point.x, y: point.y, panX, panY };
        } else if (pointers.size === 0) {
            panStart = null;
        }
        if (zoom <= 1.01) {
            zoom = 1;
            panX = 0;
            panY = 0;
            paintTransform();
        }
    }
    stage.addEventListener('pointerup', endPointer);
    stage.addEventListener('pointercancel', endPointer);

    stage.addEventListener('click', event => {
        if (moved || performance.now() < suppressClickUntil) return;
        if (event.target === lightboxImage && zoom > 1) return;
        closeLightbox();
    });
    closeButton.addEventListener('click', event => {
        event.stopPropagation();
        closeLightbox();
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !lightbox.hidden) closeLightbox();
    });

    loadJournal();
})();
