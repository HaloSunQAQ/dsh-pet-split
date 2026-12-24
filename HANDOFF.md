# 交接：dsh-pet-split（小肥鱼分裂）

> 给新工作区 / 下一位接手者的说明。读完这份再动代码，能省掉这次踩过的所有坑。
> 最后更新：2026-12-14（适配 DSH `0.3.0-rc.1`：`engines.dsh` 增加 0.3 预发布分支，其余接口无变化；插件版本 0.5.1）

---

## 一、这是什么

给 DSH 的桌宠插件 `dsh-pet`（吃白饭的大肥鱼/蓝毛女仆）加一个纯外部机制：

**小肥鱼撞墙反弹时分裂出幻影分身，分身在反弹里继续裂，停稳后慢慢散去。**

硬约束：**不修改 dsh-pet 的任何文件**（它靠 npm 更新），不往它的进程里注入代码。所以整套实现是"从外部观测 + 自己渲染"。

当前实测状态：

| 能力 | 状态 |
|---|---|
| 桌面宠物分裂（Electron 窗口里的那只） | ✅ 用户确认可用 |
| 网页宠物分裂（DSH 页面里的那只） | ✅ 可用，需重启一次 DSH 加载客户端模块 |
| 随机动作（从 dsh-pet 的 webm 里抽） | ✅ |
| 停稳后消散（5s 后 1.2s 淡出） | ✅ |
| 设置页（侧边栏分区：大小/数量/节奏/动作池） | ✅ 滑块保存与重抽都已实测 |
| 侧边栏图标（换成鱼形） | ❌ 未做，目前是默认图标 |

---

## 二、架构（两条完全不同的链路）

```
桌面宠物（Electron 透明窗，dsh-pet 自己的进程）
   │  每帧 setBounds 移动窗口
   ▼
runtime/windowwatch.ps1  ──(C# user32, 16ms/帧, stdout JSON)──►  index.js（宿主）
   │                                                                │ 方向反转+位移+速度 判反弹
   │                                                                ▼
   │                                                    Windows 命名管道（NDJSON）
   │                                                                ▼
   └──────────────────────────────────────── runtime/main.js（Electron 主进程）
                                                                    │ IPC
                                                                    ▼
                                                      runtime/overlay.js（每屏一个透明覆盖窗口，
                                                                        一块 canvas 画所有分身）

网页宠物（DSH 页面 DOM 里的 .dsh-pet-root）
   │  client.js：Cordis 客户端模块，每帧读 getBoundingClientRect
   ▼
   同样一套反弹判定 + 页面内 canvas 画分身（素材拿不到就画手绘小鱼）
```

**为什么两端不共用一套**：桌面壳用 `dsh-app://` 自定义协议加载自己的本地 HTML，`webServer.tapIndex` 注入对桌面应用**完全无效**（这是花了很久才确认的），所以网页端只能走 Cordis 客户端模块（`client.js`）；桌面端则必须走独立的 Electron 覆盖层。

---

## 三、文件清单

| 文件 | 职责 | 改动代价 |
|---|---|---|
| `index.js` | 宿主插件：反弹判定、子进程管理、HTTP 路由（clips/tuning/ping）、设置页数据读写 | 在插件页**关再开**即生效 |
| `client.js` | 浏览器半侧：网页宠物观测 + 分身渲染 + **设置页 UI** | **必须重启 DSH**（客户端模块有缓存） |
| `runtime/main.js` | 影子层 Electron 主进程：每屏一个透明覆盖窗口、管道通信 | 关再开即生效 |
| `runtime/overlay.js` | 桌面分身物理与渲染（canvas + 共享 video 池） | 关再开即生效 |
| `runtime/preload.js` | overlay 的三条只读通道 | 同上 |
| `runtime/windowwatch.ps1` | C# 窗口位置流（user32 EnumWindows/GetWindowRect，16ms） | 关再开即生效 |
| `runtime/web.js` | 浏览器场景用的注入脚本（桌面应用里用不到，保留给纯浏览器访问） | 刷新页面即生效 |
| `runtime/package.json` | 让 runtime 目录按 CommonJS 解析（否则 Electron 入口会被当成 ESM 报 `require is not defined`） | — |
| `docs/DETAIL.md` | 插件详情页正文（DSH 插件页展示） | 无需重载 |

---

## 四、必须知道的坑（按踩坑顺序）

### 1. DSH 会话里 `ELECTRON_RUN_AS_NODE=1`
`spawn(electron.exe)` 会被当成 Node 跑，报 `Cannot find module 'electron'`。
→ `index.js` 的 `childEnv()` 里删除该变量。**注意设成 `"0"` 也无效**，必须 delete。

### 2. Windows PowerShell 5.1 只按 ANSI 读无 BOM 的文件
`windowwatch.ps1` 里有中文就解析失败（`UnexpectedToken`）。
→ 该脚本**已改成纯 ASCII**，别往里加中文。`runtime/package.json` 之外的 `.ps1` 一律注意。

### 3. Electron 主进程的 stdin 在 Windows GUI 下立即 EOF
用 stdin 传指令会导致影子层一就绪就退出。
→ 改成**宿主监听命名管道、Electron 主动连接**（`index.js` 的 `pipeServer` + `main.js` 的 `connectPipe`）。

### 4. dsh-pet 的 `GET /pose` 不能用
它只在"变化时推 + 节流 **400ms**"，位置太粗，测不出反弹。
→ 桌面端改用窗口位置流（16ms）；网页端改读 DOM 几何。

### 5. `petApi7340.pose.readPose()` 读不到网页宠物
该服务只在 dsh-pet 的宠物卡片注册了读法时才有值，实测返回 `null`。
→ 网页端直接读 `.dsh-pet-root` 的 `getBoundingClientRect()`。

### 6. 桌面壳不经过 webServer 的 HTML 渲染
`ctx.webServer.tapIndex()` 注入的脚本在桌面应用里**永远不执行**（用"标题探针"验证过：服务端 HTML 有内联脚本、页面标题没变）。
→ 网页端只能靠 `client.js`（boot 清单加载）。`index.js` 里那段 tapIndex 代码保留只为纯浏览器场景。

### 7. client 模块有缓存：改 `client.js` 必须重启 DSH
同一个文件改内容，刷新页面仍会加载旧代码（对比过日志 tag）。
→ 改完 `client.js` 后：**重启 DSH**（关掉重开最稳），必要时清缓存：

```powershell
Remove-Item "$env:APPDATA\@deepseek-ai\dsh-desktop\Cache","$env:APPDATA\@deepseek-ai\dsh-desktop\Code Cache" -Recurse -Force -ErrorAction SilentlyContinue
```

### 8. 桌面与网页的尺寸基准不同
桌面是"宠物**窗口**宽"（616 DIP），网页是"宠物**根节点**宽"（462 CSS px）。
用同一个系数网页分身会小一圈。当前：`desktopScale 0.42` / `webScale 0.8`（0.8 是用户肉眼校准的结果，不是算出来的）。

### 9. 贴地时不能每帧清静止计时
重力每帧把 y 微微推过地面 → 每帧都进"贴地"分支 → 无条件 `restSince = 0` 导致**永远不消散**（用户报的"原地一直做动作不消失"就是这个）。
→ 贴地分支不清计时，静止判定用"位移 + 速度"双条件。`overlay.js` 和 `client.js` 两处都要一致。

### 10. 只清 `Cache` 不一定够
DSH 桌面应用的用户数据在 `%APPDATA%\@deepseek-ai\dsh-desktop\`（不是 `%APPDATA%\DeepSeek Harness`）。

### 11. 静止计时不能依赖「每帧位移」（帧率低于约 48fps 就失效）
贴地时重力每帧把 `y` 推过地面、下一帧再被拉回，每帧位移是 `GRAVITY × dt²`：`dt = 0.021s`（约 48fps）时就已经超过 0.6px 的位移门槛，`restSince` 被每帧清零 → 分身永远攒不满 5 秒，表现成「消散失效 / 时间变长」。核显 + 14 只分身解码时最容易触发。
→ 贴地只按速度（`|vx| < REST_TANGENT && |vy| < REST_NORMAL`）判定静止；消散计时改成墙钟时间戳（`now - restSince`），不再累加 `dt`。默认上限同时从 14 降到 6，按核显定档。

### 12. 水平速度被扣了两遍（滑行很快就停，看不到"躺一会儿"）
落地分支里扣了一次 `GROUND_FRICTION`，紧接着 `grounded` 分支又扣一次（≈5/s），再叠加每帧都生效的 `AIR_DRAG 0.9/s` —— 实际衰减约 5.9/s，是 dsh-pet 本体（2.5/s）的 2.4 倍，分身滑不到两步就停，躺姿一闪而过。
→ 水平衰减**只取一股**：`grounded ? GROUND_FRICTION : AIR_DRAG`，落地分支不再单独扣。另外停稳后按 `TILT_LIE_HOLD_MS = 450` 保持躺姿、再按 `TILT_GETUP_HZ = 8` 起身，对齐本体。

---

## 五、日常操作

### 安装 / 重装

本地开发以 **link 方式**装进 `desktop` profile：

```
plugin_manager install_bundle  target: <本仓库绝对路径>
```

发布后也可以走市场索引或 Git：

```
dsh plugin --profile desktop add "git+https://github.com/halosunqaq/dsh-pet-split.git#v0.4.0"
```

改 `package.json`（exports / dsh.client 等）后需要 `remove_bundle` + 重新 `install_bundle`，否则宿主读不到新声明。

### 改完代码怎么生效

| 改了什么 | 生效方式 |
|---|---|
| `index.js`、`runtime/*`（不含 client.js） | 插件页关再开（等价于 `set_plugin` false→true） |
| `client.js`（网页端 + 设置页） | **重启 DSH** |
| `runtime/web.js` | 刷新页面 |
| `tuning.json` | 网页端 30 秒内自动；桌面端关再开插件 |

### 调参

**设置页（推荐）**：设置 → 「小肥鱼分裂」，滑块即改即存：
桌面大小、网页大小、绝对宽度（>0 时两端统一）、同屏上限、每次分裂只数、消散延迟、淡出时长、重抽动作池、恢复默认。

**文件**：`C:\Users\user\.dsh\dsh-pet-split\tuning.json`

```json
{ "desktopScale": 0.42, "webScale": 0.8, "absoluteWidth": 0,
  "maxFish": 6, "spawnPerBounce": 2, "restDelayMs": 5000, "fadeMs": 1200 }
```

### 日志（排错只看这一份）

`C:\Users\user\.dsh\dsh-pet-split\log.txt`

关键行与含义：

- `自检：页面 HTML … 注入脚本…` — 服务端 HTML 注入状态（桌面应用无意义，见坑 6）
- `page.js 被请求` — 只有浏览器访问时会走
- `网页端ping: loaded / clips / found-pet-root / first-hit` — 网页端健康度
- `反弹触发 spawn：v=(…), px=…` — 桌面端判定到一次撞墙
- `设置页保存：{…}` / `动作池重抽：…` — 设置页动作
- `影子层就绪，覆盖 N 块显示器` — 覆盖层起来了

### 彻底重置

1. 插件页关掉插件（会自动杀掉影子层与监视器进程，已实测会清理干净）
2. 删 `C:\Users\user\.dsh\dsh-pet-split\`（日志 + tuning.json）
3. 重新开插件

---

## 六、关键实现细节（改代码前必读）

### 反弹判定（`index.js` 的 `BounceTracker`）
窗口中心轨迹 → 速度 = 位移/时间 → 两轴独立检测：**方向反转 + 同向累计位移 > 60 物理像素 + 速度 > 600 物理像素/s + 180ms 冷却**。
一次跳变不算（必须反向，这是有意的，滤掉拖拽抖动与漫游）。

### 分身物理（`overlay.js` / `client.js`，两端同一套常量）
重力 1400、恢复系数 0.78、地面摩擦 2.5、法向静止阈值 40；空气阻力 0.9/s **只在空中生效**（贴地时按 2.5/s 的地面摩擦滑行）。
撞墙时同向速度 > 220 再生 2 只，方向 ±14°、速度 ±12%，总数封顶。

身体倾角（0.5.0）：角度口径与 dsh-pet `src/shared/physics/tilt.ts` 的 `flightTiltDeg` 相同（`atan2(vy, vx) + 90°`），**允许朝下**（下落时头朝下，与宠物本体一致）。两处踩过的坑：① 不要限幅——限到几十度会变成「永远斜向上 45°」，和本体观感完全不同；② 不要累加式插值——翅膀式的缓动会越过 ±180° 绕整圈。最终做法：目标角度直接取速度方向，`easeTiltDeg` 走最短弧、`TILT_FOLLOW_HZ = 18`；速度低于 `TILT_SPEED_MIN = 120` 时**保持当前姿势**（不立刻起身），进入 resting 后先躺 `TILT_LIE_HOLD_MS = 450`，再按 `TILT_GETUP_HZ = 8` 缓动起身（宠物本体滑到底也是先躺一会儿）；消散时按 `TILT_RECOVER_HZ = 18` 回正。画布顺序必须是「先 rotate 再 scaleX(-1)」，与 dsh-pet `petTransform` 的 rotate→mirror 一致，反过来旋转方向会被镜像翻掉。

### 动作池
`index.js` 的 `pickClip()`：从 `dsh-pet/assets/webm` 里随机抽 8 段，排除前缀 `余额- / 工作状态- / 睡觉- / 碎碎念- / 点击回应-` 以及名字含"吃""睡"的（这些套在乱弹的分身上违和）。

### 自愈
桌宠窗口不足 35% 在屏幕内时，用 dsh-pet 自己的 `POST /position` 把它拉回主屏中央（`index.js` 的 `maybeRescue`）。鉴权走 `webserver/entry-url` 事件换 cookie。

### 设置页注册（`client.js`）
```js
ctx.slots.inject('settings.section', function* () {
  yield ctx.slots.register({ name: 'settings.section', id: 'pet-split', order: 35, label: () => '小肥鱼分裂' }, Panel);
});
```
面板是纯 React（`factory(require)` 里 `require('react')`），保存走 `POST /dsh-pet-split/tuning`。

---

## 七、待办 / 可改进

1. **侧边栏图标**：现在是 DSH 默认图标。dsh-pet 的做法是在 DOM 层打 `data-*` 标记 + `::before` mask 换字形（`dsh-pet/src/client/nav-icon.ts`），可以照抄思路，注意它要先展开 `<use>` sprite 引用。
2. **两套渲染代码重复**：`runtime/overlay.js`（桌面 canvas）与 `client.js` 里的物理部分逻辑几乎一样，可以抽成一份内联共享源码（当前为了"改一端不炸另一端"故意分开，接手的自己权衡）。
3. **多宠物**：网页端只取第一个 `.dsh-pet-root`；桌面端按窗口句柄逐只跟踪（已支持多只）。
4. **性能**：默认上限 6 只（核显），每只一路视频解码；独显可调高。上限调高后核显会掉帧，"5 秒消散"也会显得更慢。
5. **设置页的滑块**目前每次拖动都会 POST（250ms 防抖），如果嫌日志吵可以只在 `pointerup` 保存。

---

## 八、不要做的事

- ❌ 不要改 `node_modules/dsh-pet/` 里任何文件（用户明确要求保留更新能力）。
- ❌ 不要用 `webServer.tapIndex` 指望影响桌面应用（坑 6）。
- ❌ 不要在 `windowwatch.ps1` 里写中文（坑 2）。
- ❌ 不要用 stdin 给 Electron 传指令（坑 3）。
- ❌ 不要在贴地分支里清 `restSince`（坑 9）。
- ❌ 不要一把 `Stop-Process` 掉所有 `powershell` 进程（会连带影响宿主自己的子进程；要停监视器就停插件，或按命令行精确匹配 `windowwatch.ps1`）。

---

## 九、发布与分发（2026-11-27 起）

| 渠道 | 地址 |
|---|---|
| GitHub | https://github.com/HaloSunQAQ/dsh-pet-split （public，`main`，标签 `v0.4.0`，已有 Release） |
| npm | `dsh-pet-split@0.4.2`（`registry.npmjs.org`，MIT，无构建脚本） |
| 插件市场索引 | `https://cdn.jsdelivr.net/gh/halosunqaq/dsh-pet-split@main/index.json`（备用 raw 直链） |
| 社区目录 | 待提 PR 到 `awesome-dsh-plugin`（仓库需满 1 天，见下） |

### 发新版本

0.4.2 按 awesome-dsh-plugin 维护者的意见加固：五条路由全部显式 `auth: 'required'`（宿主 `WebRoute.auth`，默认虽是 required，但维护者静态扫描看不到显式声明），`engines.dsh` 收紧成 `>=0.2.3-alpha.0 <0.3.0-0`（`auth` 准入依赖这个版本的连接服务）。改了这两处后，要同步更新市集条目里"路由未鉴权"的说明。

0.4.1 修的坑（写在这里免得再踩）：`client.js` 里 `state.W/H/dpr` 初始化时取的就是 `window.innerWidth/innerHeight/devicePixelRatio`，而画布像素尺寸只在"尺寸变化"时设置 → 首帧尺寸没变，那段永远不跑，`<canvas>` 停在默认 **300×150**，宠物贴在右边（x≈1000）时分身全画在画布外；切一次全屏触发尺寸变化才恢复。现在用 `state.sized` 保证首帧一定落盘，日志里有 `网页端ping: canvas {…}` 可核对 `bw/bh` 与 `cw/ch`。

1. 改 `package.json` 的 `version`，`git commit`，打标签 `vX.Y.Z` 并推送。
2. `npm stage publish --access public` 拿到 stage id；等 `npm stage list --json` 里该条状态从 `validating` 变成 `staged`。
3. `npx --yes npm@latest stage approve <stage-id>`（本机 npm 11.16 的 `stage approve` 会 404，必须用 12.x）；2FA 走浏览器/OTP。
4. 判据：`npm view dsh-pet-split version` 有值，且 `dist.tarball` 能下载、sha1 与本机 `npm pack` 一致。
5. 更新仓库根的 `index.json`：新增版本条目（`source.type` 用 `npm`，`publishTimestamp` 填 Unix 秒），提交推送。jsDelivr 缓存在 10 分钟左右。

### 收录到社区目录

`awesome-dsh-plugin`（25.7k star，CC0）的事实入口——它的索引被 dshmarket 等多个市场镜像。投稿就是一个文件 `data/plugins/halosunqaq__dsh-pet-split.yml`：

```yaml
url: https://github.com/halosunqaq/dsh-pet-split
name: halosunqaq/dsh-pet-split
category: fun
description:
  en: Makes the dsh-pet desktop pet split phantom copies each time it bounces off a screen edge; the copies fade out once they rest.
  zh: 撞墙反弹时把 dsh-pet 桌宠分裂出幻影分身，停弹后慢慢散去。
```

硬门槛：仓库创建满 1 天（CI 自动查）、`package.json` 声明 `dsh.bundle`、仓库带 `dsh-plugin` 话题、描述属实且无营销词。仓库已被收录过的条目不要再改别人的。

**已准备好的分支**（2026-11-27 建，等仓库满 1 天再开 PR）：

- fork：`HaloSunQAQ/awesome-dsh-plugin`
- 分支：`add-dsh-pet-split`，文件 `data/plugins/HaloSunQAQ__dsh-pet-split.yml`（文件名必须等于 `slugFor(url)`，大小写要和 url 一致）
- 开 PR（仓库 `HaloSunQAQ/dsh-pet-split` 创建于 2026-11-27 21:34，满 24 小时后再跑）：

```sh
gh pr create --repo awesome-dsh-plugin/awesome-dsh-plugin \
  --head HaloSunQAQ:add-dsh-pet-split --base main \
  --title "Add halosunqaq/dsh-pet-split (fun)" \
  --body "dsh-pet 桌宠撞墙反弹时分裂幻影分身，停稳后散去。不改动 dsh-pet 本体。npm: dsh-pet-split@0.4.0"
```

（该 PR 已于 2026-11-30 合并为 #19784；条目描述里的鉴权披露由 #19957 更新。）

### 兼容性记录

复验口径：宿主插件启动 + 桌宠撞墙有 `反弹触发 spawn` 日志 + 页面里有 `网页端ping: canvas/viewport` + `settings.section` 里 `pet-split` 处于 active。

| 日期 | DSH | dsh-pet | 结果 |
|---|---|---|---|
| 2026-11-27 | 0.2.3-alpha.2 | 0.4.9 | 首发验证 |
| 2026-12-06 | 0.2.3-alpha.4 | 0.4.12 | ✅ 宿主路由 401/放行正常、`settings.section` 的 `pet-split` active、桌面分裂有日志；`/position` 语义未变 |
| 2026-12-13/14 | 0.3.0-rc.1 | 0.4.14 | ✅ `engines.dsh` 原先的 `<0.3.0-0` 会拒绝该版本，已加 0.3 分支；重装后影子层就绪（1 块显示器）、`网页端ping: found-pet-root` / `clips` 正常、三条路由未认证仍 401 |
| 2026-12-14 夜 | 0.3.0-rc.2 | 0.4.14 | ✅ 无需改代码：rc.2 命中 `>=0.3.0-rc.0 <0.4.0-0`；进程正常启动（pid 15036）、影子层就绪、网页端 `found-pet-root` / `first-hit`、三条路由 401、`settings.section` 的 `pet-split` active |
| 2026-12-22 | 0.3.0-rc.4 | 0.4.14 | ✅ 无需改代码（仍命中 0.3 分支）；启动正常、路由 401、`pet-split` active |
| 2026-12-24 | 0.4.0-alpha.1 | 0.4.14 | ⚠️ 被拒（`incompatible-version`），`engines` 上界 `<0.4.0-0` 挡住了 0.4 预发布 → 0.5.2 增加 `>=0.4.0-alpha.0 <0.5.0-0`；重装后影子层就绪、网页端 `found-pet-root`、路由 401 |

已知不兼容点：`engines.dsh` 为 `>=0.2.3-alpha.0 <0.3.0-0 || >=0.3.0-rc.0 <0.4.0-0 || >=0.4.0-alpha.0 <0.5.0-0`，0.5.x 起会被宿主拒绝安装，升级到 0.5 后需要重新评估 `WebRoute.auth`、`settings.section` 等接口再放开。注意 semver 的坑：**预发布版本不会命中没有同号比较符的范围**，`0.3.0-rc.1` 必须由 `>=0.3.0-rc.0` 覆盖、`0.4.0-alpha.1` 必须由 `>=0.4.0-alpha.0` 覆盖。核对方式：0.4.0-alpha.1 下 `webServer` 的 `register/tapIndex/WebRoute.auth` 与 `settings.section` 注册契约均未变化，属纯版本范围问题。
