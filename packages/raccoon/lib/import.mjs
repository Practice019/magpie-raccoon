// 导入模块：auth.import —— 「从文件导入账号…」（CONTRACT §12.3）。
//
// 宿主在供应商页画那个按钮的**条件就是 auth.import 存在**；同时给 auth.importFrom
// 才有「要选什么文件」的说明（CONTRACT 12-03）。
//
// 签名与返回形状：
//   import(texts, { signal }) → [{ type:"success", access, refresh, expires } | { type:"failed", error }]
// 与正常登录（toSuccessAuth）同形，所以宿主按登录方式保存，本模块**不写** plugin-auth.json（12-16）。

const IMPORT_MOST = 100

const pick = (v) => String(v ?? "").trim()
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v)
const isJWT = (v) => /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(String(v ?? ""))

// 上游 exp 是秒，往这里传的是毫秒（CONTRACT 12-14）。
function expirationOf(value, expMs) {
  const n = typeof value === "string" ? Number(value.trim()) : Number(value)
  if (Number.isFinite(n) && n > 0) return n < 1e12 ? Math.round(n * 1000) : Math.round(n)
  return expMs || 0
}

class ImportError extends Error {}

// 把整份 JSON 摊平成条目（12-12 的形状都认）。
function rowsOf(data) {
  if (Array.isArray(data)) return data
  if (typeof data === "string") return [{ token: data }]
  if (!isObject(data)) throw new ImportError("需要 UTF-8 JSON（对象、数组、version:1 容器、NDJSON）或裸 JWT")
  if (Array.isArray(data.accounts)) {
    if (data.provider !== undefined && pick(data.provider) !== "raccoon") {
      throw new ImportError("容器的 provider 不是 raccoon")
    }
    if (data.version !== undefined && data.version !== 1) throw new ImportError("容器的 version 必须为 1")
    return data.accounts
  }
  return [data]
}

// 一份文件 → 槽位。整份 JSON 优先，失败退 NDJSON；坏行留槽位以便逐条报错（12-13）。
function slotsOf(text) {
  const cleaned = String(text ?? "").replace(/^\uFEFF/, "")
  if (!cleaned.trim()) throw new ImportError("文件是空的")
  try {
    return rowsOf(JSON.parse(cleaned)).map((item) => ({ item }))
  } catch (e) {
    if (e instanceof ImportError) throw e
  }
  const slots = []
  for (const raw of cleaned.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith("#") || line.startsWith("//")) continue
    if (isJWT(line)) { slots.push({ item: { token: line } }); continue }
    try {
      const value = JSON.parse(line)
      if (Array.isArray(value)) for (const item of value) slots.push({ item })
      else slots.push({ item: value })
    } catch {
      slots.push({ error: "这一行不是合法的 JSON 或 JWT" })
    }
  }
  if (!slots.length) throw new ImportError("没从文件里认出账号")
  return slots
}

// 一条原始条目 → access/refresh（不做网络请求：导入不该花钱也不该打上游）。
function credentialsOf(row, jwtExpiryMs) {
  if (isJWT(row)) return { access: row, refresh: row, expires: jwtExpiryMs(row) || 0 }
  if (!isObject(row)) throw new ImportError("每一条都必须是 JSON 对象或 JWT")
  const access = pick(row.token) || pick(row.jwt) || pick(row.access) || pick(row.key)
  const accessToken = access.replace(/^Bearer\s+/i, "")
  if (!isJWT(accessToken)) throw new ImportError("缺少 JWT（token / access 字段）")
  const refresh = pick(row.refresh)
  const refreshToken = refresh.replace(/^Bearer\s+/i, "")
  return {
    access: accessToken,
    refresh: isJWT(refreshToken) ? refreshToken : accessToken,
    expires: expirationOf(row.expires ?? row.expire ?? row.exp, jwtExpiryMs(accessToken)),
  }
}

export const IMPORT_FROM =
  "小浣熊账号 UTF-8 JSON（单对象、数组、version:1 容器、每行一个对象的 NDJSON，或裸 JWT；字段：token/access JWT 必需，expires/refresh 可选）"

export const IMPORT_FROMS = {
  zh: IMPORT_FROM,
  "zh-TW":
    "小浣熊帳號 UTF-8 JSON（單物件、陣列、version:1 容器、每行一個物件的 NDJSON，或裸 JWT；欄位：token/access JWT 必需，expires/refresh 可選）",
  en: "a Raccoon account UTF-8 JSON (a JWT in token/access; object, array, version:1 container or NDJSON; expires and refresh optional)",
}

/**
 * 造 auth.import 钩子。
 *
 * @param {{existing?: () => Set<string>, jwtExpiryMs: (t:string)=>number, log?: any}} opts
 *   existing —— 读 plugin-auth.json 里已有的 raccoon token（只读，用于去重；12-15）
 */
export function makeImportHook(opts = {}) {
  const jwtExpiryMs = opts.jwtExpiryMs
  const log = opts.log ?? console

  return async function importAccounts(texts, { signal } = {}) {
    if (signal?.aborted) return []
    const list = Array.isArray(texts) ? texts.filter((t) => typeof t === "string" && t.trim()) : []
    if (!list.length) return [{ type: "failed", error: "没有可导入的账号文件" }]

    const entries = []
    for (const [fileIndex, text] of list.entries()) {
      const where = `文件 ${fileIndex + 1}`
      let slots
      try {
        slots = slotsOf(text)
      } catch (e) {
        entries.push({ failed: `${where}：${e instanceof ImportError ? e.message : "凭据校验失败"}` })
        continue
      }
      for (const [index, slot] of slots.entries()) {
        const at = `${where} 第 ${index + 1} 条`
        entries.push(slot.error ? { failed: `${at}：${slot.error}` } : { where: at, item: slot.item })
      }
    }

    let existing = new Set()
    try { existing = opts.existing?.() ?? new Set() } catch { /* 去重不是业务本身 */ }

    const batch = new Map()
    const results = []
    let unprocessed = 0

    for (const [i, entry] of entries.entries()) {
      if (signal?.aborted) { unprocessed += entries.length - i; break }
      if (results.length >= IMPORT_MOST) { unprocessed += entries.length - i; break }
      if (entry.failed) { results.push({ type: "failed", error: entry.failed }); continue }
      try {
        const c = credentialsOf(entry.item, jwtExpiryMs)
        if (existing.has(c.access)) throw new ImportError("该账号已存在")
        const seen = batch.get(c.access)
        if (seen) throw new ImportError(`该账号已存在（本批次第 ${seen} 条已导入）`)
        batch.set(c.access, i + 1)
        results.push({ type: "success", access: c.access, refresh: c.refresh, expires: c.expires })
      } catch (e) {
        results.push({
          type: "failed",
          error: `${entry.where}：${e instanceof ImportError ? e.message : "凭据校验失败"}`,
        })
      }
    }

    // 12-11：超出上限必须明说还剩几条，不许静默截断。
    if (unprocessed > 0) {
      results.push({
        type: "failed",
        error:
          `本次共 ${entries.length} 条，已处理 ${results.length} 条；` +
          `还有 ${unprocessed} 条超出单次 ${IMPORT_MOST} 条上限，` +
          `请再次选择同一文件继续导入（已导入的会被自动跳过）`,
      })
    }
    if (!results.length) {
      try { log?.warn?.("raccoon: 导入没有认出任何账号") } catch { /* 日志失败不是业务失败 */ }
      return [{ type: "failed", error: "没从文件里认出账号（需要含 JWT 的 JSON 或裸 JWT）" }]
    }
    return results
  }
}
