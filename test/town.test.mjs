import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { json } from 'node:stream/consumers'
import { apply } from '../modules/town-fish/lib/index.js'
import { explain, parseMaterial } from '../modules/town-fish/lib/town.js'

const code = 'A'.repeat(24),
  token = 'x'.repeat(43)
const descriptor = (name, required = []) => ({
  name,
  description: '探索小镇',
  inputSchema: { type: 'object', properties: {}, required },
})
const privateChat = {
  target: { type: 'private', platform: 'qq', botId: 'alpha' },
  session: { authority: 5 },
  sessionId: 'a',
}
async function setup(t, { dive = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'town-fish-'))
  const data = {
    tools: [descriptor('town_observe'), descriptor('town_leave_room'), descriptor('other_tool')],
    claims: 0,
    lists: 0,
    calls: [],
    joins: 0,
    room: null,
    owner: true,
    bots: [
      { platform: 'qq', id: 'alpha', selfId: '101', status: 'online' },
      { platform: 'qq', id: 'beta', selfId: '202', status: 'online' },
      { platform: 'other', id: 'alpha', selfId: '101', status: 'online' },
    ],
    auth: [],
  }
  const server = createServer(async (req, res) => {
    const reply = (v, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(v))
    }
    if (req.url === '/v1/agent/claim') {
      assert.equal(req.headers.authorization, undefined)
      assert.deepEqual(await json(req), { code })
      data.claims++
      await data.onClaim?.()
      return reply({ ok: true, data: { token } })
    }
    const credential = req.headers.authorization.slice(7)
    const actorId =
      credential === token || credential === 'd'.repeat(43) ? 7 : credential === 'y'.repeat(43) ? 8 : 9
    data.auth.push([req.url, actorId])
    const stored = routes['/bots']().bots.some((bot) => {
      const file = join(root, 'connections', bot.key, 'connection.json')
      return existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).token === credential
    })
    assert.ok(stored)
    if (data.denied) return reply({}, data.denied)
    if (req.url === '/v1/agent/status')
      return reply({
        ok: true,
        actorId: data.overrideId ?? actorId,
        actorName: '鱼' + actorId,
        roomId: actorId === 7 ? data.room : actorId,
        serverId: 'first',
      })
    if (req.url === '/v1/agent/room') {
      assert.equal(req.method, 'PUT')
      assert.deepEqual(await json(req), { seatKind: 'action' })
      data.room = 9
      data.joins++
      return reply({ ok: true })
    }
    assert.equal(req.url, '/v1/mcp')
    const { id, method, params } = await json(req)
    const rpc = (result) => reply({ jsonrpc: '2.0', id, result })
    if (method === 'initialize') return rpc({ capabilities: { tools: {} } })
    if (method === 'tools/list') {
      data.lists++
      if (actorId !== 7)
        return rpc({ tools: [descriptor('town_observe'), descriptor('town_bot_' + actorId)] })
      if (data.broken) return rpc({ tools: null })
      data.onList?.()
      if (data.next && !params.cursor) return rpc({ tools: data.tools, nextCursor: 'page2' })
      return rpc({ tools: data.next ?? data.tools })
    }
    assert.equal(method, 'tools/call')
    data.calls.push(params)
    if (actorId !== 7) return rpc({ structuredContent: { ok: true, actorId } })
    if (params.name === 'town_leave_room') data.room = null
    if (data.rpcError) return reply({ jsonrpc: '2.0', id, error: { code: -32602, message: token } })
    const result = data.result ?? { ok: true, data: { text: 'hello ' + token } }
    rpc({ content: [{ type: 'text', text: JSON.stringify(result) }] })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = 'http://127.0.0.1:' + server.address().port
  const routes = {}
  const boot = () =>
    apply({
      dataDir: (...parts) => join(root, ...parts),
      on: (key, fn) => (data[key === 'dispose' ? 'stop' : key] = fn),
      bots: {
        list: () => data.bots,
        get: (id, platform) => data.bots.find((b) => b.id === id && b.platform === platform),
      },
      signal: (data.lifetime = new AbortController()).signal,
      ...(!dive && {
        botScope: () => ({
          signal: new AbortController().signal,
          onDispose(fn) {
            data.releaseScope = fn
            return () => {}
          },
        }),
      }),
      setInterval: (fn) => (data.tick = fn),
      tool: (fn) => (data.factory = fn),
      turnFromOwner: () => data.owner,
      server: {
        get: (key, fn) => (routes[key] = fn),
        post: (key, fn) => (routes[key] = fn),
        body: async (req) => req,
      },
    })
  boot()
  t.after(() => {
    data.stop()
    server.closeAllConnections()
    server.close()
    rmSync(root, { recursive: true, force: true })
  })
  const [{ key: a }, { key: b }, { key: c }] = routes['/bots']().bots
  const post = (key, path, opts = {}) => routes['/' + path]({ botKey: key, ...opts })
  const bind = (key, ch, opts = {}) =>
    post(key, 'connect', { material: ch.repeat(43), mode: 'token', address, ...opts })
  const tools = (bot) =>
    data.factory({
      ...privateChat,
      target: { type: 'private', platform: bot.platform, botId: bot.id },
      session: { authority: 5, bot },
      selfId: bot.selfId,
    })
  const connect = (opts = {}) =>
    routes['/connect']({
      botKey: a,
      material: JSON.stringify({
        bootstrap: { baseUrl: address, code, startup: [{ url: 'https://ignored.invalid' }] },
        mcp: { url: address + '/v1/mcp' },
      }),
      ...opts,
    })
  const use = (name, args) =>
    data
      .factory(privateChat)
      .find((t) => t.name === 'mist_' + name)
      .execute(args)
  return {
    data,
    routes,
    boot,
    connect,
    use,
    address,
    file: join(root, 'connections', a, 'connection.json'),
    legacy: join(root, 'connection.json'),
    root,
    a,
    b,
    c,
    post,
    bind,
    tools,
  }
}

test('Dive 无 botScope：接入、冷启动、离线及重连均按 Bot 隔离', async (t) => {
  const { connect, data, bind, b, boot, tools } = await setup(t, { dive: true })
  assert.equal((await connect({ join: true })).online, true)
  assert.equal((await bind(b, 'y')).actor.actorId, 8)
  data.stop()
  boot()
  const [one, two] = data.bots
  await until(() => tools(one).length && tools(two).length)
  const old = tools(one)[0]
  one.status = 'offline'
  data['bot/offline'](one)
  assert.equal((await tools(two)[0].execute()).actor.actorId, 8)
  one.status = 'online'
  await data['bot/online'](one)
  assert.equal((await old.execute()).ok, false)
  assert.equal((await tools(one)[0].execute()).actor.actorId, 7)
  assert.equal(data.claims, 1)
  assert.equal(data.joins, 1)
})
test('Dive 兑换期间离线再上线、换号或停用均不落盘、不入房', async (t) => {
  for (const event of ['reconnect', 'switch', 'dispose', 'abort']) {
    const { connect, data, file } = await setup(t, { dive: true })
    data.onClaim = () => {
      const bot = data.bots[0]
      if (event === 'switch') bot.selfId = '303'
      else if (event === 'abort') data.lifetime.abort()
      else if (event === 'dispose') data.stop()
      else {
        bot.status = 'offline'
        data['bot/offline'](bot)
        bot.status = 'online'
        data['bot/online'](bot)
      }
    }
    assert.equal((await connect({ join: true })).ok, false)
    assert.equal(data.claims, 1)
    assert.equal(existsSync(file), false)
    assert.equal(data.joins, 0)
  }
})
test('旧宿主释放 botScope 时仍回收工具', async (t) => {
  const { connect, data, tools } = await setup(t)
  await connect()
  const old = tools(data.bots[0])[0]
  data.releaseScope()
  assert.equal((await old.execute()).ok, false)
  assert.deepEqual(tools(data.bots[0]), [])
})
test('仅文件操作错误提示检查目录，不返回异常原文', () => {
  const message = explain(new TypeError(token))
  assert.doesNotMatch(message, /权限/)
  assert.ok(!message.includes(token))
  assert.match(explain({ syscall: 'open', path: 'connection.json', code: 'EACCES' }), /权限/)
})
test('接入材料、短码、令牌和地址边界', () => {
  const address = 'https://town.example'
  assert.deepEqual(parseMaterial({ address, material: code }), { base: address, code })
  assert.deepEqual(
    parseMaterial({
      material: JSON.stringify({
        url: address + '/v1/mcp',
        headers: { Authorization: 'Bearer ' + token },
      }),
    }),
    { base: address, token },
  )
  assert.deepEqual(
    parseMaterial({
      material: JSON.stringify({
        bootstrap: { baseUrl: address, access_token: token },
      }),
    }),
    { base: address, token },
  )
  assert.deepEqual(
    parseMaterial({
      material: JSON.stringify({
        mcp: { url: address + '/v1/mcp', headers: { authorization: 'Bearer ' + token } },
      }),
    }),
    { base: address, token },
  )
  for (const value of [
    'http://town.example',
    'https://user@town.example',
    'https://town.example/admin',
    'file:///',
  ])
    assert.throws(() => parseMaterial({ address: value, material: code }))
  assert.throws(() =>
    parseMaterial({ address, material: JSON.stringify({ baseUrl: 'https://elsewhere.example', code }) }),
  )
  assert.throws(() => parseMaterial({ address, material: '{{credential}}', mode: 'token' }))
})
test('并发只兑换一次，先存令牌，再入房，重启复用，解绑清除，旧工具失效', async (t) => {
  const { data, connect, boot, file, routes, use, a, post } = await setup(t)
  assert.deepEqual(data.factory(privateChat), [])
  const [state, duplicate] = await Promise.all([connect({ join: true }), connect()])
  assert.equal(duplicate.ok, false)
  assert.equal(state.online, true)
  assert.equal(state.actor.roomId, 9)
  assert.equal(data.claims, 1)
  assert.equal(data.joins, 1)
  assert.ok(!JSON.stringify(state).includes(token))
  assert.ok(!readFileSync(file, 'utf8').includes(code))
  data.stop()
  boot()
  await until(() => data.factory(privateChat).length)
  assert.equal((await use('status')).actor.actorId, 7)
  const old = data.factory(privateChat)[0]
  assert.equal((await post(a, 'forget')).bound, false)
  assert.equal(existsSync(file), false)
  assert.equal((await old.execute()).ok, false)
  assert.equal(data.claims, 1)
})
test('未知玩法即时刷新，翻页、增删、参数更新、必填项和回显脱敏', async (t) => {
  const { data, connect, use } = await setup(t)
  assert.equal((await connect()).count, 2)
  data.next = [descriptor('town_new', ['item'])]
  assert.equal((await use('play', { name: 'town_new' })).ok, false)
  assert.deepEqual((await use('catalog', { name: 'town_new' })).tool.inputSchema.required, ['item'])
  const args = { item: { nested: [1] } }
  const res = await use('play', { name: 'town_new', args })
  assert.equal(res.ok, true)
  assert.ok(!JSON.stringify(res).includes(token))
  assert.deepEqual(data.calls, [{ name: 'town_new', arguments: args }])
  data.next = [descriptor('town_new', ['changed'])]
  assert.deepEqual(
    (await use('catalog', { name: 'town_new', refresh: true })).tool.inputSchema.required,
    ['changed'],
  )
  data.next = []
  await use('catalog', { refresh: true })
  for (const name of ['town_new', 'other_tool', 'tools/call'])
    assert.equal((await use('play', { name })).ok, false)
  assert.equal(data.calls.length, 1)
})
test('群聊、非主人、混合发言和等待同步期间权限变化均不能操作', async (t) => {
  const { data, connect, use } = await setup(t)
  await connect()
  assert.deepEqual(data.factory({ ...privateChat, target: { type: 'group' } }), [])
  assert.deepEqual(data.factory({ ...privateChat, session: { authority: 4 } }), [])
  data.owner = false
  assert.equal((await use('status')).ok, false)
  data.owner = true
  data.tools.push(descriptor('town_new'))
  data.onList = () => (data.owner = false)
  assert.equal((await use('play', { name: 'town_new' })).ok, false)
  assert.equal(data.calls.length, 0)
})
test('目录异常保留上次结果，业务失败和协议失败均不重放', async (t) => {
  const { data, connect, use } = await setup(t)
  await connect()
  data.broken = true
  const cached = await use('catalog', { refresh: true, query: '探索' })
  assert.ok(cached.warning)
  assert.equal(cached.tools.length, 2)
  data.broken = false
  data.result = { ok: false, code: 'BUSY' }
  assert.equal((await use('play', { name: 'town_observe' })).code, 'BUSY')
  data.rpcError = true
  assert.match((await use('play', { name: 'town_observe' })).message, /32602/)
  assert.equal(data.calls.length, 2)
})
test('保活只在房内执行，手动离房后不自动回房', async (t) => {
  const { data, connect, use } = await setup(t)
  await connect({ join: true, keepAlive: true })
  await data.tick()
  await use('play', { name: 'town_leave_room' })
  await data.tick()
  assert.deepEqual(
    data.calls.map((c) => c.name),
    ['town_observe', 'town_observe', 'town_leave_room'],
  )
  assert.equal(data.joins, 1)
})
test('已有令牌跳过兑换，鉴权失败保留绑定，恢复后可手动刷新', async (t) => {
  const { data, connect, routes, address, a, post } = await setup(t)
  data.denied = 401
  const state = await connect({ material: token, mode: 'token', address })
  assert.equal(data.claims, 0)
  assert.ok(state.bound)
  assert.match(state.error, /失效/)
  data.denied = 403
  assert.match((await post(a, 'refresh')).error, /拒绝/)
  data.denied = 0
  assert.equal((await post(a, 'refresh')).online, true)
})
test('后台定时同步新玩法，无需聊天触发，也不会自动入房', async (t) => {
  const { data, connect, use, routes, a, post } = await setup(t)
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  await connect()
  data.tools.push(descriptor('town_arrived'))
  await data.tick()
  assert.equal(data.lists, 1)
  Date.now.mock.mockImplementation(() => now + 300001)
  await data.tick()
  assert.equal(data.lists, 2)
  assert.equal((await post(a, 'state')).count, 3)
  assert.equal((await use('catalog', { name: 'town_arrived' })).ok, true)
  assert.equal(data.joins, 0)
  assert.equal(data.calls.length, 0)
})
test('镇服故障采用退避，手动刷新仍会立即重试', async (t) => {
  const { data, connect, post, a } = await setup(t)
  await connect()
  const previous = (await post(a, 'state')).updated
  const now = previous + 300001
  t.mock.method(Date, 'now', () => now)
  data.denied = 503
  await data.tick()
  const failed = data.auth.length
  assert.ok(failed > 0)
  await data.tick()
  assert.equal(data.auth.length, failed)
  await post(a, 'refresh')
  assert.ok(data.auth.length > failed)
})
async function until(check) {
  for (let n = 0; n < 100; n++) {
    if (check()) return
    await new Promise((r) => setTimeout(r, 10))
  }
  assert.fail('等待 Bot 就绪超时')
}
test('三只 Bot 并行绑定，跨平台同 ID、目录、令牌、房间和动作互不干扰', async (t) => {
  const { a, b, c, bind, post, tools, data, root } = await setup(t)
  const states = await Promise.all([bind(a, 'x', { join: true }), bind(b, 'y'), bind(c, 'z')])
  assert.deepEqual(
    states.map((s) => s.actor.actorId),
    [7, 8, 9],
  )
  assert.deepEqual(
    states.map((s) => s.actor.roomId),
    [9, 8, 9],
  )
  for (const [i, key] of [a, b, c].entries()) {
    const file = join(root, 'connections', key, 'connection.json')
    assert.equal(JSON.parse(readFileSync(file)).token, 'xyz'[i].repeat(43))
    assert.equal((await tools(data.bots[i])[0].execute()).actor.actorId, 7 + i)
  }
  assert.equal((await tools(data.bots[0])[2].execute({ name: 'town_bot_8' })).ok, false)
  assert.equal((await tools(data.bots[1])[2].execute({ name: 'town_bot_8', botKey: a })).actorId, 8)
  assert.equal(
    (await post(a, 'state')).tools.some((t) => t.name === 'town_bot_8'),
    false,
  )
  assert.equal(
    (await post(b, 'state')).tools.some((t) => t.name === 'town_bot_8'),
    true,
  )
  assert.deepEqual(data.factory({ ...privateChat, session: { authority: 5, bot: data.bots[1] } }), [])
  assert.deepEqual(data.factory({ ...privateChat, selfId: '202' }), [])
  assert.equal((await post(undefined, 'state')).ok, false)
  assert.equal((await post('../', 'forget')).ok, false)
})
test('暂停、保活、重启、恢复及解除绑定仅作用于选中的 Bot', async (t) => {
  const { a, b, bind, post, data, tools, boot } = await setup(t)
  await bind(a, 'x', { join: true, keepAlive: true })
  await bind(b, 'y', { keepAlive: true })
  const [one, two] = data.bots,
    old = tools(one)[2]
  await post(a, 'enabled', { enabled: false })
  assert.deepEqual(tools(one), [])
  data.auth = []
  await data.tick()
  assert.deepEqual(
    data.auth.map((a) => a[1]),
    [8, 8],
  )
  data.stop()
  boot()
  await until(() => tools(two).length)
  assert.deepEqual(tools(one), [])
  assert.equal((await post(a, 'state')).enabled, false)
  await post(a, 'enabled', { enabled: true })
  assert.equal((await old.execute({ name: 'town_observe' })).ok, false)
  assert.equal((await tools(one)[0].execute()).actor.actorId, 7)
  await post(a, 'forget')
  assert.deepEqual(tools(one), [])
  assert.equal((await tools(two)[0].execute()).actor.actorId, 8)
})
test('离线、同一适配器更换登录账号时不继承旧绑定，恢复后原工具仍失效', async (t) => {
  const { a, bind, data, tools } = await setup(t)
  await bind(a, 'x')
  const bot = data.bots[0],
    old = tools(bot)[0]
  bot.status = 'offline'
  data['bot/offline'](bot)
  assert.deepEqual(tools(bot), [])
  bot.status = 'online'
  bot.selfId = '303'
  await data['bot/online'](bot)
  assert.deepEqual(tools(bot), [])
  bot.selfId = '101'
  await data['bot/online'](bot)
  assert.equal(tools(bot).length, 3)
  assert.equal((await old.execute()).ok, false)
})
test('相同凭据或同角色第二个令牌不能接管已暂停的角色', async (t) => {
  const { a, b, bind, post, data, tools } = await setup(t)
  await bind(a, 'x')
  await post(a, 'enabled', { enabled: false })
  assert.equal((await bind(b, 'x')).ok, false)
  const conflict = await bind(b, 'd', { join: true, keepAlive: true })
  assert.match(conflict.error, /其他 Bot/)
  assert.equal(conflict.actor, undefined)
  assert.equal(data.joins, 0)
  assert.deepEqual(tools(data.bots[1]), [])
})
test('旧版共享凭据默认休眠，只能明确迁移给一个 Bot', async (t) => {
  const { a, b, post, data, tools, legacy, address, boot } = await setup(t)
  data.stop()
  writeFileSync(legacy, JSON.stringify({ base: address, token, keepAlive: false }))
  boot()
  await data.tick()
  assert.deepEqual(data.auth, [])
  assert.ok((await post(a, 'state')).legacy)
  const results = await Promise.all([post(b, 'migrate'), post(a, 'migrate')])
  assert.equal(results.filter((r) => r.ok).length, 1)
  assert.equal(existsSync(legacy), false)
  assert.deepEqual(tools(data.bots[0]), [])
  assert.equal((await tools(data.bots[1])[0].execute()).actor.actorId, 7)
  assert.equal(data.claims, 0)
})
test('运行时角色身份发生变化立即停止当前 Bot，不能继续使用旧工具', async (t) => {
  const { a, bind, post, data, tools } = await setup(t)
  await bind(a, 'x')
  const [status, , play] = tools(data.bots[0])
  data.overrideId = 10
  assert.equal((await status.execute()).ok, false)
  assert.deepEqual(tools(data.bots[0]), [])
  assert.equal((await play.execute({ name: 'town_observe' })).ok, false)
  assert.equal((await post(a, 'state')).enabled, false)
  assert.equal(data.calls.length, 0)
})
