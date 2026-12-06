/**
 * 影子层渲染：一群「幻影小肥鱼」在屏幕里自己弹、自己裂、自己散。
 *
 * 物理常量与 dsh-pet 桌面端同一套口径（重力 1400、恢复系数 .78、地面摩擦 2.5、法向静止阈值 40），
 * 另加一点空气阻力——不然水平速度只靠撞墙衰减，鱼群会横向飘很久看起来「散不掉」。
 * 分裂规则在本文件：每次撞边速度够大就再生 2 只，总量封顶；任何一只停稳 2.5 秒后 1.2 秒淡出。
 *
 * 每个分身出生时从动作池里随机挑一段素材（池由宿主给：dsh-pet 自己的 webm 随机抽几条），
 * 同一段素材只解码一次：所有分身共用一个隐藏 video 池，用一块全屏 canvas 逐只 drawImage。
 * @module dsh-pet-split/runtime/overlay
 */
(() => {
  'use strict';

  // ---- 物理常量（与 dsh-pet shared/physics 对齐） ----
  const GRAVITY = 1400;
  const RESTITUTION = 0.78;
  const GROUND_FRICTION = 2.5;
  const REST_NORMAL = 40;
  const REST_TANGENT = 15;
  const MAX_STEP_DT = 0.05;
  const AIR_DRAG = 0.9; // 1/s：水平空气阻力，避免分身横着飘十几秒

  // ---- 分裂与消散规则（可被 config.limits 覆盖） ----
  let MAX_FISH = 6;
  let SPLIT_PER_BOUNCE = 2;
  const SPLIT_MIN_SPEED = 220;
  const SPEED_JITTER = 0.12;
  const ANGLE_JITTER = 14;
  let REST_DELAY_MS = 5000;
  let FADE_MS = 1200;
  const GOLDEN_FADE = 0.42;

  /** 回正缓动的响应（Hz），与 dsh-pet 的 TILT_RECOVER_HZ 一致。 */
  const TILT_RECOVER_HZ = 18;
  /** 飞行时跟随速度向量的响应（Hz）：够快才像"头朝飞行方向"，只是把跨 ±180° 的跳变走最短弧。 */
  const TILT_FOLLOW_HZ = 18;
  /** 低于这个速度（px/s）视为静止/滑行，缓动回直立，避免贴地时歪着。 */
  const TILT_SPEED_MIN = 120;
  /** 滑行停稳后先保持"躺着"的时长（ms），再开始起身——对齐宠物本体落地后的观感。 */
  const TILT_LIE_HOLD_MS = 450;
  /** 起身缓动的响应（Hz）：比回正慢一点，看得出"撑起来"的过程。 */
  const TILT_GETUP_HZ = 8;

  /**
   * 头朝速度向量的身体角度（度）：直立 = 0，顺时针为正。
   * 与 dsh-pet `shared/physics/tilt.ts` 的 flightTiltDeg 同口径（屏幕 y 向下、直立时头朝 -90°，故补 90°）。
   */
  function flightTiltDeg(vx, vy) {
    if (vx === 0 && vy === 0) return 0;
    let deg = (Math.atan2(vy, vx) * 180) / Math.PI + 90;
    while (deg > 180) deg -= 360;
    while (deg <= -180) deg += 360;
    return deg;
  }

  /** 沿最短弧把当前角度推向目标：跨 ±180° 时不会绕一整圈。 */
  function easeTiltDeg(cur, target, dt, hz) {
    const delta = ((target - cur) % 360 + 540) % 360 - 180;
    if (Math.abs(delta) < 0.05) return target;
    return cur + delta * (1 - Math.exp(-(hz || TILT_RECOVER_HZ) * Math.max(0, dt)));
  }

  const canvas = document.getElementById('stage');
  const ctx = canvas.getContext('2d', { alpha: true });

  /** 当前所有分身。 */
  const fishes = [];
  /** 动作池：每项是一条已加载（或正在加载）的素材，索引与 fishes[].clip 对应。 */
  const clips = [];
  /** 默认长宽比（素材统一 640×360）。 */
  let clipAspect = 16 / 9;

  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

  /** 视口尺寸 / 画布尺寸同步。 */
  let W = 1;
  let H = 1;
  let dpr = 1;
  function syncSize() {
    const nextDpr = window.devicePixelRatio || 1;
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    if (w === W && h === H && nextDpr === dpr) return;
    W = w;
    H = h;
    dpr = nextDpr;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /** 建立一个动作池：每条素材一个隐藏 video，只解码一次，画的时候复用。 */
  function loadClips(list) {
    for (const c of clips) {
      try {
        c.video.pause();
        c.video.removeAttribute('src');
        c.video.load();
        c.video.remove();
      } catch {
        /* 已拆 */
      }
    }
    clips.length = 0;
    for (const item of Array.isArray(list) ? list : []) {
      if (!item || typeof item.url !== 'string' || !item.url) continue;
      const video = document.createElement('video');
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.src = item.url;
      video.style.cssText = 'position:absolute;left:0;top:0;width:2px;height:2px;opacity:0.01;pointer-events:none';
      document.body.appendChild(video);
      video.play().catch(() => {});
      clips.push({ video, ready: false, name: String(item.name || '') });
    }
    // 素材加载完才能真正画；未就绪时画占位圆点，不会露黑块
    for (const c of clips) {
      c.video.addEventListener('loadeddata', () => {
        c.ready = true;
        if (c.video.videoWidth && c.video.videoHeight) clipAspect = c.video.videoWidth / c.video.videoHeight;
      });
    }
  }

  /** 随机挑一个动作下标；池空时返回 -1（画占位）。 */
  function pickClip() {
    if (clips.length === 0) return -1;
    return Math.floor(Math.random() * clips.length);
  }

  /** 造一只分身；每只带自己的素材下标与淡出相位。 */
  function makeFish(x, y, vx, vy, size) {
    const w = Math.max(48, Number(size) || 200);
    return {
      x,
      y,
      px: x,
      py: y,
      vx,
      vy,
      w,
      h: w / (clipAspect || 16 / 9),
      alpha: 1,
      restSince: 0,
      fadeStart: 0,
      phase: Math.random() * GOLDEN_FADE,
      clip: pickClip(),
      /** 当前身体角度（度），飞行中头朝速度向量，静止后缓动回直立。 */
      tilt: 0,
    };
  }

  /** 生成一次分裂：位置在撞击点附近，方向/速度随机偏一点，动作也换一条。 */
  function splitFrom(fish, nx, ny) {
    const room = MAX_FISH - fishes.length;
    const count = Math.max(0, Math.min(SPLIT_PER_BOUNCE, room));
    if (count <= 0) return;
    const baseAngle = Math.atan2(fish.vy, fish.vx);
    const speed = Math.hypot(fish.vx, fish.vy) || 1;
    for (let i = 0; i < count; i++) {
      const angle = baseAngle + (rand(-1, 1) * ANGLE_JITTER * Math.PI) / 180;
      const sp = speed * (1 + rand(-SPEED_JITTER, SPEED_JITTER));
      const bx = fish.x + nx * (fish.w / 2) + rand(-6, 6);
      const by = fish.y + ny * (fish.h / 2) + rand(-6, 6);
      const child = makeFish(bx, by, Math.cos(angle) * sp, Math.sin(angle) * sp, fish.w * rand(0.94, 1.02));
      child.x = clamp(child.x, 0, Math.max(0, W - child.w));
      child.y = clamp(child.y, 0, Math.max(0, H - child.h));
      fishes.push(child);
    }
  }

  /** 一次物理步进：重力、四边反弹（带分裂）、地面摩擦、空气阻力、静止计时、淡出回收。 */
  function step(dt, now) {
    const maxX = W;
    const maxY = H;
    for (let i = fishes.length - 1; i >= 0; i--) {
      const f = fishes[i];

      if (f.fadeStart > 0) {
        const u = clamp((now - f.fadeStart) / FADE_MS, 0, 1);
        f.alpha = 1 - u;
        f.tilt = easeTiltDeg(f.tilt || 0, 0, dt, TILT_RECOVER_HZ);
        f.y -= 14 * dt;
        f.w *= 1 - 0.18 * dt;
        f.h = f.w / (clipAspect || 16 / 9);
        if (u >= 1) fishes.splice(i, 1);
        continue;
      }

      f.px = f.x;
      f.py = f.y;
      f.vy += GRAVITY * dt;
      f.x += f.vx * dt;
      f.y += f.vy * dt;

      if (f.x < 0) {
        const impact = Math.abs(f.vx);
        f.x = 0;
        f.vx = Math.abs(f.vx) * RESTITUTION;
        if (impact > SPLIT_MIN_SPEED) splitFrom(f, 1, 0);
        f.restSince = 0;
      } else if (f.x > maxX - f.w) {
        const impact = Math.abs(f.vx);
        f.x = maxX - f.w;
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

      const floor = maxY - f.h;
      const grounded = f.y >= floor - 0.5;
      if (f.y >= floor) {
        const impact = Math.abs(f.vy);
        f.y = Math.max(0, floor);
        f.vy = -Math.abs(f.vy) * RESTITUTION;
        if (impact > SPLIT_MIN_SPEED) splitFrom(f, 0, -1);
        // 注意：这里不能无条件清 restSince。贴地时每帧都会命中这个分支（重力把 y 微微推过地面），
        // 一清就永远攒不满静止时间，分身会原地一直做动作却不消失。
      }
      // 水平衰减只取一股：贴地走地面摩擦（2.5/s，与 dsh-pet 同值），空中才加空气阻力。
      // 之前地面摩擦在落地分支和这里各扣一次（≈5/s）再叠 0.9/s 空气阻力，滑行衰减快 2.4 倍，
      // 分身还没「躺下」就停了。
      f.vx *= Math.max(0, 1 - (grounded ? GROUND_FRICTION : AIR_DRAG) * dt);
      if (grounded && Math.abs(f.vy) < REST_NORMAL) f.vy = 0;

      // 静止判定：贴地时只按速度算。重力每帧把 y 推过地面再被拉回，每帧位移是 GRAVITY*dt²，
      // 帧率低于约 48fps 就超过 0.6px 的位移门槛，restSince 会被每帧清零 —— 表现为「5 秒消散失效」。
      const moved = Math.hypot(f.x - f.px, f.y - f.py);
      const slow = Math.abs(f.vx) < REST_TANGENT && Math.abs(f.vy) < REST_NORMAL;
      const resting = slow && (grounded || moved < 0.6);
      if (resting) {
        if (!f.restSince) f.restSince = now;
        // 刚停稳先躺一会儿，再缓动起身；躺的姿势就是滑行时的水平朝向
        if (now - f.restSince > TILT_LIE_HOLD_MS) {
          f.tilt = easeTiltDeg(f.tilt || 0, 0, dt, TILT_GETUP_HZ);
        }
        // 计时用墙钟时间（不是累加 dt），低帧率下 5 秒也不会被拉长
        if (now - f.restSince >= REST_DELAY_MS + f.phase * 400) f.fadeStart = now;
      } else {
        // 严格跟随速度方向（可以朝下，和 dsh-pet 一致）；慢速滑行保持当前姿势，
        // 交给 resting 分支的「先躺一会儿再起身」处理，避免还没停稳就站起来
        const speed = Math.hypot(f.vx, f.vy);
        if (speed >= TILT_SPEED_MIN) {
          f.tilt = easeTiltDeg(f.tilt || 0, flightTiltDeg(f.vx, f.vy), dt, TILT_FOLLOW_HZ);
        }
        f.restSince = 0;
      }
    }
  }

  /** 画一帧。 */
  function draw() {
    ctx.clearRect(0, 0, W, H);
    for (const f of fishes) {
      const w = f.w;
      const h = f.h;
      const cx = f.x + w / 2;
      const cy = f.y + h / 2;
      const clip = f.clip >= 0 ? clips[f.clip] : null;
      ctx.save();
      ctx.globalAlpha = clamp(f.alpha, 0, 1);
      ctx.translate(cx, cy);
      // 先按屏幕空间旋转（头朝飞行方向），再镜像朝向；与 dsh-pet petTransform 的 rotate → scaleX(-1) 顺序一致
      if (f.tilt) ctx.rotate((f.tilt * Math.PI) / 180);
      if (f.vx > 0) ctx.scale(-1, 1);
      if (clip && clip.ready) {
        ctx.drawImage(clip.video, -w / 2, -h / 2, w, h);
      } else {
        ctx.beginPath();
        ctx.ellipse(0, 0, w * 0.32, h * 0.32, 0, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(120, 190, 240, 0.55)';
        ctx.fill();
      }
      ctx.restore();
    }
  }

  let last = performance.now();
  function loop(now) {
    const dt = Math.min(Math.max((now - last) / 1000, 0), MAX_STEP_DT);
    last = now;
    syncSize();
    step(dt, now);
    while (fishes.length > MAX_FISH) fishes.shift();
    draw();
    requestAnimationFrame(loop);
  }

  // ---- 与主进程的三条通道 ----
  if (window.petSplit) {
    window.petSplit.onConfig((cfg) => {
      if (!cfg) return;
      if (Array.isArray(cfg.clips)) loadClips(cfg.clips);
      // 设置页改的规则：上限、每次只数、消散延迟与淡出时长
      const limits = cfg.limits;
      if (limits) {
        if (Number(limits.maxFish) >= 2) MAX_FISH = Math.round(Number(limits.maxFish));
        if (Number(limits.restDelayMs) >= 300) REST_DELAY_MS = Math.round(Number(limits.restDelayMs));
        if (Number(limits.fadeMs) >= 200) FADE_MS = Math.round(Number(limits.fadeMs));
      }
      if (Number(cfg.spawnPerBounce) >= 1) SPLIT_PER_BOUNCE = Math.round(Number(cfg.spawnPerBounce));
    });
    window.petSplit.onSpawn((p) => {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
      const size = Number(p.size) > 0 ? Number(p.size) : 200;
      const count = Math.max(1, Math.min(4, Number(p.count) || 1));
      const baseAngle = Math.atan2(Number(p.vy) || 0, Number(p.vx) || 0);
      const speed = Math.hypot(Number(p.vx) || 0, Number(p.vy) || 0);
      for (let i = 0; i < count; i++) {
        const angle = baseAngle + (rand(-1, 1) * ANGLE_JITTER * Math.PI) / 180;
        const sp = speed * (1 + rand(-SPEED_JITTER, SPEED_JITTER));
        const fish = makeFish(
          p.x + rand(-18, 18),
          p.y + rand(-18, 18),
          Math.cos(angle) * sp,
          Math.sin(angle) * sp,
          size * rand(0.96, 1.04),
        );
        fish.x = clamp(fish.x, 0, Math.max(0, W - fish.w));
        fish.y = clamp(fish.y, 0, Math.max(0, H - fish.h));
        fishes.push(fish);
      }
      while (fishes.length > MAX_FISH) fishes.shift();
    });
    window.petSplit.onClear(() => fishes.splice(0, fishes.length));
  }

  syncSize();
  requestAnimationFrame(loop);
})();
