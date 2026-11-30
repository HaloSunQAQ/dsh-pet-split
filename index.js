/**
 * dsh-pet-split：小肥鱼撞墙反弹就分裂出幻影分身。
 *
 * 设计底线是「原插件保留更新能力」：本插件不写入、不加载、不补丁 dsh-pet 的任何文件，也不进它的进程。
 * 反弹信号来自一个外部事实——桌面宠物的窗口每帧都在移动（dsh-pet 的 sendBounds），所以用一个
 * 常驻的窗口位置流（runtime/windowwatch.ps1，16ms 一帧）读它的窗口外框轨迹，速度方向反转且
 * 撞击足够狠即判定为一次反弹，再驱动独立的 Electron 透明覆盖层去画分身。
 *
 * 数据通路：
 *   windowwatch.ps1 --stdout--> 本文件（反弹判定） --stdin--> runtime/main.js --IPC--> 每屏覆盖层
 *
 * @module dsh-pet-split
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createServer } from 'node:net';
import { appendFileSync, existsSync, mkdirSync, readFile, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNTIME = join(HERE, 'runtime');

/** 需要宿主 WebServer 才能拿到 dsh-pet 的已鉴权入口（自救摆位用）。 */
export const inject = ['webServer'];

/** 判定一次「撞墙」的门槛：撞击速度（Windows 物理像素/秒）与同向累计位移（物理像素）。 */
const SPEED_MIN = 600;
const DISP_MIN = 60;
/** 同一只鱼同一根轴两次触发之间的最小间隔，挡住反弹后的小抖动。 */
const COOLDOWN_MS = 180;
/** 每次反弹生成几只分身（与 runtime/overlay.js 的上限共同决定观感）。 */
const SPAWN_PER_BOUNCE = 2;

/** 可调参数的默认值；tuning.json 缺失时会按它落盘一份，改文件或走设置页都能调。 */
const DEFAULT_TUNING = {
  /** 桌面分身宽 / 宠物窗口宽（DIP）。 */
  desktopScale: 0.42,
  /** 网页分身宽 / 宠物根节点宽（CSS px）。 */
  webScale: 0.8,
  /** > 0 时两端都用这个绝对像素宽，忽略上面两个比例；0 = 按比例自适应。 */
  absoluteWidth: 0,
  /** 同屏分身总数上限。 */
  maxFish: 14,
  /** 每次撞墙生成几只。 */
  spawnPerBounce: 2,
  /** 静止多久开始消散（毫秒）。 */
  restDelayMs: 5000,
  /** 淡出动画时长（毫秒）。 */
  fadeMs: 1200,
};

/** tuning.json 路径。 */
function tuningPath() {
  return join(dataDir(), 'tuning.json');
}

/** 读可调参数：文件不存在就落一份默认，非法值回落默认。 */
function readTuning() {
  const p = tuningPath();
  const num = (v, fallback, lo, hi) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= lo && n <= hi ? n : fallback;
  };
  try {
    if (!existsSync(p)) writeFileSync(p, `${JSON.stringify(DEFAULT_TUNING, null, 2)}\n`);
    const raw = JSON.parse(readFileSync(p, 'utf8'));
    return {
      desktopScale: num(raw.desktopScale, DEFAULT_TUNING.desktopScale, 0.05, 3),
      webScale: num(raw.webScale, DEFAULT_TUNING.webScale, 0.05, 3),
      absoluteWidth: num(raw.absoluteWidth, 0, 0, 2000),
      maxFish: Math.round(num(raw.maxFish, DEFAULT_TUNING.maxFish, 2, 60)),
      spawnPerBounce: Math.round(num(raw.spawnPerBounce, DEFAULT_TUNING.spawnPerBounce, 1, 6)),
      restDelayMs: Math.round(num(raw.restDelayMs, DEFAULT_TUNING.restDelayMs, 300, 30000)),
      fadeMs: Math.round(num(raw.fadeMs, DEFAULT_TUNING.fadeMs, 200, 5000)),
    };
  } catch {
    return { ...DEFAULT_TUNING };
  }
}

/** 把参数写回 tuning.json（设置页保存用），返回落定值。 */
function writeTuning(next) {
  const merged = { ...DEFAULT_TUNING, ...next };
  try {
    writeFileSync(tuningPath(), `${JSON.stringify(merged, null, 2)}\n`);
  } catch (e) {
    log('写 tuning.json 失败', e);
  }
  return readTuning();
}
/** 影子层崩溃后的重启退避。 */
const RESTART_DELAY_MS = 4000;

/** 素材优先级只是兜底；真正用哪几段由「随机动作池」决定。 */
const CLIP_CANDIDATES = ['原地漂浮踏步.webm', '待机呼吸休闲.webm', '被鼠标拖拽悬空反馈.webm'];

/**
 * 从素材目录里排除掉"不像分身动作"的：这些是余额/工作状态/睡觉/碎碎念/点击回应/吃饭类的小演出，
 * 套在乱弹的幻影身上很违和。其余（跑跳、漂浮、舞蹈、魔术、动物环绕……）都收进随机池。
 */
const CLIP_EXCLUDE = ['余额-', '工作状态-', '睡觉-', '碎碎念-', '点击回应-'];
const CLIP_EXCLUDE_WORDS = ['吃', '睡'];

/** 动作池大小：同时解码多少路视频。太大吃 GPU，太小又看不出随机。 */
const CLIP_POOL = 8;

/** dsh-pet 的 HTTP 路由前缀与默认宠物 id（只走它公开的 API，不碰内部实现）。 */
const ROUTE = '/dsh-pet-7340';
const PET_ID = 'main';

/**
 * dsh-pet 的 HTTP 面：只为了「桌宠窗口整体跑出屏幕时拉回来」这一件事。
 *
 * 鉴权与浏览器打开站点走同一条官方通路：先收 webserver/entry-url 事件拿到带令牌的入口，
 * 用一次 303 换签名 cookie，再照着 cookie 发请求。cookie 缓存 4 分钟。
 */
class PetApi {
  constructor(ctx) {
    this.ctx = ctx;
    this.cached = null;
  }

  /** 取（或复用）一份已鉴权的 {origin, cookie}。 */
  async auth() {
    if (this.cached && Date.now() - this.cached.at < 240000) return this.cached;
    try {
      const origin = this.ctx.webServer.getOrigin();
      const entries = [];
      this.ctx.emit(this.ctx.webServer, 'webserver/entry-url', origin, entries);
      const entry = entries.find((e) => e.open);
      if (!entry) return null;
      const res = await fetch(entry.url, { redirect: 'manual' });
      const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
      const cookie = setCookies.map((c) => c.split(';')[0]).join('; ');
      if (!cookie) return null;
      this.cached = { at: Date.now(), origin, cookie };
      return this.cached;
    } catch (e) {
      log('取 dsh-pet 访问凭据失败', e);
      return null;
    }
  }

  /** POST 一个动作端点；返回是否被受理。 */
  async post(rest, body) {
    const auth = await this.auth();
    if (!auth) return false;
    try {
      const res = await fetch(`${auth.origin}${ROUTE}${rest}?pet=${encodeURIComponent(PET_ID)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: auth.cookie, origin: auth.origin },
        body: JSON.stringify(body),
      });
      if (!res.ok) log(`dsh-pet ${rest} 返回 ${res.status}`);
      return res.ok;
    } catch (e) {
      log(`dsh-pet ${rest} 请求失败`, e);
      return false;
    }
  }

  /** 带鉴权取一段文本（自检用：确认页面 HTML 里到底有没有注入脚本）。 */
  async getText(path) {
    const auth = await this.auth();
    if (!auth) return null;
    try {
      const res = await fetch(`${auth.origin}${path}`, {
        headers: { cookie: auth.cookie, origin: auth.origin, accept: '*/*' },
      });
      if (!res.ok) {
        log(`自检 ${path} 返回 ${res.status}`);
        return null;
      }
      return await res.text();
    } catch (e) {
      log(`自检 ${path} 请求失败`, e);
      return null;
    }
  }

  /** 取响应头（自检用：CSP 可能只在 HTTP 头里）。 */
  async head(path) {
    const auth = await this.auth();
    if (!auth) return null;
    try {
      const res = await fetch(`${auth.origin}${path}`, {
        headers: { cookie: auth.cookie, origin: auth.origin, accept: '*/*' },
      });
      return res.headers;
    } catch (e) {
      log(`自检 ${path} 取头失败`, e);
      return null;
    }
  }
}

/** DSH 主目录：宿主进程里 DSH_HOME 可能不在（它只注入给 agent 的 shell），所以带 USERPROFILE 兜底。 */
function dshHome() {
  const home = process.env.DSH_HOME;
  if (home) return home;
  const profile = process.env.USERPROFILE || process.env.HOME || '.';
  return join(profile, '.dsh');
}

/** 日志文件（DSH_HOME/dsh-pet-split/log.txt）：宿主日志滚走时还能回看。 */
function dataDir() {
  const dir = join(dshHome(), 'dsh-pet-split');
  mkdirSync(dir, { recursive: true });
  return dir;
}

let logFile = null;
/** 写一行日志：文件 + 宿主控制台（宿主侧的 os 日志会一起滚）。 */
function log(message, err) {
  const line = `${new Date().toISOString()} ${message}${err ? ` | ${err instanceof Error ? err.message : String(err)}` : ''}\n`;
  try {
    if (!logFile) logFile = join(dataDir(), 'log.txt');
    appendFileSync(logFile, line);
  } catch {
    /* 日志失败不影响功能 */
  }
  // eslint-disable-next-line no-console
  console.log(`[dsh-pet-split] ${line.trimEnd()}`);
}

/** 找 Electron 可执行文件：优先显式环境变量，其次 DSH 自己的下载位置（dsh-pet 用的同一份）。 */
function findElectron() {
  const candidates = [
    process.env.PET_SPLIT_ELECTRON,
    process.env.DSH_PET_ELECTRON_PATH,
    join(dshHome(), 'electron', 'electron.exe'),
  ].filter((p) => typeof p === 'string' && p.length > 0);
  for (const p of candidates) if (existsSync(p)) return p;
  return null;
}

/** 找 dsh-pet 的动画素材目录（只读对方已安装的资源，不依赖它的模块）。 */
function findClipDir() {
  const home = dshHome();
  const profileDir = process.env.DSH_PROFILE_DIR;
  const candidates = [];
  if (profileDir) candidates.push(join(profileDir, 'node_modules', 'dsh-pet', 'assets', 'webm'));
  candidates.push(join(home, 'profiles', 'desktop', 'node_modules', 'dsh-pet', 'assets', 'webm'));
  if (process.env.DSH_PROFILE) {
    candidates.push(join(home, 'profiles', process.env.DSH_PROFILE, 'node_modules', 'dsh-pet', 'assets', 'webm'));
  }
  for (const dir of candidates) if (existsSync(dir)) return dir;
  return null;
}

/** 在素材目录里挑动作，返回 { file, names }；names 是随机池里那些素材的文件名。 */
function pickClip() {
  const dir = findClipDir();
  if (!dir) return null;
  let names = [];
  try {
    names = readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.webm'));
  } catch {
    return null;
  }
  if (names.length === 0) return null;
  const usable = names.filter(
    (n) => !CLIP_EXCLUDE.some((p) => n.startsWith(p)) && !CLIP_EXCLUDE_WORDS.some((w) => n.includes(w)),
  );
  const pool = usable.length > 0 ? usable : names;
  // 每次启动随机抽一池：重启插件就换一组动作，长期看不会总看到同样几条
  const shuffled = pool.slice();
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const picked = shuffled.slice(0, Math.min(CLIP_POOL, shuffled.length));
  // 优先保证「漂浮踏步」在池里（它最像分身），但顺序仍然随机
  const favourite = CLIP_CANDIDATES.find((c) => pool.includes(c));
  if (favourite && !picked.includes(favourite)) picked[picked.length - 1] = favourite;
  return { dir, names: picked };
}

/** 从窗口中心轨迹里识别「撞墙」：速度方向反转 + 撞击够狠 + 同向位移够长。 */
class BounceTracker {
  constructor() {
    /** 上一帧中心与时间。 */
    this.prev = null;
    /** 当前方向的累计位移与方向。 */
    this.dirX = 0;
    this.dirY = 0;
    this.dispX = 0;
    this.dispY = 0;
    this.lastX = 0;
    this.lastY = 0;
  }

  /**
   * 喂一帧窗口外框。
   * @param t - C# 侧时间戳（ms）。
   * @param rect - [left, top, right, bottom]（物理像素）。
   * @returns {x, y, vx, vy, size} 命中的反弹，或 null。
   */
  feed(t, rect) {
    const [left, top, right, bottom] = rect;
    const cx = (left + right) / 2;
    const cy = (top + bottom) / 2;
    const size = right - left;
    if (!this.prev) {
      this.prev = { t, cx, cy };
      return null;
    }
    const dt = (t - this.prev.t) / 1000;
    if (!(dt > 0) || dt > 0.3) {
      this.prev = { t, cx, cy };
      return null;
    }
    const dx = cx - this.prev.cx;
    const dy = cy - this.prev.cy;
    const vx = dx / dt;
    const vy = dy / dt;
    const prevX = this.prev.cx;
    const prevY = this.prev.cy;
    this.prev = { t, cx, cy };

    const sx = Math.sign(dx);
    const sy = Math.sign(dy);
    let hit = null;

    if (sx !== 0) {
      if (sx !== this.dirX) {
        if (this.dirX !== 0 && this.dispX > DISP_MIN && Math.abs(vx) > SPEED_MIN && t - this.lastX > COOLDOWN_MS) {
          hit = { x: prevX, y: prevY, vx, vy, size };
          this.lastX = t;
        }
        this.dirX = sx;
        this.dispX = 0;
      }
      this.dispX += Math.abs(dx);
    }

    if (sy !== 0) {
      if (sy !== this.dirY) {
        if (!hit && this.dirY !== 0 && this.dispY > DISP_MIN && Math.abs(vy) > SPEED_MIN && t - this.lastY > COOLDOWN_MS) {
          hit = { x: prevX, y: prevY, vx, vy, size };
          this.lastY = t;
        }
        this.dirY = sy;
        this.dispY = 0;
      }
      this.dispY += Math.abs(dy);
    }

    return hit;
  }
}

/** 清理 Electron 子进程用的环境：DSH 会话里 ELECTRON_RUN_AS_NODE=1 会把 Electron 当 Node 跑。 */
function childEnv() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.ELECTRON_RUN_AS_NODE = undefined;
  return env;
}

/** 影子层与裁判进程的完整生命周期。 */
function startLayer(ctx) {
  const state = {
    electron: null,
    watcher: null,
    trackers: new Map(),
    stopping: false,
    restartTimer: null,
    clip: null,
  };
  const api = new PetApi(ctx);

  logFile = join(dataDir(), 'log.txt');
  try {
    writeFileSync(logFile, `${new Date().toISOString()} dsh-pet-split start pid=${process.pid}\n`);
  } catch {
    /* 日志不可写就算了 */
  }

  let clip = pickClip();
  state.clip = clip;
  let desktopClips = clip
    ? clip.names.map((name) => ({ name, url: pathToFileURL(join(clip.dir, name)).href }))
    : [];
  let webClips = clip
    ? clip.names.map((name) => ({ name, url: `${ROUTE}/thumb/main/${encodeURIComponent(name)}` }))
    : [];
  if (desktopClips.length === 0) {
    log('未找到 dsh-pet 的动画素材（assets/webm），分身会退化成半透明圆点');
  } else {
    log(`动作池 ${desktopClips.length} 段：${clip.names.join('、')}`);
  }

  /** 当前参数对应的桌面配置（连上、保存后都整份重发）。 */
  const buildConfig = (t) => ({
    type: 'config',
    clips: desktopClips,
    sizeRatio: t.desktopScale,
    absoluteWidth: t.absoluteWidth,
    spawnPerBounce: t.spawnPerBounce,
    limits: { maxFish: t.maxFish, restDelayMs: t.restDelayMs, fadeMs: t.fadeMs },
  });

  /** 重抽动作池：两端同时换一批素材。 */
  const rerollClips = () => {
    clip = pickClip();
    state.clip = clip;
    desktopClips = clip
      ? clip.names.map((name) => ({ name, url: pathToFileURL(join(clip.dir, name)).href }))
      : [];
    webClips = clip
      ? clip.names.map((name) => ({ name, url: `${ROUTE}/thumb/main/${encodeURIComponent(name)}` }))
      : [];
    log(`动作池重抽：${clip ? clip.names.join('、') : '无素材'}`);
  };

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/dsh-pet-split/clips',
        // 显式要求宿主已认证的连接：默认值虽然是 required，但明写出来才不怕宿主版本变默认语义。
        auth: 'required',
        handler: (req, res) => {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
          // 每次请求现读 tuning：改完文件网页端下一拍（30 秒内）就吃到新参数。
          const t = readTuning();
          res.end(
            JSON.stringify({
              clips: webClips,
              sizeRatio: t.webScale,
              absoluteWidth: t.absoluteWidth,
              spawnPerBounce: t.spawnPerBounce,
              limits: { maxFish: t.maxFish, restDelayMs: t.restDelayMs, fadeMs: t.fadeMs },
            }),
          );
        },
      }),
    'dsh-pet-split: clips route',
  );

  // 设置页（侧边栏分区）读写参数：GET 读当前值，POST 保存并立刻推给桌面影子层。
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/dsh-pet-split/tuning',
        auth: 'required',
        handler: (req, res) => {
          const json = (obj) => {
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
            res.end(JSON.stringify(obj));
          };
          if (req.method === 'GET') {
            json({ ok: true, tuning: readTuning(), clips: webClips.map((c) => c.name) });
            return;
          }
          if (req.method !== 'POST') {
            res.writeHead(405, { allow: 'GET, POST' });
            res.end();
            return;
          }
          let body = '';
          req.on('data', (chunk) => {
            body += chunk;
            if (body.length > 8192) req.destroy();
          });
          req.on('end', () => {
            let patch = {};
            try {
              patch = JSON.parse(body || '{}') ?? {};
            } catch {
              patch = {};
            }
            const reroll = patch.rerollClips === true;
            delete patch.rerollClips;
            const next = writeTuning({ ...readTuning(), ...patch });
            if (reroll) rerollClips();
            if (state.send) state.send(buildConfig(next));
            log(`设置页保存：${JSON.stringify(next)}${reroll ? ' + 重抽动作' : ''}`);
            json({ ok: true, tuning: next, clips: webClips.map((c) => c.name) });
          });
        },
      }),
    'dsh-pet-split: tuning route',
  );

  // 浏览器半侧的自诊断：页面里卡在哪一步（没注册 / 没拿到服务 / 读到位置没），都落进同一份日志。
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/dsh-pet-split/client-log',
        auth: 'required',
        handler: (req, res) => {
          let body = '';
          req.on('data', (chunk) => {
            body += chunk;
            if (body.length > 8000) req.destroy();
          });
          req.on('end', () => {
            log(`网页端: ${body.slice(0, 600)}`);
            res.writeHead(204, { 'cache-control': 'no-store' });
            res.end();
          });
        },
      }),
    'dsh-pet-split: client log route',
  );

  // 网页端分身的脚本本体：每次请求现读文件，改完刷新页面就生效，不用重装插件。
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/dsh-pet-split/ping',
        auth: 'required',
        handler: (req, res) => {
          try {
            const u = new URL(req.url || '/', 'http://localhost');
            log(
              `网页端ping: ${u.searchParams.get('tag')}` +
                (u.searchParams.get('extra') ? ` ${u.searchParams.get('extra')}` : ''),
            );
          } catch {
            /* 参数坏就不记 */
          }
          res.writeHead(204, { 'cache-control': 'no-store' });
          res.end();
        },
      }),
    'dsh-pet-split: ping route',
  );

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/dsh-pet-split/page.js',
        auth: 'required',
        handler: (req, res) => {
          log(`page.js 被请求（referer=${String(req.headers.referer || '无').slice(0, 60)}）`);
          readFile(join(RUNTIME, 'web.js'), 'utf8', (err, text) => {
            if (err) {
              res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
              res.end('// dsh-pet-split: web.js missing');
              return;
            }
            res.writeHead(200, {
              'content-type': 'application/javascript; charset=utf-8',
              'cache-control': 'no-store',
            });
            res.end(text);
          });
        },
      }),
    'dsh-pet-split: page script route',
  );

  // 把脚本内联进页面末尾。走 webServer.tapIndex 而不是客户端插件：客户端模块由 boot 清单带版本号
  // 加载，改文件后刷新页面仍可能拿到缓存里的旧代码（实测如此）。
  // 内联而不是外链：外链多一次请求，缓存/拦截都会让它静默失败；内联只要 HTML 重新渲染就一定执行。
  ctx.effect(
    () =>
      ctx.webServer.tapIndex((html) => {
        if (typeof html !== 'string' || html.includes('dsh-pet-split/web')) return html;
        let code;
        try {
          code = readFileSync(join(RUNTIME, 'web.js'), 'utf8');
        } catch {
          return html;
        }
        const tag = `<script data-dsh-pet-split="1">/* dsh-pet-split/web */\n${code}\n</script>`;
        return html.includes('</body>') ? html.replace('</body>', `${tag}</body>`) : html + tag;
      }),
    'dsh-pet-split: inject page script',
  );

  const electronPath = findElectron();
  if (!electronPath) {
    log('未找到 Electron 可执行文件（DSH_HOME/electron/electron.exe），请在设置里启用过一次 dsh-pet 桌面模式');
    return () => undefined;
  }

  // 与影子层的通道走 Windows 命名管道：Electron 的 GUI 主进程里 stdin 会立刻 EOF，stdout 正常，
  // 所以反过来由宿主监听一个管道、Electron 作为客户端重连。Electron 重启后自动接上。
  const pipeName = `\\\\.\\pipe\\dsh-pet-split-${process.pid}-${Date.now().toString(36)}`;
  /** @type {import('node:net').Socket | null} */
  let socket = null;

  const startTuning = readTuning();
  log(
    `分身尺寸：桌面 ${startTuning.desktopScale}×窗口宽` +
      (startTuning.absoluteWidth > 0 ? `（绝对 ${startTuning.absoluteWidth}px 覆盖）` : '') +
      `，网页 ${startTuning.webScale}×根节点宽；上限 ${startTuning.maxFish}、每次 ${startTuning.spawnPerBounce} 只、` +
      `消散 ${(startTuning.restDelayMs / 1000).toFixed(1)}s+${(startTuning.fadeMs / 1000).toFixed(1)}s`,
  );

  const pipeServer = createServer((sock) => {
    socket = sock;
    sock.setEncoding('utf8');
    createInterface({ input: sock }).on('line', (line) => {
      const text = line.trim();
      if (!text.startsWith('{')) return;
      try {
        const msg = JSON.parse(text);
        if (msg.type === 'log') log(`影子层: ${msg.message}`);
      } catch {
        /* 忽略坏行 */
      }
    });
    sock.on('close', () => {
      if (socket === sock) socket = null;
    });
    sock.on('error', () => {
      /* 断线由 close 处理 */
    });
    try {
      sock.write(`${JSON.stringify(buildConfig(readTuning()))}\n`);
    } catch {
      /* 刚连上就断：下一次重连再发 */
    }
  });
  pipeServer.on('error', (err) => log('管道监听失败', err));
  pipeServer.listen(pipeName);

  /** 向影子层发一条指令。 */
  const send = (msg) => {
    if (!socket) return;
    try {
      socket.write(`${JSON.stringify(msg)}\n`);
    } catch {
      /* 断线：等重连 */
    }
  };
  state.send = send;

  /** 起（或重启）影子层。 */
  const launchElectron = () => {
    if (state.stopping) return;
    const proc = spawn(electronPath, [join(RUNTIME, 'main.js'), pipeName], {
      cwd: RUNTIME,
      env: childEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    state.electron = proc;

    proc.stdout.setEncoding('utf8');
    createInterface({ input: proc.stdout }).on('line', (line) => {
      const text = line.trim();
      if (!text) return;
      if (text.startsWith('{')) {
        try {
          const msg = JSON.parse(text);
          if (msg.type === 'ready') log(`影子层就绪，覆盖 ${msg.displays} 块显示器`);
          else if (msg.type === 'display') log(`覆盖窗口跟进显示器 ${msg.id} scale=${msg.scale}`);
          else if (msg.type === 'log') log(`影子层: ${msg.message}`);
          return;
        } catch {
          /* 落到下面当日志 */
        }
      }
      log(`影子层输出: ${text}`);
    });
    proc.stderr.setEncoding('utf8');
    createInterface({ input: proc.stderr }).on('line', (line) => {
      const text = line.trim();
      // Electron 会刷 GPU/DevTools 的噪声，只留看起来有意义的行
      if (!text || /^\[\d+:\d+/.test(text) || /DevTools|GPU process|Vulkan|dxgi/i.test(text)) return;
      log(`影子层 err: ${text}`);
    });

    proc.on('exit', (code) => {
      if (state.electron === proc) state.electron = null;
      if (state.stopping) return;
      log(`影子层退出 code=${code}，${RESTART_DELAY_MS}ms 后重启`);
      state.restartTimer = setTimeout(launchElectron, RESTART_DELAY_MS);
    });
    proc.on('error', (err) => log('影子层启动失败', err));
  };

  launchElectron();

  // 自检：拉一次页面 HTML，确认注入脚本是不是真的进去了；顺便验证脚本本体能不能取到。
  // 这两条决定了网页端「脚本没加载」到底是注入没生效，还是脚本被拦/缓存。
  const selfCheck = setTimeout(() => {
    void (async () => {
      const html = await api.getText('/');
      if (html === null) {
        log('自检：拿不到页面 HTML（鉴权或入口不可用）');
        return;
      }
      const hasTag = html.includes('dsh-pet-split/web');
      log(`自检：页面 HTML ${html.length} 字节，内联脚本${hasTag ? '已生效' : '未出现'}`);
      // 外链脚本被 CSP 拦是最可能的静默失败，把策略片段捞出来看
      const csp = /<meta[^>]+Content-Security-Policy[^>]*>/i.exec(html);
      log(`自检：CSP ${csp ? csp[0].replace(/\s+/g, ' ').slice(0, 400) : '无 meta 声明'}`);
      const js = await api.getText('/dsh-pet-split/page.js');
      log(`自检：page.js ${js === null ? '取不到' : `${js.length} 字节`}`);
      const headers = await api.head('/');
      if (headers) {
        log(
          `自检：响应头 CSP=${String(headers.get('content-security-policy') || '无').slice(0, 300)}` +
            ` x-frame=${String(headers.get('x-frame-options') || '无')}`,
        );
      }
      // 页面里我们的标签长什么样：确认没有被转义/塞进注释
      const tagAt = html.indexOf('/dsh-pet-split/page.js');
      if (tagAt >= 0) log(`自检：标签片段 ${html.slice(Math.max(0, tagAt - 60), tagAt + 60).replace(/\s+/g, ' ')}`);
    })();
  }, 4000);
  selfCheck.unref?.();

  /** 起窗口位置监视器。 */
  const launchWatcher = () => {
    if (state.stopping) return;
    /** 触发日志限频，避免鱼群爆裂时刷爆日志。 */
    let lastSpawnLog = 0;
    /** 上次「把跑飞的桌宠拉回来」的时间，避免反复折腾。 */
    let lastRescue = 0;

    /**
     * 宠物窗口几乎整体跑出屏幕时，用 dsh-pet 自己的 /position 把它摆回主屏中央。
     * 这是自愈，不是常规路径：拖飞、改缩放、拔屏都可能留下一个看不见的窗。
     */
    const maybeRescue = (rect, screenRect) => {
      const now = Date.now();
      if (now - lastRescue < 20000) return;
      const [sx, sy, sw, sh] = screenRect;
      const w = rect[3] - rect[1];
      const h = rect[4] - rect[2];
      if (w <= 0 || h <= 0) return;
      const iw = Math.min(rect[3], sx + sw) - Math.max(rect[1], sx);
      const ih = Math.min(rect[4], sy + sh) - Math.max(rect[2], sy);
      const ratio = (Math.max(0, iw) * Math.max(0, ih)) / (w * h);
      if (ratio > 0.35) return;
      lastRescue = now;
      log(`桌宠窗口只剩 ${Math.round(ratio * 100)}% 在屏幕内，拉回主屏中央`);
      void api.post('/position', { x: 0.5, y: 0.5, mode: 'instant' }).then((ok) => {
        if (!ok) log('复位请求未生效（dsh-pet 可能未运行，或授权已过期）');
      });
    };

    const ps = process.platform === 'win32' ? 'powershell.exe' : null;
    if (!ps) {
      log('窗口监视器只支持 Windows');
      return;
    }
    const proc = spawn(
      ps,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(RUNTIME, 'windowwatch.ps1')],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    state.watcher = proc;
    proc.stdout.setEncoding('utf8');
    createInterface({ input: proc.stdout }).on('line', (line) => {
      const text = line.trim();
      if (!text.startsWith('{')) return;
      let frame;
      try {
        frame = JSON.parse(text);
      } catch {
        return;
      }
      if (!Array.isArray(frame.w)) return;
      const screenRect = Array.isArray(frame.screen) ? frame.screen : null;
      const live = new Set();
      for (const rect of frame.w) {
        const hwnd = rect[0];
        live.add(hwnd);
        if (screenRect) maybeRescue(rect, screenRect);
        let tracker = state.trackers.get(hwnd);
        if (!tracker) {
          tracker = new BounceTracker();
          state.trackers.set(hwnd, tracker);
        }
        const hit = tracker.feed(frame.t, [rect[1], rect[2], rect[3], rect[4]]);
        if (!hit || !state.send) continue;
        const now = Date.now();
        if (now - lastSpawnLog > 300) {
          lastSpawnLog = now;
          log(`反弹触发 spawn：v=(${Math.round(hit.vx)},${Math.round(hit.vy)}) px=${Math.round(hit.x)},${Math.round(hit.y)}`);
        }
        state.send({
          type: 'spawn',
          px: hit.x,
          py: hit.y,
          pvx: hit.vx,
          pvy: hit.vy,
          psize: hit.size,
        });
      }
      for (const hwnd of state.trackers.keys()) if (!live.has(hwnd)) state.trackers.delete(hwnd);
    });
    proc.stderr.setEncoding('utf8');
    createInterface({ input: proc.stderr }).on('line', (line) => {
      const text = line.trim();
      if (text) log(`窗口监视器 err: ${text}`);
    });
    proc.on('exit', (code) => {
      if (state.watcher === proc) state.watcher = null;
      if (state.stopping) return;
      log(`窗口监视器退出 code=${code}，${RESTART_DELAY_MS}ms 后重启`);
      setTimeout(() => launchWatcher(), RESTART_DELAY_MS);
    });
    proc.on('error', (err) => log('窗口监视器启动失败', err));
  };

  launchWatcher();

  return () => {
    state.stopping = true;
    if (state.restartTimer) clearTimeout(state.restartTimer);
    clearTimeout(selfCheck);
    try {
      socket?.end();
    } catch {
      /* 已关 */
    }
    try {
      pipeServer.close();
    } catch {
      /* 已关 */
    }
    try {
      state.electron?.kill();
    } catch {
      /* 已退 */
    }
    try {
      state.watcher?.kill();
    } catch {
      /* 已退 */
    }
    log('dsh-pet-split 已停止');
  };
}

/** 插件入口：注册即启动，卸载/禁用即回收全部子进程。 */
export function apply(ctx) {
  ctx.effect(() => startLayer(ctx), 'dsh-pet-split: shadow layer');
}

export const name = 'dsh-pet-split';
