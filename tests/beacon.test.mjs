import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import vm from 'node:vm'

const read = file => readFileSync('beacon/' + file, 'utf8')
const manifest = JSON.parse(read('ghost.json'))

function loadBeacon() {
  const context = { __BEACON_TEST__: true, console, setTimeout, clearTimeout, setInterval, clearInterval, Date, JSON, Math, Promise }
  context.globalThis = context
  vm.createContext(context)
  vm.runInContext(read('main.js'), context, { filename: 'main.js' })
  return context.__BEACON__
}
const B = loadBeacon()
// Values created inside the vm realm have foreign prototypes; compare plain copies.
const plain = v => JSON.parse(JSON.stringify(v))

// ------------------------------------------------------------------ fake host

const T0 = Date.UTC(2026, 11, 24, 8, 0, 0)

function kvStore() {
  let value = '{}'
  return {
    read: () => JSON.parse(value),
    size: () => Buffer.byteLength(value),
    fetch: async (path, options) => {
      assert.equal(path, '/kv')
      if (options) {
        assert.equal(options.method, 'PUT')
        assert.ok(Buffer.byteLength(options.body) <= 65536, 'kv body must stay under 64 KiB')
        value = options.body
      }
      return { ok: true, json: async () => JSON.parse(value) }
    }
  }
}

function text(obj) { return { content: [{ type: 'text', text: JSON.stringify(obj) }] } }

function fakeHost(opts = {}) {
  const calls = { host: [], create: [], send: [], notify: [], badge: [], models: 0 }
  const world = {
    groups: opts.groups || [
      { deviceId: 'mac', deviceName: 'MacBook Air', local: true, available: true, ok: true, data: [] },
      { deviceId: 'win', deviceName: 'XD-Win', local: false, available: true, ok: true, data: [] },
      { deviceId: 'off', deviceName: 'Home-Win', local: false, available: false, ok: false, unavailableReason: 'REMOTE_DEVICE_OFFLINE' }
    ],
    runs: {},
    rejectCompact: !!opts.rejectCompact
  }
  const cindy = {
    host: {
      call: async (server, tool, args) => {
        assert.equal(server, 'cindy_scheduler')
        calls.host.push({ tool, args })
        if (tool === 'schedule_list') {
          if (world.rejectCompact && args.compact !== undefined) return { isError: true, content: [{ type: 'text', text: 'INVALID_ARGS: unrecognized key compact' }] }
          return text({ ok: true, groups: world.groups, partial: true })
        }
        if (tool === 'schedule_list_runs') return text({ ok: true, data: world.runs[args.scheduleId] || [] })
        throw Error('unexpected tool ' + tool)
      }
    },
    send: async msg => {
      if (msg.type === 'notify') calls.notify.push(msg)
      if (msg.type === 'badge') calls.badge.push(msg)
      return { ok: true }
    },
    tasks: {
      capabilities: async () => opts.caps || { operations: ['models', 'create', 'send', 'getRun', 'open'], createPermissionMode: true, messageContext: true, remoteRoutes: true },
      models: async () => { calls.models++; return { models: (opts.models || [{ route: { agentKind: 'codex', providerId: 'openai', model: 'gpt-5-mini', effort: 'low', fastMode: false } }]) } },
      create: async args => {
        calls.create.push(args)
        if (opts.createError) { const e = opts.createError(calls.create.length); if (e) throw e }
        return { taskId: 'task-' + calls.create.length, revision: 1 }
      },
      send: async args => { calls.send.push(args); return { runId: 'run-' + calls.send.length } },
      open: async () => ({ opened: true })
    }
  }
  if (opts.deviceSync !== false) {
    cindy.deviceSync = async req => {
      if (opts.deviceSync === 'unsupported') return { ok: false, errorCode: 'UNSUPPORTED_CAPABILITY' }
      if (req.op === 'automationHost') return { ok: true, revision: 3, selected: true, isPrimary: opts.primary !== false, deviceId: 'mac', deviceName: 'MacBook Air' }
      if (req.op === 'selectAutomationHost') return { ok: true }
      return { ok: false, errorCode: 'INVALID_PARAMS' }
    }
  }
  return { cindy, calls, world }
}

function schedule(id, extra = {}) {
  return { id, name: 'Job ' + id, status: 'active', manual: true, lastFiredAt: T0 - 3600e3, ...extra }
}

const ROUTE = { agentKind: 'codex', providerId: 'openai', model: 'gpt-5-mini', effort: 'low', fastMode: false }

async function setup(opts = {}) {
  const host = fakeHost(opts)
  const kv = kvStore()
  let clock = T0
  const beacon = B.createBeacon(host.cindy, { fetch: kv.fetch, now: () => clock, lang: () => opts.lang || 'zh' })
  await beacon.load()
  if (opts.route !== null) beacon.state.config = B.normalizeConfig({ route: opts.route || ROUTE, localEnabled: opts.localEnabled === true }, beacon.state.config)
  return { ...host, kv, beacon, advance: ms => { clock += ms; return clock } }
}

// ------------------------------------------------------------------ manifest & package

test('manifest declares the agreed capabilities and the low client floor', () => {
  assert.equal(manifest.schemaVersion, 3)
  assert.equal(manifest.id, 'beacon')
  assert.equal(manifest.name, '烽燧 Beacon')
  assert.equal(manifest.minCindyVersion, '0.1.137')
  assert.equal(manifest.githubRelease, 'qsoyq/cindy-beacon-plugin', 'in-app updates from GitHub Releases')
  assert.equal(manifest.launch, 'resident')
  assert.equal(manifest.deviceSync, true)
  assert.deepEqual(manifest.agent, { hostTools: ['scheduler'], tasks: true })
  assert.equal(manifest.panel.position, 'tab')
  assert.equal(manifest.badge, true)
  assert.equal(manifest.notify, true)
  assert.equal(manifest.confirm, true)
  assert.ok(!('hiddenTasks' in manifest.agent), 'triage tasks stay visible')
  assert.ok(!('node' in manifest), 'no Node worker needed')
})

test('every referenced file exists and locales match the manifest tools', () => {
  for (const f of [manifest.entry, manifest.icon, manifest.settingsHtml, manifest.panel.html, ...Object.values(manifest.locales), ...Object.values(manifest.readme)])
    assert.ok(existsSync('beacon/' + f), 'missing ' + f)
  const names = manifest.tools.map(t => t.name).sort()
  for (const file of Object.values(manifest.locales)) {
    const loc = JSON.parse(read(file))
    assert.deepEqual(Object.keys(loc.tools).sort(), names)
    assert.ok(loc.name && loc.description && loc.whenToUse && loc.panel.title)
  }
})

test('HTML pages load only same-origin external scripts (CSP blocks inline scripts)', () => {
  for (const page of [manifest.settingsHtml, manifest.panel.html]) {
    const html = read(page)
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i)
    assert.doesNotMatch(html, /\son[a-z]+=/i)
    for (const [, src] of html.matchAll(/<script[^>]*src="\/([^"]+)"/g)) assert.ok(existsSync('beacon/' + src), 'missing script ' + src)
    for (const [, href] of html.matchAll(/<link[^>]*href="\/([^"]+)"/g)) assert.ok(existsSync('beacon/' + href), 'missing style ' + href)
  }
})

// ------------------------------------------------------------------ pure helpers

test('config normalization clamps interval and keeps a full route', () => {
  const c = B.normalizeConfig({ intervalMinutes: 1, scope: 'selected', selected: ['a::1', 'bad', 'a::1'], route: { ...ROUTE, agentDeviceId: 'win', modelGroup: 'g1' } })
  assert.equal(c.intervalMinutes, B.MIN_INTERVAL)
  assert.equal(B.normalizeConfig({ intervalMinutes: 99999 }).intervalMinutes, B.MAX_INTERVAL)
  assert.equal(B.normalizeConfig({}).intervalMinutes, 42)
  assert.deepEqual([...c.selected], ['a::1'])
  assert.equal(c.route.agentDeviceId, 'win')
  assert.equal(c.route.modelGroup, 'g1')
  assert.equal(B.normalizeConfig({ route: { model: 'x' } }).route, null)
})

test('scanRuns reports only finished failures after the mark and tracks running runs', () => {
  const mark = [T0, T0 - 10, 0]
  const runs = [
    { id: 'r4', status: 'running', firedAt: T0 + 40 },
    { id: 'r3', status: 'failed', firedAt: T0 + 20, finishedAt: T0 + 30, errorMsg: 'boom' },
    { id: 'r2', status: 'success', firedAt: T0 + 5, finishedAt: T0 + 10 },
    { id: 'r1', status: 'failed', firedAt: T0 - 50, finishedAt: T0 - 40 }
  ]
  const res = B.scanRuns(runs, mark, T0 + 40)
  assert.deepEqual(plain(res.failures.map(r => r.id)), ['r3'])
  assert.deepEqual([...res.mark], [T0 + 30, T0 + 40, 1])
})

test('overdue detection needs an active timed schedule well past its due time', () => {
  const now = T0
  assert.equal(B.isOverdue({ status: 'active', manual: false, nextFireAt: now - 31 * 60e3, lastFiredAt: now - 90 * 60e3 }, now), true)
  assert.equal(B.isOverdue({ status: 'active', manual: false, nextFireAt: now - 10 * 60e3, lastFiredAt: 0 }, now), false)
  assert.equal(B.isOverdue({ status: 'paused', manual: false, nextFireAt: now - 90 * 60e3 }, now), false)
  assert.equal(B.isOverdue({ status: 'active', manual: true, nextFireAt: now - 90 * 60e3 }, now), false)
})

test('tool results are parsed and host errors keep their code', () => {
  assert.deepEqual(B.parseToolResult(text({ ok: true, data: [1] })).data, [1])
  assert.throws(() => B.parseToolResult(text({ ok: false, errorCode: 'NOT_FOUND' })), err => err.code === 'NOT_FOUND')
  assert.throws(() => B.parseToolResult({ isError: true, content: [{ type: 'text', text: 'nope' }] }), err => err.code === 'HOST_TOOL_ERROR')
})

test('task message sends no external notification by default and uses the custom instruction verbatim', () => {
  const findings = [{ kind: 'failure', name: 'PR 合并提醒', deviceId: 'mac', deviceName: 'Mac', local: true, scheduleId: 's1', runId: 'r1', trigger: 'Webhook 事件', firedAt: T0, finishedAt: T0 + 1, recovered: true, error: 'ValueError' }]
  const def = B.buildTaskMessage({ findings, offline: [], patrolAt: T0, hostName: 'Mac', notifyInstruction: '', lang: 'zh' })
  assert.doesNotMatch(def.text, /bark/i)
  assert.match(def.text, /不要调用任何外部通知工具/)
  assert.match(def.text, /只读/)
  assert.match(def.context, /device: local/)
  assert.match(def.context, /已恢复: 是/)
  const custom = B.buildTaskMessage({ findings, offline: [{ deviceName: 'Home', reason: 'REMOTE_DEVICE_OFFLINE' }], patrolAt: T0, hostName: '', notifyInstruction: '用 Slack 私信我', lang: 'en' })
  assert.match(custom.text, /用 Slack 私信我/)
  assert.doesNotMatch(custom.text, /bark/i)
  assert.match(custom.text, /ghost_info/)
  assert.match(custom.context, /REMOTE_DEVICE_OFFLINE/)
})

// ------------------------------------------------------------------ engine

test('first patrol sets a baseline; later failures open exactly one auto-approved triage task', async () => {
  const s = await setup()
  s.world.groups[0].data = [schedule('a')]
  s.world.groups[1].data = [schedule('b')]
  const first = await s.beacon.patrol('timer')
  assert.equal(first.status, 'baseline')
  assert.equal(s.calls.create.length, 0)
  assert.equal(s.calls.host.filter(c => c.tool === 'schedule_list_runs').length, 0)

  s.advance(42 * 60e3)
  s.world.groups[1].data = [schedule('b', { lastFiredAt: T0 + 60e3 })]
  s.world.runs.b = [{ id: 'run-b1', status: 'failed', firedAt: T0 + 60e3, finishedAt: T0 + 61e3, errorMsg: 'Traceback… ValueError', triggerSource: 'webhook' }]
  const second = await s.beacon.patrol('timer')
  assert.equal(second.failures, 1)
  assert.equal(second.outcome.status, 'dispatched')
  assert.equal(s.calls.create.length, 1)
  assert.equal(s.calls.create[0].permissionMode, 'auto')
  assert.deepEqual(plain(s.calls.create[0].route), ROUTE)
  assert.match(s.calls.create[0].title, /烽燧/)
  const runsCall = s.calls.host.find(c => c.tool === 'schedule_list_runs')
  assert.equal(runsCall.args.device, 'win', 'remote schedules are read on their own device')
  assert.equal(s.calls.send.length, 1)
  assert.match(s.calls.send[0].context, /run-b1/)
  assert.doesNotMatch(s.calls.send[0].text, /bark/i)
  assert.equal(s.calls.badge.length, 1)
  assert.equal(s.calls.notify.length, 0, 'no toast when triage was dispatched')
  assert.deepEqual(plain(second.offline.map(o => o.deviceId)), ['off'])

  s.advance(42 * 60e3)
  const third = await s.beacon.patrol('timer')
  assert.equal(third.failures, 0)
  assert.equal(s.calls.create.length, 1, 'the same failure is never reported twice')
  assert.ok(s.kv.size() < 60000)
})

test('smart route: passed to tasks.create unchanged, no fixed-model precheck, labelled by route name', async () => {
  const SMART = { agentKind: 'acp', providerId: 'acp-plugin:x:agy', model: 'gemini-4-neon', effort: 'medium', fastMode: false, agentDeviceId: 'af0c', modelGroup: 'g-1' }
  const s = await setup({ route: SMART, models: [{ route: { agentKind: 'cc', providerId: 'anthropic', model: 'other' } }] })
  s.beacon.state.config = B.normalizeConfig({ route: SMART }, s.beacon.state.config)
  s.world.groups[0].data = [schedule('a')]
  await s.beacon.patrol()
  s.advance(60e3)
  s.world.groups[0].data = [schedule('a', { lastFiredAt: T0 + 30e3 })]
  s.world.runs.a = [{ id: 'x', status: 'failed', firedAt: T0 + 30e3, finishedAt: T0 + 31e3 }]
  const c = await s.beacon.patrol()
  assert.equal(c.outcome.status, 'dispatched')
  assert.equal(s.calls.models, 0, 'smart routes are not checked against the fixed model list')
  assert.deepEqual(plain(s.calls.create[0].route), SMART)
  assert.equal(B.routeLabel(SMART, '日常路由', true), '智能路由：日常路由（强度 中，当前来源 gemini-4-neon）')
  assert.match(B.routeLabel(SMART, '', false), /^Smart route: g-1 /)
  assert.doesNotMatch(B.routeLabel(ROUTE, '', true), /智能路由/)
})

test('status resolves the smart route name from /agent-models for display only', async () => {
  const host = fakeHost()
  const kv = kvStore()
  let hits = 0
  const beacon = B.createBeacon(host.cindy, { fetch: kv.fetch, now: () => T0, lang: () => 'zh', modelsFetch: async () => { hits++; return { json: async () => ({ ok: true, models: [], modelGroups: [{ id: 'g-1', name: '日常路由' }] }) } } })
  await beacon.load()
  await beacon.handleRequest('save-config', { config: { route: { agentKind: 'acp', providerId: 'p', model: 'm', modelGroup: 'g-1' } } })
  const st = await beacon.handleRequest('get-state', {})
  assert.equal(st.routeLabel, '智能路由：日常路由（当前来源 m）', 'no effort part when the route has none')
  assert.equal(hits, 1, 'name is cached per route id')
})

test('permission capped by the user card: falls back to the default permission with a new key', async () => {
  const s = await setup({ createError: n => n === 1 ? Object.assign(new Error('Requested permission exceeds plugin dispatch policy'), {}) : null })
  s.world.groups[0].data = [schedule('a')]
  await s.beacon.patrol()
  s.advance(60e3)
  s.world.groups[0].data = [schedule('a', { lastFiredAt: T0 + 30e3 })]
  s.world.runs.a = [{ id: 'x', status: 'failed', firedAt: T0 + 30e3, finishedAt: T0 + 31e3 }]
  const c = await s.beacon.patrol()
  assert.equal(c.outcome.status, 'dispatched')
  assert.equal(c.outcome.permission, 'default')
  assert.equal(s.calls.create.length, 2)
  assert.equal(s.calls.create[0].permissionMode, 'auto')
  assert.ok(!('permissionMode' in s.calls.create[1]))
  assert.notEqual(s.calls.create[0].requestKey, s.calls.create[1].requestKey)
  assert.match(s.calls.badge[0].summary, /默认权限/)
})

test('auto-fix is off by default, can only be enabled through a host confirmation', async () => {
  const s = await setup()
  assert.equal(s.beacon.state.config.autoFix, false)
  await s.beacon.handleRequest('save-config', { config: { autoFix: true } })
  assert.equal(s.beacon.state.config.autoFix, false, 'save-config cannot bypass the confirmation')
  await assert.rejects(s.beacon.handleRequest('set-auto-fix', { enable: true }), err => err.code === 'UNSUPPORTED_CAPABILITY')
  let asked = 0
  s.cindy.confirm = async req => { asked++; assert.equal(req.danger, true); return { ok: true, confirmed: asked > 1 } }
  const cancelled = await s.beacon.handleRequest('set-auto-fix', { enable: true })
  assert.equal(cancelled.cancelled, true)
  assert.equal(s.beacon.state.config.autoFix, false)
  await s.beacon.handleRequest('set-auto-fix', { enable: true })
  assert.equal(s.beacon.state.config.autoFix, true)
  s.cindy.confirm = async () => ({ ok: false, errorCode: 'BUSY' })
  await s.beacon.handleRequest('set-auto-fix', { enable: false })
  assert.equal(s.beacon.state.config.autoFix, false, 'turning off needs no confirmation')
})

test('auto-fix tasks ask for full access, step down to Auto when capped, and drop the read-only rule', async () => {
  const s = await setup({ createError: n => n === 1 ? Object.assign(new Error('denied'), { code: 'PERMISSION_DENIED' }) : null })
  s.beacon.state.config = B.normalizeConfig({ autoFix: true }, s.beacon.state.config)
  s.world.groups[0].data = [schedule('a')]
  await s.beacon.patrol()
  s.advance(60e3)
  s.world.groups[0].data = [schedule('a', { lastFiredAt: T0 + 30e3 })]
  s.world.runs.a = [{ id: 'x', status: 'failed', firedAt: T0 + 30e3, finishedAt: T0 + 31e3 }]
  const c = await s.beacon.patrol()
  assert.equal(s.calls.create[0].permissionMode, 'bypassPermissions')
  assert.equal(s.calls.create[1].permissionMode, 'auto')
  assert.equal(c.outcome.permission, 'auto')
  assert.equal(c.outcome.autoFix, true)
  assert.match(s.calls.create[0].title, /修复/)
  assert.doesNotMatch(s.calls.send[0].text, /只读/)
  assert.match(s.calls.send[0].text, /不要删除自动化/)
  assert.match(s.calls.badge[0].summary, /自动审批/)
})

test('no model selected: never creates a task, only alerts in-app', async () => {
  const s = await setup({ route: null })
  s.world.groups[0].data = [schedule('a')]
  await s.beacon.patrol()
  s.advance(60e3)
  s.world.groups[0].data = [schedule('a', { lastFiredAt: T0 + 30e3 })]
  s.world.runs.a = [{ id: 'x', status: 'failed', firedAt: T0 + 30e3, finishedAt: T0 + 31e3 }]
  const c = await s.beacon.patrol()
  assert.equal(c.outcome.reason, 'no-model')
  assert.equal(s.calls.create.length, 0)
  assert.equal(s.calls.notify.length, 1)
  assert.equal(s.beacon.state.history.length, 1)
})

test('selected model no longer available in Cindy: skip triage', async () => {
  const s = await setup({ models: [{ route: { agentKind: 'cc', providerId: 'anthropic', model: 'other' } }] })
  s.world.groups[0].data = [schedule('a')]
  await s.beacon.patrol()
  s.advance(60e3)
  s.world.groups[0].data = [schedule('a', { lastFiredAt: T0 + 30e3 })]
  s.world.runs.a = [{ id: 'x', status: 'failed', firedAt: T0 + 30e3, finishedAt: T0 + 31e3 }]
  const c = await s.beacon.patrol()
  assert.equal(c.outcome.reason, 'model-unavailable')
  assert.equal(s.calls.create.length, 0)
})

test('route rejected at create time is treated as model unavailable', async () => {
  const s = await setup({ createError: () => Object.assign(new Error('gone'), { code: 'ROUTE_UNAVAILABLE' }) })
  s.world.groups[0].data = [schedule('a')]
  await s.beacon.patrol()
  s.advance(60e3)
  s.world.groups[0].data = [schedule('a', { lastFiredAt: T0 + 30e3 })]
  s.world.runs.a = [{ id: 'x', status: 'failed', firedAt: T0 + 30e3, finishedAt: T0 + 31e3 }]
  const c = await s.beacon.patrol()
  assert.equal(c.outcome.reason, 'model-unavailable')
  assert.equal(s.beacon.state.pending, null)
})

test('uncertain delivery keeps the same request keys and is finished on the next patrol', async () => {
  const s = await setup({ createError: n => n === 1 ? Object.assign(new Error('?'), { code: 'DELIVERY_UNCERTAIN' }) : null })
  s.world.groups[0].data = [schedule('a')]
  await s.beacon.patrol()
  s.advance(60e3)
  s.world.groups[0].data = [schedule('a', { lastFiredAt: T0 + 30e3 })]
  s.world.runs.a = [{ id: 'x', status: 'failed', firedAt: T0 + 30e3, finishedAt: T0 + 31e3 }]
  const c1 = await s.beacon.patrol()
  assert.equal(c1.outcome.status, 'retry')
  assert.ok(s.beacon.state.pending)
  s.advance(42 * 60e3)
  const c2 = await s.beacon.patrol()
  assert.equal(c2.previous.status, 'dispatched')
  assert.equal(s.calls.create.length, 2)
  assert.equal(s.calls.create[0].requestKey, s.calls.create[1].requestKey, 'retry reuses the original request key')
  assert.equal(s.calls.send.length, 1)
  assert.equal(s.beacon.state.pending, null)
})

test('this computer is not the patrol host: no scheduler calls at all', async () => {
  const s = await setup({ primary: false })
  const c = await s.beacon.patrol()
  assert.equal(c.status, 'not-host')
  assert.equal(s.calls.host.length, 0)
})

test('old hosts without automation-host support fall back to the local switch', async () => {
  const off = await setup({ deviceSync: 'unsupported' })
  assert.equal((await off.beacon.patrol()).status, 'not-host')
  const on = await setup({ deviceSync: false, localEnabled: true })
  const role = await on.beacon.resolveRole()
  assert.equal(role.mode, 'local')
  assert.equal((await on.beacon.patrol()).status, 'baseline')
})

test('hosts that reject `compact` are retried without it', async () => {
  const s = await setup({ rejectCompact: true })
  s.world.groups[0].data = [schedule('a')]
  const c = await s.beacon.patrol()
  assert.equal(c.status, 'baseline')
  const lists = s.calls.host.filter(x => x.tool === 'schedule_list')
  assert.equal(lists.length, 2)
  assert.equal(lists[1].args.compact, undefined)
})

test('an automation created after the previous patrol has its first failures reported', async () => {
  const s = await setup()
  s.world.groups[0].data = [schedule('a')]
  await s.beacon.patrol()
  s.advance(5 * 60e3)
  s.world.groups[0].data = [schedule('a'), schedule('n', { lastFiredAt: T0 + 2 * 60e3 })]
  s.world.runs.n = [{ id: 'n1', status: 'failed', firedAt: T0 + 2 * 60e3, finishedAt: T0 + 2 * 60e3 + 5 }]
  const c = await s.beacon.patrol()
  assert.equal(c.failures, 1)
  assert.equal(s.calls.create.length, 1)
  s.advance(5 * 60e3)
  const again = await s.beacon.patrol()
  assert.equal(again.failures, 0, 'reported once')
  // A schedule that already existed before the previous patrol (createdAt known) is not backfilled.
  s.world.groups[0].data = [schedule('a'), schedule('n', { lastFiredAt: T0 + 2 * 60e3 }), schedule('old', { createdAt: T0 - 86400e3, lastFiredAt: T0 + 60e3 })]
  s.world.runs.old = [{ id: 'o1', status: 'failed', firedAt: T0 + 60e3, finishedAt: T0 + 61e3 }]
  s.advance(5 * 60e3)
  assert.equal((await s.beacon.patrol()).failures, 0)
})

test('selected scope ignores other automations and does not backfill when they are added later', async () => {
  const s = await setup()
  s.beacon.state.config = B.normalizeConfig({ scope: 'selected', selected: ['mac::a'] }, s.beacon.state.config)
  s.world.groups[0].data = [schedule('a'), schedule('z')]
  await s.beacon.patrol()
  s.advance(60e3)
  s.world.groups[0].data = [schedule('a'), schedule('z', { lastFiredAt: T0 + 30e3 })]
  s.world.runs.z = [{ id: 'zz', status: 'failed', firedAt: T0 + 30e3, finishedAt: T0 + 31e3 }]
  const c = await s.beacon.patrol()
  assert.equal(c.failures, 0)
  assert.equal(s.calls.host.filter(x => x.tool === 'schedule_list_runs').length, 0)
  s.beacon.state.config = B.normalizeConfig({ scope: 'all' }, s.beacon.state.config)
  s.advance(60e3)
  const c2 = await s.beacon.patrol()
  assert.equal(c2.failures, 0, 'adding to scope never reports past failures')
})

test('overdue timed schedules are reported once per due time', async () => {
  const s = await setup()
  s.world.groups[0].data = [schedule('cron', { manual: false, nextFireAt: T0 + 5 * 60e3, lastFiredAt: T0 - 60e3, cronExpr: '*/5 * * * *', timezone: 'UTC' })]
  await s.beacon.patrol()
  s.advance(60 * 60e3)
  const c = await s.beacon.patrol()
  assert.equal(c.overdue, 1)
  assert.match(s.calls.send[0].context, /定时漏跑/)
  s.advance(42 * 60e3)
  const c2 = await s.beacon.patrol()
  assert.equal(c2.overdue, 0)
})

test('timer waits for the configured interval and the UI bridge saves config through the logic page', async () => {
  const s = await setup()
  assert.equal(await s.beacon.tick(), null, 'first patrol waits one minute after start')
  s.advance(61e3)
  assert.equal((await s.beacon.tick()).status, 'baseline')
  assert.equal(await s.beacon.tick(), null)
  const saved = await s.beacon.handleRequest('save-config', { config: { intervalMinutes: 10, notifyInstruction: 'x' } })
  assert.equal(saved.config.intervalMinutes, 10)
  assert.equal(s.kv.read().config.intervalMinutes, 10)
  s.advance(10 * 60e3)
  assert.equal((await s.beacon.tick()).status, 'ok')
  const state = await s.beacon.handleRequest('get-state', {})
  assert.equal(state.caps.open, true)
  assert.equal(state.role.mode, 'account')
})
