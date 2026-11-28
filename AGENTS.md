# AGENTS.md —— 给后续维护者的入口

> 人类请读 [README](./README.md)。本文件只回答两件事：**你在改哪一块、忘了哪一条会静默出错。**

---

## 零、先读这条：不要重启 magpie

`127.0.0.1:3425` 这个网关就是 magpie 进程本身。停它一次，所有模型请求立刻全断。

改完怎么生效：

1. 改代码 → `bun test` 全绿
2. `git commit` + `git push`
3. 在 magpie 插件管理里点「更新」→ 热加载，**不重启**

安装（本地路径优先，因为这是 monorepo 的子包）：

```bash
magpie plugin add /path/to/magpie-raccoon/packages/raccoon
```

⚠ `github:owner/repo#subdir` 这种子目录写法**装不了**（bun 拉 tarball 会 404，GitHub 不支持子目录 tarball）。

---

## 一、目录地图

| 路径 | 负责什么 |
|---|---|
| `packages/raccoon/index.mjs` | 插件入口：`config` / `auth.*` / `provider.models` |
| `packages/raccoon/lib/import.mjs` | `auth.import`：从文件导入账号（卡片上的「从文件导入账号…」） |
| `packages/raccoon/lib/client-prefix*` | 客户端 system 前缀，以及 `alignSystemPrompt` |
| `packages/raccoon/raccoon.test.mjs` | `bun test` 的全部用例 |

---

## 二、会静默出错的坑

| # | 症状 | 判据 |
|---|---|---|
| 1 | 卡片上没有签到行 | `auth` 里缺 `icon` / `maxConcurrency` / `options` —— 缺字段不报错，只是不画 |
| 2 | 自动签到一次都不跑 | `settings.json` 的 `pluginCheckins` 白名单里必须有该 provider |
| 3 | 模型调不通 `400 param model unsupport` | 模型 id 必须**逐字**用上游 `/model_catalog` 返回的（如 `sn-deepseek-v4-1-flash-1017`，少 `-1017` 就 400） |
| 4 | 模型列表像是写死的 | 上游有实时目录时**以上游为准**，不 merge 兜底表；兜底必须打 `Symbol.for("magpie.fellBack")` |
| 4 | 上下文被截断 | 上游目录不给 `context_window`，不要 `|| 200000` 猜 |

---

## 三、测试

```bash
cd packages/raccoon && bun test ./raccoon.test.mjs
```

测试**不连真实网络**：出网一律经 `doFetch`（工厂可传 `fetchImpl` 注入）。

---

## 四、交付

推 tag 后在 magpie 插件管理点「更新」。**不重启 magpie。**
