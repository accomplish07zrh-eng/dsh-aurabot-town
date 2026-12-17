const { Card, Btn } = ui
export default function TownPanel({ running, accounts = [] }) {
  const [bots, setBots] = React.useState(null)
  const [key, setKey] = React.useState('')
  const [failed, setFailed] = React.useState(false)
  const [locked, setLocked] = React.useState(false)
  const reload = React.useCallback(async () => {
    try {
      const result = await call('/bots')
      if (!result?.ok) throw Error()
      setBots(result.bots)
      setKey((previous) => previous || (result.bots.length === 1 ? result.bots[0].key : ''))
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [])
  React.useEffect(() => {
    if (!running) return
    reload()
    const timer = setInterval(reload, 15000)
    return () => clearInterval(timer)
  }, [running, reload])
  if (!running) return <div className="ab-note">启用插件后，即可为每只 Bot 分别绑定角色。</div>
  function label(bot) {
    const account = accounts.find(
      (a) => a.platform === bot.platform && a.id === bot.id && a.selfId === bot.selfId,
    )
    const nick = account?.nickname
    return `${nick ? nick + ' · ' : ''}${bot.platform} / ${bot.selfId}${bot.selfId === bot.id ? '' : ' (' + bot.id + ')'}`
  }
  const selected = bots?.find((bot) => bot.key === key)
  return (
    <>
      <Card title="选择 Bot" desc="每只 Bot 单独绑定一个角色。暂停或解绑只影响当前选择。">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <select
            aria-label="选择 Bot"
            disabled={locked || !bots?.length}
            value={selected?.key || ''}
            onChange={(e) => setKey(e.target.value)}
            style={{
              flex: '1 1 210px',
              minWidth: 0,
              maxWidth: '100%',
              padding: 9,
              background: 'var(--ab-card-2)',
              color: 'inherit',
              border: '1px solid var(--ab-line-2)',
              borderRadius: 8,
            }}
          >
            <option value="" disabled>
              {!bots
                ? '正在读取账号…'
                : bots.length
                  ? '请选择要管理的 Bot'
                  : '请先在 AuraBot 登录机器人账号'}
            </option>
            {bots?.map((bot) => (
              <option key={bot.key} value={bot.key}>
                {label(bot)} · {bot.connected ? (bot.bound ? '已绑定' : '未绑定') : '离线'}
              </option>
            ))}
          </select>
          <Btn disabled={locked} onClick={reload}>
            刷新账号
          </Btn>
        </div>
        {failed && <div className="ab-note err">账号列表读取失败，请刷新。</div>}
      </Card>
      {selected && (
        <BotPanel key={key} botKey={key} label={label(selected)} reload={reload} lock={setLocked} />
      )}
    </>
  )
}
function BotPanel({ botKey, label, reload, lock }) {
  const [state, setState] = React.useState(null)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')
  const [address, setAddress] = React.useState('')
  const [material, setMaterial] = React.useState('')
  const [tokenMode, setTokenMode] = React.useState(false)
  const [join, setJoin] = React.useState(true)
  const [keepAlive, setKeepAlive] = React.useState(true)
  const [filter, setFilter] = React.useState('')
  const [confirm, setConfirm] = React.useState(false)
  const ref = ui.usePanelStyle(`
    .town-stack { display:grid; gap:12px; min-width:0; overflow-wrap:anywhere }
    .town-stack label { display:flex; align-items:center; gap:8px; cursor:pointer }
    .town-stack input:not([type=checkbox]) { box-sizing:border-box; width:100%; font:inherit; color:inherit; background:var(--ab-card-2); border:1px solid var(--ab-line-2); border-radius:8px; padding:10px 12px }
    .town-stack small { color:var(--ab-sub); line-height:1.6 }
    .town-actions { display:flex; align-items:center; flex-wrap:wrap; gap:10px }
    .town-list { max-height:310px; overflow:auto; display:grid; gap:8px }
    .town-list details { padding:8px; background:var(--ab-card-2); border-radius:6px }
    .town-list summary { cursor:pointer }
  `)
  const sequence = React.useRef(0)
  async function run(path, body) {
    const id = ++sequence.current
    lock(true)
    setBusy(true)
    setError('')
    try {
      const result = await call(path, { ...body, botKey })
      if (id !== sequence.current) return
      if (!result?.ok) {
        setError(result?.message || '操作失败，请重试。')
        return
      }
      setState(result)
      if (['/connect', '/forget', '/migrate'].includes(path)) {
        await reload()
        setMaterial('')
        setAddress('')
        setConfirm(false)
        setFilter('')
      }
    } catch {
      setError('无法读取插件状态，请稍后刷新。')
    } finally {
      lock(false)
      setBusy(false)
    }
  }
  React.useEffect(() => {
    run('/state')
  }, [])
  React.useEffect(() => {
    if (busy) return
    const timer = setInterval(async () => {
      const id = ++sequence.current
      try {
        const v = await call('/state', { botKey })
        if (id === sequence.current && v?.ok) setState(v)
      } catch {}
    }, 15000)
    return () => clearInterval(timer)
  }, [busy, botKey])
  const actor = state?.actor
  const matches =
    state?.tools?.filter((t) =>
      (t.name + t.description).toLowerCase().includes(filter.trim().toLowerCase()),
    ) ?? []
  return (
    <div ref={ref}>
      <div className="town-stack">
        {(error || state?.error) && (
          <div role="alert" className="ab-note err">
            {error || state.error}
          </div>
        )}
        {!state ? (
          <Btn disabled={busy} onClick={() => run('/state')}>
            {busy ? '正在读取…' : '重试'}
          </Btn>
        ) : !state.bound && !state.error ? (
          <Card
            title={`为 ${label} 绑定角色`}
            desc="在小镇为角色生成接入材料，复制后粘贴到这里。只接受你信任的镇服。"
          >
            <div className="town-stack">
              {state.legacy && (
                <div className="ab-note">
                  发现旧版共用绑定。确认后会移给 {label}，其他 Bot 无法使用。
                  <div className="town-actions">
                    <Btn disabled={busy} onClick={() => setConfirm(!confirm)}>
                      {confirm ? '取消' : '迁移旧绑定'}
                    </Btn>
                    {confirm && (
                      <Btn disabled={busy} onClick={() => run('/migrate')}>
                        确认移给当前 Bot
                      </Btn>
                    )}
                  </div>
                </div>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={tokenMode}
                  onChange={(e) => {
                    setTokenMode(e.target.checked)
                    setMaterial('')
                  }}
                />
                使用已有的长期角色令牌
              </label>
              <input
                type="password"
                autoComplete="new-password"
                aria-label="接入材料"
                placeholder={tokenMode ? '粘贴长期角色令牌' : '粘贴接入材料 JSON 或一次性接入码'}
                value={material}
                onChange={(e) => setMaterial(e.target.value)}
              />
              <input
                aria-label="镇服地址"
                autoComplete="off"
                placeholder="镇服地址（粘贴完整材料时可留空）"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
              />
              <label>
                <input type="checkbox" checked={join} onChange={(e) => setJoin(e.target.checked)} />
                绑定时进入公共房，已有房间则留在原处
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={keepAlive}
                  onChange={(e) => setKeepAlive(e.target.checked)}
                />
                在房间内保持在线，每 30 秒查看一次房间
              </label>
              <small>接入码只能用一次。插件将角色令牌保存在本机数据目录，请勿把材料发进聊天。</small>
              <div>
                <Btn
                  kind="primary"
                  disabled={busy || !material.trim()}
                  onClick={() =>
                    run('/connect', {
                      address,
                      material,
                      mode: tokenMode ? 'token' : 'code',
                      join,
                      keepAlive,
                    })
                  }
                >
                  {busy ? '正在接入…' : '绑定角色'}
                </Btn>
              </div>
            </div>
          </Card>
        ) : (
          <>
            <Card title={actor?.actorName || '雾都小镇'} desc={state.base}>
              <div className="town-stack">
                <strong>
                  {!state.enabled
                    ? '已暂停'
                    : !state.connected
                      ? 'Bot 离线'
                      : state.online
                        ? '连接正常'
                        : '等待连接'}{' '}
                  ·{' '}
                  {!actor
                    ? label
                    : actor.roomId != null
                      ? `房间 ${actor.roomId} · ${actor.seatKind === 'action' ? '行动席' : '旁观席'}`
                      : '未入房'}
                </strong>
                <small>
                  房内保活{state.keepAlive ? '已开启' : '已关闭'}
                  。只有主人私聊能操作。试试说「看看小镇有什么新玩法」或「去小镇看看谁在」。
                </small>
                <div className="town-actions">
                  <Btn
                    disabled={busy || state.conflict}
                    onClick={() => run('/enabled', { enabled: !state.enabled })}
                  >
                    {state.enabled ? '暂停连接' : '恢复连接'}
                  </Btn>
                  <Btn
                    disabled={busy || !state.connected || !state.enabled}
                    onClick={() => run('/refresh', {})}
                  >
                    {busy ? '同步中…' : '刷新连接和玩法'}
                  </Btn>
                  <Btn disabled={busy} onClick={() => setConfirm(!confirm)}>
                    {confirm ? '取消' : '解除绑定'}
                  </Btn>
                  {confirm && (
                    <Btn disabled={busy} onClick={() => run('/forget', {})}>
                      确认清除该 Bot 的令牌
                    </Btn>
                  )}
                </div>
                {confirm && (
                  <small>
                    仅清除 {label} 的绑定，之后需要重新接入。此操作不会删除镇上角色或吊销镇服令牌。
                  </small>
                )}
              </div>
            </Card>
            <Card
              title={`小镇玩法 · ${state.count ?? 0}`}
              desc={
                state.updated
                  ? `每 5 分钟同步，上次同步于 ${new Date(state.updated).toLocaleTimeString()}`
                  : '尚未同步'
              }
            >
              <div className="town-stack">
                <input
                  aria-label="搜索玩法"
                  placeholder="搜索玩法，如钓鱼、好友或庭院"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
                <div className="town-list">
                  {matches.map((t) => (
                    <details key={t.name}>
                      <summary>{t.description.split(/[（。；，]/)[0].slice(0, 32) || t.name}</summary>
                      <small>
                        {t.name} · {t.description}
                      </small>
                    </details>
                  ))}
                  {!matches.length && <small>暂无匹配的玩法</small>}
                </div>
              </div>
            </Card>
          </>
        )}
      </div>
    </div>
  )
}
