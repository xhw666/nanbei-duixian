# 南北对线局 · 5V5 嘴替联赛

> 广东人 VS 东北人，各带五张“嘴替”。不用真吵，选好阵容轮流开麦，看谁先把对方聊到“收声”。

一个可以直接玩的 5V5 网页嘴仗游戏：**单机控全队打 AI**，也可以**开好友房拉最多 10 个人真 5V5**，人没齐由 AI 自动补位。只玩凉茶、收租、早茶、烧烤、澡堂这类地域文化梗，不搞地域黑。

![首页](screenshots/home.png)

## 能玩什么

- **两种开麦方式**：单机模式 1 人控全队 vs AI；好友房模式做房主、复制邀请链接、最多 10 人分坐广东 / 东北两队，空位 AI 补齐。
- **16 位嘴替**：广东“岭南拖鞋军”和东北“关东大花队”各 8 位，输出、坦克、续航、控场、刺客五种定位，嘴速 / 气场 / 接梗三项属性。
- **5V5 轮流开麦**：每队 5 人按 1～5 号位依次上场，把对面五人的“气势”打到 0 就赢。角色“收声”后下一位自动顶上。
- **四种招式**：贴脸开大（稳定输出 + 攒能量）、阴阳怪气（让对手“上头”）、接梗回血（回血 + 下一击增伤）、嘴替必杀（100 能量的大招）。
- **自己写台词**：每手都可以留空用系统嘴替，也可以自己敲一句（最多 60 字）；伤害照算，台词会出现在舞台和回嘴里。
- **好友房实时同步**：SSE 推送房间状态，选座、换将、开局、出招、帮腔、重开都会实时同步；掉线或 45 秒没出手由 AI 临时接管，刷新页面自动回到原座位。
- **完整结算**：胜方、双方总输出、MVP，以及“复制战绩”。
- **手机也能玩**：390×844 下首页、点将台、对战页均可用，战斗中角色卡改为横向滑动。
- **零运行时依赖**：Node 内置模块 + 原生 ES Modules，无数据库、无外部字体/CDN；`/play` 单文件页面由 `npm run build` 生成。音效由 WebAudio 即时合成。

更多截图见 [screenshots/](screenshots/)。

## 在线直接玩（已部署）

**固定地址：[https://nanbei-duixian.onrender.com](https://nanbei-duixian.onrender.com)**

- 部署在 **Render 免费 Web Service**（新加坡节点，自动 HTTPS），源码仓库：[xhw666/nanbei-duixian](https://github.com/xhw666/nanbei-duixian)。
- Render 免费实例闲置约 15 分钟后会自动休眠；休眠后的第一次打开需要等 30～60 秒唤醒，之后正常。
- 好友房数据存在内存里，服务休眠、重启或重新部署后会清空；正在进行的房间请等这一局结束后再离开。
- 也可以直接用单文件入口：`https://nanbei-duixian.onrender.com/play`。

## 本地启动（开发 / 自托管）

需要 **Node.js 20 或更高版本**（本项目在 Node 24 下开发验证）。

```bash
cd nanbei-duixian
npm start
# 或者：node server.mjs
```

打开 [http://localhost:4173](http://localhost:4173)。

Windows 也可以直接双击 `start.bat`，它会启动服务并尝试自动打开浏览器。

- 换端口：`PORT=4180 node server.mjs`（PowerShell：`$env:PORT=4180; node server.mjs`）
- 只监听本机：`HOST=127.0.0.1 node server.mjs`
- 公网入口：`PUBLIC_URL=https://你的公网地址 npm start`（PowerShell：`$env:PUBLIC_URL="https://你的公网地址"; npm start`）
- 默认监听 `0.0.0.0`，启动日志会打印同网段好友可访问的局域网地址，例如 `http://192.168.x.x:4173`

### 为什么好友打不开？怎么让外网朋友进来

“复制邀请”用的是浏览器地址栏里的地址（origin），或者服务端配置的 `PUBLIC_URL`：

- 如果你用 `http://localhost:4173` 打开且没有设置 `PUBLIC_URL`，复制出的链接是 `http://localhost:4173/?room=XXXX`。别人点开时，`localhost` 指的是**他自己的电脑**，所以会看到“拒绝连接 / 无法访问此网站”。
- 如果你用 `http://192.168.x.x:4173` 打开，这个地址只是你的**局域网 IP**：同一个 Wi-Fi 下的朋友能开，用手机流量或在外地的朋友打不开。
- 旧标签页会继续运行旧代码。改过配置或重启服务后，要**关掉旧页面，重新打开新入口**再复制邀请。
- 要保证运行 `server.mjs` 的电脑一直开机、服务和隧道进程都没有关；重启服务会清空临时好友房。

### 给外网用的 `/play` 单文件入口

`npm run build` 会把 CSS 和全部 JS 内联进 `public/standalone.html`，通过 `/play` 提供（`public/standalone.html` 已随项目生成好）。它首屏只发 1 个页面请求，对公网隧道、弱网和微信内置浏览器更友好；房间 API 仍走同域 `/api/...`。**改完前端源码后记得重新执行 `npm run build`。**

拿到公网入口后，设置 `PUBLIC_URL` 时请带上 `/play`。下面是两种免费临时方案，**隧道和 `npm start` 都要保持运行**：

**方案 A：Serveo SSH 隧道（无需安装，网络到 Cloudflare 慢时优先用它）**

```powershell
# 终端 1：首次问 yes/no 输入 yes；若提示密码，直接回车
ssh -T -R 80:127.0.0.1:4173 serveo.net
# 它会打印 https://xxxx.serveousercontent.com

# 终端 2：带跳过警告页参数和 /play 重启网站
$env:PUBLIC_URL="https://xxxx.serveousercontent.com/play?serveo-skip-browser-warning=true"
npm start
```

Serveo 免费版会在浏览器里先显示警告页；上面的 `serveo-skip-browser-warning=true` 参数会直接跳过它，邀请链接会自动再接上 `&room=房号`。

**方案 B：hostc（URL 不随断线变化，不弹浏览器警告页；Cloudflare 线路偶尔较慢）**

```powershell
# 终端 1：保持运行，它会打印 https://xxxx.hostc.app
npx hostc@latest 4173

# 终端 2：带 /play 重启网站
$env:PUBLIC_URL="https://xxxx.hostc.app/play"
npm start
```

**方案 C：Cloudflare Quick Tunnel（能连通 Cloudflare 时最省事）**

```powershell
cloudflared tunnel --url http://127.0.0.1:4173
$env:PUBLIC_URL="https://xxxx.trycloudflare.com/play"
npm start
```

> 可以同时开多个入口：它们都转发到同一台 `server.mjs`，**房间、座位和出招进度完全互通**。如果入口 A 有人打不开，让他改用入口 B 的首页，再输入同一个房号即可加入同一局。
>
> 免费隧道都**不是永久托管**：电脑休眠/关机、网络断开或隧道进程退出后会失效；URL 变化后要同步更新 `PUBLIC_URL` 并重启网站。想长期稳定地让所有人随时可玩，应把 Node 服务部署到云服务器 / 托管平台，用 Caddy、Nginx 反向代理并配置 HTTPS，再把 `PUBLIC_URL` 设为 `https://你的域名/play`。这个项目没有内置账号、数据库或公网防刷层，公开大规模部署前请自行加限流、内容审核和访问控制。

> 没有设置 `PUBLIC_URL` 时，大厅会显示黄色提示：当前是本机 / 内网地址，复制出的链接只在本机或同网段有效。

## 怎么玩

1. **选边**：首页选“单机开麦”或“好友房 5V5”，再点广东 / 东北任意一方的按钮。
2. **单机点将**：从本阵营 8 位嘴替里点选 5 位，点选顺序就是 1～5 号位；可“自动配队”或“清空重选”。点“就这五个，开麦！”进入对战。
3. **好友房**：输入名号开房 → 复制邀请链接发给朋友 → 大家点空位入座、在座位上换嘴替 → 房主点“开始对线”。人没齐也能开，空位自动补 AI。
4. **出招**：轮到你时（好友房里是你当前开麦的角色）选一张招式卡，需要指定目标的招式再点一下对方角色卡，可填自填台词，点“开麦！”或按 `Enter`。键盘 `1`～`4` 可以快速选招。
5. **结算**：一方五人全部“收声”后弹出结算卡。单机可以原班人马再来、换阵容、复制战绩或回首页；好友房由房主点“再来一局”回到大厅，原班人马保留，也可以继续调座 / 换将。

### 规则细节

| 招式 | 效果 | 能量 |
| --- | --- | --- |
| 贴脸开大 | 1.0 倍伤害 | +30 |
| 阴阳怪气 | 0.72 倍伤害，让目标“上头”：它下一次行动伤害 -25%（控场角色 -35%） | +22 |
| 接梗回血 | 回复 14% 最大气势，下一击 +30%，不造成伤害 | +40 |
| 嘴替必杀 | 需要 100 能量，1.6 倍伤害，放完能量清零 | 清零 |

- 初始 30 能量，攻击命中后目标 +12 能量；能量上限 100。
- 基础伤害由嘴速、气场、接梗决定；每个定位有被动修正：输出伤害 +10%，坦克最大气势 +16%，续航回血 +35% 且能量 +10%，控场“上头”减伤 35%，刺客暴击率 +10% 且伤害 +4%。
- 所有攻击有 10% 基础暴击率（金句暴击 ×1.35），伤害随机浮动 ±8%。
- 好友房每位真人操作自己当前开麦的角色；阵亡换人后，下一位的真人主人接着操作。掉线或超时由 AI 代打，重连后拿回操作权。
- “帮腔”是好友房里的快捷弹幕（预设 6 句，每 0.8 秒限一句），不改变数值。

## 测试与验证

```bash
npm run build     # 改过 public/js 或 css 后执行：生成内联单文件 public/standalone.html
npm test          # 引擎单元测试 + 好友房接口 / SSE / 完整对局集成测试，共 26 项
npm run e2e       # Playwright 真实浏览器端到端验证（需先另开终端 npm start）
```

- `npm test` 只依赖 Node 内置测试运行器。
- `npm run e2e` 使用 `playwright-core` 驱动本机已安装的 Chrome / Edge（不会下载浏览器）。先执行一次 `npm install` 安装开发依赖；如果浏览器不在默认路径，用 `CHROME_PATH=/path/to/chrome npm run e2e` 指定。
- E2E 会验证：首页与规则弹窗、单机点将 / 对战 / 自填台词 / 键盘操作、好友房建房 / 邀请 / 换将 / 开战 / 帮腔 / 刷新续玩、手机 390×844 布局；并重新生成 `screenshots/` 里的主要截图。
- 手动验证过的完整单机对局：34 个玩家回合后正常进入结算，浏览器控制台零报错。

## 目录结构

```text
nanbei-duixian/
├── server.mjs                 零依赖 Node 服务端：静态站点 + /api 房间接口 + SSE
├── package.json
├── start.bat                  Windows 双击启动
├── public/
│   ├── index.html
│   ├── standalone.html        构建产物：CSS + JS 全内联，/play 使用
│   ├── favicon.svg
│   ├── css/styles.css         全部样式（桌面 + 响应式，无外部资源）
│   └── js/
│       ├── data.js            阵营、16 位嘴替、招式、台词、帮腔
│       ├── engine.js          纯函数战斗引擎（浏览器与服务端共用）
│       └── app.js             无框架前端：首页 / 点将 / 对战 / 结算 / 好友房
├── tests/
│   ├── engine.test.mjs        战斗规则单元测试
│   └── room.test.mjs          房间接口、SSE、权限、完整对局与重开
├── scripts/
│   ├── build.mjs              用 esbuild 打包并内联生成 standalone.html
│   └── e2e.mjs                Playwright 端到端验证
└── screenshots/               桌面与手机截图
```

## 技术说明

- **服务端**：`node:http` 静态文件服务 + JSON API + `text/event-stream` SSE 推送；好友房数据全部保存在内存里，定期清理超过 6 小时或空置 30 分钟的房间。
- **战斗引擎**：`public/js/engine.js` 是纯函数式状态机，浏览器单机模式与服务端好友房模式共用同一套规则，避免“单机一个版本、联机另一个版本”。
- **状态同步**：客户端通过 `POST /api/rooms/:code/action` 提交出招，服务端验证“当前回合 + 当前开麦座位属于你”后执行，然后把完整公开状态通过 SSE 广播给房间所有人。
- **座位与掉线**：座位 0～4 在开局前可自由调换；对局中掉线 / 超时由 AI 接管；房主掉线时自动转给在线队友。
- **安全边界**：服务端校验 JSON 体积、名字长度、房间号、座位号、出招合法性与回合归属；所有用户输入的房号、名字、台词在客户端都用 `textContent` 或转义后渲染。自填台词只做长度 / 控制字符清理，不做语义审核——这是朋友间自用的娱乐项目，公开部署请自行加审核。

## 改内容

- 加角色、改台词、改属性：编辑 `public/js/data.js`（每个阵营 8 位，可继续增加）。
- 改数值、定位被动、AI 策略：编辑 `public/js/engine.js` 顶部的 `ROLE_INFO`、`ACTIONS` 和 `chooseAiAction`。
- 改配色 / 布局：编辑 `public/css/styles.css` 顶部的 CSS 变量与对应区块。
- 新增房间接口：在 `server.mjs` 的 `handleApi` / `actionMatch` 中增加分支即可。

## 内容声明

所有阵营、角色、台词均为虚构搞笑设定；游戏内出现的地域文化元素只用于朋友间轻松互侃，不代表对任何地区或群体的刻板定性。只玩梗，不地域黑，不上升真人。
