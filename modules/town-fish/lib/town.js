export class TownError extends Error {}
export const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const fail = (message) => {
  throw new TownError(message)
}
export function explain(e) {
  if (e instanceof TownError) return e.message
  if (e?.path && e.syscall) return '插件数据读写失败，请检查数据目录权限和磁盘空间。'
  return '连接器运行异常，请检查连接器与 AuraBot 的版本是否兼容。'
}

function origin(value, path = '/') {
  let url
  try {
    url = new URL(value)
  } catch {
    fail('请填写镇服地址，或粘贴完整的接入材料。')
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== path
  )
    fail('请使用 HTTPS 镇服根地址，只有本机调试可用 HTTP。')
  return url.origin
}

function header(headers, name) {
  if (!object(headers)) return
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase())
  return entry?.[1]
}

export function parseMaterial({ material, address, mode }) {
  const raw = String(material ?? '').trim()
  let doc = {}
  const json = raw.startsWith('{')
  if (json) {
    try {
      doc = JSON.parse(raw)
    } catch {
      fail('接入材料不是完整的 JSON，请重新复制。')
    }
  }
  const data = doc.data ?? doc
  const boot = data.bootstrap ?? data
  const mcp = data.mcp ?? data
  const origins = new Set()
  for (const value of [address?.trim(), boot.baseUrl]) if (value) origins.add(origin(value))
  if (boot.claimUrl) origins.add(origin(boot.claimUrl, '/v1/agent/claim'))
  if (mcp.url) origins.add(origin(mcp.url, '/v1/mcp'))
  if (!origins.size) fail('请补充镇服地址，例如 https://town.example.com。')
  if (origins.size !== 1) fail('镇服地址不一致，请检查接入材料。')
  const base = [...origins][0]
  const code = json ? boot.code : mode !== 'token' && !/^Bearer /i.test(raw) ? raw : null
  if (code) {
    const normalized = String(code).replace(/[\s-]/g, '').toUpperCase()
    if (!/^[A-Z0-9]{24}$/.test(normalized)) fail('请检查一次性接入码。已有长期令牌请切换输入方式。')
    return { base, code: normalized }
  }
  const token = String(
    json
      ? [boot.token, boot.accessToken, boot.access_token, header(mcp.headers, 'authorization')].find(
          (value) => typeof value === 'string' && value.trim(),
        ) ?? ''
      : raw,
  )
    .replace(/^Bearer\s+/i, '')
    .trim()
  if (!validToken(token)) fail('请粘贴完整接入材料或长期角色令牌，不能使用占位符。')
  return { base, token }
}

const validToken = (token) => typeof token === 'string' && /^[\w.~-]{16,2048}$/.test(token)
const protocolError = (detail = '') =>
  fail(detail ? `镇服返回格式不兼容（${detail}），请检查地址或更新连接器。` : '镇服返回格式不兼容，请检查地址或更新连接器。')

async function request(base, path, signal, { token, body, method, timeout = 12000 }) {
  const timer = AbortSignal.timeout(timeout)
  try {
    const response = await fetch(base + path, {
      method: method ?? (body ? 'POST' : 'GET'),
      redirect: 'error',
      signal: AbortSignal.any([signal, timer]),
      headers: {
        Accept: 'application/json, text/event-stream',
        ...(body && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: 'Bearer ' + token }),
      },
      body: body && JSON.stringify(body),
    })
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 401) fail('角色令牌失效，请解除绑定后重新接入。')
      if (response.status === 403) fail('镇服拒绝访问，请检查角色是否暂停或缺少权限。')
      if (!token && [400, 404].includes(response.status)) fail('接入码无效、过期或已使用，请重新生成。')
      fail(`镇服返回 HTTP ${response.status}，请稍后检查连接。`)
    }
    const parts = []
    let size = 0
    for await (const chunk of response.body ?? []) {
      if ((size += chunk.length) > 4 * 1024 * 1024) fail('镇服响应过大，请缩小查询范围。')
      parts.push(chunk)
    }
    try {
      return JSON.parse(Buffer.concat(parts).toString())
    } catch {
      protocolError()
    }
  } catch (e) {
    if (e instanceof TownError) throw e
    if (signal.aborted) fail('小镇连接已关闭。')
    if (timer.aborted) fail('镇服响应超时，请先核实动作结果再重试。')
    fail('无法连接镇服，请检查地址、证书和网络。')
  }
}

export async function claim({ base, code, token }, signal) {
  if (code) {
    const res = await request(base, '/v1/agent/claim', signal, { body: { code } })
    if (!res?.ok || !validToken(res.data?.token)) protocolError()
    token = res.data.token
  }
  return { base, token }
}

export class Town {
  #abort = new AbortController()
  #id = 0
  #refreshing
  #token
  #initialized = false
  tools = new Map()
  updated = 0
  actor = {}
  constructor({ base, token }) {
    this.base = origin(base)
    if (!validToken(token)) fail('保存的角色令牌不完整，请重新绑定。')
    this.#token = token
  }
  close() {
    this.#abort.abort()
  }
  async #get(path, opts = {}) {
    const value = await request(this.base, path, this.#abort.signal, { ...opts, token: this.#token })
    // Scrub even echoed credentials before making data available to the panel or model.
    return JSON.parse(
      JSON.stringify(value, (key, v) => {
        if (/^(authorization|token|credential|access_token|refresh_token|password|secret)$/i.test(key))
          return undefined
        return v
      }).replaceAll(this.#token, '[已隐藏]'),
    )
  }
  async status() {
    const res = await this.#get('/v1/agent/status')
    if (!res?.ok || res.actorId == null) protocolError()
    const { actorId, actorName, roomId, seatKind, paused } = res
    this.verify?.(String(actorId), res.serverId == null ? undefined : String(res.serverId))
    this.actor = { actorId, actorName, roomId, seatKind, paused }
    return this.actor
  }
  async join() {
    const res = await this.#get('/v1/agent/room', { method: 'PUT', body: { seatKind: 'action' } })
    if (!res?.ok) fail('进入公共房失败，请检查角色和房间状态。')
    return this.status()
  }
  async #rpc(method, params, timeout) {
    const id = ++this.#id
    const res = await this.#get('/v1/mcp', { body: { jsonrpc: '2.0', id, method, params }, timeout })
    if (res?.jsonrpc !== '2.0' || res.id !== id) protocolError()
    if (res.error) {
      this.#initialized = false
      this.updated = 0
      const code = Number.isFinite(Number(res.error.code)) ? Number(res.error.code) : '未知错误'
      const detail = String(res.error.message ?? '').replaceAll(this.#token, '[已隐藏]').slice(0, 180)
      fail(`小镇接口调用失败（${code}）${detail ? `：${detail}` : ''}，请刷新玩法后检查参数。`)
    }
    if (!object(res.result)) protocolError()
    return res.result
  }
  async #load() {
    if (!this.#initialized) {
      const hello = await this.#rpc('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'aurabot-town-fish', version: '1.2.1' },
      })
      if (!hello.capabilities?.tools) protocolError()
      this.#initialized = true
    }
    const next = new Map()
    const cursors = new Set()
    let cursor
    do {
      const page = await this.#rpc('tools/list', cursor ? { cursor } : {})
      if (!Array.isArray(page.tools)) protocolError()
      for (const item of page.tools) {
        if (typeof item?.name !== 'string' || !/^town_[\w.-]+$/.test(item.name)) continue
        if (!object(item.inputSchema) || next.has(item.name)) protocolError()
        next.set(item.name, {
          name: item.name,
          description: String(item.description ?? ''),
          inputSchema: item.inputSchema,
        })
      }
      cursor = page.nextCursor
      if (cursor && (typeof cursor !== 'string' || cursors.has(cursor) || cursors.size >= 32))
        protocolError()
      if (cursor) cursors.add(cursor)
    } while (cursor)
    this.tools = next
    this.updated = Date.now()
  }
  refresh() {
    return (this.#refreshing ??= this.#load().finally(() => {
      this.#refreshing = undefined
    }))
  }
  async catalog({ query = '', name, refresh } = {}) {
    let warning
    if (refresh || Date.now() - this.updated >= 300000 || (name && !this.tools.has(name))) {
      try {
        await this.refresh()
      } catch (e) {
        if (!this.tools.size) throw e
        warning = explain(e) + ' 以下为上次同步的目录。'
      }
    }
    if (name) {
      const tool = this.tools.get(name)
      return tool
        ? { ok: true, tool, warning }
        : { ok: false, message: warning ?? '镇服没有公布此玩法。' }
    }
    const term = String(query).trim().toLowerCase()
    const tools = [...this.tools.values()]
      .filter((t) => JSON.stringify(t).toLowerCase().includes(term))
      .map(({ name, description }) => ({ name, description: description.slice(0, 90) }))
    return { ok: true, tools, warning }
  }
  async call(name, args, permitted) {
    if (!object(args) || typeof name !== 'string' || !/^town_[\w.-]+$/.test(name))
      fail('请指定小镇玩法名和参数对象。')
    if (!this.tools.has(name) || Date.now() - this.updated >= 300000) await this.refresh()
    const tool = this.tools.get(name)
    if (!tool) fail('此玩法不存在或已下线，请刷新小镇目录。')
    const required = tool.inputSchema.required
    if (Array.isArray(required) && required.some((key) => !Object.hasOwn(args, key)))
      return { ok: false, message: '缺少必填参数，请按最新说明填写。', tool }
    if (!permitted()) fail('当前会话无权操作此角色。')
    const result = await this.#rpc('tools/call', { name, arguments: args }, 40000)
    let value = result.structuredContent
    if (!value) {
      const text = result.content
        ?.filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('\n')
      if (!text) protocolError()
      try {
        value = JSON.parse(text)
      } catch {
        value = { text }
      }
    }
    if (result.isError || value?.ok === false) {
      this.updated = 0
      return { ...(object(value) ? value : { data: value }), ok: false }
    }
    return object(value) ? { ok: true, ...value } : { ok: true, data: value }
  }
}
