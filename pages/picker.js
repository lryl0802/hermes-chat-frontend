// 通用问答弹窗。
// 负责轮询交互选项请求并回传用户选择，不依赖主对话 SSE 流。
// 请求走同源 /picker 前缀，由反向代理转发到本地交互服务（默认 127.0.0.1:8896，仅监听回环地址）。
const APP_PICKER_ENDPOINT = String(
    window.APP_PICKER_ENDPOINT || '/picker'
).replace(/\/+$/, '');
const APP_PICKER_POLL_MS = 2000;
const APP_PICKER_TIMEOUT_SECONDS = 5 * 60;

let appPickerCard = null; // { id, el, timer, tick, deadline, busy }
let appPickerPollBusy = false;

async function appPickerRequest(path, options) {
    const res = await fetch(APP_PICKER_ENDPOINT + path, Object.assign({
        cache: 'no-store'
    }, options || {}));
    let data = null;
    try {
        data = await res.json();
    } catch (e) {
        data = null;
    }
    if (!res.ok) {
        const detail = data && data.error ? data.error : `HTTP ${res.status}`;
        const err = new Error(String(detail));
        err.status = res.status;
        throw err;
    }
    return data || {};
}

async function appPickerPoll() {
    if (appPickerPollBusy) return;
    appPickerPollBusy = true;
    try {
        const data = await appPickerRequest('/pending', { method: 'GET' });
        const pending = data.pending;
        if (!pending || !pending.ask_id) {
            // 服务端已经收走（答过或过期）时，别再留一张死卡。
            if (appPickerCard) appPickerDismiss();
            return;
        }
        if (appPickerCard && appPickerCard.id === String(pending.ask_id)) return;
        appPickerShow(pending);
    } catch (e) {
        // 通道没起来时安静等下一轮，不往主对话里塞报错。
    } finally {
        appPickerPollBusy = false;
    }
}

function appPickerRemainingSeconds(data) {
    const remaining = Number(data.remaining_seconds);
    if (Number.isFinite(remaining) && remaining > 0) {
        return Math.min(APP_PICKER_TIMEOUT_SECONDS, Math.ceil(remaining));
    }
    const expiresAt = Number(data.expires_at);
    if (Number.isFinite(expiresAt) && expiresAt > 0) {
        const fromServer = Math.ceil(expiresAt - Date.now() / 1000);
        if (fromServer > 0) return Math.min(APP_PICKER_TIMEOUT_SECONDS, fromServer);
    }
    return APP_PICKER_TIMEOUT_SECONDS;
}

function appPickerShow(data) {
    if (String(data.kind || '') !== 'choice') return;
    const askId = String(data.ask_id || '');
    if (!askId) return;
    if (appPickerCard && appPickerCard.id === askId) return;

    appPickerDismiss(true);
    document.querySelectorAll('#picker-card').forEach(node => node.remove());
    const host = document.querySelector('[data-ui="room-composer"]');
    if (!host) return;

    const el = document.createElement('section');
    el.id = 'picker-card';
    el.dataset.askId = askId;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'false');
    el.setAttribute('aria-labelledby', 'picker-title');
    // 样式搬去 pages/picker.css，全走前端的 CSS 变量。
    // 这里只管位置。以后换肤只改那套变量，这个文件不用动。
    el.className = 'absolute left-4 right-4 bottom-full mb-2 z-[107]';
    el.style.maxWidth = 'calc(100vw - 2rem)';

    const head = document.createElement('div');
    head.className = 'picker-head';
    const title = document.createElement('div');
    title.id = 'picker-title';
    title.className = 'picker-title';
    title.dataset.role = 'title';
    title.textContent = String(data.title || '问一句');
    const countdown = document.createElement('span');
    countdown.className = 'picker-countdown';
    countdown.dataset.role = 'countdown';

    // 提供关闭按钮，允许用户取消当前弹窗，
    // 不用干等五分钟超时。回传 '__cancelled__'，工具那头认得出。
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'picker-close';
    closeBtn.dataset.role = 'close';
    closeBtn.setAttribute('aria-label', '关掉');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => appPickerAnswer('__cancelled__'));

    head.append(title, countdown, closeBtn);

    // 高度固定；不截条数，选项再多也只在这里滚。
    const list = document.createElement('div');
    list.className = 'picker-list';
    list.dataset.role = 'options';
    list.setAttribute('role', 'listbox');
    // 高度和滚动都在 picker.css 里定，这里不写死

    const options = Array.isArray(data.options) ? data.options : [];
    options.forEach((choice, index) => {
        const value = String(choice);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'picker-option';
        button.dataset.choice = value;
        button.dataset.index = String(index);
        button.setAttribute('role', 'option');
        button.textContent = value;
        button.addEventListener('click', () => appPickerAnswer(value));
        list.appendChild(button);
    });
    if (!options.length) {
        const empty = document.createElement('div');
        empty.className = 'picker-empty';
        empty.textContent = '没有可选项';
        list.appendChild(empty);
    }

    const err = document.createElement('div');
    err.className = 'picker-error';
    err.hidden = true;
    err.dataset.role = 'error';
    err.setAttribute('aria-live', 'polite');

    el.append(head, list, err);
    host.appendChild(el);
    // 淡入改由 picker.css 的 .picker-in 管，不再靠 Tailwind 的位移类
    requestAnimationFrame(() => el.classList.add('picker-in'));

    const seconds = appPickerRemainingSeconds(data);
    const card = {
        id: askId,
        el,
        deadline: Date.now() + seconds * 1000,
        busy: false,
        timer: null,
        tick: null
    };
    const paint = () => {
        const left = Math.max(0, Math.ceil((card.deadline - Date.now()) / 1000));
        countdown.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} 后关闭`;
    };
    paint();
    card.tick = setInterval(paint, 1000);
    card.timer = setTimeout(() => {
        if (appPickerCard === card) appPickerDismiss();
    }, seconds * 1000);
    appPickerCard = card;
}

function appPickerDismiss(instant) {
    const card = appPickerCard;
    if (!card) return;
    appPickerCard = null;
    clearTimeout(card.timer);
    clearInterval(card.tick);
    if (instant) {
        card.el.remove();
        return;
    }
    card.el.classList.remove('picker-in');
    setTimeout(() => card.el.remove(), 200);
}

async function appPickerAnswer(value) {
    const card = appPickerCard;
    if (!card || card.busy) return;
    card.busy = true;
    const buttons = card.el.querySelectorAll('button');
    buttons.forEach(button => {
        button.disabled = true;
        button.classList.add('opacity-50');
    });
    const err = card.el.querySelector('[data-role="error"]');
    err.hidden = true;
    try {
        await appPickerRequest('/answer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ask_id: card.id, value })
        });
        if (appPickerCard === card) appPickerDismiss();
    } catch (e) {
        if (appPickerCard !== card) return;
        if (e.status === 404 || e.status === 409) {
            appPickerDismiss();
            return;
        }
        card.busy = false;
        buttons.forEach(button => {
            button.disabled = false;
            button.classList.remove('opacity-50');
        });
        err.textContent = `没送到，再点一次：${e.message}`;
        err.hidden = false;
    }
}

function appPickerStart() {
    if (window.__appPickerStarted) return;
    window.__appPickerStarted = true;
    appPickerPoll();
    setInterval(appPickerPoll, APP_PICKER_POLL_MS);
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', appPickerStart, { once: true });
} else {
    appPickerStart();
}
