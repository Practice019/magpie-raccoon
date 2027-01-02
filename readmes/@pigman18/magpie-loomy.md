# 讯飞 Loomy · magpie 供应商插件

把**讯飞 Loomy**的模型接进 [magpie](https://usemagpie.ai) 的供应商插件。不用粘贴 API key，用网页登录即可使用。

非官方插件，与讯飞公司无关。许可与第三方署名见 [LICENSE](./LICENSE)、[NOTICE.md](./NOTICE.md)。

> **不再需要安装 Loomy 桌面客户端。** 0.3.2 起由插件用纯 JS 复现 `loomy-native.node` 的 `traceparent` 签名 mark；`X-Loomy-Device-ID` 由插件自动生成并持久化；`X-Loomy-Device-Token` 也会持久化并自动续期。只有 `scripts/verify-mark-native.mjs` 做 native 对拍时才需要本机客户端。

## 在 magpie 里安装

<p>
  <a href="https://usemagpie.ai/p/@pigman18/magpie-loomy">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://usemagpie.ai/img/add-to-magpie-light.svg">
      <img src="https://usemagpie.ai/img/add-to-magpie.svg" alt="Add to magpie" width="176" height="40">
    </picture>
  </a>
</p>

点击上面的按钮会打开 magpie 的插件页并弹出 `@pigman18/magpie-loomy` 的详情，确认后点「安装」即可（链接本身不会自动安装）。

1. 打开 magpie → **设置 → 插件 → 添加插件**
2. 填入 npm 包名 `@pigman18/magpie-loomy`，或 GitHub 仓库地址 `https://github.com/pigman18/magpie-loomy`
3. 装好后到 **设置 → 供应商**，启用 **讯飞 Loomy**
4. 在该供应商下点 **添加账号**，选择 **网页登录（隔离浏览器，自动完成）**
5. 在模型列表里选一个 `loomy/...` 模型即可开始对话

命令行等价写法：

```bash
magpie plugin add @pigman18/magpie-loomy
magpie plugin login loomy
magpie provider on loomy
```

如果是从本机源码安装，也可以在 magpie 里选择本地目录或填本地路径；更新后重新执行一次 `magpie plugin add` 覆盖即可。

### 登录方式

| 登录方式 | 说明 |
|---|---|
| **网页登录（隔离浏览器，自动完成）** | 插件自己起一次性隔离 Chromium（temp profile，不碰日常浏览器 Cookie），打开 `https://loomy.xunfei.cn/auth/desktop/authorize?request_id=…`；支持微信扫码或手机验证码登录；页面自动完成腾讯 TDID 设备证据后，插件通过 CDP 捕获 `loomy-desktop://auth/callback?code=…&state=…&request_id=…` 回调，自动换取网站会话 `loomy_web_session`、设备令牌 `X-Loomy-Device-Token` 与 model session |

- 网页登录与设备证据续期需要本机有 Chromium 内核浏览器（Chrome / Edge / 360 / QQ 浏览器等，Windows 优先找 Edge / Chrome）。
- 网站会话存在本机 `plugin-auth.json` 的账号 metadata 里（等同账号会话，注意保管）。
- 设备令牌约 28 分钟过期；插件把它持久化到 `~/.config/magpie/loomy-device-token.json`，并提前续期。
- 短信验证码登录入口已移除（可在网页登录页里使用手机验证码）。
- 同一时间只用一个账号（`maxAccounts: 1`），并发 2。

## 提供的模型

模型列表里以 `loomy/` 开头，请求里的 `model` 是模型 id：

- `deepseek-v4.1-flash-1214` — DeepSeek V4.1 Flash 1214（默认）
- `spark-x2.6` — Spark X2.6
- `Hy4-Flash` — Hy4 Flash
- `GLM-5.3-Flash` — GLM 5.3 Flash
- `qwen3.8-flash` — Qwen 3.8 Flash
- `auto` — 显示为「自动」，服务端按任务动态路由
- `doubao-seedream-5.5` / `doubao-seedream-5-lite` / `Hy-Image-3.5-preview` — 图片输出模型
- `seedance-2-0-fast` / `seedance-2-0` / `seedance-2-5` — 视频输出模型

> [!IMPORTANT]
> **模型目录与能力**
>
> - 未登录时使用静态模型表（2026-12-23 实测 Loomy 2.0.2 客户端目录）；登录后 `provider.models` 会从 `GET /api/v1/models` 拉实时目录覆盖/补齐。
> - `auto` 没有固定模型，实际落点由服务端动态路由。
> - 实际可用模型与能力以登录后的实时目录为准。

### 图片输入

- 对话模型中原生支持图片输入：`deepseek-v4.1-flash-1214`、`Hy4-Flash`、`GLM-5.3-Flash`、`qwen3.8-flash`、`auto`；图像/视频模型按其多模态定义使用。
- `spark-x2.6` 静态表未声明图片输入。
- 插件只做图片输入格式归一，不自动调用其他视觉模型做桥接。
- **不要经过代理访问 Loomy**：插件加载时会把 `loomyad.xunfei.cn` / `loomy.xunfei.cn` / `account.xfinfr.com` 等域名追加到 `NO_PROXY` / `no_proxy`。实测（2026-12-23）：同一请求经代理出口发往 `loomyad` 时，上游会把 `deepseek-v4.1-flash-1214` 静默降级到纯文本模型（图片被忽略：`prompt_tokens` 62、答非所问），账号本身不被风控；直连正常识别图片（`prompt_tokens` 241、答对图中数字）。如果运行环境强制全局代理（不是按进程环境变量），需要手动给 Loomy 域名走直连。

## 请求签名与设备令牌

- **纯 JS mark**：`src/loomy/mark-algo.mjs` 复现 `loomy-native.node` 的 `mark(minute, method, path, digest, b, sessionHash)`（2026-12-29 反汇编 `loomy-native.node` 2.0.2；与 native 随机向量 40/40 对拍一致，实发请求 200）。
- **设备号**：`X-Loomy-Device-ID` 由插件生成 `desktop-<uuid>` 并持久化到 `~/.config/magpie/loomy-device-id`；首次若存在旧 `~/.loomy/device-id` 则沿用（可用 `LOOMY_DEVICE_ID` 覆盖）。
- **设备令牌**：`X-Loomy-Device-Token` 持久化到 `~/.config/magpie/loomy-device-token.json`（按网站会话哈希分账号存储）。剩余不足 5 分钟时先用旧令牌发请求，同时在后台用网站会话 + 无头 Edge/Chrome 打开 `auth/desktop/device-evidence` 页面续期；只有剩余不足 30 秒或已过期才同步等待续期。
- **请求形状**：`X-Loomy-Client: loomy-desktop/2.0.2`、`X-Loomy-Kernel: pi/1.4.0`、`ChatId / TurnId / MsgId / X-Loomy-Request-Id`、`X-Loomy-Device-Token`、`X-Loomy-Risk-Authorized: true`、`traceparent = 00-<32hex>-<8hex 随机><8hex 纯 JS mark>-01`，并使用响应 `Date` 头校准分钟。
- 设备令牌缺失或续期失败时，模型请求返回 **503** 并提示重新网页登录。
- `src/loomy/client.mjs`、`memory.mjs`、`mark-helper.cjs` 仅保留作 native 基线对拍（`scripts/verify-mark-native.mjs`），运行时不再调用。

## 积分与每日签到

- **积分（usage）**：读取 `GET /api/workspace/auth/points-summary`（`Authorization: Bearer` + `token` 头，无需网站会话 Cookie）。返回 `permanent`（永久积分）与 `daily`（每日赠送积分）；未签到时显示「今日未签到（剩余/上限）」，已签到时按 `amount - daily` 计算已用。
- **每日签到（checkin）**：通过 magpie 的 `auth.checkin` 钩子：
  - 先读 `points-summary` 的 `dailyCheckIn`；
  - `status=available` 时调用 `POST /api/workspace/points/daily-check-in`，body `{"businessDate":"YYYY-MM-DD"}`；
  - 成功返回 `claimed`（带 `credit`），已签到返回 `done`；
  - 遇到人机验证（`FREE_REWARD_VERIFICATION_REQUIRED`）返回 magpie 官方的 `captcha` 结果类型，并提示去 magpie「供应商 → 讯飞 Loomy」里的「Loomy 签到」面板完成验证，不伪造成功；
  - 旧接口 `loomyad /api/v1/points/first-login` 已失效，插件不再调用。
- **「Loomy 签到」面板**（供应商编辑弹窗内嵌，`magpie.panels` 的 `provider` 槽位；默认服务端口 `127.0.0.1:3488`，插件选项 `port` 可改；**不声明 `magpie.page`/`magpie.actions`，左侧栏没有页签**）：
  - 界面按 [docs/原型图/V4-极简表格.html](./docs/原型图/V4-极简表格.html) 实现：顶栏「今日已签到 X/Y」+「一键签到（N）」+「刷新」，下面 5 列极简表格（账号 / 状态 / 每日剩余 / 永久 / 操作）；没有标题头、页脚和筛选按钮（面板区块标题「Loomy 签到 + 包名」由 magpie 自己画，插件去不掉）；
  - 「一键签到（N）」依次处理所有已登录且今日未签到的账号（也可点某行的「签到」单个处理）；某账号需要人机验证时起验证窗口并继续后面的账号，结束后汇总「成功 / 待验证 / 失败」；验证中的行状态显示「验证中…」/「等待验证」，操作列变成「重新打开」；结果提示显示在顶栏下方一行；
  - 主题与间距：`boot.js` 把 magpie `hello` 的主题（`dark` + `tokens`）通过 URL 参数 `t=` 带入本地页面，`app.js` 写成 `--magpie-*` 变量并监听父窗口 `theme` 事件实时切换；CSS 优先用 `var(--magpie-*, 自带调色板)`。面板模式（`?panel=1`）用 `var(--magpie-card)` 铺底并留 `10px 12px 12px` 内边距（真实 magpie 的 WebView 里透明 iframe 会露白，所以不再靠透明）。
  - **打开方式**：供应商列表点「讯飞 Loomy」→ 编辑弹窗里「高级」上方的「Loomy 签到」区块（`magpie.panels: [{slot: "provider", file: "page/panel.html", title/titles}]`；magpie 0.1.8257 只把 provider 槽位面板注入"提供该 provider 的插件"对应的供应商编辑器）。`page/panel.html` 是带路页（bridge + `boot.js`），在 `await magpie.ready` 之后按 bridge 给 `<html>` 加的 `data-magpie-panel` 判断是否面板（magpie 页面 CSP 拦内联脚本，不能在页面里打标记）→ 跳到本地服务并带 `?panel=1`（透明底、无内边距），用 `{magpie:1, method:"size", params:{height}}` 把内容高度回报给 magpie 的 `pluginpages.js`（上限 2400px，框随内容自动拉长）。它不是塞进 magpie 原生账号行的按钮；
  - **用量卡「去验证签到」按钮**：magpie 声明 `input.magpie.cardActions` 时，`auth.usage` 为今日未签到的账号在顶层返回 `actions: [{ id: "checkin-verify", label: "Verify & check in", labels: { zh: "去验证签到" } }]`，由 `auth.action` 处理——点击后在插件宿主进程里直接走签到 / 隔离验证窗口（今日已签到返回文案；需验证时打开窗口并立即返回「已在独立窗口打开验证页」）。按钮出现在**用量页的 Loomy 用量卡 / 菜单栏面板**上，**不在**供应商编辑弹窗的「立即签到」菜单里；老版本 magpie 不返回 actions；
  - magpie 内置的「立即签到 → 选账号」菜单是 magpie 通用签到 UI（`CheckinAccounts` 只含账号标识、不含签到状态，插件无法过滤），且对 Loomy 这类非 recheck 插件当天记录为 `captcha` 后再点只会重放旧文案、不会重新调用 `auth.checkin`；要真正补签/过验证请用面板或用量卡按钮。
  - 面板 / 用量卡按钮里的「签到」直接调签到接口；返回 `FREE_REWARD_VERIFICATION_REQUIRED {verificationId, captchaId, expiresAt}` 时起一次性隔离 Chromium 小窗打开 `/verify?t=<token>`，页面加载极验 GeeTest v4（`initGeetest4({captchaId, product:"bind", language:"zho", https:true, apiServers:["gcaptcha4.geetest.com"]})`，与 Loomy 2.0.2 客户端 `createCaptchaWindow` 相同），用户完成后由插件宿主调 `POST /api/workspace/points/reward-verification/verify`，再带 `X-Loomy-Reward-Verification: <verificationId>` 重试 `daily-check-in`，成功后自动关窗（2027-01-02 实测「豪猪不是猪」账号 +2000 积分）。页面签到成功后不改写 `plugin-checkin.json`，magpie 下一次签到检查读到 `claimed` 会自己把记录更新为 `done`（实测 20:49 已更新）；
  - 安全边界：只监听 `127.0.0.1`；Host 白名单；`/api/accounts`、`/api/checkin`、`/api/session`、`/api/reopen` 需页面注入的口令 `x-loomy-checkin-key`（`/api/ping` 免口令）；`/api/verify` 用一次性会话 token 且只接受本服务自身来源；并发重复提交只处理一次；凭据只在宿主进程读取，不出现在响应里；
  - 极验的 `geevisit.com` 备用 CDN 需在验证页 CSP 中放行（只有 `geetest.com` 时验证页会卡在“正在加载”）；无头浏览器里极验不完成加载，实测请用有界面浏览器；
  - 仅支持本机桌面窗口（`magpie web` 远程访问未支持：服务只认 127.0.0.1 的 Host/Origin）；magpie 重启插件宿主会让进行中的验证会话作废，页面遇口令变化（401）会自动重载；用户手动关掉验证窗口后界面会提示可重新打开。
  - 本地调试：`node scripts/page-service.mjs [--port 3488]` 单独起服务后浏览器打开 `http://127.0.0.1:3488/` 即可（同一界面，`?panel=1` 为内嵌模式）；从本机源码安装：`magpie plugin add C:\code\magpie-loomy`。它会在 `plugins.json` 里新增一个本地目录条目（不会自动顶掉之前装的远端/其它条目）；装过远端版本的先用 `magpie plugin rm <旧 spec>` 移除，避免同一个 `loomy` provider 出现两个条目。改完源码后重新加载插件（如 `magpie plugin options C:\code\magpie-loomy '{"port":3488}'`）才会生效。
  - 端口占用重试：magpie 重启/交接宿主时旧进程可能短暂占着 3488，新宿主里 `LoomyCheckinPageService` 遇 `EADDRINUSE` 不阻塞加载（立即返回 `{}`），转后台每 2 秒重试绑定、最多 60 次（实测端口被占时 2ms 返回，释放后约 2 秒绑定成功）；其它错误记日志放弃。
- 在 magpie 的 **设置 → 用量 → 插件** 中开启该账号的签到后，magpie 会每天调用一次。额度查询与签到时也会顺带预热设备令牌（不阻塞钩子返回）。

## 常见问题

**需要安装 Loomy 客户端吗？**
不需要。运行时纯 JS，不再读取客户端安装目录或进程内存；只有 `scripts/verify-mark-native.mjs` 对拍需要本机客户端。网页登录和设备令牌续期需要本机有 Chromium 内核浏览器。

**为什么图片没有识别 / 模型被降级？**
检查是否走了代理。插件加载时会把 Loomy 域名加入 `NO_PROXY`；如果运行环境强制全局代理，需要手动给 Loomy 域名走直连。

**设备令牌过期 / 续期失败怎么办？**
插件会自动缓存并提前续期；令牌缺失或续期失败时请求返回 503，重新网页登录即可。

**登录时提示找不到浏览器？**
安装 Chrome / Edge 等 Chromium 内核浏览器后重试。

**每日签到失败 / 需要人机验证？**
遇到 `FREE_REWARD_VERIFICATION_REQUIRED` 时，打开 magpie「供应商 → 讯飞 Loomy」编辑弹窗里的「Loomy 签到」面板，点对应账号的「立即签到」，在弹出的一次性隔离小窗里完成极验安全验证即可自动签到（也可以在 Loomy 客户端手动签到）。

## 开发 / 测试

```bash
node --test tests/*.test.mjs
node scripts/page-service.mjs [--port 3488]  # 单独启动「Loomy 签到」面板的本地服务（浏览器打开调试）
node scripts/smoke.mjs                       # 已登录账号 → 模型请求 → 积分查询（消耗 1 积分）
node scripts/smoke.mjs --prompt "只回复 OK" --model deepseek-v4.1-flash-1214
node scripts/token-timing.mjs                # 设备令牌冷/热耗时探针
node scripts/verify-mark-native.mjs [--count 16]  # 纯 JS mark 与本地 loomy-native.node 对拍
```

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `LOOMY_DEVICE_ID` | 自动生成 / 持久化 | 强制指定 `X-Loomy-Device-ID`（调试 / 测试用） |
| `LOOMY_DEVICE_ID_FILE` | `~/.config/magpie/loomy-device-id` | 设备号缓存文件路径 |
| `LOOMY_DEVICE_TOKEN_FILE` | `~/.config/magpie/loomy-device-token.json` | 设备令牌缓存文件路径 |
| `LOOMY_POINTS_BASE_URL` | `https://loomyad.xunfei.cn` | 模型 / 积分网关 |
| `LOOMY_WORKSPACE_BASE_URL` | `https://loomy.xunfei.cn` | 工作区域名 |
| `LOOMY_XFYUN_BASE_URL` | `https://account.xfinfr.com` | 账号域（官方插件同款） |
| `LOOMY_EXE` / `LOOMY_NATIVE_MODULE` | 自动查找 | 仅 `scripts/verify-mark-native.mjs` 对拍基线使用 |

## 参考源

| 来源 | 用在哪 |
|---|---|
| [@magpie-community/opencode-loomy-auth](https://github.com/magpie-community/plugins/tree/main/packages/loomy)（MIT） | 模型目录、积分/签到、请求体适配、错误映射与 README 结构参考 |
| [pigman18/magpie-marvis](https://github.com/pigman18/magpie-marvis)（MIT） | 插件结构、隔离浏览器登录（`openIsolatedLogin`）、`auth.methods` 与 README 结构参考 |
| 其他第三方声明 | 见 [NOTICE.md](./NOTICE.md) |

> 更新记录：[`CHANGELOG.md`](./CHANGELOG.md)

## 已知边界

- 运行时是 Node/Bun 脚本；网页登录与设备证据续期需要本机有 Chromium 内核浏览器（Windows 优先找 Edge / Chrome）。
- 画图（`/images/generations`）沿用官方插件的请求体透传并按客户端形状签名，但**未实测**。
- 如果 Loomy 客户端更新了 `loomy-native.node` 的 mark 常量，`scripts/verify-mark-native.mjs` 会检查出不一致，需要重新提取。
- **未验证**：隔离浏览器 + CDP 自动捕获回调的路径待一次真实登录验证（`completeWebLogin` 的换取流程有单元测试覆盖）。
- 当前只支持单账号（`maxAccounts: 1`），并发 2。

## 许可

MIT。详见 [LICENSE](./LICENSE)。
