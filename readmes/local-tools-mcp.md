# local-tools-mcp

本机工具集 MCP 服务器，打包为 magpie 插件。提供 **25 个本机工具**：shell 命令、代码执行、文件读写编辑、后台进程、桌面工具与系统信息。

```
隧道端（OpenAI tunnel-client，出站，无需入站端口）
        │  stdio
        ▼
runtime/server.py  ──  tcmcp/
                       ├─ shell / code / procs   命令与代码执行
                       ├─ files                  文件读写编辑/搜索/图片
                       ├─ gui                    截图、鼠标、键盘、窗口、剪贴板
                       └─ system                 系统信息、等待
```

`tunnel-client` 只是出站传输，MCP 服务器本身与任何对话产品无关；也可直接 `python runtime/server.py` 作为普通 stdio MCP 服务器使用。

## 安装与配置

在 magpie 插件页搜索 `local-tools-mcp` 安装，打开侧边栏配置页：

1. 在 [Tunnels 管理页](https://platform.openai.com/settings/organization/tunnels) 创建隧道，复制 `tunnel_...` ID。
2. 在 [Runtime API Keys 页](https://platform.openai.com/settings/organization/api-keys) 创建密钥（Tunnels Read + Use）。
3. 填入两项凭据，点「连接状态」右侧的「启动隧道」开关。

首次启动会自动：下载官方 `tunnel-client`，在本机创建独立 Python 虚拟环境并安装 `requirements.txt`（`mcp`、`pyautogui`、`pillow`、`pyperclip`），随后生成 tunnel profile 并运行。所有状态、错误与最近 30 行隧道日志都显示在侧边栏，不另开控制页。

## 工具清单（25 个）

| 域 | 工具 |
|---|---|
| 执行（6） | `run_command`, `start_process`, `process_output`, `stop_process`, `list_processes`, `run_code` |
| 文件（10） | `read_file`, `write_file`, `edit_file`, `list_directory`, `search_files`, `file_info`, `copy_path`, `move_path`, `delete_path`, `read_image` |
| 桌面（7） | `screenshot`, `screen_info`, `mouse`, `type_text`, `press_keys`, `window`, `clipboard` |
| 系统（2） | `system_info`, `wait` |

`delete_path` 默认 `dry_run=true`，确认后移入回收目录。

## 插件选项（`magpie.options`）

| 字段 | 说明 |
|---|---|
| `tunnelId` / `openaiApiKey` | 隧道 ID 与 Runtime API Key（启动时注入 `CONTROL_PLANE_TUNNEL_ID` / `CONTROL_PLANE_API_KEY`） |
| `bridgeStatus` / `bridgeProbeNonce` | 只读：每 5 秒发布的运行时与隧道状态、日志；「重新检测」通过 nonce 触发即时探测 |
| `bridgeControlAction` / `bridgeControlNonce` / `bridgeControlResult` | 只读：侧边栏启停开关通过 nonce 通知后台服务执行，并回写结果 |
| `port` | 插件后台存活探针端口，默认 `3450`（冲突时自动顺延） |
| `autoStart` | 插件加载时自动启动隧道 |
| `clientPath` / `pythonPath` | 可选：手动指定 `tunnel-client` 与 Python 3.10+ 路径 |
| `profile` / `controlPlaneBaseUrl` | tunnel-client profile 名与控制面地址 |
| `readOnly` / `allowShell` / `allowGui` / `strictWorkspace` | 工具策略，映射为 `TCMCP_*` 环境变量 |
| `workspaceRoot` | 默认工作区根目录与沙箱锚点 |
| `defaultTimeout` / `maxTimeout` / `webPort` / `logLevel` | 执行超时、内嵌活动面板端口（默认 `0` 关闭）、日志级别 |

密钥保存在 magpie `plugins.json` 中本插件条目的 `options` 内，仅回显末 4 位。不要把含密钥的配置分享给他人。

## 本地开发

```bash
npm test          # 单元测试
python runtime/server.py --selftest   # Python 端 25 工具自检
```

## 目录

```
index.mjs              magpie 插件入口（无 tool hook，不注册额外的 magpie MCP 服务器）
runtime/server.py      25 工具 stdio MCP 入口
runtime/tcmcp/         Python 工具实现
runtime/requirements.txt
src/config.mjs         选项读写、命令构造、TCMCP_* 策略、启动校验
src/python-runtime.mjs 系统 Python 发现、venv 创建与依赖安装
src/tunnel.mjs         tunnel-client 下载、profile 生成、启停与日志
src/service.mjs        后台存活探针、状态发布与 nonce 启停
page/index.html        magpie 侧边栏配置页
page/app.js            读写插件选项、表单校验、启停与日志展示
```
