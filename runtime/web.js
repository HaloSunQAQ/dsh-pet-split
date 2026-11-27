/**
 * 网页宠物的幻影分身层（页面内注入脚本，不依赖 Cordis 客户端模块）。
 *
 * 为什么不走 client.js：DSH 的客户端模块由 boot 清单带版本号加载，改文件后刷新页面仍可能拿到
 * 缓存里的旧版本（实测刷了两次都是旧代码）。这条脚本由宿主用 tapIndex 注入到 index.html 末尾，
 * URL 带时间戳，刷新页面必然取到新内容。
 *
 * 观测方式只有一种：只读 `.dsh-pet-root`（dsh-pet 网页宠物的根节点）的 getBoundingClientRect。
 * 不读它的组件状态、不写它的样式、不碰它的事件。位置是页面上公开可见的几何，够用了。
 * @module dsh-pet-split/runtime/web
 */
(() => {
  'use strict';

  if (window.__dshPetSplitWeb) return;
  window.__dshPetSplitWeb = true;
  // 执行探针：标题变化不需要网络，宿主侧读窗口标题就能判断脚本到底跑没跑
  try {
    document.title = `[split] ${document.title}`;
  } catch {
    /* 标题被锁也不影响主流程 */
  }

  // ---- 与桌面端同一套手感（单位：CSS 像素） ----
  const GRAVITY = 1400;
  const RESTITUTION = 0.78;
  const GROUND_FRICTION = 2.5;
  const REST_NORMAL = 40;
  const REST_TANGENT = 15;
  const AIR_DRAG = 0.9;
  const MAX_STEP_DT = 0.05;

  const MAX_FISH = 14;
  const SPLIT_PER_BOUNCE = 2;
  const SPLIT_MIN_SPEED = 220;
  const SPEED_JITTER = 0.12;
  const ANGLE_JITTER = 14;
  const REST_DELAY_MS = 5000;
  const FADE_MS = 1200;
  const GOLDEN_FADE = 0.42;

  // 撞墙判定：甩出去的速度与同向累计位移
  const SPEED_MIN_DETECT = 400;
  const DISP_MIN = 40;
  const COOLDOWN_MS = 180;
  const SIZE_RATIO = 0.42;

  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const rand = (a, b) => a + Math.random() * (b - a);

  const reported = new Set();
  /**
   * 自诊断：页面里卡在哪一步，宿主日志能直接看到（每类只报一次）。
   *
   * 用 GET 图片 ping 而不是 fetch POST：DSH 的连接层对跨上下文写请求有校验，
   * POST 可能被静默拒掉；一张同源图片请求只带 cookie，几乎不会被拦。
   */
  function report(tag, extra) {
    if (reported.has(tag)) return;
    reported.add(tag);
    try {
      const img = new Image();
      img.src = `/dsh-pet-split/ping?tag=${encodeURIComponent(tag)}&x=${Date.now()}&extra=${encodeURIComponent(
        extra === undefined ? '' : JSON.stringify(extra).slice(0, 120),
      )}`;
    } catch {
      /* 上报失败就算了 */
    }
  }

  const state = {
    fishes: [],
    clips: [],
    canvas: null,
    ctx: null,
    W: Math.max(1, window.innerWidth),
    H: Math.max(1, window.innerHeight),
    dpr: window.devicePixelRatio || 1,
    clipAspect: 16 / 9,
    tracker: { prev: null, dirX: 0, dirY: 0, dispX: 0, dispY: 0, lastX: 0, lastY: 0 },
  };

  /** 建覆盖层画布：全屏、不拦鼠标、压在最上面。 */
  function mountCanvas() {
    if (state.canvas && document.body.contains(state.canvas)) return;
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText =
      'position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483000';
    document.body.appendChild(canvas);
    state.canvas = canvas;
    state.ctx = canvas.getContext('2d');
  }

  /** 动作池：每条素材一个隐藏 video，只解码一次。 */
  function loadClips(list) {
    for (const c of state.clips) {
      try {
        c.video.pause();
        c.video.removeAttribute('src');
        c.video.load();
        c.video.remove();
      } catch {
        /* 已拆 */
      }
    }
    state.clips = [];
    for (const item of Array.isArray(list) ? list : []) {
      if (!item || typeof item.url !== 'string' || !item.url) continue;
      const video = document.createElement('video');
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.src = item.url;
      video.style.cssText =
        'position:fixed;left:-10px;top:-10px;width:2px;height:2px;opacity:0.01;pointer-events:none';
      document.body.appendChild(video);
      video.play().catch(() => {});
      const entry = { video, ready: false, name: String(item.name || '') };
      video.addEventListener('loadeddata', () => {
        entry.ready = true;
        if (video.videoWidth && video.videoHeight) state.clipAspect = video.videoWidth / video.videoHeight;
      });
      state.clips.push(entry);
    }
    report('clips', { count: state.clips.length });
  }

  function pickClip() {
    if (state.clips.length === 0) return -1;
    return Math.floor(Math.random() * state.clips.length);
  }

  function makeFish(x, y, vx, vy, size) {
    const w = Math.max(32, Number(size) || 160);
    return {
      x,
      y,
      px: x,
      py: y,
      vx,
      vy,
      w,
      h: w / (state.clipAspect || 16 / 9),
      alpha: 1,
      restSince: 0,
      fadeStart: 0,
      phase: Math.random() * GOLDEN_FADE,
      clip: pickClip(),
    };
  }

  function spawnBurst(x, y, vx, vy, size, count) {
    const baseAngle = Math.atan2(vy, vx);
    const speed = Math.hypot(vx, vy);
    const n = Math.max(1, Math.min(4, count || SPLIT_PER_BOUNCE));
    for (let i = 0; i < n; i++) {
      const angle = baseAngle + (rand(-1, 1) * ANGLE_JITTER * Math.PI) / 180;
      const sp = speed * (1 + rand(-SPEED_JITTER, SPEED_JITTER));
      const fish = makeFish(x + rand(-16, 16), y + rand(-16, 16), Math.cos(angle) * sp, Math.sin(angle) * sp, size);
      fish.x = clamp(fish.x, 0, Math.max(0, state.W - fish.w));
      fish.y = clamp(fish.y, 0, Math.max(0, state.H - fish.h));
      state.fishes.push(fish);
    }
    while (state.fishes.length > MAX_FISH) state.fishes.shift();
  }

  function splitFrom(fish, nx, ny) {
    const room = MAX_FISH - state.fishes.length;
    if (room <= 0) return;
    spawnBurst(
      fish.x + nx * (fish.w / 2),
      fish.y + ny * (fish.h / 2),
      fish.vx,
      fish.vy,
      fish.w,
      Math.min(SPLIT_PER_BOUNCE, room),
    );
  }

  function step(dt, now) {
    const W = state.W;
    const H = state.H;
    for (let i = state.fishes.length - 1; i >= 0; i--) {
      const f = state.fishes[i];
      if (f.fadeStart > 0) {
        const u = clamp((now - f.fadeStart) / FADE_MS, 0, 1);
        f.alpha = 1 - u;
        f.y -= 14 * dt;
        f.w *= 1 - 0.18 * dt;
        f.h = f.w / (state.clipAspect || 16 / 9);
        if (u >= 1) state.fishes.splice(i, 1);
        continue;
      }
      f.px = f.x;
      f.py = f.y;
      f.vy += GRAVITY * dt;
      f.vx *= Math.max(0, 1 - AIR_DRAG * dt);
      f.x += f.vx * dt;
      f.y += f.vy * dt;

      if (f.x < 0) {
        const impact = Math.abs(f.vx);
        f.x = 0;
        f.vx = Math.abs(f.vx) * RESTITUTION;
        if (impact > SPLIT_MIN_SPEED) splitFrom(f, 1, 0);
        f.restSince = 0;
      } else if (f.x > W - f.w) {
        const impact = Math.abs(f.vx);
        f.x = W - f.w;
        f.vx = -Math.abs(f.vx) * RESTITUTION;
        if (impact > SPLIT_MIN_SPEED) splitFrom(f, -1, 0);
        f.restSince = 0;
      }
      if (f.y < 0) {
        const impact = Math.abs(f.vy);
        f.y = 0;
        f.vy = Math.abs(f.vy) * RESTITUTION;
        if (impact > SPLIT_MIN_SPEED) splitFrom(f, 0, 1);
        f.restSince = 0;
      }
      const floor = H - f.h;
      const grounded = f.y >= floor - 0.5;
      if (f.y >= floor) {
        const impact = Math.abs(f.vy);
        f.y = Math.max(0, floor);
        f.vy = -Math.abs(f.vy) * RESTITUTION;
        f.vx *= Math.max(0, 1 - GROUND_FRICTION * dt);
        if (impact > SPLIT_MIN_SPEED) splitFrom(f, 0, -1);
        // 贴地每帧都会命中这里，不能无条件清 restSince，否则永远攒不满静止时间
      }
      if (grounded) f.vx *= Math.max(0, 1 - GROUND_FRICTION * dt);
      if (grounded && Math.abs(f.vy) < REST_NORMAL) f.vy = 0;

      const moved = Math.hypot(f.x - f.px, f.y - f.py);
      if (moved < 0.6 && Math.abs(f.vx) < REST_TANGENT && Math.abs(f.vy) < REST_NORMAL) {
        f.restSince += dt * 1000;
        if (f.restSince >= REST_DELAY_MS + f.phase * 400) f.fadeStart = now;
      } else {
        f.restSince = 0;
      }
    }
  }

  function draw() {
    const ctx = state.ctx;
    if (!ctx) return;
    ctx.clearRect(0, 0, state.W, state.H);
    for (const f of state.fishes) {
      const w = f.w;
      const h = f.h;
      const clip = f.clip >= 0 ? state.clips[f.clip] : null;
      ctx.save();
      ctx.globalAlpha = clamp(f.alpha, 0, 1);
      ctx.translate(f.x + w / 2, f.y + h / 2);
      if (f.vx > 0) ctx.scale(-1, 1);
      ctx.rotate(clamp(f.vy * 0.00016, -0.16, 0.16));
      if (clip && clip.ready) ctx.drawImage(clip.video, -w / 2, -h / 2, w, h);
      ctx.restore();
    }
  }

  /** 从位置序列里识别「撞墙」：方向反转 + 位移够长 + 撞击够狠。 */
  function feedCenter(cx, cy, size, now) {
    const t = state.tracker;
    if (!t.prev) {
      t.prev = { t: now, cx, cy };
      return;
    }
    const dt = (now - t.prev.t) / 1000;
    if (!(dt > 0) || dt > 0.3) {
      t.prev = { t: now, cx, cy };
      return;
    }
    const dx = cx - t.prev.cx;
    const dy = cy - t.prev.cy;
    const vx = dx / dt;
    const vy = dy / dt;
    const prevX = t.prev.cx;
    const prevY = t.prev.cy;
    t.prev = { t: now, cx, cy };

    let hit = null;
    const sx = Math.sign(dx);
    const sy = Math.sign(dy);

    if (sx !== 0) {
      if (sx !== t.dirX) {
        if (t.dirX !== 0 && t.dispX > DISP_MIN && Math.abs(vx) > SPEED_MIN_DETECT && now - t.lastX > COOLDOWN_MS) {
          hit = { x: prevX, y: prevY, vx, vy };
          t.lastX = now;
        }
        t.dirX = sx;
        t.dispX = 0;
      }
      t.dispX += Math.abs(dx);
    }
    if (sy !== 0) {
      if (sy !== t.dirY) {
        if (!hit && t.dirY !== 0 && t.dispY > DISP_MIN && Math.abs(vy) > SPEED_MIN_DETECT && now - t.lastY > COOLDOWN_MS) {
          hit = { x: prevX, y: prevY, vx, vy };
          t.lastY = now;
        }
        t.dirY = sy;
        t.dispY = 0;
      }
      t.dispY += Math.abs(dy);
    }
    if (hit) {
      report('first-hit', { vx: Math.round(hit.vx), vy: Math.round(hit.vy) });
      spawnBurst(hit.x, hit.y, hit.vx, hit.vy, size * SIZE_RATIO, SPLIT_PER_BOUNCE);
    }
  }

  /** 观测循环：只读宠物根节点的几何。 */
  function watch() {
    const el = document.querySelector('.dsh-pet-root');
    if (!el) {
      report('no-pet-root');
      return;
    }
    const r = el.getBoundingClientRect();
    if (!(r.width > 0) || !(r.height > 0)) return;
    report('found-pet-root', { w: Math.round(r.width), h: Math.round(r.height) });
    feedCenter(r.left + r.width / 2, r.top + r.height / 2, r.width, performance.now());
  }

  let last = performance.now();
  function frame(now) {
    const dt = clamp((now - last) / 1000, 0, MAX_STEP_DT);
    last = now;
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const dpr = window.devicePixelRatio || 1;
    if (w !== state.W || h !== state.H || dpr !== state.dpr || !state.canvas) {
      state.W = w;
      state.H = h;
      state.dpr = dpr;
      mountCanvas();
      if (state.canvas) {
        state.canvas.width = Math.round(w * dpr);
        state.canvas.height = Math.round(h * dpr);
        state.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }
    watch();
    step(dt, now);
    while (state.fishes.length > MAX_FISH) state.fishes.shift();
    draw();
    requestAnimationFrame(frame);
  }

  // 启动：先拉动作池，再开始帧循环
  mountCanvas();
  report('loaded');
  void fetch('/dsh-pet-split/clips', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (data && Array.isArray(data.clips)) loadClips(data.clips);
    })
    .catch((e) => report('clips-failed', String(e)));
  requestAnimationFrame(frame);
})();
