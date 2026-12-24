# 交接：接手 dsh-pet-split 的新对话

> 写给**没有任何上下文的新智能体**。读完这份你应该能直接接手，不用再问用户任何历史问题。
> 落笔时间：2026-12-24 ｜ 插件版本 **0.5.2** ｜ 运行环境 DSH `0.4.0-alpha.1` + dsh-pet `0.4.14`

---

## 一、30 秒速览

**这是什么**：给 DSH 桌宠插件 `dsh-pet` 加一个纯外部机制——小肥鱼撞墙反弹时分裂出幻影分身，分身在反弹里继续裂，停稳后先躺一下再散去。

**硬约束**：不修改 `dsh-pet` 的任何文件，不往它进程里注入代码。整套实现是"外部观测 + 自己渲染"。用户明确要求 `dsh-pet` 保留 npm 更新能力。

**在哪**：`C:\Users\user\Desktop\项目助手\dsh-pet-split`（工作区规则：根目录不放卫星文件，每个项目一个文件夹）。

**当前状态**：本地已装（link 方式）并实测运行；npm 与 GitHub 均已发布 0.5.2；已收录进社区目录。

---

## 二、发布渠道现状（全部已核实，可直接引用）

| 渠道 | 地址 / 标识 | 状态 |
|---|---|---|
| GitHub | https://github.com/HaloSunQAQ/dsh-pet-split | ✅ public，标签 `v0.5.2`，有 Release |
| npm | `dsh-pet-split`，`dist-tags.latest = 0.5.2` | ✅ 已上架；sha1 `a0bf300fe07455f79e20120225d5fa07d3cc0982` |
| 自建市场索引 | `https://cdn.jsdelivr.net/gh/halosunqaq/dsh-pet-split@main/index.json` | ✅ 通过 DSH 验证器，`install = dsh-pet-split@0.5.2` |
| awesome-dsh-plugin 目录 | `data/plugins/HaloSunQAQ__dsh-pet-split.yml`，PR #19784 已合并 | ✅ 已收录，描述里的安全披露已由 #19957 移除 |
| dsh-plugin-catalog（npm 索引包） | 当前构建 `2026.1224` **收录的是 0.5.1** | ⏳ 滞后一版，等它下次构建才会升到 0.5.2 |

> 用户环境不要直连 `registry.npmjs.org` 时慢的问题——这台机器 npm 走官方源，但 `github.com:443` 偶尔 DNS 污染成死地址，`git push` 报 `Recv failure` 时**重试即可**（通常第 2 次成功）。

---

## 三、最重要的一件事：每次 DSH 升大版本都会「被拒一次」

这台机器是 **DSH Desktop，跟着预发布通道走**（用户会不定期更新）。每次 DSH 跨大版本，插件都会被宿主判为 `incompatible-version` 然后停止加载。

**这不是 bug，是 semver 的预发布规则**：`0.4.0-alpha.1` 这种预发布版本，不会被 `<0.4.0-0` 这种上界命中；必须由**同号比较符**（`>=0.4.0-alpha.0`）显式覆盖。

### 症状识别

- 页面里「小肥鱼分裂」设置分区消失
- `C:\Users\user\.dsh\dsh-pet-split\log.txt` 最后一行是 `dsh-pet-split 已停止`
- `plugin_manager` 的 `list_bundles` 里该条目带 `"error":{"code":"incompatible-version"}` 且 `"rows":[]`

### 标准处理流程

```powershell
# 1. 看当前 DSH 版本
#    cordis_inspect → host / Runtime / getVersion

# 2. 核对接口有没有真变化（这一步决定是「只改范围」还是「改代码」）
#    cordis_inspect → host / Service / listService, service=webServer
#    cordis_inspect → client / Slots / listSubTree, root=settings.section
#    重点看：register / tapIndex / WebRoute.auth / settings.section 的注册字段

# 3. 用 semver 验范围（Node 自带 npm 的 semver 可用）
$sv = 'C:\Program Files\nodejs\node_modules\npm\node_modules\semver'
node -e "const s=require(process.argv[1]); console.log(s.satisfies('0.4.0-alpha.1', '你的范围'))" $sv

# 4. 改 package.json 的 version + engines.dsh，重装
#    plugin_manager: remove_bundle dsh-pet-split → install_bundle <绝对路径>

# 5. 验证（见第五节）
```

### `engines.dsh` 当前值

```
>=0.2.3-alpha.0 <0.3.0-0 || >=0.3.0-rc.0 <0.4.0-0 || >=0.4.0-alpha.0 <0.5.0-0
```

**下次 DSH 升到 0.5.x 时**，照上面的流程加一段 `>=0.5.0-alpha.0 <0.6.0-0` 即可——前提是重新核对过接口，别盲目照抄。

### 历史记录（可佐证这个规律）

| 日期 | DSH | 结果 |
|---|---|---|
| 2026-11-27 | 0.2.3-alpha.2 | 首发验证通过 |
| 2026-12-06 | 0.2.3-alpha.4 | ✅ 无需改代码 |
| 2026-12-13 | 0.3.0-rc.1 | ⚠️ 被拒 → 0.5.1 加 0.3 分支 |
| 2026-12-22 | 0.3.0-rc.4 | ✅ 无需改代码 |
| 2026-12-24 | 0.4.0-alpha.1 | ⚠️ 被拒 → 0.5.2 加 0.4 分支 |

---

## 四、发版流程（npm 用的是「暂存发布 + 2FA」）

新包首发和每次发布都走这条，**不能直接 `npm publish`**（会 403 `E_STAGE_REQUIRED`）：

```powershell
cd C:\Users\user\Desktop\项目助手\dsh-pet-split
# 1. 改 package.json 的 version，先本地提交推送并打标签
git add -A; git commit -m "…"; git tag -a vX.Y.Z -m "…"
git push origin main; git push origin vX.Y.Z

# 2. 暂存
npm stage publish --access public
# → 拿到 stage id

# 3. 等状态从 validating 变 staged（可能要好几分钟，本轮实测约 4 分钟）
npm stage list --json

# 4. 审批（必须用 npm 12.x；系统自带的 npm 11.16 会 404）
npx --yes npm@latest stage approve <stage-id>
# → 会打印一个 https://www.npmjs.com/auth/cli/... 链接

# 5. 让用户在浏览器里完成 2FA
#    ⚠️ 这一步必须用户自己点，不要代填任何令牌

# 6. 验证
npm view dsh-pet-split dist-tags
```

### 几个坑（都踩过）

- **审批用 npm 11.16 会 404** `staged version "***" not found`，换 `npx --yes npm@latest` 才行。
- **审批成功后再跑一次会 404**，那是 stage 已被消费——用 `npm view ... dist-tags` 判断是否真的成功，别被 404 骗了。
- **`index.json` 的 `publishTimestamp` 用 npm 的真实值**，不是估算值。取法：
  ```powershell
  (npm view dsh-pet-split time --json | ConvertFrom-Json).'X.Y.Z'  # 转 Unix 秒
  ```
- 发布后记得**同步三处**：`index.json`（版本 + publishTimestamp + engines）、`README.md` 的版本表、本工作区的 `项目列表.md`。

---

## 五、验证清单（改完必跑）

```powershell
# ① 插件起来了
Get-Content C:\Users\user\.dsh\dsh-pet-split\log.txt -Encoding UTF8 |
  Select-String 'start pid','影子层就绪' | Select-Object -Last 2

# ② 网页端找到宠物
Get-Content C:\Users\user\.dsh\dsh-pet-split\log.txt -Encoding UTF8 |
  Select-String 'found-pet-root','canvas' | Select-Object -Last 2

# ③ 路由鉴权仍然生效（两条都给 401 才对）
#    端口用会话上下文里的 DSH Web GUI URL
curl.exe -s -o NUL -w "%{http_code}" "http://127.0.0.1:<端口>/dsh-pet-split/clips"
```

另外用 `cordis_inspect`（client / Slots / listSubTree, root=`settings.section`）确认 `pet-split` 出现在 occupants 里且 `active: true`。

**注意**：如果 dsh-pet 配置里 `"display": "none"`（用户在 `~/.dsh/dsh-pet/main-config.jsonc` 可以设成 none/desktop/web），页面里就没有 `.dsh-pet-root`，日志会显示 `no-pet-root`——**这是正常现象，不是插件坏了**。

---

## 六、代码结构（改之前必读）

| 文件 | 职责 |
|---|---|
| `index.js` | 宿主插件：反弹判定、子进程管理、5 条 HTTP 路由、设置读写、自愈摆位 |
| `client.js` | 浏览器半侧：读 `.dsh-pet-root` 几何、页面 canvas 画分身、设置页 UI |
| `runtime/main.js` | 桌面影子层 Electron 主进程：每屏一个透明覆盖窗口、管道通信 |
| `runtime/overlay.js` | 桌面分身物理与渲染（canvas + 视频池） |
| `runtime/windowwatch.ps1` | C# + user32 窗口位置流（16ms/帧，**必须纯 ASCII，不能写中文**） |
| `runtime/web.js` | 纯浏览器场景的注入脚本（桌面壳用不到，可忽略） |
| `index.json` | format 1 市场索引（给「插件 → 发现 → 索引源」用） |

**两套渲染是故意分开的**（`runtime/overlay.js` 桌面 / `client.js` 网页）：改一端不会炸另一端。物理常量要同步改，否则两端手感不一致。

### 改完怎么生效

| 改了什么 | 生效方式 |
|---|---|
| `index.js`、`runtime/*`（不含 client.js） | 插件页关再开（或 `set_plugin` false→true） |
| `client.js`（网页端 + 设置页） | **必须重启 DSH**（客户端模块有缓存） |
| `index.json` | 无事，静态文件 |

---

## 七、已修过的 bug（别再踩一遍）

1. **画布尺寸没初始化**（0.4.1）：`state.W/H` 初始化就等于视口，导致「尺寸变了才设画布像素」的分支首帧不执行，`<canvas>` 停在默认 300×150，宠物在右侧时分身画在画布外。→ 用 `state.sized` 标记保证首帧必落盘。
2. **低帧率下 5 秒消散失效**（0.4.3）：贴地时重力每帧把 y 推过地面，每帧位移 `GRAVITY*dt²` 在 <48fps 时超过 0.6px 门槛 → `restSince` 每帧清零。→ 贴地只按速度判静止，计时改墙钟时间戳。
3. **水平衰减扣了两遍**（0.5.0）：落地分支扣一次地面摩擦，`grounded` 分支又扣一次，再叠空气阻力 ≈5.9/s（本体是 2.5/s），滑行距离只有本体的 1/2.4。→ 改成 `grounded ? GROUND_FRICTION : AIR_DRAG`。
4. **朝向限幅导致「永远斜向上 45°」**（0.5.0）：限幅到 22° 后，分身大部分时间在往下掉，被 clamp 成固定斜姿。→ **不要限幅**，直接取速度方向（允许朝下），只对跨 ±180° 走最短弧。

详细版在 `HANDOFF.md` 的「必须知道的坑」章节，共 12 条。

---

## 八、绝对不要做的事

- ❌ 不要改 `node_modules/dsh-pet/` 里任何文件（用户明确要求保留更新能力）
- ❌ 不要在 `runtime/windowwatch.ps1` 里写中文（PowerShell 5.1 会解析失败）
- ❌ 不要用 stdin 给 Electron 子进程传指令（Windows GUI 下 stdin 立即 EOF，要用命名管道）
- ❌ 不要指望 `webServer.tapIndex` 影响桌面壳（它走 `dsh-app://`，不经过 webServer）
- ❌ 不要在审批 npm 时代填任何令牌/验证码；2FA 让用户自己点
- ❌ 不要用估算的时间戳写 `index.json`
- ❌ 不要一开始就写「项目介绍」类长文档——用户明确偏好精简

---

## 九、如果用户只是说「检查更新/检查兼容」

按这个顺序，别过度发挥：

1. `cordis_inspect` 取 DSH 版本
2. `npm view dsh-pet version` + `npm view dsh-pet-split version` 对比已装版本
3. 看插件日志是否有 `start pid`（判断是否在跑）
4. 若 `incompatible-version` → 走第三节流程
5. 若接口没变、范围也已覆盖 → **只回复「无需改代码」并说明依据**，不要顺手发版

用户对「假更新」很敏感，别为了显得有产出而改东西。

---

## 十、相关文档

- 仓库内：`HANDOFF.md`（实现细节 + 12 条坑）、`README.md`（用户向）、`docs/DETAIL.md`（插件详情页）
- 工作区：`C:\Users\user\Desktop\项目助手\项目列表.md`（三个项目的收录状态总表）
- 本机：`C:\Users\user\Desktop\本机配置.md`（gh CLI 路径、npm 账号、发布插件的坑）
