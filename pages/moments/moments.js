(function () {
  'use strict';

  const API_URL = '/home/moments';
  const WRITE_HEADER = 'X-App-Home';
  const MAX_TEXT = 2000;

  const textarea = document.getElementById('mn-text');
  const submit = document.getElementById('mn-submit');
  const counter = document.getElementById('mn-counter');
  const status = document.getElementById('mn-compose-status');
  const list = document.getElementById('mn-list');

  const exactTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

  function exactTime(value) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds)) return '时间没有记上';
    const date = new Date(seconds * 1000);
    if (Number.isNaN(date.getTime())) return '时间没有记上';
    return exactTimeFormatter.format(date);
  }

  function setStatus(message, isError) {
    if (!status) return;
    status.textContent = message || '';
    status.classList.toggle('is-error', Boolean(isError));
  }

  function updateCounter() {
    counter.textContent = textarea.value.length + ' / ' + MAX_TEXT;
  }

  function makeReply(reply) {
    const item = document.createElement('article');
    item.className = 'mn-reply';

    const text = document.createElement('p');
    text.textContent = typeof reply.text === 'string' ? reply.text : '';

    const time = document.createElement('time');
    time.textContent = exactTime(reply.at);

    item.append(text, time);
    return item;
  }

  function makeMoment(moment) {
    const card = document.createElement('article');
    card.className = 'mn-card';

    const body = document.createElement('p');
    body.className = 'mn-text';
    body.textContent = typeof moment.text === 'string' ? moment.text : '';

    const times = document.createElement('dl');
    times.className = 'mn-times';

    const wrote = document.createElement('div');
    const wroteLabel = document.createElement('dt');
    const wroteTime = document.createElement('dd');
    wroteLabel.textContent = '她写的';
    wroteTime.textContent = exactTime(moment.created_at);
    wrote.append(wroteLabel, wroteTime);

    const read = document.createElement('div');
    const readLabel = document.createElement('dt');
    const readTime = document.createElement('dd');
    readLabel.textContent = '我读到的';
    if (moment.read_at == null) {
      readTime.textContent = '还没看到';
      readTime.classList.add('is-unread');
    } else {
      readTime.textContent = exactTime(moment.read_at);
    }
    read.append(readLabel, readTime);
    times.append(wrote, read);

    const repliesBox = document.createElement('details');
    repliesBox.className = 'mn-replies';
    const summary = document.createElement('summary');
    summary.textContent = '我回过的';
    repliesBox.append(summary);

    const replies = Array.isArray(moment.replies) ? moment.replies : [];
    if (replies.length) {
      const replyList = document.createElement('div');
      replyList.className = 'mn-reply-list';
      replies.forEach(reply => replyList.append(makeReply(reply)));
      repliesBox.append(replyList);
    } else {
      const empty = document.createElement('p');
      empty.className = 'mn-empty-replies';
      empty.textContent = '这里还空着。';
      repliesBox.append(empty);
    }

    card.append(body, times, repliesBox);
    return card;
  }

  function render(moments) {
    list.replaceChildren();
    if (!moments.length) {
      const empty = document.createElement('p');
      empty.className = 'mn-empty';
      empty.textContent = '本子还是空的。写第一句吧。';
      list.append(empty);
      return;
    }

    const ordered = moments
      .filter(item => item && typeof item === 'object')
      .slice()
      .sort((a, b) => Number(b.created_at) - Number(a.created_at));
    ordered.forEach(moment => list.append(makeMoment(moment)));
  }

  function failureText(body, fallback) {
    return body && typeof body.error === 'string' && body.error ? body.error : fallback;
  }

  async function loadMoments(options) {
    const keepStatus = options && options.keepStatus;
    try {
      const response = await fetch(API_URL, {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body || body.ok !== true || !Array.isArray(body.moments)) {
        throw new Error(failureText(body, '本子暂时没翻到'));
      }
      render(body.moments);
      if (!keepStatus) setStatus('', false);
      return true;
    } catch (error) {
      list.replaceChildren();
      const box = document.createElement('div');
      box.className = 'mn-error';
      const message = document.createElement('p');
      message.textContent = (error && error.message) || '本子暂时没翻到';
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.textContent = '再翻一次';
      retry.addEventListener('click', () => loadMoments());
      box.append(message, retry);
      list.append(box);
      if (!keepStatus) setStatus('本子暂时没翻到。', true);
      return false;
    }
  }

  async function writeMoment() {
    const text = textarea.value.trim();
    if (!text) {
      setStatus('先写一句再收起来。', true);
      textarea.focus();
      return;
    }

    submit.disabled = true;
    setStatus('正在收进本子……', false);
    try {
      const response = await fetch(API_URL, {
        method: 'POST',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: {
          [WRITE_HEADER]: '1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ text }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body || body.ok !== true) {
        throw new Error(failureText(body, '这一条没收进去'));
      }
      textarea.value = '';
      updateCounter();
      await loadMoments({ keepStatus: true });
      setStatus('已经放进本子里了。', false);
    } catch (error) {
      setStatus((error && error.message) || '这一条没收进去', true);
    } finally {
      submit.disabled = false;
    }
  }

  if (!textarea || !submit || !counter || !status || !list) return;

  textarea.addEventListener('input', updateCounter);
  textarea.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      writeMoment();
    }
  });
  submit.addEventListener('click', writeMoment);

  updateCounter();
  loadMoments();
})();
