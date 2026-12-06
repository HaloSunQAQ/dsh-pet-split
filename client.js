/**
 * dsh-pet-split 的浏览器半侧（Cordis 客户端模块）。
 *
 * 桌面应用用 dsh-app:// 加载自己的本地 HTML，webServer 的 tapIndex 注入对它无效（实测拿不到我们的
 * 脚本），所以桌面里的网页宠物只能靠这个客户端模块。模块本身自包含：只读 `.dsh-pet-root` 的几何、
 * 自己在页面里挂一块 canvas，不依赖 dsh-pet 的内部服务，也不假设能访问宿主 HTTP 路由。
 *
 * 素材：优先向宿主要一份动作清单（拿不到就退化成手绘的小鱼形），这样即使运行在 dsh-app:// 下、
 * 相对路径请求不可用，分身依然能出现。
 * @module dsh-pet-split/client
 */
window.__ModuleLoader__.load({
  id: 'dsh-pet-split',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    /** 设置页默认值（与宿主 DEFAULT_TUNING 对齐，仅"恢复默认"按钮用）。 */
    const DEFAULTS = {
      desktopScale: 0.42,
      webScale: 0.8,
      absoluteWidth: 0,
      maxFish: 6,
      spawnPerBounce: 2,
      restDelayMs: 5000,
      fadeMs: 1200,
    };

    const MUTED = 'var(--color-text-secondary, #8a8f98)';
    const BORDER = 'var(--color-border, rgba(128,128,128,.35))';

    /** 一行设置：左边标题、右边控件。 */
    function Row(label, control, hint) {
      return h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 12, margin: '12px 0' } },
        h('span', { style: { width: 132, flex: '0 0 auto', fontSize: 13, color: MUTED } }, label),
        h('div', { style: { flex: '1 1 auto', display: 'flex', alignItems: 'center', gap: 10 } }, control),
        hint ? h('span', { style: { width: 76, fontSize: 12, color: MUTED, textAlign: 'right' } }, hint) : null,
      );
    }

    /** 一个范围滑块 + 当前值。 */
    function Slider(value, min, max, step, onChange, format) {
      return h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 10, flex: '1 1 auto' } },
        h('input', {
          type: 'range',
          min,
          max,
          step,
          value,
          onChange: (e) => onChange(Number(e.target.value)),
          style: { flex: '1 1 auto', accentColor: '#5b9bd5' },
        }),
        h('span', { style: { width: 58, fontSize: 12, color: MUTED, textAlign: 'right' } }, format(value)),
      );
    }

    /** 小肥鱼分裂设置页：分身大小、数量、节奏、动作池。 */
    function Panel() {
      const [t, setT] = React.useState(null);
      const [clips, setClips] = React.useState([]);
      const [note, setNote] = React.useState('');
      const timer = React.useRef(0);

      React.useEffect(() => {
        let alive = true;
        fetch('/dsh-pet-split/tuning', { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => {
            if (!alive || !d || !d.tuning) return;
            setT(d.tuning);
            setClips(Array.isArray(d.clips) ? d.clips : []);
          })
          .catch(() => {
            if (alive) setNote('读取参数失败');
          });
        return () => {
          alive = false;
          if (timer.current) clearTimeout(timer.current);
        };
      }, []);

      const save = React.useCallback((patch, reroll) => {
        setT((prev) => ({ ...(prev || DEFAULTS), ...patch }));
        setNote('保存中…');
        if (timer.current) clearTimeout(timer.current);
        timer.current = window.setTimeout(() => {
          fetch('/dsh-pet-split/tuning', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ...patch, ...(reroll ? { rerollClips: true } : {}) }),
          })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
              if (d && d.tuning) setT(d.tuning);
              if (d && Array.isArray(d.clips)) setClips(d.clips);
              setNote('已保存');
            })
            .catch(() => setNote('保存失败'));
        }, 250);
      }, []);

      if (!t) {
        return h('div', { style: { padding: '18px 4px', fontSize: 13, color: MUTED } }, note || '正在读取参数…');
      }

      return h(
        'div',
        { style: { padding: '6px 2px 24px', maxWidth: 620 } },
        h(
          'div',
          { style: { fontSize: 15, fontWeight: 600, marginBottom: 4 } },
          '小肥鱼分裂',
        ),
        h(
          'div',
          { style: { fontSize: 12, color: MUTED, lineHeight: 1.7, marginBottom: 14 } },
          '小肥鱼撞墙反弹时分裂出幻影分身，静止后慢慢散去。桌面与网页宠物都生效。改动即时保存，网页端 30 秒内生效。',
        ),
        h('div', { style: { height: 1, background: BORDER, margin: '4px 0 8px' } }),

        Row(
          '桌面分身大小',
          Slider(t.desktopScale, 0.15, 1.2, 0.01, (v) => save({ desktopScale: v }), (v) => `${Math.round(v * 100)}%`),
          hintIf(t.absoluteWidth > 0, '被绝对值覆盖'),
        ),
        Row(
          '网页分身大小',
          Slider(t.webScale, 0.2, 1.6, 0.01, (v) => save({ webScale: v }), (v) => `${Math.round(v * 100)}%`),
          hintIf(t.absoluteWidth > 0, '被绝对值覆盖'),
        ),
        Row(
          '绝对宽度',
          Slider(t.absoluteWidth, 0, 600, 5, (v) => save({ absoluteWidth: v }), (v) => (v > 0 ? `${v}px` : '关闭')),
          t.absoluteWidth > 0 ? '两端统一' : '按比例',
        ),

        h('div', { style: { height: 1, background: BORDER, margin: '10px 0 4px' } }),

        Row('同屏上限', Slider(t.maxFish, 2, 40, 1, (v) => save({ maxFish: v }), (v) => `${v} 只`)),
        Row('每次分裂', Slider(t.spawnPerBounce, 1, 5, 1, (v) => save({ spawnPerBounce: v }), (v) => `${v} 只`)),
        Row(
          '静止后消散',
          Slider(t.restDelayMs, 500, 15000, 250, (v) => save({ restDelayMs: v }), (v) => `${(v / 1000).toFixed(1)}s`),
        ),
        Row('淡出时长', Slider(t.fadeMs, 200, 3000, 100, (v) => save({ fadeMs: v }), (v) => `${(v / 1000).toFixed(1)}s`)),

        h('div', { style: { height: 1, background: BORDER, margin: '10px 0 6px' } }),

        h(
          'div',
          { style: { display: 'flex', gap: 10, marginTop: 12, flexWrap: 'wrap' } },
          h(
            'button',
            {
              type: 'button',
              onClick: () => save({}, true),
              style: {
                padding: '6px 14px',
                fontSize: 13,
                borderRadius: 8,
                border: `1px solid ${BORDER}`,
                background: 'transparent',
                color: 'inherit',
                cursor: 'pointer',
              },
            },
            '重抽动作池',
          ),
          h(
            'button',
            {
              type: 'button',
              onClick: () => save(DEFAULTS),
              style: {
                padding: '6px 14px',
                fontSize: 13,
                borderRadius: 8,
                border: `1px solid ${BORDER}`,
                background: 'transparent',
                color: 'inherit',
                cursor: 'pointer',
              },
            },
            '恢复默认',
          ),
          h('span', { style: { fontSize: 12, color: MUTED, alignSelf: 'center' } }, note),
        ),
        clips.length > 0
          ? h(
              'div',
              { style: { marginTop: 10, fontSize: 12, color: MUTED, lineHeight: 1.7 } },
              `当前动作池（${clips.length} 段）：${clips.join('、')}`,
            )
          : null,
      );
    }

    /** 侧边栏提示小字：条件成立才显示。 */
    function hintIf(cond, text) {
      return cond ? text : '';
    }

    /** 把设置页挂到侧边栏（settings.section，与「桌宠配置」同一类入口）。 */
    function registerSettings(ctx) {
      if (!ctx || !ctx.slots) return;
      ctx.slots.inject('settings.section', function* () {
        yield ctx.slots.register(
          { name: 'settings.section', id: 'pet-split', order: 35, label: () => '小肥鱼分裂' },
          Panel,
        );
      });
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        registerSettings(ctx);
        if (window.__dshPetSplitWeb) return;
        window.__dshPetSplitWeb = true;

        // ---- 与桌面端同一套手感（CSS 像素） ----
        const GRAVITY = 1400;
        const RESTITUTION = 0.78;
        const GROUND_FRICTION = 2.5;
        const REST_NORMAL = 40;
        const REST_TANGENT = 15;
        const AIR_DRAG = 0.9;
        const MAX_STEP_DT = 0.05;

        // ---- 分裂与消散规则（可被设置页覆盖） ----
        let MAX_FISH = 6;
        let SPLIT_PER_BOUNCE = 2;
        let SPLIT_MIN_SPEED = 220;
        const SPEED_JITTER = 0.12;
        const ANGLE_JITTER = 14;
        let REST_DELAY_MS = 5000;
        let FADE_MS = 1200;
        const GOLDEN_FADE = 0.42;

        /** 回正缓动的响应（Hz），与 dsh-pet 的 TILT_RECOVER_HZ 一致。 */
        const TILT_RECOVER_HZ = 18;
        /** 飞行时跟随速度向量的响应（Hz）：够快才像"头朝飞行方向"。 */
        const TILT_FOLLOW_HZ = 18;
        /** 低于这个速度（px/s）视为静止/滑行，缓动回直立。 */
        const TILT_SPEED_MIN = 120;
        /** 滑行停稳后先保持"躺着"的时长（ms），再开始起身。 */
        const TILT_LIE_HOLD_MS = 450;
        /** 起身缓动的响应（Hz）。 */
        const TILT_GETUP_HZ = 8;

        /** 头朝速度向量的身体角度（度）：直立 = 0，顺时针为正；口径同 dsh-pet 的 flightTiltDeg。 */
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

        const SPEED_MIN_DETECT = 400;
        const DISP_MIN = 40;
        const COOLDOWN_MS = 180;
        /** 分身宽 / 宠物根节点宽。默认值会被宿主下发的 sizeRatio 覆盖： */
        let sizeRatio = 0.8;
        /** > 0 时直接用这个绝对像素宽（两端一致），忽略比例。 */
        let absoluteWidth = 0;

        const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
        const rand = (a, b) => a + Math.random() * (b - a);

        const reported = new Set();
        /** 自诊断：图片 ping 不依赖模块服务；尺寸等可调参数也由宿主随清单下发。 */
        function report(tag, extra) {
          if (reported.has(tag)) return;
          reported.add(tag);
          try {
            const img = new Image();
            img.src = `/dsh-pet-split/ping?tag=${encodeURIComponent(tag)}&x=${Date.now()}&extra=${encodeURIComponent(
              extra === undefined ? '' : JSON.stringify(extra).slice(0, 400),
            )}`;
          } catch {
            /* 拿不到宿主也不要紧 */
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
          /** 画布像素尺寸是否已经按当前视口落过盘（canvas 默认只有 300×150）。 */
          sized: false,
          clipAspect: 16 / 9,
          tracker: { prev: null, dirX: 0, dirY: 0, dispX: 0, dispY: 0, lastX: 0, lastY: 0 },
        };

        /**
         * 画布坐标系的视口大小。
         * 桌面壳刚创建窗口时 body 的布局宽度可能和 innerWidth 不一致（宿主自己还会改缩放），
         * 优先用 documentElement 的可见区，避免分身被 clamp 到看不见的地方。
         */
        function viewportSize() {
          const de = document.documentElement;
          const w = de && de.clientWidth > 0 ? de.clientWidth : window.innerWidth;
          const h = de && de.clientHeight > 0 ? de.clientHeight : window.innerHeight;
          return { w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)) };
        }

        function mountCanvas() {
          if (state.canvas && state.canvas.isConnected) {
            // 宿主重渲染会调整 body 子节点顺序，画布要一直留在最后（最上层）
            if (state.canvas.parentNode !== document.body || document.body.lastElementChild !== state.canvas) {
              document.body.appendChild(state.canvas);
            }
            return;
          }
          const canvas = document.createElement('canvas');
          canvas.setAttribute('aria-hidden', 'true');
          canvas.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;z-index:2147483000';
          document.body.appendChild(canvas);
          state.canvas = canvas;
          state.ctx = canvas.getContext('2d');
        }

        function loadClips(list) {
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
            const entry = { video, ready: false };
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
            facing: vx > 0 ? 1 : -1,
            tilt: 0,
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
              f.tilt = easeTiltDeg(f.tilt || 0, 0, dt, TILT_RECOVER_HZ);
              f.y -= 14 * dt;
              f.w *= 1 - 0.18 * dt;
              f.h = f.w / (state.clipAspect || 16 / 9);
              if (u >= 1) state.fishes.splice(i, 1);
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
              if (impact > SPLIT_MIN_SPEED) splitFrom(f, 0, -1);
              // 贴地每帧都会命中这里，不能无条件清 restSince
            }
            // 水平衰减只取一股：贴地走地面摩擦，空中走空气阻力（此前两者叠加，衰减快 2.4 倍）
            f.vx *= Math.max(0, 1 - (grounded ? GROUND_FRICTION : AIR_DRAG) * dt);
            if (grounded && Math.abs(f.vy) < REST_NORMAL) f.vy = 0;

            // 贴地时位移与帧率相关（重力每帧把 y 推过地面），只按速度判定；计时用墙钟
            const moved = Math.hypot(f.x - f.px, f.y - f.py);
            const slow = Math.abs(f.vx) < REST_TANGENT && Math.abs(f.vy) < REST_NORMAL;
            const resting = slow && (grounded || moved < 0.6);
            if (resting) {
              if (!f.restSince) f.restSince = now;
              // 停稳后先躺一会儿再起身，姿势沿用滑行时的水平朝向
              if (now - f.restSince > TILT_LIE_HOLD_MS) {
                f.tilt = easeTiltDeg(f.tilt || 0, 0, dt, TILT_GETUP_HZ);
              }
              if (now - f.restSince >= REST_DELAY_MS + f.phase * 400) f.fadeStart = now;
            } else {
              // 严格跟随速度方向（可以朝下）；慢速滑行保持姿势，等 resting 分支处理
              const speed = Math.hypot(f.vx, f.vy);
              if (speed >= TILT_SPEED_MIN) {
                f.tilt = easeTiltDeg(f.tilt || 0, flightTiltDeg(f.vx, f.vy), dt, TILT_FOLLOW_HZ);
              }
              f.restSince = 0;
            }
          }
        }

        /** 手绘小鱼：素材取不到时的兜底，保证"分身"这件事一定看得见。 */
        function drawFishShape(w, h) {
          const ctx = state.ctx;
          ctx.beginPath();
          ctx.ellipse(0, 0, w * 0.3, h * 0.28, 0, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(122, 186, 238, 0.92)';
          ctx.fill();
          ctx.beginPath();
          ctx.moveTo(-w * 0.28, 0);
          ctx.lineTo(-w * 0.46, -h * 0.2);
          ctx.lineTo(-w * 0.46, h * 0.2);
          ctx.closePath();
          ctx.fillStyle = 'rgba(150, 208, 246, 0.92)';
          ctx.fill();
          ctx.beginPath();
          ctx.arc(w * 0.1, -h * 0.06, Math.max(1.2, w * 0.022), 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(24, 40, 58, 0.9)';
          ctx.fill();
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
            // 先旋转到飞行方向，再按水平朝向镜像（与 dsh-pet 的 rotate → scaleX(-1) 同序）
            if (f.tilt) ctx.rotate((f.tilt * Math.PI) / 180);
            if (f.vx > 0) ctx.scale(-1, 1);
            if (clip && clip.ready) ctx.drawImage(clip.video, -w / 2, -h / 2, w, h);
            else drawFishShape(w, h);
            ctx.restore();
          }
        }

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
              if (
                !hit &&
                t.dirY !== 0 &&
                t.dispY > DISP_MIN &&
                Math.abs(vy) > SPEED_MIN_DETECT &&
                now - t.lastY > COOLDOWN_MS
              ) {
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
            const drawWidth = absoluteWidth > 0 ? absoluteWidth : size * sizeRatio;
            spawnBurst(hit.x, hit.y, hit.vx, hit.vy, drawWidth, SPLIT_PER_BOUNCE);
          }
        }

        function watch() {
          const el = document.querySelector('.dsh-pet-root');
          if (!el) {
            report('no-pet-root');
            return;
          }
          const r = el.getBoundingClientRect();
          if (!(r.width > 0) || !(r.height > 0)) return;
          report('found-pet-root', {
            w: Math.round(r.width),
            h: Math.round(r.height),
            x: Math.round(r.left),
            y: Math.round(r.top),
          });
          feedCenter(r.left + r.width / 2, r.top + r.height / 2, r.width, performance.now());
        }

        let last = performance.now();
        function frame(now) {
          const dt = clamp((now - last) / 1000, 0, MAX_STEP_DT);
          last = now;
          const w = viewportSize().w;
          const h = viewportSize().h;
          const dpr = window.devicePixelRatio || 1;
          const detached = !state.canvas || !state.canvas.isConnected;
          // 必须带 !state.sized：初始 state 用的就是当时的视口，尺寸没变的话下面这段从没跑过，
          // canvas 就一直是默认的 300×150，画在 x≈1000 的分身全在画布外（切全屏才对得上）。
          if (w !== state.W || h !== state.H || dpr !== state.dpr || detached || !state.sized) {
            state.W = w;
            state.H = h;
            state.dpr = dpr;
            mountCanvas();
            if (state.canvas) {
              state.canvas.width = Math.round(w * dpr);
              state.canvas.height = Math.round(h * dpr);
              // 显式写 px：桌面壳里 100vw/100vh 有时和实际可视区对不上，会把分身画到窗口外
              state.canvas.style.width = `${w}px`;
              state.canvas.style.height = `${h}px`;
              state.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
              state.sized = true;
              const rect = state.canvas.getBoundingClientRect();
              report('canvas', {
                bw: state.canvas.width,
                bh: state.canvas.height,
                cw: Math.round(rect.width),
                ch: Math.round(rect.height),
                w,
                h,
                dpr,
              });
            }
          }
          watch();
          step(dt, now);
          while (state.fishes.length > MAX_FISH) state.fishes.shift();
          draw();
          requestAnimationFrame(frame);
        }

        mountCanvas();
        report('loaded');
        // 自诊断：桌面壳里视口来源可能不一致（innerWidth / clientWidth / visualViewport），
        // 画布与分身坐标都按这里记的数算，出现「分身跑到看不见的地方」时先看这一行。
        const vv = window.visualViewport;
        report('viewport', {
          iw: window.innerWidth,
          ih: window.innerHeight,
          dw: document.documentElement.clientWidth,
          dh: document.documentElement.clientHeight,
          dpr: Math.round((window.devicePixelRatio || 1) * 100) / 100,
          vw: vv ? Math.round(vv.width) : 0,
          vh: vv ? Math.round(vv.height) : 0,
          vs: vv ? Math.round(vv.scale * 100) / 100 : 0,
        });

        /** 应用宿主下发的尺寸参数。 */
        function applyTuning(data) {
          if (!data) return;
          const ratio = Number(data.sizeRatio);
          if (Number.isFinite(ratio) && ratio > 0.1 && ratio < 3) sizeRatio = ratio;
          const abs = Number(data.absoluteWidth);
          absoluteWidth = Number.isFinite(abs) && abs > 0 ? abs : 0;
          const limits = data.limits;
          if (limits) {
            if (Number(limits.maxFish) >= 2) MAX_FISH = Math.round(Number(limits.maxFish));
            if (Number(limits.restDelayMs) >= 300) REST_DELAY_MS = Math.round(Number(limits.restDelayMs));
            if (Number(limits.fadeMs) >= 200) FADE_MS = Math.round(Number(limits.fadeMs));
          }
          if (Number(data.spawnPerBounce) >= 1) SPLIT_PER_BOUNCE = Math.round(Number(data.spawnPerBounce));
        }

        /** 拉动作清单与尺寸参数；withClips=false 时只刷新参数，不动已加载的视频。 */
        function loadTuningAndClips(withClips) {
          try {
            void fetch('/dsh-pet-split/clips', { cache: 'no-store' })
              .then((r) => (r.ok ? r.json() : null))
              .then((data) => {
                if (!data) return;
                applyTuning(data);
                if (withClips && Array.isArray(data.clips)) loadClips(data.clips);
              })
              .catch(() => report('clips-failed'));
          } catch {
            report('clips-failed');
          }
        }

        loadTuningAndClips(true);
        // 每 30 秒重读一次尺寸参数：以后改 tuning.json 不用重启也不用重装
        setInterval(() => loadTuningAndClips(false), 30000);
        requestAnimationFrame(frame);
      },
    };
  },
});
