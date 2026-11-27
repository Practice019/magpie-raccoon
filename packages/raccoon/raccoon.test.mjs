import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { RaccoonAuthPlugin, _internal } from "./index.mjs"

function fakeJwt(claims) {
  const h = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")
  const p = Buffer.from(JSON.stringify(claims)).toString("base64url")
  return `${h}.${p}.sig`
}

let server = null
let tempDir = null
let topDir = null

// No test may reach the real network: a test that starts no server points at a
// port nothing listens on.
// (accountPhoneOf reads user_info; pointing at the real site made the suite
// depend on the network — review #486, point 1.)
beforeEach(() => {
  process.env.RACCOON_MAIN_SITE_URL = "http://127.0.0.1:9"
  // the top balance a past host saw is kept on disk: never the real ~/.config
  topDir = mkdtempSync(join(tmpdir(), "raccoon-top-"))
  process.env.RACCOON_TOP_BALANCE_FILE = join(topDir, "raccoon-top-balance.json")
})

afterEach(() => {
  server?.stop(true)
  server = null
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true })
    tempDir = null
  }
  delete process.env.RACCOON_MAIN_SITE_URL
  delete process.env.RACCOON_BOX_AGENT_CONFIG_DIR
  delete process.env.RACCOON_TOP_BALANCE_FILE
  if (topDir) rmSync(topDir, { recursive: true, force: true })
  topDir = null
  _internal.topBalance.clear()
  _internal.renewed.clear()
  _internal.renewing.clear()
})

function startServer(routes) {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const u = new URL(req.url)
      const key = `${req.method} ${u.pathname}`
      const handler = routes[key] || routes[u.pathname]
      if (!handler) return new Response(JSON.stringify({ code: 404, message: "not found" }), { status: 404 })
      return handler(req, u)
    },
  })
  process.env.RACCOON_MAIN_SITE_URL = `http://127.0.0.1:${server.port}`
  return server
}

test("decodes JWT claims and converts hex user id to decimal", () => {
  const tok = fakeJwt({ iss: "74350b", name: "RaccoonMason", exp: 1800000000 })
  const claims = _internal.decodeJwtClaims("Bearer " + tok)
  expect(_internal.extractUserId(claims)).toBe("7615755")
  expect(_internal.extractDisplayName(claims)).toBe("RaccoonMason")
  expect(_internal.jwtExpiryMs(tok)).toBe(1800000000 * 1000)
})

test("parses model_catalog entries with effective multiplier and limited_free", () => {
  const models = _internal.parseCatalog({
    code: 0,
    data: {
      categories: [
        {
          type: "chat",
          models: [
            {
              name: "raccoon-8c4485",
              description: "Raccoon-Work",
              tags: ["general", "code", "vision", "reasoning"],
              params: { context_window: 1000000, max_tokens: 100000 },
              billing_multiplier: 1,
              billing_effective_multiplier: 1,
            },
            {
              name: "sn-sensenova-6-8-flash",
              description: "SenseNova-6.8-Flash",
              tags: ["general", "vision", "fast"],
              params: { context_window: 256000, max_tokens: 63999 },
              billing_multiplier: 0.5,
              billing_effective_multiplier: 0,
              billing_status: "limited_free",
            },
          ],
        },
      ],
    },
  })
  expect(models.find((m) => m.id === "raccoon-8c4485")).toMatchObject({
    id: "raccoon-8c4485",
    name: "Raccoon-Work",
    context: 1000000,
    output: 100000,
    images: true,
    free: false,
    rate: 1,
  })
  expect(models.find((m) => m.id === "sn-sensenova-6-8-flash")).toMatchObject({
    id: "sn-sensenova-6-8-flash",
    name: "SenseNova-6.8-Flash",
    images: true,
    free: true,
    rate: 0,
    rateWas: 0.5,
  })
})

// The vendor reports capabilities through tags and sends no context window at
// all; a deepseek-v4.1-flash request died with "param model unsupport" because
// the defaults asked for the id without the vendor's -1017 suffix.
test("a catalog entry with no window keeps the model it knows and the vendor's usual one", () => {
  const ms = _internal.parseCatalog({
    data: { categories: [{ models: [
      { name: "sn-deepseek-v4-1-flash-1017", description: "DeepSeek-V4.1-Flash-1017", tags: ["reasoning", "vision"], billing_multiplier: 0.25, billing_effective_multiplier: 0.25 },
      { name: "sn-brand-new", description: "Brand-New", tags: ["code"], billing_multiplier: 1 },
    ] }] },
  })
  expect(ms.find((m) => m.id === "sn-deepseek-v4-1-flash-1017")).toMatchObject({
    context: 1_000_000, output: 100_000, images: true, rate: 0.25, free: false,
  })
  expect(ms.find((m) => m.id === "sn-brand-new")).toMatchObject({ context: 1_000_000, images: false })
})

test("the defaults ask the vendor by the names it lists", () => {
  const ids = _internal.FALLBACK_MODELS.map((m) => m.id)
  expect(ids).toContain("sn-deepseek-v4-1-flash-1017")
  expect(ids).toContain("sn-kimi-k3-1-pro")
  expect(ids).toContain("raccoon-090dd3")
  expect(ids).toContain("sn-qwen4-max")
  expect(ids).not.toContain("sn-deepseek-v4-1-flash")
  expect(ids).not.toContain("sn-kimi-k3")
})

test("parses callback URL and direct tokens", () => {
  expect(_internal.parseCallbackInput("office-raccoon://auth/callback?code=abc123&state=s1", "s1")).toEqual({
    code: "abc123",
  })
  expect(() => _internal.parseCallbackInput("office-raccoon://auth/callback?code=abc123&state=wrong", "s1")).toThrow()
  const tok = fakeJwt({ iss: "74350b", exp: 1800000000 })
  expect(_internal.parseCallbackInput(tok, "s1")).toEqual({
    direct: { access: tok, refresh: "" },
  })
})

test("rewrites SSE chunk model name and normalizes CRLF endings", async () => {
  const body = 'data: {"id":"1","model":"internal-raccoon","choices":[{"delta":{"content":"hi"}}]}\r\n\r\ndata: [DONE]\r\n\r\n'
  const orig = new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  })
  const rewritten = await _internal.rewriteSseModel(orig, "sn-glm-5-3", "kept")
  expect(rewritten.headers.get("x-magpie-sign-in")).toBe("kept")
  const text = await rewritten.text()
  expect(text).toContain('"model":"sn-glm-5-3"')
  expect(text).not.toContain("\r")
  expect(text).toContain("data: [DONE]")
})

test("refresh 400 params_invalid_error marks signIn expired and uses details", async () => {
  startServer({
    "POST /api/web/auth/v1/refresh": () =>
      new Response(
        JSON.stringify({
          code: 100002,
          message: "params_invalid_error",
          details: "refresh token is invalid or expired",
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      ),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const staleTok = fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) - 10 })
  const u = await hooks.auth.usage(async () => ({
    type: "oauth",
    access: staleTok,
    refresh: "bad-rt",
    expires: Date.now() - 10_000,
  }))
  expect(u.signIn).toBe("expired")
  expect(u.error).toContain("refresh token is invalid or expired")
})

test("desktop sign-in is read-only and never writes or refreshes auth.json", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  const authFile = join(tempDir, "auth.json")
  const staleTok = fakeJwt({ iss: "74350b", name: "DeskUser", exp: Math.floor(Date.now() / 1000) - 10 })
  const originalContent = JSON.stringify({ access_token: staleTok, refresh_token: "D1" }, null, 2)
  writeFileSync(authFile, originalContent)

  let refreshCalled = false
  startServer({
    "POST /api/web/auth/v1/refresh": () => {
      refreshCalled = true
      return Response.json({ code: 0, data: { access_token: "x", refresh_token: "D2" } })
    },
  })

  // a seat with no token of its own, as one added before the seat's own
  // token was saved: the app's stale account is read, never written
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const res = await hooks.auth.usage(async () => ({ type: "oauth", source: "desktop" }))
  expect(refreshCalled).toBe(false)
  expect(res.signIn).toBe("expired")
  expect(await Bun.file(authFile).text()).toBe(originalContent)
})

test("a desktop seat is named by its phone, not by the app's `name`", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  writeFileSync(join(tempDir, "auth.json"), JSON.stringify({
    access_token: fakeJwt({ iss: "74350b", name: "raccoon-pu-01a1365c", exp: Math.floor(Date.now() / 1000) + 3600 }),
    refresh_token: "D1",
  }))
  startServer({
    "/api/web/auth/v1/user_info": () => Response.json({ code: 0, data: { phone: "13800138000", name: "RaccoonBenjamin" } }),
  })

  const hooks = await RaccoonAuthPlugin({ client: {} })
  const method = hooks.auth.methods.find((m) => m.label?.includes("desktop") || m.label?.includes("桌面"))
  const flow = await method.authorize()
  const res = await flow.callback()
  expect(res.type).toBe("success")
  // accountId stays main's computation (the app's name); the phone is a record field
  expect(res.accountId).toBe("raccoon-pu-01a1365c")
  expect(res.phone).toBe("138****8000")
  expect(res.cardName).toBe("138****8000")
  expect(res.uid).toBeTruthy()
})

// Where Raccoon desktop 1.1.3 keeps auth.json, read from its app.asar:
// clientProfile.ts puts the box-agent home at <profile>/agent, the profile at
// app.getPath("appData")/office-raccoon on macOS and at ~/.office-raccoon on
// Windows; older installs keep ~/.box-agent/config/auth.json.
test("desktop auth.json candidates follow each OS's profile layout", () => {
  const home = "/h"
  expect(_internal.desktopAuthCandidates(home, "darwin", {})).toEqual([
    join(home, "Library", "Application Support", "office-raccoon", "agent", "config", "auth.json"),
    join(home, ".box-agent", "config", "auth.json"),
  ])
  expect(_internal.desktopAuthCandidates(home, "win32", {})).toEqual([
    join(home, ".office-raccoon", "agent", "config", "auth.json"),
    join(home, "AppData", "Roaming", "office-raccoon", "agent", "config", "auth.json"),
    join(home, ".box-agent", "config", "auth.json"),
  ])
  expect(_internal.desktopAuthCandidates(home, "win32", { APPDATA: "/ad" })[1]).toBe(
    join("/ad", "office-raccoon", "agent", "config", "auth.json"),
  )
  expect(_internal.desktopAuthCandidates(home, "linux", {})).toEqual([
    join(home, ".config", "office-raccoon", "agent", "config", "auth.json"),
    join(home, ".box-agent", "config", "auth.json"),
  ])
  expect(_internal.desktopAuthCandidates(home, "darwin", { BOX_AGENT_CONFIG_DIR: "/custom" })).toEqual([
    join("/custom", "auth.json"),
  ])
})

test("desktop auth.json is found at both the current and the legacy layout", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-home-"))
  const tok = fakeJwt({ iss: "74350b", name: "DeskUser", exp: Math.floor(Date.now() / 1000) + 3600 })
  const body = JSON.stringify({ access_token: tok, office_identity: "personal" })
  const candidates = _internal.desktopAuthCandidates(tempDir, "darwin", {})
  const [current, legacy] = candidates

  expect(_internal.desktopAuthPath(candidates)).toBe(current) // neither: the first, read as signed out

  // the box-agent build keeps the file here
  mkdirSync(dirname(legacy), { recursive: true })
  writeFileSync(legacy, body)
  expect(_internal.desktopAuthPath(candidates)).toBe(legacy)

  // the profile build writes here instead; it wins when both exist
  mkdirSync(dirname(current), { recursive: true })
  writeFileSync(current, body)
  expect(_internal.desktopAuthPath(candidates)).toBe(current)

  // and the sign-in reads it, through the env override this file's other
  // desktop tests use (Bun's homedir() can't be moved after start)
  const prev = process.env.RACCOON_BOX_AGENT_CONFIG_DIR
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = dirname(current)
  try {
    const hooks = await RaccoonAuthPlugin({ client: {} })
    const method = hooks.auth.methods.find((m) => m.label.includes("桌面端"))
    const res = await (await method.authorize()).callback()
    expect(res.type).toBe("success")
    expect(res.access).toBe(tok)
  } finally {
    if (prev === undefined) delete process.env.RACCOON_BOX_AGENT_CONFIG_DIR
    else process.env.RACCOON_BOX_AGENT_CONFIG_DIR = prev
  }
})

test("usage does not invent 300/9000 floors when bills do not cover balance", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/points/v1/balance": () =>
      Response.json({
        code: 0,
        data: { available_points: 500, daily_points: 0, reward_points: 500, monthly_points: 0, topup_points: 0 },
      }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({
    type: "oauth",
    access: validTok,
    refresh: "rt1",
    expires: Date.now() + 3600_000,
  }))
  expect(u.balance).toBe("500 credits")
  expect(u.windows).toEqual([])
})

test("the name usage puts on the card is the phone, not the JWT's name (review #486)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "RaccoonBenjamin", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/points/v1/balance": () =>
      Response.json({
        code: 0,
        data: { available_points: 500, daily_points: 0, reward_points: 500, monthly_points: 0, topup_points: 0 },
      }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  // magpie shows usage's user as the card's name; the JWT's name is on the
  // record too, and the phone must win
  const u = await hooks.auth.usage(async () => ({
    type: "oauth",
    access: validTok,
    refresh: "rt1",
    expires: Date.now() + 3600_000,
    accountId: "Raccoon-7615755",
    phone: "138****8000",
    cardName: "138****8000",
    name: "RaccoonBenjamin",
  }))
  expect(u.user).toBe("138****8000")
})

test("usage reports Credits window when unexpired bills account for total granted", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/points/v1/balance": () =>
      Response.json({
        code: 0,
        data: { available_points: 9519, daily_points: 519, reward_points: 9000, monthly_points: 0, topup_points: 0 },
      }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({
        code: 0,
        data: {
          items: [
            { bill_id: "b1", biz_type: "daily_grant", points: 300, expire_at: "2029-10-18T23:59:59+08:00" },
            { bill_id: "b2", biz_type: "daily_grant", points: 300, expire_at: "2029-10-17T23:59:59+08:00" },
            { bill_id: "b3", biz_type: "reward_grant", points: 9000 },
          ],
        },
      }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({
    type: "oauth",
    access: validTok,
    refresh: "rt1",
    expires: Date.now() + 3600_000,
  }))
  expect(u.balance).toBeUndefined()
  // the daily pool (daily_points: 519) is reported on its own line first,
  // the aggregate beside it, display-only
  expect(u.windows.length).toBe(2)
  expect(u.windows[0]).toMatchObject({
    name: "额度 · 每日积分池",
    amount: 1581,
    limit: 2100,
    display: "1581 / 2100",
    unit: "credits",
    runsOutAt: "2029-10-17T15:59:59.000Z",
    runsOut: 300,
  })
  expect(u.windows[1]).toMatchObject({
    name: "额度 · 积分余额",
    amount: 81,
    limit: 9600,
    display: "81 / 9600",
    unit: "credits",
    aside: true,
    runsOutAt: "2029-10-17T15:59:59.000Z",
    runsOut: 300,
  })
})

test("usage asks for income bills so a busy account keeps its Credits window", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  // A page holds the newest 100 rows: 1200 spends push every grant out of it
  const spends = []
  for (let i = 0; i < 1200; i++) spends.push({ bill_id: `s${i}`, biz_type: "consume", points: -1 })
  const grants = [
    { bill_id: "g1", biz_type: "daily_grant", points: 300, expire_at: "2029-10-24T23:59:59+08:00" },
    { bill_id: "g2", biz_type: "reward_grant", points: 3000 },
    { bill_id: "g3", biz_type: "reward_grant", points: 3000 },
  ]
  const asked = []
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 5100 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": (req, u) => {
      const type = u.searchParams.get("type")
      const limit = Number(u.searchParams.get("paging.limit"))
      asked.push({ type, limit })
      return Response.json({ code: 0, data: { items: type === "income" ? grants : spends.slice(0, limit) } })
    },
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.balance).toBeUndefined()
  expect(u.windows[0]).toMatchObject({ name: "额度 · 积分余额", amount: 1200, limit: 6300, display: "1200 / 6300" })
  expect(asked).toEqual([{ type: "income", limit: 200 }])
})

test("the daily pool reads used / limit like the aggregate, and a swept-late grant shows in it", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const now = Date.now()
  startServer({
    // daily_points (1,956) also holds remainders of grants past expire_at
    // that the vendor has not swept yet; the bills only know about the live ones
    "GET /api/web/points/v1/balance": () =>
      Response.json({
        code: 0,
        data: { available_points: 9500, daily_points: 1956, reward_points: 9000, monthly_points: 0, topup_points: 0 },
      }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({
        code: 0,
        data: {
          items: [
            { bill_id: "d2", biz_type: "daily_grant", points: 300, expire_at: iso(now + day) },
            { bill_id: "d1", biz_type: "daily_grant", points: 300, expire_at: iso(now - day) },
            { bill_id: "r1", biz_type: "reward_grant", points: 9000 },
          ],
        },
      }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  // remaining 1,956 of 2,100: 144 used, same direction as the Credits line
  expect(u.windows[0]).toMatchObject({
    name: "额度 · 每日积分池",
    amount: 144,
    limit: 2100,
    display: "144 / 2100",
    unit: "credits",
    runsOutAt: new Date(Date.parse(iso(now + day))).toISOString(),
    runsOut: 300,
  })
})

test("a daily_points over 2,100 raises the pool's limit instead of reading negative", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    // a vendor granting 500/day (2,500 after 5 days) would break a hard 2,100
    "GET /api/web/points/v1/balance": () =>
      Response.json({
        code: 0,
        data: { available_points: 9500, daily_points: 2500, reward_points: 9000, monthly_points: 0, topup_points: 0 },
      }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({
        code: 0,
        data: {
          items: [
            { bill_id: "d1", biz_type: "daily_grant", points: 500, expire_at: iso(Date.now() + day) },
            { bill_id: "r1", biz_type: "reward_grant", points: 9000 },
          ],
        },
      }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.windows[0]).toMatchObject({
    name: "额度 · 每日积分池",
    amount: 0,
    limit: 2500,
    display: "0 / 2500",
  })
})

test("no daily_points in the balance keeps the card as it was (Credits only, no aside)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 9519 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({
        code: 0,
        data: { items: [{ bill_id: "r1", biz_type: "reward_grant", points: 9600 }] },
      }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.windows.length).toBe(1)
  expect(u.windows[0]).toMatchObject({ name: "额度 · 积分余额", amount: 81, limit: 9600 })
  expect(u.windows[0].aside).toBeUndefined()
})

test("usage falls back to paged bills when the vendor refuses type=income (plugins #223)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  // newest first, as the endpoint answers: 1200 spends, then the grants
  const items = []
  for (let i = 0; i < 1200; i++) items.push({ bill_id: `s${i}`, biz_type: "consume", points: -1 })
  items.push({ bill_id: "g1", biz_type: "daily_grant", points: 300, expire_at: "2029-10-24T23:59:59+08:00" })
  items.push({ bill_id: "g2", biz_type: "reward_grant", points: 3000 })
  items.push({ bill_id: "g3", biz_type: "reward_grant", points: 3000 })
  const asked = []
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 5100 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": (req, u) => {
      if (u.searchParams.get("type")) {
        return new Response(JSON.stringify({ code: 100002, message: "params_invalid_error" }), { status: 400 })
      }
      // offset is ignored and total is always 0, as plugins #223 found
      const limit = Number(u.searchParams.get("paging.limit"))
      asked.push(limit)
      return Response.json({ code: 0, data: { items: items.slice(0, limit), paging: { offset: 0, limit, total: 0 } } })
    },
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.balance).toBeUndefined()
  expect(u.windows[0]).toMatchObject({ name: "额度 · 积分余额", amount: 1200, limit: 6300, display: "1200 / 6300" })
  expect(asked).toEqual([1000, 5000])
})

// plugins #520: balance and entitlement_info answer 403 to every account,
// the vendor's own web page too; setting_info still carries the balance.
function forbidden() {
  return new Response(JSON.stringify({ code: 403, message: "Forbidden" }), { status: 403 })
}

test("usage reads the balance from setting_info when balance answers 403 (plugins #520)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/points/v1/balance": forbidden,
    "GET /api/web/auth/v1/entitlement_info": forbidden,
    "GET /api/web/office/v3/setting_info": () => Response.json({ code: 0, message: "success", data: { available_points: 9599 } }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.error).toBeUndefined()
  expect(u.balance).toBe("9599 credits")
  // entitlement_info was not read, so the plan is not known to be Free
  expect(u.plan).toBeUndefined()
})

test("setting_info's balance fills the Credits window the bills account for (plugins #520)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/points/v1/balance": forbidden,
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: { office: { pro_enable: false } } }),
    "GET /api/web/office/v3/setting_info": () => Response.json({ code: 0, data: { available_points: 9519 } }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({ code: 0, data: { items: [{ bill_id: "b1", biz_type: "reward_grant", points: 9600 }] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.plan).toBe("Free")
  // the fallback path has no daily_points: Credits stays the only window and
  // keeps its routing weight (no aside)
  expect(u.windows.length).toBe(1)
  expect(u.windows[0]).toMatchObject({ name: "额度 · 积分余额", amount: 81, limit: 9600 })
  expect(u.windows[0].aside).toBeUndefined()
})

// The balance in plugins #936's screenshot (9,623 credits) is more than the
// grants not yet past their expire_at: the vendor takes an expired grant's
// remainder some time after expire_at, so the newest expired grant is still in it.
const iso = (ms) => new Date(ms).toISOString().replace("Z", "+00:00")
const day = 86_400_000

test("a grant past expire_at the balance still holds keeps the Credits window (plugins #936)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const now = Date.now()
  startServer({
    "GET /api/web/points/v1/balance": forbidden,
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: { office: { pro_enable: false } } }),
    "GET /api/web/office/v3/setting_info": () => Response.json({ code: 0, data: { available_points: 9623 } }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({
        code: 0,
        data: {
          items: [
            { bill_id: "d4", biz_type: "daily_grant", points: 300, expire_at: iso(now + 5 * day) },
            { bill_id: "d3", biz_type: "daily_grant", points: 300, expire_at: iso(now + 4 * day) },
            { bill_id: "d2", biz_type: "daily_grant", points: 300, expire_at: iso(now - 3_600_000) },
            { bill_id: "d1", biz_type: "daily_grant", points: 300, expire_at: iso(now - 2 * day) },
            { bill_id: "r1", biz_type: "reward_grant", points: 9000 },
          ],
        },
      }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.balance).toBeUndefined()
  // d2 (expired an hour ago) is counted back; d1 is not needed and stays out
  expect(u.windows[0]).toMatchObject({
    name: "额度 · 积分余额",
    amount: 277,
    limit: 9900,
    display: "277 / 9900",
    runsOutAt: new Date(Date.parse(iso(now + 4 * day))).toISOString(),
    runsOut: 300,
  })
})

test("expired grants that cannot make up the balance leave it balance-only (plugins #936)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const now = Date.now()
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 5270 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({
        code: 0,
        data: {
          items: [
            { bill_id: "d2", biz_type: "daily_grant", points: 300, expire_at: iso(now + day) },
            { bill_id: "d1", biz_type: "daily_grant", points: 300, expire_at: iso(now - day) },
          ],
        },
      }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.balance).toBe("5270 credits")
  expect(u.windows).toEqual([])
})

// plugins #936's second reply: the reporter's income bills, as pasted
// (three grants with no expire_at, none expired), sum to 9,600 while the
// balance is 9,623.
test("a balance a little over every listed grant keeps the Credits window (plugins #936)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/points/v1/balance": forbidden,
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: { office: { pro_enable: false } } }),
    "GET /api/web/office/v3/setting_info": () => Response.json({ code: 0, data: { available_points: 9623 } }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({
        code: 0,
        message: "success",
        data: {
          items: [
            { biz_id: "19966029", points: 3000 },
            { biz_id: "19692994", points: 300, expire_at: "2099-11-15T23:59:59+08:00" },
            { biz_id: "19659600", points: 3000 },
            { biz_id: "19659491", points: 300, expire_at: "2099-11-14T23:59:59+08:00" },
            { biz_id: "activity:1", points: 3000 },
          ],
          has_more: false,
          next_cursor: "",
        },
      }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.balance).toBeUndefined()
  expect(u.windows[0]).toMatchObject({ name: "额度 · 积分余额", amount: 0, limit: 9623, display: "0 / 9623", runsOut: 300 })
})

// plugins #1030: the same reporter's income bills, as pasted (six grants,
// 9,900), under a balance of 9,965 and then 9,964 after one call. What was
// spent is counted from the highest balance seen; a new grant starts over.
test("spending under a balance over every grant counts as used (plugins #1030)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  let avail = 9965
  const grants = [
    { bill_id: "g6", biz_type: "daily_grant", points: 300, expire_at: "2099-11-17T23:59:59+08:00" },
    { bill_id: "g5", biz_type: "reward_grant", points: 3000 },
    { bill_id: "g4", biz_type: "daily_grant", points: 300, expire_at: "2099-11-15T23:59:59+08:00" },
    { bill_id: "g3", biz_type: "reward_grant", points: 3000 },
    { bill_id: "g2", biz_type: "daily_grant", points: 300, expire_at: "2099-11-14T23:59:59+08:00" },
    { bill_id: "g1", biz_type: "reward_grant", points: 3000 },
  ]
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: avail } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: grants } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const read = () =>
    hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000, accountId: "Raccoon-1030" }))
  expect((await read()).windows[0]).toMatchObject({ amount: 0, limit: 9965, display: "0 / 9965" })
  avail = 9964
  expect((await read()).windows[0]).toMatchObject({ amount: 1, limit: 9965, display: "1 / 9965" })
  avail = 9940
  expect((await read()).windows[0]).toMatchObject({ amount: 25, limit: 9965, display: "25 / 9965" })
  // another account with the same grants is counted on its own
  const other = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000, accountId: "Raccoon-other" }))
  expect(other.windows[0]).toMatchObject({ amount: 0, limit: 9940 })
  // the next day's grant starts the count again
  grants.unshift({ bill_id: "g7", biz_type: "daily_grant", points: 300, expire_at: "2099-11-18T23:59:59+08:00" })
  avail = 10240
  expect((await read()).windows[0]).toMatchObject({ amount: 0, limit: 10240 })
})

// plugins #1182: what was spent read 0 again after every restart, since the
// highest balance seen was kept in memory only.
test("what was spent survives a restart (plugins #1182)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  let avail = 9965
  const grants = [
    { bill_id: "g2", biz_type: "daily_grant", points: 300, expire_at: "2099-11-17T23:59:59+08:00" },
    { bill_id: "g1", biz_type: "reward_grant", points: 9600 },
  ]
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: avail } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: grants } }),
  })
  const read = async (accountId = "Raccoon-1182") => {
    const hooks = await RaccoonAuthPlugin({ client: {} })
    return hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000, accountId }))
  }
  expect((await read()).windows[0]).toMatchObject({ amount: 0, limit: 9965 })
  avail = 9940
  expect((await read()).windows[0]).toMatchObject({ amount: 25, limit: 9965 })
  _internal.topBalance.clear() // the host restarts
  expect((await read()).windows[0]).toMatchObject({ amount: 25, limit: 9965, display: "25 / 9965" })
  // another account is still counted on its own
  expect((await read("Raccoon-other")).windows[0]).toMatchObject({ amount: 0, limit: 9940 })
  // a new grant starts the count again, on disk too
  grants.unshift({ bill_id: "g3", biz_type: "daily_grant", points: 300, expire_at: "2099-11-18T23:59:59+08:00" })
  avail = 10240
  expect((await read()).windows[0]).toMatchObject({ amount: 0, limit: 10240 })
  avail = 10230
  _internal.topBalance.clear()
  expect((await read()).windows[0]).toMatchObject({ amount: 10, limit: 10240 })
})

test("an unreadable top-balance file starts from the balance read (plugins #1182)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  writeFileSync(process.env.RACCOON_TOP_BALANCE_FILE, "{not json")
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 9965 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({ code: 0, data: { items: [{ bill_id: "g1", biz_type: "reward_grant", points: 9900 }] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000, accountId: "A" }))
  expect(u.windows[0]).toMatchObject({ amount: 0, limit: 9965 })
})

test("a readable balance asks setting_info nothing (plugins #520)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  let asked = 0
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 500 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/office/v3/setting_info": () => {
      asked++
      return Response.json({ code: 0, data: { available_points: 1 } })
    },
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.balance).toBe("500 credits")
  expect(asked).toBe(0)
})

test("with neither balance read, usage says the error, not 0 credits (plugins #520)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/points/v1/balance": forbidden,
    "GET /api/web/auth/v1/entitlement_info": forbidden,
    "GET /api/web/office/v3/setting_info": () => Response.json({ code: 0, data: { theme: "light" } }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.balance).toBeUndefined()
  expect(u.error).toBe("Forbidden")
  expect(u.signIn).toBe("kept")
})

test("an expired balance read is a sign-in to renew, not a setting_info read (plugins #520)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  let asked = 0
  startServer({
    "GET /api/web/points/v1/balance": () => new Response("unauthorized", { status: 401 }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/office/v3/setting_info": () => {
      asked++
      return Response.json({ code: 0, data: { available_points: 1 } })
    },
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  // a record with no refresh token is not renewed, so the expiry comes back as said
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, expires: Date.now() + 3600_000 }))
  expect(u.signIn).toBe("expired")
  expect(asked).toBe(0)
})

test("checkin preserves renewed tokens, claims once, and returns done on second call", async () => {
  const staleTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) - 5 })
  const freshTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const today = _internal.beijingTodayKey()
  const billItems = []

  startServer({
    "POST /api/web/auth/v1/refresh": () =>
      Response.json({ code: 0, data: { access_token: freshTok, refresh_token: "C2" } }),
    "GET /api/web/office/v3/setting_info": () => {
      if (!billItems.some((b) => b.bill_id === "daily-1")) {
        billItems.push({
          bill_id: "daily-1",
          biz_type: "daily_grant",
          event_name: "每日积分发放",
          points: 300,
          created_at: `${today}T08:00:00+08:00`,
        })
      }
      return Response.json({ code: 0, data: {} })
    },
    "POST /api/web/desktop/v1/login/points/grant": () =>
      Response.json({ code: 0, data: { granted: false } }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({ code: 0, data: { items: billItems } }),
  })

  const saves = []
  let stored = {
    type: "oauth",
    access: staleTok,
    refresh: "C1",
    expires: Date.now() - 5000,
  }
  const client = {
    auth: {
      set: async ({ body }) => {
        saves.push(body)
        stored = body
      },
    },
  }
  const hooks = await RaccoonAuthPlugin({ client })

  const r1 = await hooks.auth.checkin(async () => stored)
  expect(r1).toMatchObject({ outcome: "claimed", credit: 300 })
  expect(saves.at(-1).access).toBe(freshTok)
  expect(saves.at(-1).refresh).toBe("C2")
  expect(saves.at(-1).onboardingSettled).toBe(true)

  const r2 = await hooks.auth.checkin(async () => stored)
  expect(r2).toMatchObject({ outcome: "done" })
})

// magpie asks again at until, and falls back to the end of the Beijing day it
// is in when the hook gives none: a check-in shortly after midnight would then
// wait a day too long. The vendor's day turns at Beijing midnight, so say that.
// A card draws its check-in row only for a plugin whose auth says everything
// the host reads: this test pins the fields officeace and quwork both carry,
// because a plugin missing one of them shows a card that cannot check in.
// CONTRACT 4-01: the host lays the card out by these three prefixes; a bare
// name ("Daily pool", "Credits") is a window the card cannot place.
test("every usage window opens with 额度 · / 停用 · / 说明 · ", async () => {
  const tok = fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 })
  const bills = [
    { bill_id: "a", biz_type: "daily_grant", event_name: "每日积分发放", points: 300,
      created_at: new Date().toISOString(), expire_at: new Date(Date.now() + 86400_000).toISOString() },
  ]
  startServer({
    "GET /api/web/points/v1/balance": () =>
      Response.json({ code: 0, data: { available_points: 900, daily_points: 600 } }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: bills } }),
    "GET /api/web/office/v3/setting_info": () => Response.json({ code: 0, data: { available_points: 900 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: tok, refresh: "r", expires: Date.now() + 3_600_000 }))
  expect(u.windows.length).toBeGreaterThan(0)
  for (const w of u.windows) {
    const name = String(w.name ?? "")
    expect(name.startsWith("额度 · ") || name.startsWith("停用 · ") || name.startsWith("说明 · ")).toBe(true)
  }
})

// CONTRACT 12-03: the host draws 「从文件导入账号…」 only when auth.import exists,
// and says what to pick only when auth.importFrom is beside it.
// CONTRACT 10-01: a test hands in its own fetch, and the real network must be
// unreachable — pointing at a port nothing listens on makes that a fact.
test("an injected fetch carries every request, so a test never needs the network", async () => {
  const tok = fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 })
  const seen = []
  const fetchImpl = async (url) => {
    seen.push(String(url))
    if (String(url).includes("/model_catalog")) {
      return Response.json({ data: { categories: [{ models: [{ name: "sn-from-injected", tags: [] }] }] } })
    }
    return new Response("unexpected", { status: 599 })
  }
  const hooks = await RaccoonAuthPlugin({ client: {}, fetchImpl })
  const got = await hooks.provider.models({ models: {} }, { auth: { type: "oauth", access: tok, refresh: "r", expires: Date.now() + 3_600_000 } })
  expect(seen.some((u) => u.includes("/model_catalog"))).toBe(true)
  expect(Object.keys(got)).toContain("sn-from-injected")
  expect(got[Symbol.for("magpie.fellBack")]).toBeUndefined()
})

test("the card offers both buttons: another sign-in, and a file to import", async () => {
  const hooks = await RaccoonAuthPlugin({ client: {} })
  expect(Array.isArray(hooks.auth.methods)).toBe(true)
  expect(hooks.auth.methods.some((m) => m.type === "oauth")).toBe(true)
  expect(hooks.auth.import).toBeTypeOf("function")
  expect(String(hooks.auth.importFrom).length).toBeLessThanOrEqual(300)
})

// CONTRACT 12-06 / 12-10: the plugin returns the URL and lets the host open it
// (it must not spawn a browser itself), and one way in must work with no
// browser at all — a headless server has none.
test("sign-in hands the URL to the host, and one way in needs no browser", async () => {
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const labels = hooks.auth.methods.map((m) => String(m.label ?? ""))
  // 至少一条与本机客户端/浏览器无关（手动粘贴回调或 token）
  expect(labels.some((l) => l.includes("粘贴"))).toBe(true)
  // 每条 oauth 方式都只声明方法，自己不开浏览器
  for (const m of hooks.auth.methods) {
    if (m.type !== "oauth") continue
    expect(typeof m.authorize).toBe("function")
    const r = await m.authorize({}).catch((e) => ({ type: "failed", error: String(e) }))
    // 要么给出要打开的 url（交宿主打开），要么直接失败并说明——不抛、不 spawn
    if (r && r.url !== undefined) expect(typeof r.url).toBe("string")
    else expect(r.type).toBe("failed")
  }
})

test("import takes the shapes accounts come in, and drops only the bad line", async () => {
  const tok = fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const ndjson = [tok, '{"token":"not-a-jwt"}', JSON.stringify({ access: tok })].join("\n")
  const got = await hooks.auth.import([ndjson], {})
  // 第 1 条裸 JWT 成功；第 2 条不是 JWT 只丢这一条；第 3 条与本批第 1 条重复
  expect(got.filter((r) => r.type === "success")).toHaveLength(1)
  const failed = got.filter((r) => r.type === "failed").map((r) => r.error).join(" | ")
  expect(failed).toContain("第 2 条")
  expect(failed).toContain("已存在")
})

test("import reads a version:1 container and refuses another provider's", async () => {
  const tok = fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const ok = await hooks.auth.import([JSON.stringify({ provider: "raccoon", version: 1, accounts: [{ token: tok }] })], {})
  expect(ok.filter((r) => r.type === "success")).toHaveLength(1)
  const bad = await hooks.auth.import([JSON.stringify({ provider: "codar", version: 1, accounts: [{ token: tok }] })], {})
  expect(bad[0].type).toBe("failed")
})

test("import says how many were left over instead of truncating silently", async () => {
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const rows = []
  for (let i = 0; i < 101; i++) rows.push(fakeJwt({ iss: "74350b", sub: "u" + i, exp: Math.floor(Date.now() / 1000) + 3600 }))
  const got = await hooks.auth.import([JSON.stringify(rows)], {})
  const last = got[got.length - 1]
  expect(last.type).toBe("failed")
  expect(last.error).toContain("还有 1 条")
})

test("the auth block carries everything the host reads", async () => {
  const hooks = await RaccoonAuthPlugin({ client: {} })
  expect(hooks.auth.checkin).toBeTypeOf("function")
  expect(hooks.auth.usage).toBeTypeOf("function")
  expect(hooks.auth.icon?.startsWith("data:image/")).toBe(true)
  expect(hooks.auth.maxConcurrency).toBeGreaterThan(0)
  expect(Array.isArray(hooks.auth.options)).toBe(true)
  const keys = hooks.auth.options.map((o) => o.key)
  // CONTRACT 2-04: check-in and proxy granularity belongs to the host — the card
  // already draws pluginCheckins and checkinOff. A plugin switch here would be a
  // second control for the same decision.
  for (const k of keys) expect(k).not.toMatch(/check.?in|proxy/)
  // every option is a boolean switch with a default, as the host's optionsOf reads
  for (const o of hooks.auth.options) {
    expect(o.key).toMatch(/^[a-z0-9_-]{1,40}$/)
    expect(o.label).toBeTruthy()
    expect(typeof o.default).toBe("boolean")
  }
})

test("checkin tells the host when the vendor's day turns", async () => {
  const tok = fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 })
  const today = _internal.beijingTodayKey()
  const billItems = []
  startServer({
    "GET /api/web/office/v3/setting_info": () => {
      if (!billItems.length) {
        billItems.push({ bill_id: "d1", biz_type: "daily_grant", event_name: "每日积分发放", points: 300, created_at: `${today}T08:00:00+08:00` })
      }
      return Response.json({ code: 0, data: {} })
    },
    "POST /api/web/desktop/v1/login/points/grant": () => Response.json({ code: 0, data: { granted: false } }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: billItems } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const r = await hooks.auth.checkin(async () => ({ type: "oauth", access: tok, refresh: "r", expires: Date.now() + 3_600_000, onboardingSettled: true }))
  expect(r.outcome).toBe("claimed")
  // an epoch-ms moment that is exactly Beijing midnight, later than now
  expect(typeof r.until).toBe("number")
  expect(r.until).toBeGreaterThan(Date.now())
  const beijing = new Date(r.until + 8 * 3600_000)
  expect(beijing.toISOString().slice(11, 16)).toBe("00:00")
})

test("the streak counts unbroken Beijing days of grants, today last", () => {
  const today = "2026-11-27"
  const items = [
    { points: 300, biz_type: "daily_grant", created_at: "2026-11-27T00:00:00+08:00" },
    { points: 300, biz_type: "daily_grant", created_at: "2026-11-26T00:00:00+08:00" },
    { points: 300, biz_type: "daily_grant", created_at: "2026-11-25T00:00:00+08:00" },
    // a gap: 11-24 is missing, so the run stops at three
    { points: 300, biz_type: "daily_grant", created_at: "2026-11-23T00:00:00+08:00" },
    { points: -500, biz_type: "spend", created_at: "2026-11-27T09:00:00+08:00" },
  ]
  expect(_internal.streakOf(items, today)).toEqual({ streak: 3 })
  expect(_internal.streakOf([], today)).toEqual({})
})

test("checkin returns failed instead of throwing when upstream errors", async () => {
  const validTok = fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/office/v3/setting_info": () => new Response("unauthorized", { status: 401 }),
    "GET /api/web/points/v1/bills": () => new Response("unauthorized", { status: 401 }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const r = await hooks.auth.checkin(async () => ({
    type: "oauth",
    access: validTok,
    refresh: "",
    expires: Date.now() + 3600_000,
    onboardingSettled: true,
  }))
  expect(r.outcome).toBe("failed")
})

test("60s renewed cache persists tokens via save without calling /refresh twice", async () => {
  const staleTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) - 5 })
  const freshTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  let refreshCount = 0

  startServer({
    "POST /api/web/auth/v1/refresh": () => {
      refreshCount += 1
      return Response.json({ code: 0, data: { access_token: freshTok, refresh_token: `RT-${refreshCount}` } })
    },
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 300 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })

  const savesA = []
  const hooksA = await RaccoonAuthPlugin({
    client: { auth: { set: async ({ body }) => savesA.push(body) } },
  })
  const initialAuth = { type: "oauth", access: staleTok, refresh: "RT-0", expires: Date.now() - 5000 }

  // First path renews RT-0 -> RT-1
  const u1 = await hooksA.auth.usage(async () => initialAuth)
  expect(u1.signIn).toBe("renewed")
  expect(refreshCount).toBe(1)
  expect(savesA.at(-1)?.refresh).toBe("RT-1")

  // Second path (e.g. auth.refresh or another caller still holding RT-0 within 60s)
  // must reuse the cached renewal, persist it, and NOT call /refresh a second time.
  const savesB = []
  const hooksB = await RaccoonAuthPlugin({
    client: { auth: { set: async ({ body }) => savesB.push(body) } },
  })
  const refreshed = await hooksB.auth.refresh(initialAuth)
  expect(refreshCount).toBe(1)
  expect(refreshed?.access).toBe(freshTok)
  expect(refreshed?.refresh).toBe("RT-1")
  expect(savesB.at(-1)?.refresh).toBe("RT-1")
})

test("loader refreshes on 401, strips x-api-key, rewrites split SSE stream, and passes 402 through", async () => {
  const tok1 = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const tok2 = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 7200 })
  const seenHeaders = []
  let chatCalls = 0

  startServer({
    "POST /api/web/auth/v1/refresh": () =>
      Response.json({ code: 0, data: { access_token: tok2, refresh_token: "R2" } }),
    "POST /api/web/llm/v2/chat/completions": async (req) => {
      chatCalls += 1
      seenHeaders.push({
        auth: req.headers.get("authorization"),
        apiKey: req.headers.get("x-api-key"),
      })
      if (chatCalls === 1) {
        return Response.json({ code: 200003, message: "authorization_verify_error" }, { status: 401 })
      }
      if (chatCalls === 2) {
        const enc = new TextEncoder()
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(enc.encode('data: {"id":"1","model":"internal-m"'))
            controller.enqueue(enc.encode(',"choices":[{"delta":{"content":"ok"}}]}\r\n\r\ndata: [DONE]\r\n\r\n'))
            controller.close()
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        })
      }
      return Response.json({ error: { message: "insufficient quota" } }, { status: 402 })
    },
  })

  let stored = { type: "oauth", access: tok1, refresh: "R1", expires: Date.now() + 3600_000 }
  const hooks = await RaccoonAuthPlugin({
    client: {
      auth: {
        set: async ({ body }) => {
          stored = body
        },
      },
    },
  })
  const loaded = await hooks.auth.loader(async () => stored)

  const res = await loaded.fetch(`${ loaded.baseURL }/chat/completions`, {
    method: "POST",
    headers: { "x-api-key": "should-be-dropped", "content-type": "application/json" },
    body: JSON.stringify({ model: "sn-kimi-k3", messages: [{ role: "user", content: "hi" }], stream: true }),
  })
  expect(res.status).toBe(200)
  expect(res.headers.get("x-magpie-sign-in")).toBe("renewed")
  expect(seenHeaders[0]).toEqual({ auth: `Bearer ${tok1}`, apiKey: null })
  expect(seenHeaders[1]).toEqual({ auth: `Bearer ${tok2}`, apiKey: null })
  const text = await res.text()
  expect(text).toContain('"model":"sn-kimi-k3"')
  expect(text).toContain("data: [DONE]")

  const res402 = await loaded.fetch(`${ loaded.baseURL }/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "sn-kimi-k3", messages: [] }),
  })
  expect(res402.status).toBe(402)
  expect(res402.headers.get("x-magpie-sign-in")).toBe("kept")
})

test("loader names the conversation and turn as the desktop client does", async () => {
  const tok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const seen = []
  startServer({
    "POST /api/web/llm/v2/chat/completions": (req) => {
      seen.push({
        session: req.headers.get("x-raccoon-session-id"),
        turn: req.headers.get("x-raccoon-turn-id"),
        kind: req.headers.get("x-raccoon-call-kind"),
        private: req.headers.get("x-magpie-raccoon-session"),
      })
      return Response.json({ id: "1", choices: [{ message: { content: "ok" } }] })
    },
  })

  const hooks = await RaccoonAuthPlugin({ client: {} })
  const loaded = await hooks.auth.loader(async () => ({
    type: "oauth",
    access: tok,
    refresh: "",
    expires: Date.now() + 3600_000,
    accountId: "Mason",
  }))

  const out = { headers: {} }
  await hooks["chat.headers"]({ model: { providerID: "raccoon" }, sessionID: "sess-1" }, out)
  expect(out.headers["x-magpie-raccoon-session"]).toBe("sess-1")

  const send = (body) =>
    loaded.fetch(`${loaded.baseURL}/chat/completions`, {
      method: "POST",
      headers: out.headers,
      body: JSON.stringify(body),
    })

  const first = { model: "sn-kimi-k3", messages: [{ role: "user", content: "hello there" }] }
  await send(first)
  // the tool steps answering one message repeat its user messages
  const withTool = {
    model: first.model,
    messages: [
      ...first.messages,
      { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "Read", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c1", content: "result" },
    ],
  }
  await send(withTool)
  const next = {
    model: first.model,
    messages: [
      ...withTool.messages,
      { role: "assistant", content: "answer" },
      { role: "user", content: "second question" },
    ],
  }
  await send(next)

  expect(seen[0].session).toBe("sess-1")
  expect(seen[0].kind).toBe("session_turn")
  expect(seen[0].private).toBe(null)
  expect(seen[0].turn).toMatch(/-turn-\d+$/)
  expect(seen[1].turn).toBe(seen[0].turn)
  expect(seen[2].turn).not.toBe(seen[0].turn)

  // no session header: the first user message names the conversation
  await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "sn-kimi-k3", messages: [{ role: "user", content: "a longer first message" }] }),
  })
  expect(seen[3].session).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})

test("two host sessions with the same first user message stay apart", async () => {
  const tok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const seen = []
  startServer({
    "POST /api/web/llm/v2/chat/completions": (req) => {
      seen.push({
        session: req.headers.get("x-raccoon-session-id"),
        turn: req.headers.get("x-raccoon-turn-id"),
      })
      return Response.json({ id: "1", choices: [{ message: { content: "ok" } }] })
    },
  })

  const hooks = await RaccoonAuthPlugin({ client: {} })
  const loaded = await hooks.auth.loader(async () => ({
    type: "oauth",
    access: tok,
    refresh: "",
    expires: Date.now() + 3600_000,
    accountId: "Mason",
  }))

  // Codex opens every conversation with the same first user message (# AGENTS.md
  // instructions for the repo): the host's own session id keeps them apart.
  const agents = "# AGENTS.md instructions for /home/u/repo\n\n<INSTRUCTIONS>be brief</INSTRUCTIONS>"
  for (const [sessionID, ask] of [["codex-conv-1", "fix the parser"], ["codex-conv-2", "write the README"]]) {
    const out = { headers: {} }
    await hooks["chat.headers"]({ model: { providerID: "raccoon" }, sessionID }, out)
    await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
      method: "POST",
      headers: out.headers,
      body: JSON.stringify({ model: "m", messages: [{ role: "user", content: agents }, { role: "user", content: ask }] }),
    })
  }
  expect(seen.map((s) => s.session)).toEqual(["codex-conv-1", "codex-conv-2"])
  expect(seen.map((s) => s.turn)).toEqual(["codex-conv-1-turn-2", "codex-conv-2-turn-2"])

  // no host session: derived from the first user message, so the same first
  // message yields the same id on every send and a different one differs
  const derive = async (sessionID, first) => {
    const out = { headers: {} }
    await hooks["chat.headers"]({ model: { providerID: "raccoon" }, sessionID }, out)
    await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
      method: "POST",
      headers: out.headers,
      body: JSON.stringify({ model: "m", messages: [{ role: "user", content: first }] }),
    })
    return seen.at(-1).session
  }
  const one = await derive(undefined, "hello there")
  const again = await derive(undefined, "hello there")
  const other = await derive(undefined, "a different first message")
  expect(one).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  expect(again).toBe(one)
  expect(other).not.toBe(one)

  // magpie's synthetic session names no conversation: it is ignored, and the
  // id derived from the first user message is used instead
  const out = { headers: {} }
  await hooks["chat.headers"]({ model: { providerID: "raccoon" }, sessionID: "magpie-" + "0123456789abcdef01234567" }, out)
  expect(out.headers["x-magpie-raccoon-session"]).toBeUndefined()
})

test("desktop sign-in marks expired when desktop app switches to another account", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  const authFile = join(tempDir, "auth.json")
  const otherUserTok = fakeJwt({ iss: "888888", name: "OtherUser", exp: Math.floor(Date.now() / 1000) + 3600 })
  writeFileSync(authFile, JSON.stringify({ access_token: otherUserTok, refresh_token: "D1" }))

  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({
    type: "oauth",
    source: "desktop",
    uid: "7615755",
    accountId: "RaccoonMason",
  }))
  expect(u.signIn).toBe("expired")
  expect(u.error).toContain("切换为其他账号")
})

// The desktop app is signed in to one account at a time: a seat added for the
// first account must keep its own token after the app switched to the second,
// instead of being expired or answered with the second account's token
// (plugins #166: the seat was billed to the wrong account, silently).
test("a desktop seat keeps its own account after the app switches to another", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  const authFile = join(tempDir, "auth.json")
  const aTok = fakeJwt({ iss: "74350b", name: "AccountA", exp: Math.floor(Date.now() / 1000) + 3600 })
  const bTok = fakeJwt({ iss: "888888", name: "AccountB", exp: Math.floor(Date.now() / 1000) + 3600 })
  const seen = []
  writeFileSync(authFile, JSON.stringify({ access_token: aTok, refresh_token: "D1" }))

  const hooks = await RaccoonAuthPlugin({ client: {} })
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 300 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
    "POST /api/web/llm/v2/chat/completions": (req) => {
      seen.push(req.headers.get("authorization"))
      return Response.json({ code: 0, data: {} })
    },
  })
  const seatA = await (await hooks.auth.methods[1].authorize()).callback()
  expect(seatA).toMatchObject({ type: "success", source: "desktop", uid: "7615755", accountId: "AccountA" })
  expect(seatA.access).toBe(aTok) // the seat's own record, not "" as before

  // the app signs in to the second account: auth.json is overwritten
  writeFileSync(authFile, JSON.stringify({ access_token: bTok, refresh_token: "D2" }))
  let stored = seatA
  const client = { auth: { set: async ({ body }) => { stored = body } } }
  const hooks2 = await RaccoonAuthPlugin({ client })
  const u = await hooks2.auth.usage(async () => ({ ...stored, type: "oauth" }))
  expect(u.signIn).toBe("kept")
  expect(u.user).toBe("AccountA")
  expect(u.balance).toBe("300 credits")

  // and its own token is spent on requests, not the app's current one
  const loaded = await hooks2.auth.loader(async () => ({ ...stored, type: "oauth" }))
  await loaded.fetch(`${loaded.baseURL}/chat/completions`, { method: "POST", body: "{}" })
  expect(seen).toEqual([`Bearer ${aTok}`])
})

// The desktop app signs in to one account at a time, and signing in to the
// second revokes the first account's session on the vendor's side (#166,
// measured on a real pair of accounts): the first seat's token is answered
// 401 / 200003 by the credits and check-in endpoints, and 404 by refresh, its
// exp notwithstanding. The seat must then ask to be signed in again, and must
// never fall back to the account the app holds now.
test("a desktop seat asks to sign in again once the vendor revokes its token", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  const authFile = join(tempDir, "auth.json")
  const aTok = fakeJwt({ iss: "74350b", name: "AccountA", exp: Math.floor(Date.now() / 1000) + 3600 })
  const bTok = fakeJwt({ iss: "888888", name: "AccountB", exp: Math.floor(Date.now() / 1000) + 3600 })
  writeFileSync(authFile, JSON.stringify({ access_token: aTok, refresh_token: "D1" }))
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const seatA = await (await hooks.auth.methods[1].authorize()).callback()

  // the app signs in to the second account, and the vendor revokes the first
  writeFileSync(authFile, JSON.stringify({ access_token: bTok, refresh_token: "D2" }))
  const seen = []
  startServer({
    // what the vendor answers a revoked token with, on every endpoint
    "GET /api/web/points/v1/balance": () =>
      Response.json({ code: 200003, message: "authorization_verify_error" }, { status: 401 }),
    "GET /api/web/auth/v1/entitlement_info": () =>
      Response.json({ code: 200003, message: "authorization_verify_error" }, { status: 401 }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({ code: 200003, message: "authorization_verify_error" }, { status: 401 }),
    "POST /api/web/llm/v2/chat/completions": (req) => {
      seen.push(req.headers.get("authorization"))
      return Response.json({ code: 200003, message: "authorization_verify_error" }, { status: 401 })
    },
  })

  const u = await hooks.auth.usage(async () => ({ ...seatA, type: "oauth" }))
  expect(u.signIn).toBe("expired")
  expect(u.error).toContain("authorization_verify_error")

  const loaded = await hooks.auth.loader(async () => ({ ...seatA, type: "oauth" }))
  const res = await loaded.fetch(`${loaded.baseURL}/chat/completions`, { method: "POST", body: "{}" })
  expect(res.status).toBe(401)
  expect(res.headers.get("x-magpie-sign-in")).toBe("expired")
  // the app's account is never spent for this seat
  expect(seen).toEqual([`Bearer ${aTok}`])
})

test("a desktop seat asks to sign in again once its own token expires", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  const authFile = join(tempDir, "auth.json")
  const aTok = fakeJwt({ iss: "74350b", name: "AccountA", exp: Math.floor(Date.now() / 1000) + 3600 })
  const bTok = fakeJwt({ iss: "888888", name: "AccountB", exp: Math.floor(Date.now() / 1000) + 3600 })
  writeFileSync(authFile, JSON.stringify({ access_token: aTok, refresh_token: "D1" }))
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const seatA = await (await hooks.auth.methods[1].authorize()).callback()

  // the app switched, and the seat's own token has since ended
  writeFileSync(authFile, JSON.stringify({ access_token: bTok, refresh_token: "D2" }))
  const u = await hooks.auth.usage(async () => ({ ...seatA, type: "oauth", access: aTok, expires: Date.now() - 60_000 }))
  expect(u.signIn).toBe("expired")
  expect(u.error).toContain("切换为其他账号")
})

test("a uid-less desktop seat takes the app's newer token for the same account (review #486, 2)", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  const authFile = join(tempDir, "auth.json")
  const noUid = fakeJwt({ name: "NoUid", exp: Math.floor(Date.now() / 1000) + 3600 })
  writeFileSync(authFile, JSON.stringify({ access_token: noUid, refresh_token: "D1" }))
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const seat = await (await hooks.auth.methods[1].authorize()).callback()
  expect(seat.uid).toBe("")
  // the same account (same name); the app now holds a newer token
  const newer = fakeJwt({ name: "NoUid", exp: Math.floor(Date.now() / 1000) + 7200 })
  writeFileSync(authFile, JSON.stringify({ access_token: newer, refresh_token: "D2" }))
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 321 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const u = await hooks.auth.usage(async () => ({ ...seat, type: "oauth" }))
  expect(u.signIn).toBe("kept")
  expect(u.balance).toBe("321 credits")
})

test("a desktop seat never takes the app's account when its own uid is unknown", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  const authFile = join(tempDir, "auth.json")
  // a token whose uid cannot be read: the seat names no account it can prove
  const noUid = fakeJwt({ name: "NoUid", exp: Math.floor(Date.now() / 1000) + 3600 })
  const otherTok = fakeJwt({ iss: "888888", name: "OtherUser", exp: Math.floor(Date.now() / 1000) + 3600 })
  writeFileSync(authFile, JSON.stringify({ access_token: noUid, refresh_token: "D1" }))
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const seat = await (await hooks.auth.methods[1].authorize()).callback()
  expect(seat.uid).toBe("")

  writeFileSync(authFile, JSON.stringify({ access_token: otherTok, refresh_token: "D2" }))
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 123 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const u = await hooks.auth.usage(async () => ({ ...seat, type: "oauth" }))
  expect(u.signIn).toBe("kept")
  expect(u.user).toBe("NoUid")
  expect(u.balance).toBe("123 credits")
})

// The seat names an account (its uid), and the app now holds a token whose uid
// cannot be read at all. That token is not the seat's account: the seat keeps
// its own, rather than being answered with credentials it cannot be shown to
// own (plugins #166, the "kept / user=B with B's Bearer" case).
test("a desktop seat with a uid is not handed a uid-less app token", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  const authFile = join(tempDir, "auth.json")
  const aTok = fakeJwt({ iss: "74350b", name: "AccountA", exp: Math.floor(Date.now() / 1000) + 3600 })
  // the app signed in to an account whose token carries no readable uid
  const noUidTok = fakeJwt({ name: "AccountB", exp: Math.floor(Date.now() / 1000) + 3600 })
  writeFileSync(authFile, JSON.stringify({ access_token: aTok, refresh_token: "D1" }))
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const seat = await (await hooks.auth.methods[1].authorize()).callback()
  expect(seat.uid).toBe("7615755")

  writeFileSync(authFile, JSON.stringify({ access_token: noUidTok, refresh_token: "D2" }))
  const seen = []
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 77 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
    "POST /api/web/llm/v2/chat/completions": (req) => {
      seen.push(req.headers.get("authorization"))
      return Response.json({ code: 0, data: {} })
    },
  })
  const u = await hooks.auth.usage(async () => ({ ...seat, type: "oauth" }))
  expect(u.signIn).toBe("kept")
  expect(u.user).toBe("AccountA")
  expect(u.balance).toBe("77 credits")

  const loaded = await hooks.auth.loader(async () => ({ ...seat, type: "oauth" }))
  await loaded.fetch(`${loaded.baseURL}/chat/completions`, { method: "POST", body: "{}" })
  expect(seen).toEqual([`Bearer ${aTok}`]) // the app's token is never spent
})

test("a desktop seat takes the app's newer token for its own account", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  const authFile = join(tempDir, "auth.json")
  const oldTok = fakeJwt({ iss: "74350b", name: "AccountA", exp: Math.floor(Date.now() / 1000) + 3600 })
  const newTok = fakeJwt({ iss: "74350b", name: "AccountA", exp: Math.floor(Date.now() / 1000) + 7200 })
  writeFileSync(authFile, JSON.stringify({ access_token: oldTok, refresh_token: "D1" }))
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const seat = await (await hooks.auth.methods[1].authorize()).callback()

  // the app refreshed its own token while the seat was idle: same account,
  // newer token, and the seat's record is updated to it
  writeFileSync(authFile, JSON.stringify({ access_token: newTok, refresh_token: "D1" }))
  const saves = []
  const client = { auth: { set: async ({ body }) => { saves.push(body) } } }
  const hooks2 = await RaccoonAuthPlugin({ client })
  const seen = []
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 42 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
    "POST /api/web/llm/v2/chat/completions": (req) => {
      seen.push(req.headers.get("authorization"))
      return Response.json({ code: 0, data: {} })
    },
  })
  const loaded = await hooks2.auth.loader(async () => ({ ...seat, type: "oauth" }))
  await loaded.fetch(`${loaded.baseURL}/chat/completions`, { method: "POST", body: "{}" })
  expect(seen).toEqual([`Bearer ${newTok}`])
  expect(saves.at(-1)).toMatchObject({ access: newTok, source: "desktop" })
})
test("renewToken cache hit inside 60s invokes save with merged tokens", async () => {
  const staleTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) - 5 })
  const freshTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  let refreshCalls = 0

  startServer({
    "POST /api/web/auth/v1/refresh": () => {
      refreshCalls += 1
      return Response.json({ code: 0, data: { access_token: freshTok, refresh_token: "RT-NEW" } })
    },
  })

  const saves1 = []
  const a1 = { access: staleTok, refresh: "RT-COMMON", expires: Date.now() - 5000 }
  const r1 = await _internal.renewToken(a1, async (s) => saves1.push(s))
  expect(refreshCalls).toBe(1)
  expect(saves1.length).toBe(1)
  expect(r1.refresh).toBe("RT-NEW")

  const saves2 = []
  const a2 = { access: staleTok, refresh: "RT-COMMON", expires: Date.now() - 5000, extra: "preserved" }
  const r2 = await _internal.renewToken(a2, async (s) => saves2.push(s))
  expect(refreshCalls).toBe(1)
  expect(saves2.length).toBe(1)
  expect(saves2[0]).toMatchObject({ access: freshTok, refresh: "RT-NEW", extra: "preserved" })
  expect(r2).toMatchObject({ access: freshTok, refresh: "RT-NEW", extra: "preserved" })
})

test("checkin returns done instead of claimed when before-snapshot bills fail", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const today = _internal.beijingTodayKey()
  let billCalls = 0

  startServer({
    "GET /api/web/office/v3/setting_info": () =>
      Response.json({
        code: 0,
        data: { point_grant_popups: { points: 300 } },
      }),
    "GET /api/web/points/v1/bills": () => {
      billCalls += 1
      if (billCalls === 1) {
        // First snapshot fails
        return new Response("gateway timeout", { status: 504 })
      }
      return Response.json({
        code: 0,
        data: {
          items: [
            { bill_id: "b1", biz_type: "daily_grant", points: 300, created_at: `${today}T08:00:00+08:00` },
          ],
        },
      })
    },
  })

  const hooks = await RaccoonAuthPlugin({ client: {} })
  const res = await hooks.auth.checkin(async () => ({
    type: "oauth",
    access: validTok,
    refresh: "",
    expires: Date.now() + 3600_000,
    onboardingSettled: true,
  }))
  expect(res.outcome).toBe("done")
})

test("billKey does not depend on list index when new bills are prepended", () => {
  const itemOld = { created_at: "2026-10-12T08:00:00+08:00", points: 300, event_name: "每日积分发放" }
  const key1 = _internal.billKey(itemOld)
  const itemNew = { created_at: "2026-10-12T09:00:00+08:00", points: 100, event_name: "补充积分" }
  const key2 = _internal.billKey(itemOld)
  expect(key1).toBe(key2)
  expect(_internal.billKey(itemNew)).not.toBe(key1)
})

test("desktop checkin requests onboarding grant only once across runs", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  const authFile = join(tempDir, "auth.json")
  const deskTok = fakeJwt({ iss: "74350b", name: "DeskUser", exp: Math.floor(Date.now() / 1000) + 3600 })
  writeFileSync(authFile, JSON.stringify({ access_token: deskTok, refresh_token: "D1" }))
  _internal.desktopOnboardingSettled.clear()

  let grantCalls = 0
  startServer({
    "POST /api/web/desktop/v1/login/points/grant": () => {
      grantCalls += 1
      return Response.json({ code: 0, data: { granted: false } })
    },
    "GET /api/web/office/v3/setting_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })

  const hooks = await RaccoonAuthPlugin({ client: {} })
  const authInput = { type: "oauth", source: "desktop", uid: "7615755" }

  await hooks.auth.checkin(async () => authInput)
  expect(grantCalls).toBe(1)

  await hooks.auth.checkin(async () => authInput)
  expect(grantCalls).toBe(1) // Second call must NOT POST onboarding grant again
})

test("failed onboarding grant (500) is not marked settled and retries on next checkin", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  _internal.desktopOnboardingSettled.clear()
  let grantCalls = 0

  startServer({
    "POST /api/web/desktop/v1/login/points/grant": () => {
      grantCalls += 1
      if (grantCalls === 1) {
        return new Response("internal server error", { status: 500 })
      }
      if (grantCalls === 2) {
        return Response.json({ code: 0, data: {} })
      }
      return Response.json({ code: 0, data: { granted: true, popup: { points: 3000 } } })
    },
    "GET /api/web/office/v3/setting_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })

  // 1. Browser sign-in: 500 on first try must NOT save onboardingSettled: true
  const saves = []
  let browserStored = { type: "oauth", access: validTok, refresh: "R1", expires: Date.now() + 3600_000 }
  const hooks = await RaccoonAuthPlugin({
    client: {
      auth: {
        set: async ({ body }) => {
          saves.push(body)
          browserStored = body
        },
      },
    },
  })

  const r1 = await hooks.auth.checkin(async () => browserStored)
  expect(r1.outcome).toBe("done")
  expect(grantCalls).toBe(1)
  expect(saves.length).toBe(0)
  expect(browserStored.onboardingSettled).toBeUndefined()

  // 2. Desktop sign-in: 500 on try #2 must NOT add to desktopOnboardingSettled
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  writeFileSync(join(tempDir, "auth.json"), JSON.stringify({ access_token: validTok, refresh_token: "D1" }))
  const deskAuth = { type: "oauth", source: "desktop", uid: "7615755", access: validTok, expires: Date.now() + 3600_000 }

  const r2 = await hooks.auth.checkin(async () => deskAuth)
  expect(r2.outcome).toBe("done")
  expect(grantCalls).toBe(2)
  expect(_internal.desktopOnboardingSettled.has("7615755")).toBe(false)

  // 3. Next browser checkin succeeds (200 granted: true) -> claims +3000 and saves onboardingSettled: true
  const r3 = await hooks.auth.checkin(async () => browserStored)
  expect(r3).toMatchObject({ outcome: "claimed", credit: 3000 })
  expect(grantCalls).toBe(3)
  expect(browserStored.onboardingSettled).toBe(true)

  // 4. Next desktop checkin succeeds -> claims +3000 and marks desktopOnboardingSettled
  const r4 = await hooks.auth.checkin(async () => deskAuth)
  expect(r4).toMatchObject({ outcome: "claimed", credit: 3000 })
  expect(grantCalls).toBe(4)
  expect(_internal.desktopOnboardingSettled.has("7615755")).toBe(true)
})

test("checkin reports claimed onboarding grant when before-snapshot fails, and sums daily + onboarding without double-counting", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const today = _internal.beijingTodayKey()
  let scenario = "snapshot-fails"
  let billCallInScenario = 0

  startServer({
    "GET /api/web/office/v3/setting_info": () => Response.json({ code: 0, data: {} }),
    "POST /api/web/desktop/v1/login/points/grant": () =>
      Response.json({ code: 0, data: { granted: true, popup: { points: 3000 } } }),
    "GET /api/web/points/v1/bills": () => {
      billCallInScenario += 1
      if (scenario === "snapshot-fails") {
        return new Response("bad gateway", { status: 502 })
      }
      if (billCallInScenario === 1) {
        return Response.json({ code: 0, data: { items: [] } })
      }
      if (scenario === "both-land-no-reward-bill") {
        return Response.json({
          code: 0,
          data: {
            items: [
              { bill_id: "d1", biz_type: "daily_grant", event_name: "每日积分发放", points: 300, created_at: `${today}T08:00:00+08:00` },
            ],
          },
        })
      }
      return Response.json({
        code: 0,
        data: {
          items: [
            { bill_id: "d1", biz_type: "daily_grant", event_name: "每日积分发放", points: 300, created_at: `${today}T08:00:00+08:00` },
            { bill_id: "r1", biz_type: "reward_grant", event_name: "新人礼", points: 3000, created_at: `${today}T08:00:01+08:00` },
          ],
        },
      })
    },
  })

  const hooks = await RaccoonAuthPlugin({ client: {} })

  // Sub-case 1: before-snapshot fails, but onboarding grant succeeded (+3000)
  const res1 = await hooks.auth.checkin(async () => ({
    type: "oauth",
    access: validTok,
    refresh: "R1",
    expires: Date.now() + 3600_000,
  }))
  expect(res1).toMatchObject({ outcome: "claimed", credit: 3000 })

  // Sub-case 2: both daily (+300) and onboarding (+3000) land, and bills only has daily_grant -> sum is 3300
  scenario = "both-land-no-reward-bill"
  billCallInScenario = 0
  const res2 = await hooks.auth.checkin(async () => ({
    type: "oauth",
    access: validTok,
    refresh: "R1",
    expires: Date.now() + 3600_000,
  }))
  expect(res2).toMatchObject({ outcome: "claimed", credit: 3300 })

  // Sub-case 3: bills already includes the new reward_grant (+3000) -> no double count (still 3300)
  scenario = "both-land-with-reward-bill"
  billCallInScenario = 0
  const res3 = await hooks.auth.checkin(async () => ({
    type: "oauth",
    access: validTok,
    refresh: "R1",
    expires: Date.now() + 3600_000,
  }))
  expect(res3).toMatchObject({ outcome: "claimed", credit: 3300 })
})

test("setting_info popup without new bill reports done when before-snapshot succeeds", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/office/v3/setting_info": () =>
      Response.json({
        code: 0,
        data: {
          point_grant_popups: { points: 300 },
          point_grant_toast: { points: 300 },
        },
      }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })

  const hooks = await RaccoonAuthPlugin({ client: {} })
  const res = await hooks.auth.checkin(async () => ({
    type: "oauth",
    access: validTok,
    refresh: "R1",
    expires: Date.now() + 3600_000,
    onboardingSettled: true,
  }))
  expect(res.outcome).toBe("done")
})

test("X-Client-Platform header derives desktop-mac on darwin and desktop-windows otherwise", async () => {
  expect(_internal.desktopPlatform("darwin")).toBe("desktop-mac")
  expect(_internal.desktopPlatform("win32")).toBe("desktop-windows")
  expect(_internal.desktopPlatform("linux")).toBe("desktop-windows")

  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const seenPlatforms = []
  startServer({
    "GET /api/web/office/v3/setting_info": (req) => {
      seenPlatforms.push(req.headers.get("x-client-platform"))
      return Response.json({ code: 0, data: {} })
    },
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })

  const origDesc = Object.getOwnPropertyDescriptor(process, "platform")
  try {
    const hooks = await RaccoonAuthPlugin({ client: {} })
    const authObj = { type: "oauth", access: validTok, refresh: "R1", expires: Date.now() + 3600_000, onboardingSettled: true }

    Object.defineProperty(process, "platform", { value: "darwin", configurable: true })
    await hooks.auth.checkin(async () => authObj)

    Object.defineProperty(process, "platform", { value: "win32", configurable: true })
    await hooks.auth.checkin(async () => authObj)

    expect(seenPlatforms).toEqual(["desktop-mac", "desktop-windows"])
  } finally {
    if (origDesc) Object.defineProperty(process, "platform", origDesc)
  }
})

test("a 0.1.4-style record keeps its accountId on renewal and shows the phone (review #486, 3)", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  startServer({
    "POST /api/web/auth/v1/refresh": () =>
      Response.json({ code: 0, data: { access_token: "new-tok", refresh_token: "rt-new", expires_in: 86400 } }),
    "/api/web/auth/v1/user_info": () => Response.json({ code: 0, data: { phone: "13800138000", name: "RaccoonBenjamin" } }),
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 100 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const old = {
    type: "oauth",
    access: "old-tok",
    refresh: "rt-old",
    expires: Date.now() + 1_000,
    accountId: "Raccoon-pu-abc123",
    uid: "7615755",
  }
  const renewed = await hooks.auth.refresh(old)
  // the identity does not move: a renewal gives no accountId
  expect(renewed.accountId).toBeUndefined()
  expect(renewed.cardName).toBe("138****8000")
  const u = await hooks.auth.usage(async () => ({ ...old, ...renewed, access: "new-tok", expires: Date.now() + 86_400_000 }))
  expect(u.user).toBe("138****8000")
})

test("a desktop seat's refresh gives nothing, even when user_info answers a phone (review #486, 2)", async () => {
  startServer({
    "/api/web/auth/v1/user_info": () => Response.json({ code: 0, data: { phone: "13800138000" } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const got = await hooks.auth.refresh({
    type: "oauth",
    source: "desktop",
    access: "tok-desktop",
    refresh: "D1",
    expires: Date.now() + 1_000,
  })
  expect(got).toBeUndefined()
})

// bitssly on X: a list the vendor didn't give for the account is marked as
// fallen back, so magpie never routes by the plugin's defaults as if they
// were the account's plan (they lack sn-kimi-k3-1-pro).
test("a model list the vendor refused is marked fallen back", async () => {
  startServer({
    "/api/web/llm/v2/model_catalog": () => Response.json({ code: 200001, message: "forbidden" }, { status: 403 }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const given = { "sn-kimi-k3": { id: "sn-kimi-k3" } }
  const tok = fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 })
  const got = await hooks.provider.models({ models: given }, { auth: { type: "oauth", access: tok, refresh: "r", expires: Date.now() + 3_600_000 } })
  expect(Object.keys(got)).toEqual(["sn-kimi-k3"])
  expect(got[Symbol.for("magpie.fellBack")]).toBe(true)
})

// A list read without the account's token is nobody's plan: the defaults must
// not stand in for it, and nothing may be merged into what the vendor said.
test("an unsigned account keeps the defaults and never calls them its plan", async () => {
  let asked = 0
  startServer({
    "/api/web/llm/v2/model_catalog": () => {
      asked += 1
      return Response.json({ data: { categories: [{ models: [{ name: "sn-only-listed-at-upstream" }] }] } })
    },
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const got = await hooks.provider.models({ models: {} }, { auth: undefined })
  expect(asked).toBe(0)
  expect(Object.keys(got)).toContain("sn-deepseek-v4-1-flash-1017")
  expect(got[Symbol.for("magpie.fellBack")]).toBe(true)
})

test("what the vendor lists is exactly what is offered, with no defaults merged in", async () => {
  startServer({
    "/api/web/llm/v2/model_catalog": () =>
      Response.json({ data: { categories: [{ models: [
        { name: "sn-deepseek-v4-1-flash-1017", tags: ["vision"], billing_multiplier: 0.25 },
        { name: "sn-newly-listed", tags: [], billing_multiplier: 1 },
      ] }] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const tok = fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 })
  const got = await hooks.provider.models({ models: {} }, { auth: { type: "oauth", access: tok, refresh: "r", expires: Date.now() + 3_600_000 } })
  expect(Object.keys(got).sort()).toEqual(["raccoon-chat-ml-5-5", "sn-deepseek-v4-1-flash-1017", "sn-newly-listed"])
  expect(got[Symbol.for("magpie.fellBack")]).toBeUndefined()
  expect(got["sn-deepseek-v4-1-flash-1017"].limit.context).toBe(1_000_000)
})

test("a model list the vendor gave is the account's own", async () => {
  startServer({
    "/api/web/llm/v2/model_catalog": () =>
      Response.json({ code: 0, data: { categories: [{ type: "chat", models: [{ name: "sn-kimi-k3-1-pro", description: "Kimi-K3.1-Pro", billing_multiplier: 1 }] }] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const tok = fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 })
  const got = await hooks.provider.models({ models: {} }, { auth: { type: "oauth", access: tok, refresh: "r", expires: Date.now() + 3_600_000 } })
  expect(Object.keys(got)).toContain("sn-kimi-k3-1-pro")
  expect(got[Symbol.for("magpie.fellBack")]).toBeUndefined()
})
