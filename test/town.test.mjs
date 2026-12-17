import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { json } from 'node:stream/consumers'
import { apply } from '../modules/town-fish/lib/index.js'
import { parseMaterial } from '../modules/town-fish/lib/town.js'

const code = 'A'.repeat(24),
  token = 'x'.repeat(43)
const descriptor = (name, required = []) => ({
  name,
  description: '探索小镇',
  inputSchema: { type: 'object', properties: {}, required },
})
const privateChat = { target: { type: 'private' }, session: { authority: 5 }, sessionId: 'a' }
async function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'town-fish-'))
  const data = {
    tools: [descriptor('town_observe'), descriptor('town_leave_room'), descriptor('other_tool')],
    claims: 0,
    lists: 0,
    calls: [],
    joins: 0,
    room: null,
    owner: true,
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
      return reply({ ok: true, data: { token } })
    }
    assert.equal(req.headers.authorization, 'Bearer ' + token)
    assert.ok(readFileSync(join(root, 'connection.json'), 'utf8').includes(token))
    if (data.denied) return reply({}, data.denied)
    if (req.url === '/v1/agent/status')
      return reply({ ok: true, actorId: 7, actorName: '鱼', roomId: data.room })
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
      if (data.broken) return rpc({ tools: null })
      data.onList?.()
      if (data.next && !params.cursor) return rpc({ tools: data.tools, nextCursor: 'page2' })
      return rpc({ tools: data.next ?? data.tools })
    }
    assert.equal(method, 'tools/call')
    data.calls.push(params)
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
      on: (_, fn) => (data.stop = fn),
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
  const connect = (opts = {}) =>
    routes['/connect']({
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
  return { data, routes, boot, connect, use, address, file: join(root, 'connection.json') }
}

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
  const { data, connect, boot, file, routes, use } = await setup(t)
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
  assert.equal((await use('status')).actor.actorId, 7)
  const old = data.factory(privateChat)[0]
  assert.equal(routes['/forget']().bound, false)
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
  const { data, connect, routes, address } = await setup(t)
  data.denied = 401
  const state = await connect({ material: token, mode: 'token', address })
  assert.equal(data.claims, 0)
  assert.ok(state.bound)
  assert.match(state.error, /失效/)
  data.denied = 403
  assert.match((await routes['/refresh']()).error, /拒绝/)
  data.denied = 0
  assert.equal((await routes['/refresh']()).online, true)
})
test('后台定时同步新玩法，无需聊天触发，也不会自动入房', async (t) => {
  const { data, connect, use, routes } = await setup(t)
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  await connect()
  data.tools.push(descriptor('town_arrived'))
  await data.tick()
  assert.equal(data.lists, 1)
  Date.now.mock.mockImplementation(() => now + 300001)
  await data.tick()
  assert.equal(data.lists, 2)
  assert.equal(routes['/state']().count, 3)
  assert.equal((await use('catalog', { name: 'town_arrived' })).ok, true)
  assert.equal(data.joins, 0)
  assert.equal(data.calls.length, 0)
})
