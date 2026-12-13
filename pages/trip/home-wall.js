(function () {
    'use strict';

    const wall = document.getElementById('trip-wall');
    const track = document.getElementById('trip-wall-track');
    if (!wall || !track) return;

    function dateText(value) {
        const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
        return match ? `${Number(match[1])}.${String(Number(match[2])).padStart(2, '0')}.${String(Number(match[3])).padStart(2, '0')}` : '';
    }

    function makeCard(place) {
        const link = document.createElement('a');
        link.className = 'shrink-0 w-32 snap-start group';
        link.href = `/pages/trip/journal.html?id=${encodeURIComponent(place.id)}`;
        link.setAttribute('aria-label', `${place.name || '旅行'} · ${place.visitedAt || ''}，翻游记`);

        const frame = document.createElement('div');
        frame.className = 'relative overflow-hidden rounded-2xl bg-stone-100 aspect-[4/3] shadow-sm border border-white/70';
        if (place.cover) {
            const image = document.createElement('img');
            image.src = place.cover;
            image.alt = place.name ? `${place.name}的照片` : '旅行照片';
            image.loading = 'lazy';
            image.decoding = 'async';
            image.className = 'w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300';
            image.addEventListener('error', () => { image.hidden = true; });
            frame.appendChild(image);
        }
        const pin = document.createElement('span');
        pin.className = 'absolute top-2 right-2 grid place-items-center w-6 h-6 rounded-full bg-white/90 text-red-500 text-sm shadow-sm';
        pin.textContent = '•';
        frame.appendChild(pin);

        const name = document.createElement('div');
        name.className = 'mt-2 px-0.5 text-xs font-medium text-stone-700 truncate';
        name.textContent = place.name || '远方';
        const date = document.createElement('div');
        date.className = 'mt-0.5 px-0.5 text-micro text-stone-400';
        date.textContent = dateText(place.visitedAt);

        link.append(frame, name, date);
        return link;
    }

    async function loadTripWall() {
        try {
            const response = await fetch('/trip-data/places.json', { cache: 'no-store', credentials: 'same-origin' });
            if (!response.ok) return;
            const places = await response.json();
            if (!Array.isArray(places)) return;
            const valid = places.filter(place => place && typeof place.id === 'string' && place.id);
            if (!valid.length) return;
            track.replaceChildren(...valid.map(makeCard));
            wall.classList.remove('hidden');
        } catch (error) {
            // 主页不因旅行册取不到而打扰她；地图页会把人话说明白。
        }
    }

    loadTripWall();
})();
