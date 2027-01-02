# Marvis 修复版 0.6.1-fix10

更新日期为 2027-01-03。基于 [try2223/magpie-marvis-2api](https://github.com/try2223/magpie-marvis-2api) 的 `6ff9eec2e911` 整理，通过本公开仓库分发，沿用 MIT 许可。

本版针对 403 / 4100406 的端点兼容、号池缓存隔离和错误诊断进行修复。账号登录态、模型权限、额度和服务可用性以腾讯上游的实际响应为准。

## 本版改动

| 项目 | 行为 |
|---|---|
| 首发请求 | `main-auto`、`observation-compress-model` 优先 `/v1/messages`，其他模型默认 chat；始终保留调用方指定模型 |
| 端点兼容 | 仅遇到 403 / 4100406 时，用同一模型和请求体重试 `/v1/messages` 一次 |
| 成功记录 | 按账号、凭据、模型和网关分别记录成功端点，保留 30 分钟，最多 512 项 |
| 号池隔离 | 账号 A 的失败不会直接返回给账号 B，失败结果不进入共享短路缓存 |
| 完整上下文 | 保留全部历史、system 和 developer 消息，移除自动裁剪历史 |
| 原生工具 | 原样转发工具定义和调用历史，移除工具文本桥接及打包改写 |
| 模型保真 | RPC 5104002 保留上游故障，模型选择交给调用方和宿主路由 |
| 显式备用槽位 | 单独列出实验性 `observation-compress-model`，上下文容量未知，不冒充 DeepSeek |
| 流式收尾 | 合法结束帧后缺少 `[DONE]` 时补一次，截断、错误和未完成流不伪造完成 |
| 账号保留 | 升级和服务启动保留已有 OAuth、NAS 和其他供应商账号 |
| 上下文超限 | 对显式输出预算尝试降低一次，仍使用同一个端点并保留输入历史 |
| 登录和计时 | 合入上游 NAS 登录、OAuth 续期、首字计时及路由观测 |

旧版 `0.5.11-fix7` 对 `4100406` 的报错会把原因直接归到设备或出口 IP，并按请求内容共用 60 秒失败缓存。这两个行为已经移除。

## 安装和更新

Magpie 插件添加界面填写公开仓库地址。

```text
https://github.com/gelang520/magpie-marvis-2api-fix
```

命令行新装使用下列命令。

```bash
magpie plugin add github:gelang520/magpie-marvis-2api-fix
```

已安装用户在插件管理中检查更新并重载插件，随后核对版本为 `0.6.1-fix10`。GitHub 源跟踪默认分支的提交。本修复版通过 GitHub 分发，没有发布到上游同名 npm 包。

包名保持 `magpie-marvis-2api`，供应商 ID 保持 `marvis`，原有账号和路由继续使用。

## 插件选项

```json
{
  "endpointMode": "auto",
  "固定QIMEI36": ""
}
```

`endpointMode` 接受以下三个值。

| 值 | 请求方式 |
|---|---|
| `auto` | 已验证的两个显式槽位先 messages，其他模型先 chat；4100406 时同模型重试另一端点，成功后记住端点 |
| `chat` | 固定 `/v1/chat/completions` |
| `messages` | 固定同网关的 `/v1/messages`，使用 OpenAI 形状请求体 |

OAuth 账号可以继续使用原有固定设备配置，优先级为账号文件值、全局文件值、插件选项值。空字符串表示沿用原有获取方式。NAS 账号沿用上游登录方式。

旧的 `first_line_*`、`system_to_user`、`official_system_fallback`、`tools_pack`、`tools_bridge` 和 `qimei_fresh` 开关已经退出请求处理。更新后无需继续调整提示词首句。

## 可用性边界

2027-01-03 使用一个既有 OAuth 账号从开发机实测，未批量切换号池账号。以下是单次或少量验证结果，不代表所有账号和后端永久可用。

| 显式选择的模型 | 本次结果 |
|---|---|
| `deepseek-v4.1-flash-official` | chat 为 403 / 4100406，messages 为 500 / 5104002，未恢复 |
| `deepseek-v4-flash-official` | messages 为 500 / 5104002，未恢复；与带 `4.1` 的槽位不同 |
| `main-auto` | 文本问候、多轮历史标记取回、SSE 正文与结束标记成功；强制指定工具时仍出现 5104002 |
| `observation-compress-model` | 文本、原生工具调用、工具结果回传、SSE 正文成功；一组多轮请求在 8192 输出预算下仍耗尽推理预算而无正文 |

要试备用槽位，调用方必须明确选择 `marvis/main-auto` 或 `marvis/observation-compress-model`；更新不会替换现有 DeepSeek 路由。插件不走网页聊天，不把工具协议改成文本，也不删减历史。

`observation-compress-model` 是实验性内部槽位，不是已确认的 DeepSeek 通道。其上下文上限在目录中用 `0` 表示未知，不能据此承诺 1M。后端仅回报 `server:*` 等路由标识时，具体模型身份同样未知。输出为空且 `finish_reason=length` 表示预算已用尽，并非连接成功就一定得到了回答。

## 错误读法

`endpoint_access_denied` 会列出真实的端点结果，例如 `chat=403/4100406, messages=403/4100406`，同时保留上游原文。这个结果说明当前账号、模型和报文在两个端点都收到 403，进一步归因需要上游权限及请求证据。

若兼容端点对所选模型返回 `5104002`，插件保留该 RPC 故障。上游的 `main-auto` 等内部槽位可能对应其他模型，修复版保持调用方选择，避免自动切换后继续显示原模型名。

上游 5xx 错误统一附加宿主可识别的 `error.message`，保留实际 HTTP 状态、原有 JSON 字段和业务码。`5104002` 标记为 `upstream_rpc_error`，其他 5xx 标记为 `upstream_http_error`，并列出实际经过的端点，避免号池只显示笼统的 `Upstream HTTP 500`。

普通内容过滤响应继续返回 403，登录过期返回 401，额度耗尽返回 429，模型不可用返回 404。上下文容量不足返回 `context_overflow`，并说明输出预算重试结果。

响应头 `x-marvis-endpoint` 标记实际经过的端点，`x-marvis-requested-model` 标记请求槽位，`x-marvis-actual-model` 保留上游报告的实际路由标识。后端给出同模型族别名时，还会通过 `x-marvis-upstream-model` 保留原始值；这些标识本身不是模型身份的独立证明。

## 上下文和输出

插件完整转发输入历史。模型目录中的上下文容量是声明值，单个账号和后端能接收多少输入仍需真实请求验证。

本仓库保留 `8192` 默认输出预算。输出预算与输入历史共用模型容量，该值不会把历史自动截成 8K。调用方可以显式设置 `max_tokens` 或 `max_completion_tokens`，超过实际容量时按错误结果处理。

## 验证

```bash
node --test
node scripts/check.mjs
npm pack --dry-run
```

回归覆盖两个端点切换、账号隔离、凭据轮换、缓存时效与容量、大历史和原生工具保留、RPC 故障模型保真，以及服务真实启动后账号文件保持原样。真实上游结果单独记录在 [CHANGELOG.md](./CHANGELOG.md)。

仓库仅包含源码、测试、文档与示例。账号导出、Cookie、Token、密钥和服务器配置保存在使用者自己的实例中。

## 开发资料

- [CHANGELOG.md](./CHANGELOG.md) 记录版本改动和复测结果。
- [docs/install.md](./docs/install.md) 提供上游安装细节，涉及旧版功能时以本文为准。
- [AGENTS.md](./AGENTS.md) 提供仓库模块与验证入口。
- [NOTICE.md](./NOTICE.md) 和 [THIRD-PARTY.md](./THIRD-PARTY.md) 记录项目来源及第三方归属。
- [LICENSE](./LICENSE) 为 MIT 许可正文。
