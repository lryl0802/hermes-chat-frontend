'use strict';

(() => {
  const API_STATE = '/pet/state';
  const API_ACT = '/pet/act';
  const WHO = 'user';
  const POLL_MS = 30 * 1000;
  const ACTIVITY_LABELS = {
    sleep: '睡着了',
    idle: '在发呆',
    groom: '在舔毛',
    walk: '在屋里走走',
    hungry: '蹲在碗边',
  };

  // --- 贴图表现层配置（来源于 assets/manifest.json）---
  const WALKABLE_POLYGON = [
    [0.48, 0.42],
    [0.65, 0.54],
    [0.50, 0.68],
    [0.34, 0.55],
  ];
  const ACTIVITY_POSITIONS = {
    sleep: [0.49, 0.50],
    idle: [0.55, 0.60],
    groom: [0.47, 0.57],
    hungry: [0.54, 0.61],
    eat: [0.55, 0.61],
    happy: [0.49, 0.56],
    walk: [0.49, 0.55],
  };
  const ROAM_WAYPOINTS = [
    [0.40, 0.55],
    [0.49, 0.47],
    [0.59, 0.55],
    [0.50, 0.63],
    [0.44, 0.52],
    [0.56, 0.58],
  ];
  const CAT_SPRITES = {
    idle: 'assets/cat/cat_idle.png',
    walk_1: 'assets/cat/cat_walk_1.png',
    walk_2: 'assets/cat/cat_walk_2.png',
    walk_3: 'assets/cat/cat_walk_3.png',
    eat: 'assets/cat/cat_eat.png',
    happy: 'assets/cat/cat_happy.png',
    play: 'assets/cat/cat_play.png',
    sleep: 'assets/cat/cat_sleep.png',
    hungry: 'assets/cat/cat_hungry.png',
  };
  const POSE_TO_SPRITE = {
    sleep: 'sleep',
    eat: 'eat',
    happy: 'happy',
    play: 'play',
    hungry: 'hungry',
    idle: 'idle',
    groom: 'idle',
    walk: 'walk_1',
  };
  const ALL_POSE_CLASSES = ['sleep', 'idle', 'groom', 'walk', 'hungry', 'eat', 'happy', 'play'];
  const WALK_FRAMES = ['walk_1', 'walk_2', 'walk_3', 'walk_2'];
  const WALK_FRAME_MS = 180;
  const BOWL_POSITION = [0.63, 0.64];
  const BOWL_FULL_THRESHOLD = 30;
  const BOWL_SPRITES = {
    full: 'assets/props/prop_bowl_full.png',
    empty: 'assets/props/prop_bowl_empty.png',
  };
  const YARN_SPOTS = [
    [0.38, 0.62],
    [0.44, 0.65],
    [0.40, 0.52],
    [0.47, 0.63],
    [0.37, 0.57],
  ];
  const ACTION_REACTIONS = {
    feed: { pose: 'eat', label: '猫猫在干饭', durationMs: 4500 },
    pet: { pose: 'happy', label: '猫猫被摸得很开心', durationMs: 4000 },
    play: { pose: 'play', label: '猫猫在玩毛线球', durationMs: 4500 },
  };

  const actor = document.getElementById('cat-actor');
  const catSprite = document.getElementById('cat-sprite');
  const bowlProp = document.getElementById('prop-bowl');
  const bowlImg = document.getElementById('prop-bowl-img');
  const yarnProp = document.getElementById('prop-yarn');
  const reaction = document.getElementById('reaction');
  const activityLabel = document.getElementById('activity-label');
  const errorBox = document.getElementById('error');
  const actions = [...document.querySelectorAll('[data-action]')];
  const visitorMarks = {
    user: document.querySelector('.visitor-mark-user'),
    assistant: document.querySelector('.visitor-mark-assistant'),
  };
  let lastPayload = null;
  let pollTimer = null;
  let walkFrame = 0;
  let walkStartedAt = 0;
  let currentWalkSprite = '';
  let currentSpriteKey = 'idle';
  let catPos = { x: ACTIVITY_POSITIONS.idle[0], y: ACTIVITY_POSITIONS.idle[1] };
  let catFacingRight = false;
  let roamIndex = 0;
  let yarnIndex = 0;
  let yarnRot = 0;
  let actionPoseTimer = null;

  function number(value) {
    return Number.isFinite(value) ? value : 0;
  }

  function setBar(id, value) {
    const bar = document.getElementById(id);
    bar.style.width = `${Math.max(0, Math.min(100, number(value)))}%`;
    bar.classList.toggle('is-low', number(value) < 25);
  }

  function setText(id, value) {
    document.getElementById(id).textContent = value;
  }

  function closerOf(pet) {
    if (pet.bond_user === pet.bond_assistant) return null;
    return pet.bond_user > pet.bond_assistant ? 'user' : 'assistant';
  }

  function preloadAssets() {
    if (typeof Image !== 'function') return;
    const urls = [...Object.values(CAT_SPRITES), ...Object.values(BOWL_SPRITES), 'assets/props/prop_yarn_ball.png'];
    for (const url of urls) {
      const img = new Image();
      img.src = url;
    }
  }

  function pointInPolygon(x, y, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      const intersects = ((yi > y) !== (yj > y))
        && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi);
      if (intersects) inside = !inside;
    }
    return inside;
  }

  function closestPointOnSegment(px, py, ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return [ax, ay];
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
    return [ax + t * dx, ay + t * dy];
  }

  function clampToWalkable(x, y) {
    if (pointInPolygon(x, y, WALKABLE_POLYGON)) return [x, y];
    let best = WALKABLE_POLYGON[0];
    let bestDistSq = Infinity;
    for (let i = 0; i < WALKABLE_POLYGON.length; i++) {
      const [ax, ay] = WALKABLE_POLYGON[i];
      const [bx, by] = WALKABLE_POLYGON[(i + 1) % WALKABLE_POLYGON.length];
      const [cx, cy] = closestPointOnSegment(x, y, ax, ay, bx, by);
      const distSq = (cx - x) * (cx - x) + (cy - y) * (cy - y);
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        best = [cx, cy];
      }
    }
    return best;
  }

  function setSprite(spriteKey) {
    const key = Object.hasOwn(CAT_SPRITES, spriteKey) ? spriteKey : 'idle';
    if (currentSpriteKey === key && catSprite.getAttribute('src') === CAT_SPRITES[key]) return;
    currentSpriteKey = key;
    catSprite.setAttribute('src', CAT_SPRITES[key]);
  }

  function setPose(activity) {
    const pose = Object.hasOwn(POSE_TO_SPRITE, activity) ? activity : 'idle';
    for (const name of ALL_POSE_CLASSES) actor.classList.remove(`is-${name}`);
    actor.classList.add(`is-${pose}`);
    setSprite(POSE_TO_SPRITE[pose]);
    return pose;
  }

  function setActorPosition(x, y, faceRight) {
    const [cx, cy] = clampToWalkable(x, y);
    catPos = { x: cx, y: cy };
    catFacingRight = Boolean(faceRight);
    actor.style.left = `${(cx * 100).toFixed(2)}%`;
    actor.style.top = `${(cy * 100).toFixed(2)}%`;
    actor.style.zIndex = String(Math.round(cy * 1000));
    actor.classList.toggle('is-facing-right', catFacingRight);
  }

  function setPropPosition(el, x, y) {
    if (!el) return;
    el.style.left = `${(x * 100).toFixed(2)}%`;
    el.style.top = `${(y * 100).toFixed(2)}%`;
    el.style.zIndex = String(Math.round(y * 1000));
  }

  function updateBowl(pet, action) {
    setPropPosition(bowlProp, BOWL_POSITION[0], BOWL_POSITION[1]);
    if (!bowlImg) return;
    const full = action === 'feed' || number(pet.hunger) >= BOWL_FULL_THRESHOLD;
    const src = full ? BOWL_SPRITES.full : BOWL_SPRITES.empty;
    if (bowlImg.getAttribute('src') !== src) {
      bowlImg.setAttribute('src', src);
    }
  }

  function updateYarn(nudge = false) {
    if (nudge) {
      yarnIndex = (yarnIndex + 1) % YARN_SPOTS.length;
      yarnRot += yarnIndex % 2 === 0 ? -95 : 110;
      if (yarnProp) yarnProp.style.setProperty('--yarn-rot', `${yarnRot}deg`);
    }
    const [yx, yy] = YARN_SPOTS[yarnIndex];
    setPropPosition(yarnProp, yx, yy);
    return [yx, yy];
  }

  function clearActionPoseTimer() {
    if (actionPoseTimer) {
      clearTimeout(actionPoseTimer);
      actionPoseTimer = null;
    }
  }

  function stopWalking() {
    if (walkFrame) cancelAnimationFrame(walkFrame);
    walkFrame = 0;
    currentWalkSprite = '';
  }

  function faceRightFor(target) {
    return target !== 'user';
  }

  function updateWalkSprite(now) {
    const idx = Math.floor(Math.max(0, now - walkStartedAt) / WALK_FRAME_MS) % WALK_FRAMES.length;
    const frameKey = WALK_FRAMES[idx];
    if (frameKey !== currentWalkSprite) {
      currentWalkSprite = frameKey;
      setSprite(frameKey);
    }
  }

  function animateWalk(target, duration = 2600, onDone = null) {
    stopWalking();
    walkStartedAt = performance.now();

    if (target) {
      const startX = catPos.x;
      const startY = catPos.y;
      const [endX, endY] = clampToWalkable(
        target === 'user' ? 0.40 : target === 'assistant' ? 0.59 : 0.49,
        target === 'user' ? 0.56 : target === 'assistant' ? 0.55 : 0.55,
      );
      const dx = endX - startX;
      const right = Math.abs(dx) > 0.005 ? dx > 0 : faceRightFor(target);

      const frame = (now) => {
        const t = Math.min(1, (now - walkStartedAt) / duration);
        const eased = 1 - Math.pow(1 - t, 3);
        const x = startX + (endX - startX) * eased;
        const y = startY + (endY - startY) * eased;
        updateWalkSprite(now);
        setActorPosition(x, y, right);
        if (t < 1) {
          walkFrame = requestAnimationFrame(frame);
        } else {
          walkFrame = 0;
          currentWalkSprite = '';
          if (onDone) onDone();
        }
      };
      walkFrame = requestAnimationFrame(frame);
      return;
    }

    // 自由漫步：在可行走菱形内沿安全路径点循环走动，朝向随移动方向切换
    let legStartAt = walkStartedAt;
    let legStart = [catPos.x, catPos.y];
    let legEnd = clampToWalkable(...ROAM_WAYPOINTS[roamIndex % ROAM_WAYPOINTS.length]);
    let legDuration = 2800;

    const pickNextLeg = (now) => {
      legStartAt = now;
      legStart = [catPos.x, catPos.y];
      roamIndex = (roamIndex + 1) % ROAM_WAYPOINTS.length;
      legEnd = clampToWalkable(...ROAM_WAYPOINTS[roamIndex]);
      const dist = Math.hypot(legEnd[0] - legStart[0], legEnd[1] - legStart[1]);
      legDuration = Math.max(1600, Math.round(dist * 16000));
    };

    if (Math.hypot(legEnd[0] - legStart[0], legEnd[1] - legStart[1]) < 0.02) {
      pickNextLeg(walkStartedAt);
    }

    const roamFrame = (now) => {
      let t = (now - legStartAt) / legDuration;
      if (t >= 1) {
        setActorPosition(legEnd[0], legEnd[1], catFacingRight);
        pickNextLeg(now);
        t = 0;
      }
      const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      const x = legStart[0] + (legEnd[0] - legStart[0]) * eased;
      const y = legStart[1] + (legEnd[1] - legStart[1]) * eased;
      const dx = legEnd[0] - legStart[0];
      const right = Math.abs(dx) > 0.005 ? dx > 0 : catFacingRight;
      updateWalkSprite(now);
      setActorPosition(x, y, right);
      walkFrame = requestAnimationFrame(roamFrame);
    };
    walkFrame = requestAnimationFrame(roamFrame);
  }

  function showActionReaction(action) {
    const config = ACTION_REACTIONS[action];
    if (!config) return false;
    stopWalking();
    clearActionPoseTimer();
    setPose(config.pose);
    activityLabel.textContent = config.label;

    if (action === 'feed') {
      const [ex, ey] = ACTIVITY_POSITIONS.eat;
      setActorPosition(ex, ey, true);
    } else if (action === 'play') {
      const [yx, yy] = updateYarn(true);
      const [px, py] = clampToWalkable(yx + 0.09, yy - 0.02);
      setActorPosition(px, py, yx > px);
    } else if (action === 'pet') {
      setActorPosition(catPos.x, catPos.y, faceRightFor(WHO));
    }

    actionPoseTimer = setTimeout(() => {
      actionPoseTimer = null;
      if (lastPayload) applyActivity(lastPayload.activity, null);
    }, config.durationMs);
    return true;
  }

  function applyActivity(activity, arrival) {
    stopWalking();
    const closer = lastPayload ? closerOf(lastPayload.pet) : null;
    const isHungry = activity === 'hungry'
      || (activity !== 'sleep' && lastPayload && number(lastPayload.pet.hunger) < BOWL_FULL_THRESHOLD);
    const resolvedActivity = isHungry ? 'hungry' : activity;
    const target = arrival && arrival.who && ['idle', 'groom', 'walk'].includes(resolvedActivity)
      ? (arrival.closer_to || arrival.who)
      : null;
    const shownActivity = target ? 'walk' : resolvedActivity;
    setPose(shownActivity);
    activityLabel.textContent = target ? '小跑过来' : `猫猫${ACTIVITY_LABELS[shownActivity] || '在发呆'}`;

    if (shownActivity === 'walk') {
      if (target) {
        animateWalk(target, 2600, () => {
          const [tx, ty] = clampToWalkable(target === 'user' ? 0.40 : 0.59, target === 'user' ? 0.56 : 0.55);
          setActorPosition(tx, ty, faceRightFor(target));
          if (resolvedActivity === 'walk') {
            activityLabel.textContent = `猫猫${ACTIVITY_LABELS.walk}`;
            animateWalk(null);
            return;
          }
          setPose(resolvedActivity);
          activityLabel.textContent = `猫猫${ACTIVITY_LABELS[resolvedActivity] || '在发呆'}`;
        });
      } else {
        animateWalk(null);
      }
      return;
    }

    const [x, y] = ACTIVITY_POSITIONS[shownActivity] || ACTIVITY_POSITIONS.idle;
    if (shownActivity === 'hungry') {
      setActorPosition(x, y, true);
      return;
    }
    const facing = arrival && arrival.facing ? arrival.facing : (closer || WHO);
    setActorPosition(x, y, faceRightFor(facing));
  }

  function render(payload, arrival = null) {
    lastPayload = payload;
    const pet = payload.pet;
    const closer = closerOf(pet);

    setText('hunger-value', Math.round(pet.hunger));
    setText('energy-value', Math.round(pet.energy));
    setText('mood-value', Math.round(pet.mood));
    setText('age-value', pet.age);
    setText('bond-user-value', Math.round(pet.bond_user));
    setText('bond-assistant-value', Math.round(pet.bond_assistant));
    setBar('hunger-bar', pet.hunger);
    setBar('energy-bar', pet.energy);
    setBar('mood-bar', pet.mood);
    setBar('bond-user-bar', pet.bond_user);
    setBar('bond-assistant-bar', pet.bond_assistant);

    // 亲密度显示文案
    setText('closer-value', closer === 'user' ? '用户' : closer === 'assistant' ? '助手' : '两边一样');
    document.getElementById('bond-user').classList.toggle('is-closer', closer === 'user');
    document.getElementById('bond-assistant').classList.toggle('is-closer', closer === 'assistant');
    if (visitorMarks.user) visitorMarks.user.classList.toggle('is-closer', closer === 'user');
    if (visitorMarks.assistant) visitorMarks.assistant.classList.toggle('is-closer', closer === 'assistant');

    updateBowl(pet, payload.action || null);
    updateYarn(false);

    if (arrival && arrival.reaction) reaction.textContent = arrival.reaction;
    else if (!reaction.textContent || reaction.textContent.includes('正在等')) {
      reaction.textContent = `猫猫${ACTIVITY_LABELS[payload.activity] || '在屋里'}`;
    }

    if (payload.action && showActionReaction(payload.action)) {
      return;
    }
    if (actionPoseTimer && !arrival) {
      return;
    }
    clearActionPoseTimer();
    applyActivity(payload.activity, arrival);
  }

  async function requestJson(url, options = {}) {
    const response = await fetch(url, {
      cache: 'no-store',
      headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
      ...options,
    });
    const payload = await response.json().catch(() => ({ ok: false, error: '服务端没有返回 JSON' }));
    if (!response.ok || !payload.ok) throw new Error(payload.error || `请求失败（${response.status}）`);
    return payload;
  }

  function showError(message) {
    errorBox.textContent = message;
    errorBox.hidden = false;
  }

  function clearError() {
    errorBox.hidden = true;
    errorBox.textContent = '';
  }

  async function loadState({ arrival = false } = {}) {
    const query = new URLSearchParams({ who: WHO, arrival: arrival ? '1' : '0' });
    const payload = await requestJson(`${API_STATE}?${query}`);
    render(payload, arrival ? payload.arrival : null);
  }

  async function doAction(action) {
    clearError();
    actions.forEach((button) => { button.disabled = true; });
    try {
      const payload = await requestJson(API_ACT, {
        method: 'POST',
        body: JSON.stringify({ who: WHO, action }),
      });
      render(payload, payload.arrival);
      reaction.textContent = payload.arrival.reaction;
    } catch (error) {
      showError(error.message || '没连上猫猫的服务');
    } finally {
      actions.forEach((button) => { button.disabled = false; });
    }
  }

  async function loadRoom() {
    try {
      const response = await fetch('room.json', { cache: 'no-cache' });
      if (!response.ok) return;
      const items = await response.json();
      if (!Array.isArray(items)) {
        console.warn('[cat] room.json 应该是数组');
      }
      // 第一版房间是空的；这里先只验证摆放文件能被读到，不替尚未定义的家具猜格式。
    } catch (error) {
      console.warn('[cat] room.json 读取失败', error);
    }
  }

  preloadAssets();
  setPropPosition(bowlProp, BOWL_POSITION[0], BOWL_POSITION[1]);
  updateYarn(false);
  setActorPosition(ACTIVITY_POSITIONS.idle[0], ACTIVITY_POSITIONS.idle[1], false);

  actions.forEach((button) => {
    button.addEventListener('click', () => doAction(button.dataset.action));
  });

  loadState({ arrival: true }).catch((error) => showError(error.message || '没连上猫猫的服务'));
  loadRoom();
  pollTimer = setInterval(() => {
    loadState().catch(() => {});
  }, POLL_MS);
  window.addEventListener('pagehide', () => {
    clearInterval(pollTimer);
    clearActionPoseTimer();
    stopWalking();
  }, { once: true });
})();
