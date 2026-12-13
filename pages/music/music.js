/* 音乐播放器：歌单固定读取 /music/index.json，本地文件和外链按 type 分开处理。 */
(function () {
  'use strict';

  const PLAYLIST_URL = '/music/index.json';
  const audio = document.getElementById('audio');
  const recordDisc = document.getElementById('recordDisc');
  const recordLabel = document.getElementById('recordLabel');
  const recordCover = document.getElementById('recordCover');
  const sourceKind = document.getElementById('sourceKind');
  const nowTitle = document.getElementById('nowTitle');
  const nowArtist = document.getElementById('nowArtist');
  const status = document.getElementById('musicStatus');
  const prevButton = document.getElementById('prevButton');
  const playButton = document.getElementById('playButton');
  const nextButton = document.getElementById('nextButton');
  const playIcon = playButton.querySelector('.transport-play-icon');
  const pauseIcon = playButton.querySelector('.transport-pause-icon');
  const currentTimeLabel = document.getElementById('currentTime');
  const totalTimeLabel = document.getElementById('totalTime');
  const seekRange = document.getElementById('seekRange');
  const playlist = document.getElementById('playlist');
  const playlistCount = document.getElementById('playlistCount');

  let tracks = [];
  let currentIndex = -1;
  let loadToken = 0;

  function text(value, fallback) {
    const result = String(value == null ? '' : value).trim();
    return result || fallback;
  }

  function formatTime(value) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const whole = Math.floor(seconds);
    const minutes = Math.floor(whole / 60);
    return `${minutes}:${String(whole % 60).padStart(2, '0')}`;
  }

  function assetUrl(value) {
    const source = text(value, '');
    if (!source) return '';
    if (/^(?:https?:)?\/\//i.test(source) || /^(?:data|blob):/i.test(source) || source.startsWith('/')) {
      return source;
    }
    return `/music/${source.replace(/^\.?\//, '')}`;
  }

  function trackSource(track) {
    const source = text(track && track.src, '');
    if (!source) return '';

    // 外链必须原样交给 audio；只有本地条目才补 /music/ 路径。
    if (track.type === 'external') return source;
    return assetUrl(source);
  }

  function normalizeTrack(item, index) {
    if (!item || typeof item !== 'object') return null;
    const src = text(item.src, '');
    if (!src) return null;
    return {
      id: text(item.id, `m${String(index + 1).padStart(3, '0')}`),
      title: text(item.title, '未命名歌曲'),
      artist: text(item.artist, ''),
      cover: text(item.cover, ''),
      src,
      type: item.type === 'external' ? 'external' : 'local',
      duration: ''
    };
  }

  function setStatus(message, isError) {
    status.textContent = message;
    status.classList.toggle('is-error', Boolean(isError));
  }

  function reflectPlaying(isPlaying) {
    recordDisc.classList.toggle('is-playing', isPlaying);
    playButton.classList.toggle('is-playing', isPlaying);
    playButton.setAttribute('aria-label', isPlaying ? '暂停' : '播放');
    playIcon.hidden = isPlaying;
    pauseIcon.hidden = !isPlaying;
    playlist.querySelectorAll('.track-row').forEach((row, index) => {
      row.classList.toggle('is-playing', isPlaying && index === currentIndex);
    });
  }

  function refreshCurrentTrack() {
    playlist.querySelectorAll('.track-row').forEach((row, index) => {
      const isCurrent = index === currentIndex;
      row.classList.toggle('is-current', isCurrent);
      if (isCurrent) row.setAttribute('aria-current', 'true');
      else row.removeAttribute('aria-current');
    });
    reflectPlaying(!audio.paused && !audio.ended);
  }

  function setCover(track) {
    const cover = track && track.cover ? assetUrl(track.cover) : '';
    recordLabel.classList.remove('has-cover');
    recordCover.hidden = true;
    recordCover.removeAttribute('src');
    if (!cover) return;

    recordCover.onload = () => {
      recordCover.hidden = false;
      recordLabel.classList.add('has-cover');
    };
    recordCover.onerror = () => {
      recordCover.hidden = true;
      recordLabel.classList.remove('has-cover');
    };
    recordCover.src = cover;
  }

  function updateMediaSession(track) {
    if (!('mediaSession' in navigator) || !track) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist || '助手',
        album: '音乐'
      });
    } catch (error) {
      // 老浏览器没有 MediaMetadata 构造器时，播放本身不受影响。
    }
  }

  function showTrack(track) {
    nowTitle.textContent = track.title;
    nowArtist.textContent = track.artist || '—';
    sourceKind.textContent = track.type === 'external' ? '网络歌源' : '本地歌源';
    setCover(track);
    updateMediaSession(track);
    document.title = `${track.title} · 音乐`;
  }

  function loadTrack(index, shouldPlay) {
    if (index < 0 || index >= tracks.length) return;
    const track = tracks[index];
    const source = trackSource(track);
    if (!source) {
      setStatus('这首歌没有可用的地址', true);
      return;
    }

    const token = ++loadToken;
    currentIndex = index;
    showTrack(track);
    currentTimeLabel.textContent = '0:00';
    totalTimeLabel.textContent = formatTime(track.duration);
    seekRange.value = '0';
    seekRange.style.setProperty('--seek-progress', '0%');
    refreshCurrentTrack();

    audio.pause();
    audio.src = source;
    audio.load();
    setStatus(track.type === 'external' ? '正在连接网络歌源…' : '正在装唱片…');

    if (shouldPlay) {
      const playAttempt = audio.play();
      if (playAttempt && typeof playAttempt.catch === 'function') {
        playAttempt.catch(() => {
          if (token !== loadToken) return;
          setStatus('浏览器没让这首歌开始播放', true);
          reflectPlaying(false);
        });
      }
    }
  }

  async function playCurrent() {
    if (!tracks.length) return;
    if (currentIndex < 0) {
      loadTrack(0, true);
      return;
    }
    try {
      await audio.play();
    } catch (error) {
      setStatus('浏览器没让这首歌开始播放', true);
      reflectPlaying(false);
    }
  }

  function step(offset) {
    if (!tracks.length) return;
    let next = currentIndex < 0 ? 0 : currentIndex + offset;
    if (next < 0) next = tracks.length - 1;
    if (next >= tracks.length) next = 0;
    loadTrack(next, true);
  }

  function renderPlaylist() {
    playlist.replaceChildren();
    playlistCount.textContent = `${tracks.length} 首`;

    if (!tracks.length) {
      const empty = document.createElement('p');
      empty.className = 'playlist-placeholder';
      empty.textContent = '歌单还是空的';
      playlist.append(empty);
      return;
    }

    const fragment = document.createDocumentFragment();
    tracks.forEach((track, index) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'track-row';
      row.setAttribute('aria-label', `播放 ${track.title}${track.artist ? `，${track.artist}` : ''}`);

      const number = document.createElement('span');
      number.className = 'track-number';
      number.textContent = String(index + 1).padStart(2, '0');

      const detail = document.createElement('span');
      detail.className = 'track-detail';
      const title = document.createElement('span');
      title.className = 'track-title';
      title.textContent = track.title;
      const artist = document.createElement('span');
      artist.className = 'track-artist';
      artist.textContent = track.artist || '—';
      detail.append(title, artist);

      const duration = document.createElement('span');
      duration.className = 'track-duration';
      duration.textContent = track.duration || '';

      row.append(number, detail, duration);
      row.addEventListener('click', () => {
        if (index === currentIndex) playCurrent();
        else loadTrack(index, true);
      });
      fragment.append(row);
    });
    playlist.append(fragment);
  }

  function setTrackDuration(index, value) {
    const track = tracks[index];
    if (!track || !Number.isFinite(value) || value <= 0) return;
    track.duration = formatTime(value);
    const row = playlist.querySelectorAll('.track-row')[index];
    const duration = row && row.querySelector('.track-duration');
    if (duration) duration.textContent = track.duration;
  }

  function probeDuration(track, index) {
    return new Promise(resolve => {
      const probe = new Audio();
      let settled = false;
      let timer = 0;

      function finish(value) {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        probe.removeEventListener('loadedmetadata', onMetadata);
        probe.removeEventListener('error', onError);
        probe.removeAttribute('src');
        probe.load();
        if (Number.isFinite(value) && value > 0) setTrackDuration(index, value);
        resolve();
      }

      function onMetadata() {
        finish(probe.duration);
      }

      function onError() {
        finish(0);
      }

      probe.preload = 'metadata';
      probe.addEventListener('loadedmetadata', onMetadata);
      probe.addEventListener('error', onError);
      timer = window.setTimeout(() => finish(0), 10000);
      probe.src = trackSource(track);
      probe.load();
    });
  }

  async function hydrateDurations() {
    for (let index = 0; index < tracks.length; index++) {
      if (tracks[index].duration) continue;
      await probeDuration(tracks[index], index);
    }
  }

  async function loadPlaylist() {
    try {
      const response = await fetch(PLAYLIST_URL, {
        cache: 'no-store',
        credentials: 'same-origin'
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (!Array.isArray(data)) throw new Error('歌单格式不对');

      tracks = data.map(normalizeTrack).filter(Boolean);
      renderPlaylist();
      prevButton.disabled = !tracks.length;
      nextButton.disabled = !tracks.length;
      playButton.disabled = !tracks.length;
      seekRange.disabled = !tracks.length;

      if (!tracks.length) {
        setStatus('歌单里还没有歌', true);
        return;
      }

      setStatus('唱片机准备好了');
      loadTrack(0, false);
      hydrateDurations();
    } catch (error) {
      playlist.replaceChildren();
      const message = document.createElement('p');
      message.className = 'playlist-placeholder is-error';
      message.textContent = '歌单没读到，稍后再试';
      playlist.append(message);
      setStatus('歌单读取失败', true);
    }
  }

  playButton.addEventListener('click', () => {
    if (audio.paused) playCurrent();
    else audio.pause();
  });
  prevButton.addEventListener('click', () => step(-1));
  nextButton.addEventListener('click', () => step(1));

  seekRange.addEventListener('input', () => {
    const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
    if (!duration) return;
    const ratio = Number(seekRange.value) / 1000;
    audio.currentTime = duration * ratio;
    currentTimeLabel.textContent = formatTime(audio.currentTime);
    seekRange.style.setProperty('--seek-progress', `${ratio * 100}%`);
    seekRange.setAttribute('aria-valuetext', `${formatTime(audio.currentTime)} / ${formatTime(duration)}`);
  });

  audio.addEventListener('play', () => {
    reflectPlaying(true);
    setStatus('正在播放');
  });
  audio.addEventListener('pause', () => reflectPlaying(false));
  audio.addEventListener('waiting', () => setStatus('缓冲中…'));
  audio.addEventListener('canplay', () => {
    if (!audio.paused) setStatus('正在播放');
  });
  audio.addEventListener('loadedmetadata', () => {
    const duration = audio.duration;
    totalTimeLabel.textContent = formatTime(duration);
    setTrackDuration(currentIndex, duration);
  });
  audio.addEventListener('durationchange', () => {
    totalTimeLabel.textContent = formatTime(audio.duration);
  });
  audio.addEventListener('timeupdate', () => {
    const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
    const ratio = duration ? audio.currentTime / duration : 0;
    seekRange.value = String(Math.round(ratio * 1000));
    seekRange.style.setProperty('--seek-progress', `${ratio * 100}%`);
    seekRange.setAttribute('aria-valuetext', `${formatTime(audio.currentTime)} / ${formatTime(duration)}`);
    currentTimeLabel.textContent = formatTime(audio.currentTime);
    totalTimeLabel.textContent = formatTime(duration);
  });
  audio.addEventListener('ended', () => {
    reflectPlaying(false);
    if (tracks.length > 1) step(1);
    else setStatus('唱片播完了');
  });
  audio.addEventListener('error', () => {
    if (currentIndex < 0) return;
    setStatus('这首歌暂时放不了', true);
    reflectPlaying(false);
  });

  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.setActionHandler('play', playCurrent);
      navigator.mediaSession.setActionHandler('pause', () => audio.pause());
      navigator.mediaSession.setActionHandler('previoustrack', () => step(-1));
      navigator.mediaSession.setActionHandler('nexttrack', () => step(1));
    } catch (error) {
      // 不支持这些动作的系统会安静跳过。
    }
  }

  loadPlaylist();
})();
