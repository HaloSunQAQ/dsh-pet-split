/**
 * 影子层主进程：每块显示器开一个透明覆盖窗口，把宿主算出的「反弹了」翻译成一次分身生成。
 *
 * 与宿主（DSH 插件）之间只用 Windows 命名管道上的 NDJSON 通信，不开放任何 TCP 端口：
 * - 入：{"type":"config"|"spawn"|"clear", ...}（宿主 → 这里）
 * - 出：{"type":"log"|"ready"|"display", ...}（走 stdout，只做日志与状态）
 *
 * 坐标约定：宿主给的是 Windows 物理像素（user32 口径），这里按显示器 scaleFactor 换成 DIP，
 * 再减去窗口自身原点变成渲染端的本地坐标。DIP 是 Electron 与 CSS 的唯一单位。
 * @module dsh-pet-split/runtime/main
 */
const { app, BrowserWindow, screen } = require('electron');
const path = require('node:path');
const net = require('node:net');
const readline = require('node:readline');

/** @type {Map<number, BrowserWindow>} display.id → 覆盖窗口 */
const wins = new Map();
/** 还没下发的配置（窗口可能还没加载完）。 */
let config = null;

/** 向宿主回一行日志/状态（宿主只读不解析业务）。 */
function out(obj) {
  try {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  } catch {
    /* 宿主已退出：忽略 */
  }
}

/** 覆盖窗口的创建参数。 */
function makeWindow(display) {
  const { x, y, width, height } = display.workArea;
  const win = new BrowserWindow({
    x,
    y,
    width,
    height,
    transparent: true,
    frame: false,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    show: false,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      devTools: false,
    },
  });
  win.setIgnoreMouseEvents(true);
  // screen-saver 是 Windows 上能拿到的最高置顶档；普通置顶会被激活中的窗口压下去，
  // 分身就藏到 DSH 主窗口后面了。反正整窗点击穿透，压在最上层不影响任何操作。
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setBounds({ x, y, width, height });
  win.webContents.on('did-finish-load', () => {
    if (config) win.webContents.send('pet-split:config', config);
  });
  win.once('ready-to-show', () => win.showInactive());
  void win.loadFile(path.join(__dirname, 'overlay.html'));
  win.on('closed', () => wins.delete(display.id));
  return win;
}

/** 让窗口集合与当前显示器集合一致（插拔屏、改缩放、改分辨率都会走到这里）。 */
function syncDisplays() {
  const live = new Set();
  for (const d of screen.getAllDisplays()) {
    live.add(d.id);
    const win = wins.get(d.id);
    if (!win || win.isDestroyed()) {
      wins.set(d.id, makeWindow(d));
      out({ type: 'display', id: d.id, scale: d.scaleFactor, bounds: d.workArea });
    } else {
      win.setBounds(d.workArea);
    }
  }
  for (const [id, win] of wins) {
    if (!live.has(id)) {
      if (!win.isDestroyed()) win.destroy();
      wins.delete(id);
    }
  }
}

/**
 * 物理像素 → 所在显示器的 DIP 本地坐标。
 * 物理原点按 bounds × scaleFactor 近似（Windows 非整数缩放下官方也没有更精确的公共口径，
 * 这里只影响分身出生点几十像素的偏移）。
 */
function locate(px, py) {
  const all = screen.getAllDisplays();
  for (const d of all) {
    const sf = d.scaleFactor || 1;
    const bx = d.bounds.x * sf;
    const by = d.bounds.y * sf;
    const bw = d.bounds.width * sf;
    const bh = d.bounds.height * sf;
    if (px >= bx && px <= bx + bw && py >= by && py <= by + bh) {
      return { d, sf, dipX: d.bounds.x + (px - bx) / sf, dipY: d.bounds.y + (py - by) / sf };
    }
  }
  const d = screen.getPrimaryDisplay();
  const sf = d.scaleFactor || 1;
  return { d, sf, dipX: px / sf, dipY: py / sf };
}

/** 把整数夹到区间里。 */
function clampInt(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return Math.min(Math.max(Math.round(v), lo), hi);
}

/** 处理一条宿主指令。 */
function handle(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'config') {
    config = msg;
    for (const win of wins.values()) {
      if (!win.isDestroyed()) win.webContents.send('pet-split:config', config);
    }
    return;
  }
  if (msg.type === 'clear') {
    for (const win of wins.values()) {
      if (!win.isDestroyed()) win.webContents.send('pet-split:clear');
    }
    return;
  }
  if (msg.type !== 'spawn') return;
  const px = Number(msg.px);
  const py = Number(msg.py);
  if (!Number.isFinite(px) || !Number.isFinite(py)) return;
  const { d, sf, dipX, dipY } = locate(px, py);
  const win = wins.get(d.id);
  if (!win || win.isDestroyed()) return;
  const ratio = Number(config?.sizeRatio) > 0 ? Number(config.sizeRatio) : 0.42;
  const absolute = Number(config?.absoluteWidth) > 0 ? Number(config.absoluteWidth) : 0;
  const count = clampInt(Number(msg.count) || Number(config?.spawnPerBounce) || 1, 1, 4);
  const payload = {
    x: dipX - d.workArea.x,
    y: dipY - d.workArea.y,
    vx: (Number(msg.pvx) || 0) / sf,
    vy: (Number(msg.pvy) || 0) / sf,
    // absoluteWidth > 0 时用绝对像素宽，否则按宠物窗口宽的比例（都是 DIP）
    size: absolute > 0 ? absolute : ((Number(msg.psize) || 0) / sf) * ratio,
    count,
  };
  win.webContents.send('pet-split:spawn', payload);
}

if (process.env.PET_SPLIT_SOFT_GPU === '1' && typeof app.disableHardwareAcceleration === 'function') {
  app.disableHardwareAcceleration();
}

app.whenReady().then(() => {
  syncDisplays();
  screen.on('display-added', syncDisplays);
  screen.on('display-removed', syncDisplays);
  screen.on('display-metrics-changed', syncDisplays);

  // Windows 的置顶只有一档，谁最后置顶谁在上；别人（含 dsh-pet 自己的看门狗）置顶后我们会被压下去。
  // 每 2 秒重申一次，代价只是一次 SetWindowPos，不做逐帧心跳。
  setInterval(() => {
    for (const win of wins.values()) {
      if (!win.isDestroyed()) win.setAlwaysOnTop(true, 'screen-saver');
    }
  }, 2000).unref?.();

  // 怼宿主的命名管道：Electron 的 GUI 主进程里 stdin 会立即 EOF，只能反过来主动连宿主。
  const pipeName = process.argv[2];
  if (pipeName) connectPipe(pipeName);
  out({ type: 'ready', displays: screen.getAllDisplays().length });
});

/**
 * 连上宿主的命名管道并按行收指令。
 * @param {string} pipeName - 宿主 net.createServer 监听的管道路径。
 * @param {number} [attempt] - 连续失败次数；宿主长时间不在就自己退出，避免留下孤儿进程。
 */
function connectPipe(pipeName, attempt = 0) {
  if (attempt > 30) {
    out({ type: 'log', message: 'host gone, quitting' });
    app.quit();
    return;
  }
  const sock = net.connect(pipeName);
  sock.setEncoding('utf8');
  readline.createInterface({ input: sock }).on('line', (line) => {
    const text = line.trim();
    if (!text) return;
    try {
      handle(JSON.parse(text));
    } catch {
      out({ type: 'log', level: 'warn', message: 'bad-json' });
    }
  });
  sock.on('connect', () => {
    attempt = 0;
  });
  sock.on('error', () => {
    /* 等 close 里的重连 */
  });
  sock.on('close', () => {
    // 宿主重启或插件重载：退避后重连，覆盖窗口继续留着，不销毁重建
    setTimeout(() => connectPipe(pipeName, attempt + 1), 800).unref?.();
  });
}

// 覆盖层不该让系统以为还有前台窗口；关掉所有窗口即退出，由宿主重启。
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  for (const win of wins.values()) {
    if (!win.isDestroyed()) win.destroy();
  }
  wins.clear();
});
