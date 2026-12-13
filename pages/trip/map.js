(function () {
    'use strict';

    const MAP_WIDTH = 950;
    const MAP_HEIGHT = 620;
    const pinLayer = document.getElementById('trip-pins');
    const status = document.getElementById('trip-status');
    const summary = document.getElementById('trip-summary');
    const summaryDate = document.getElementById('trip-summary-date');
    const summaryName = document.getElementById('trip-summary-name');
    const summaryPlace = document.getElementById('trip-summary-place');
    const summaryText = document.getElementById('trip-summary-text');
    const journalLink = document.getElementById('trip-journal-link');
    const closeButton = document.getElementById('trip-summary-close');
    let activePin = null;

    function dateText(value) {
        const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
        if (!match) return value ? String(value) : '某一天';
        return `${Number(match[1])}年${Number(match[2])}月${Number(match[3])}日`;
    }

    function placeCountry(place) {
        return [place.country, place.name].filter(Boolean).join(' · ') || '一个远方';
    }

    function validPlace(place) {
        return place
            && typeof place.id === 'string' && place.id
            && Number.isFinite(Number(place.lat)) && Number.isFinite(Number(place.lon))
            && Number(place.lat) >= -90 && Number(place.lat) <= 90
            && Number(place.lon) >= -180 && Number(place.lon) <= 180;
    }

    // 世界轮廓图（World_map_-_low_resolution.svg）是 Robinson 投影，
    // 不能用等距公式直接换。下面这组常数是拿 SVG 里十几个国家多边形的
    // 实际坐标反推出来的（校验：会安落点与越南多边形中心相差 4 像素）。
    const ROB_TABLE = [
        [0, 1.0000, 0.0000], [5, 0.9986, 0.0620], [10, 0.9954, 0.1240],
        [15, 0.9900, 0.1860], [20, 0.9822, 0.2480], [25, 0.9730, 0.3100],
        [30, 0.9600, 0.3720], [35, 0.9427, 0.4340], [40, 0.9216, 0.4958],
        [45, 0.8962, 0.5571], [50, 0.8679, 0.6176], [55, 0.8350, 0.6769],
        [60, 0.7986, 0.7346], [65, 0.7597, 0.7903], [70, 0.7186, 0.8435],
        [75, 0.6732, 0.8936], [80, 0.6213, 0.9394], [85, 0.5722, 0.9761],
        [90, 0.5322, 1.0000]
    ];
    const ROB_A = 2.7636;
    const ROB_BX = 455.58;
    const ROB_CY = 283.7722;
    const ROB_BY = 341.75;

    function robinsonXY(lat) {
        const la = Math.min(90, Math.abs(lat));
        for (let i = 0; i < ROB_TABLE.length - 1; i += 1) {
            const a = ROB_TABLE[i];
            const b = ROB_TABLE[i + 1];
            if (la >= a[0] && la <= b[0]) {
                const t = b[0] === a[0] ? 0 : (la - a[0]) / (b[0] - a[0]);
                return [a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];
            }
        }
        return [ROB_TABLE[18][1], ROB_TABLE[18][2]];
    }

    function pinAt(place) {
        const lat = Number(place.lat);
        const lon = Number(place.lon);
        const [rx, ryAbs] = robinsonXY(lat);
        const ry = lat >= 0 ? ryAbs : -ryAbs;
        const x = ROB_A * rx * lon + ROB_BX;
        const y = ROB_BY - ROB_CY * ry;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'trip-pin';
        button.style.left = `${(x / MAP_WIDTH) * 100}%`;
        button.style.top = `${(y / MAP_HEIGHT) * 100}%`;
        button.setAttribute('aria-label', `打开 ${place.name || '这个地方'} 的旅行摘要`);
        button.dataset.placeId = place.id;

        const pinSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        pinSvg.setAttribute('viewBox', '0 0 32 46');
        pinSvg.setAttribute('aria-hidden', 'true');
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', 'M16 2C8.3 2 2 8.2 2 15.9c0 10.5 11.8 19.3 13.2 26.1.2.9 1.4.9 1.6 0C18.2 35.2 30 26.4 30 15.9 30 8.2 23.7 2 16 2Z');
        path.setAttribute('fill', '#c83c32');
        path.setAttribute('stroke', '#8d2822');
        path.setAttribute('stroke-width', '1.2');
        const hole = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        hole.setAttribute('cx', '16');
        hole.setAttribute('cy', '15.7');
        hole.setAttribute('r', '4.2');
        hole.setAttribute('fill', '#fbf8ee');
        hole.setAttribute('stroke', '#8d2822');
        hole.setAttribute('stroke-width', '0.8');
        pinSvg.append(path, hole);

        const label = document.createElement('span');
        label.className = 'pin-label';
        label.textContent = place.name || placeCountry(place);
        button.append(pinSvg, label);
        button.addEventListener('click', () => showSummary(place, button));
        return button;
    }

    function showSummary(place, button) {
        if (activePin) activePin.classList.remove('is-active');
        activePin = button || null;
        if (activePin) activePin.classList.add('is-active');
        summaryDate.textContent = `${dateText(place.visitedAt)} · 我们去过`;
        summaryName.textContent = place.name || '一个远方';
        summaryPlace.textContent = placeCountry(place);
        summaryText.textContent = place.summary || '那天没有留下摘要，但游记还在。';
        journalLink.href = `/pages/trip/journal.html?id=${encodeURIComponent(place.id)}`;
        summary.hidden = false;
        summary.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    function renderPlaces(places) {
        const valid = places.filter(validPlace);
        pinLayer.replaceChildren(...valid.map(pinAt));
        if (!valid.length) {
            status.textContent = '旅行册还是空的。等下一次出发，第一枚红钉就会落在这里。';
            return;
        }
        status.textContent = `已经钉下 ${valid.length} 个地方。点一枚红钉，看看那天的摘要。`;
    }

    async function loadPlaces() {
        try {
            const response = await fetch('/trip-data/places.json', { cache: 'no-store', credentials: 'same-origin' });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const places = await response.json();
            if (!Array.isArray(places)) throw new Error('places.json 不是数组');
            renderPlaces(places);
        } catch (error) {
            pinLayer.replaceChildren();
            status.textContent = '旅行册这会儿没翻开。不是没有去过，只是数据暂时没取到。';
            console.warn('[trip] places.json:', error);
        }
    }

    closeButton.addEventListener('click', () => {
        summary.hidden = true;
        if (activePin) activePin.classList.remove('is-active');
        activePin = null;
    });

    loadPlaces();
})();
