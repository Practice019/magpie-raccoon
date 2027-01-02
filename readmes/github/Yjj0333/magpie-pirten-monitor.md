# magpie-pirten-monitor（增强版）

> **本项目基于上游仓库 [Noah3021/magpie-pirten-monitor](https://github.com/Noah3021/magpie-pirten-monitor)（v0.1.3）改造**，不是从零实现。上游提供了 Magpie 本地监控台与防坑雷达的基础能力；本仓库在其之上重点补齐了**自动交接闭环、Windows 桌面提醒、扩展脱敏与隐私保护、面板体验和大量稳定性修复**。
>
> 当前维护仓库：[Yjj0333/magpie-pirten-monitor](https://github.com/Yjj0333/magpie-pirten-monitor)

一个适用于 Codex CLI / Codex Desktop / Orca 的 Pirten 开发者计划本地监控与自动交接插件：实时看清每个会话的调用次数、助手轮数、上下文压力，在接近上限前提醒你收尾并写好 `HANDOFF.md`，也可以自动完成「催写 → 校验 `HANDOFF.md` → 新建会话续接」。

除可选的发前敏感凭据脱敏（只处理所选供应商的请求副本）外，**网关请求与响应保持原样**；插件的本地进度不替代 Pirten 官方质量判定与采用结果。

## 核心亮点

- **自动交接闭环**：默认 85% 预警线（`85` 轮 / `85` 次调用 / `212.5K` 上下文），支持**仅预演 / 半自动 / 全自动**三档。达到红线后先向原会话真实催写，确认模型写出 5 节齐全且无敏感凭据的 `HANDOFF.md` 并停下，再新建会话读取 `HANDOFF.md` 续接；失败的催写不会擅自新建会话，也不会无限重试烧到 100 次硬上限。
- **桌面端原生输入框真催写**：Codex 桌面 App 常驻进程独占原会话写锁，本插件不再用外部 `app-server` 去 `thread/resume` 撞 `already has an active writer`，而是通过桌面 App 自身 UI 输入框（UIA）发送催写，你在原会话聊天里能直接看到催写与写交接过程。
- **先预检、再停止，绝不“停了对话却什么都没发”**：催写前只读检查窗口/输入框是否可用、是否被你手打未发的草稿占用；预检不通过、没有可发送内容或已达催写次数上限时，直接失败且**不打断原会话、不发送任何指令**。催写次数只在确认真实发进原会话后才累加。
- **Orca 双模式支持**：支持 Orca 聊天代理（Chat）与终端 CLI，自动识别新建会话类型（也可强制指定）；终端催写使用**进展感知等待**，模型还在持续干活/更新 `HANDOFF.md` 时不会被固定 180 秒超时误打断。
- **同目录多项目归属修复**：新会话不仅写入 app-server `projectId`，还会原子写回 Codex 桌面端 `.codex-global-state.sqlite` 的项目归属，解决几个项目共用同一文件夹、只是项目名不同时新会话落到未分组/默认项目的问题。
- **阈值全链路实时同步**：安全交接工具条、Windows 弹窗提醒说明、设置抽屉帮助文案、复制出的催写指令与 `AGENTS.md` 规范、以及自动交接实际发出的催写原文，全部跟随你当前选择的轮数 / 调用次数 / 上下文预警线实时变化，无需先点保存。默认值跟随新规 85%（`85` 轮 / `85` 次 / `212.5K`），旧默认自动迁移，自定义阈值保持原样。
- **发前敏感凭据脱敏**：可选开启，只修改发往所选供应商的请求副本；覆盖常见 API Key / Token / 密码 / PEM·PGP 私钥 / 认证头 / Cookie / 会话 / URL 内嵌密码 / `.env`、Docker、K8s、AWS、服务账号 JSON、简单 XML 等。**只记录检查次数、脱敏次数与分类计数，不保存原文、脱敏后副本或差异对比**。
- **compact 保护**：仅对 Pirten 的上下文压缩（compact）请求把 `reasoning.effort=disabled` 修正为 `high`，避免桌面会话在接近 250K 自动压缩时因网关不支持 `disabled` 报 HTTP 400 卡死。
- **适合多会话并行使用的面板**：同项目并行会话独立跟踪、可起备注名；项目分组可折叠并记住折叠状态，多会话项目默认折叠并以徽标汇总状态；支持单会话终止、恢复自动交接与失败手动重试。
- **Windows 原生桌面弹窗 + 提示音**：达到预警线、接近硬上限或出现重要风险时弹出系统 Toast（失败回退托盘气泡），并可同时播放系统提示音。
- **断点恢复与防重复**：插件重启 / 热重载后自动接管遗留的交接锁；催写已真实发出但 worker 中断时给出 8 分钟等待窗口，原会话补写出合规 `HANDOFF.md` 后自动复用续接；手动「允许重试」检测到新写出的合规 `HANDOFF.md` 时也会直接复用，不重复催写。

## 与上游版本的主要差异

| 能力 | 上游 v0.1.3 | 本增强版 |
| --- | --- | --- |
| 本地监控台 / 防坑雷达 / 会话统计 | ✅ 基础实现 | ✅ 保留并修复计数、子代理归并、多供应商隔离等边界问题 |
| 自动交接（预演 / 半自动 / 全自动） | ❌ | ✅ 桌面端原生输入框催写 + Orca CLI 催写 + 校验 HANDOFF + 新会话续接 |
| 阈值实时同步 / 85% 新规默认值 | 固定旧阈值 | ✅ 工具条、弹窗说明、复制指令、AGENTS.md、催写原文实时同步 |
| Windows 桌面 Toast 提醒 + 提示音 | 基础提醒 | ✅ 原生 Toast、提示音、重启后重新武装超线提醒 |
| 发前敏感凭据脱敏 | ❌ | ✅ 可选、按供应商多选、只记录次数不保存内容 |
| compact 保护 | ❌ | ✅ 避免压缩请求 `effort=disabled` 导致 HTTP 400 |
| 桌面端新会话项目归属 | 仅基础项目匹配 | ✅ 写回 `.codex-global-state.sqlite`，支持同目录多项目 |
| 项目分组折叠 / 多会话备注 / 重试与终止 | ❌ | ✅ 完整支持 |

## 快速安装

要求 [Magpie](https://usemagpie.ai) `>= 0.1.1273`，推荐 `0.1.3086+`。

```powershell
git clone https://github.com/Yjj0333/magpie-pirten-monitor.git
magpie plugin add ./magpie-pirten-monitor
```

也可以直接安装仓库：

```powershell
magpie plugin add github:Yjj0333/magpie-pirten-monitor
```

安装后在侧边栏打开「Pirten 监控台」，或进入 Pirten 供应商详情查看摘要卡片。

## 自动交接怎么工作

1. **达到红线**：请求尝试次数 `totalCalls >= warnCalls`（默认 `85`）或上下文占用达到 `warnTokens`（默认 `212.5K`）。助手与工具条目数（`warnTurns`）只用于黄色预警，**不会单独触发自动交接或打断会话**；上下文或请求次数两条触发线可在设置中分别勾选开关。
2. **只读预检**：确认桌面窗口/输入框可用且没有被你未发送的草稿占用；不通过就直接报错，不打断原会话、不发指令、不创建新会话。
3. **催写并等待**：桌面端通过原生输入框（UIA）真实发送催写指令，Orca 通过 Orca CLI（`agent send` / `terminal send`）发送；等待原会话生成新的、5 节齐全、无敏感凭据的 `HANDOFF.md` 并停下。等待按进展感知，连续 180 秒无进展才超时，总等待最长 8 分钟。
4. **新建会话续接**：确认原会话已停止后新建续接会话并把「阅读 `HANDOFF.md` 继续执行」作为新会话第一句发出；桌面端新会话写回原会话所在项目归属，不强行切换当前桌面窗口。
5. **失败安全**：兜底续接提示词已禁用；HANDOFF 不合规、催写未真实发出、草稿占用、已达催写次数上限等情况直接失败且不先停原会话。每个旧会话最多真实催写 2 次、全自动最多重试 3 次，避免无限创建短会话。

每行填写需要监听的**项目绝对路径白名单**；默认仅预演，半自动需要 6 秒内二次确认，全自动需要二次点击开启。候选卡片展示脱敏标题、会话短标识、最近活跃时间、调用/轮次/tokens 与自定义备注名，可在面板直接重试、终止或折叠项目分组。

## 配置项

在面板「阈值与提醒设置」修改，或使用 `magpie plugin options <安装时使用的插件标识>`。

| 配置键 | 默认值 | 说明 |
| --- | --- | --- |
| `monitorProviders` | `["pirten"]` | 监控的供应商 id 列表（多选，至少 1 个）；按真实请求路由采集并合并统计，与脱敏供应商互不影响 |
| `providerId` | `pirten` | 旧版单选配置兼容项，会折算进 `monitorProviders` |
| `targetModel` | `gpt-6.3-astra` | 目标模型 |
| `warnCalls` / `dangerCalls` / `maxCalls` | `85` / `95` / `100` | 请求尝试预警线（85%）/ 紧急线 / 硬上限 |
| `warnTurns` / `dangerTurns` / `maxTurns` | `85` / `95` / `100` | 助手轮数参考预警 / 紧急线 / 硬上限 |
| `warnTokens` / `dangerTokens` / `maxTokens` | `212500` / `240000` / `250000` | 上下文预警线（212.5K 达线必交）/ 紧急参考线 / 参考上限 |
| `autoHandoffTriggerCalls` / `autoHandoffTriggerTokens` | `true` / `true` | 自动交接触发条件：真实请求次数 / 上下文占用，可独立关闭 |
| `minUserTurns` / `minQualifyRounds` | `2` / `15` | 本地完成度参考门槛 |
| `idleRescueMinutes` | `15` | 未达本地计数条件的闲置提醒时间（分钟） |
| `desktopNotifications` / `notificationSound` | `true` / `true` | Windows 原生 Toast 弹窗提醒 / 同时播放两声系统提示音 |
| `autoMergeSubagents` | `true` | 依据明确父会话 ID 自动归并子代理统计；也可手动拆分/归并 |
| `autoHandoffMode` | `preview` | `preview` 仅预演 / `semi` 半自动 / `auto` 全自动（全自动需二次确认） |
| `autoHandoffBackend` / `autoHandoffBackends` | `desktop` / 由前者派生 | 启动方式多选：`desktop` 桌面端 / `orca` Orca / `terminal` Windows Terminal 兜底（不自动催写）；多选时按会话实际来源自动分配 |
| `autoHandoffProjects` | `[]` | 允许监听的**项目绝对路径**白名单数组 |
| `autoHandoffCodexPath` / `autoHandoffOrcaPath` | 空 | 可选路径，留空自动发现 PATH、桌面版/.codex 副本、Orca 安装目录/进程/注册表 |
| `autoHandoffOrcaSurface` | `auto` | Orca 新会话类型：`auto` 跟随原会话 / `chat` 强制聊天 / `terminal` 强制终端 |
| `autoHandoffSessionLabels` | `{}` | 同项目并行会话的自定义备注名映射（仅保存在本机） |
| `pirtenRedactionEnabled` | `true` | 发前敏感凭据脱敏总开关（面板勾选后自动保存） |
| `redactProviders` | `["pirten"]` | 需要发前脱敏的供应商 id 列表（可多选，留空表示都不脱敏） |

> 默认阈值旧值 `70/78/75` 次、`70/78/56` 轮、`220K` 会自动迁移到新规 `85/85/212.5K`；其它显式自定义阈值不会被抬高。

## 发前脱敏与隐私

- 只在请求发往所选供应商前处理**请求副本**；未勾选的供应商原样透传。
- 不折叠历史、不改写会话 ID / 请求头、不注入提醒、不修改 `max_output_tokens`；`/compact` 与含 `compaction` 项的请求原样透传。
- 识别常见凭据格式与键名（含中英文密码/令牌键、Cookie、Session、PIN/验证码、URL 内嵌密码、浏览器存储调用、密码库导出记录、密码 CSV 表头、`.env`/`.netrc`/`.npmrc`/Docker/K8s/AWS/服务账号 JSON/简单 XML 等），保留普通账号名、邮箱、URL 和非敏感设置。
- 只累计检查次数、脱敏次数/处数、今日脱敏次数与最近分类计数；不保存请求正文、脱敏前后内容或差异片段。

## 本地数据与维护

- `data/state.json`：计数、时间、脱敏短标题、重复任务比较指纹与风险事件；不保存完整提示词与源代码。
- `ui/live-state.js`：前端同源实时快照（Git 忽略）。
- `data/auto-handoff-locks.json` / `data/auto-handoff-runs/`：交接锁与单次运行状态，用于防重复和断点恢复；不保存 `HANDOFF.md` 正文。
- `data/notify.log`：桌面通知诊断日志（约 256KB 自动轮转）。
- 历史计数校正（先暂停插件）：

```powershell
node scripts/repair-session-counts.mjs
```

- 多供应商历史污染核对（先暂停插件）：

```powershell
node scripts/repair-provider-scope.mjs pirten
```

桌面提醒排查要点：通知脚本以**非 detached** 方式启动 `powershell.exe`（否则在 Windows 11 上可能 90ms 内静默退出）；Toast 优先使用系统已注册的 Windows PowerShell AUMID；插件启动后会把仍超线会话已消耗的提醒键重新武装一次，同一运行内同一会话只提醒一次。

## 测试

零第三方运行时依赖，使用 Node.js 内置测试运行器：

```powershell
npm test
```

测试覆盖计数、统计投影、交接预警、脱敏、通知、前端投影与自动交接全流程（使用临时目录、合成 Codex rollout、内存假执行器与本地假 app-server；**不会创建真实 Codex 会话或发送真实催写/续接消息**）。

## 已知边界

- 尚未接入 Pirten 官方判卷和采用状态；本地门槛不等同于官方助手轮数公式。
- 后台记忆任务按任务特征识别；隐藏卡片或归并本地统计不改变已发往上游的 session ID。
- 待响应数量表示尚未收到完成回调的请求，不代表客户端正在执行。
- 桌面端新会话依赖官方 `app-server`；不提取或复用桌面版私有命名管道令牌。
- 脱敏基于可识别键名、头部、存储结构与常见 Token 格式，不是通用个人信息识别器，也不解析任意二进制密码库；不要把插件当作公开分享敏感数据前的唯一审计手段。

## 致谢与许可

- 上游项目：[Noah3021/magpie-pirten-monitor](https://github.com/Noah3021/magpie-pirten-monitor)
- 本仓库：[Yjj0333/magpie-pirten-monitor](https://github.com/Yjj0333/magpie-pirten-monitor)
- 许可证：[MIT](./LICENSE)
