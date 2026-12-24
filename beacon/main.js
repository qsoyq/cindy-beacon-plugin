'use strict'
// 烽燧 Beacon — logic page.
// Patrols every online computer's Cindy automations on a timer, finds new failed runs and
// overdue cron schedules, then opens ONE read-only triage task per patrol with the model the
// user picked in settings. The plugin never touches notification secrets or other plugins: the
// triage prompt carries the user's own notification instruction; empty = no external notification.
//
// Host floor: 0.1.137 (agent.hostTools scheduler + cindy.host.call). Newer capabilities are
// detected at run time and degrade gracefully (see README "兼容性").

const CHANNEL = 'beacon'
const SCHEMA = 1
const DEFAULT_INTERVAL = 42
const MIN_INTERVAL = 5
const MAX_INTERVAL = 1440
const TICK_MS = 60 * 1000
const FIRST_PATROL_DELAY_MS = 60 * 1000
const OVERDUE_GRACE_MS = 30 * 60 * 1000
const ROLE_CACHE_MS = 24 * 60 * 60 * 1000
const RUNS_LIMIT = 20
const FETCH_CONCURRENCY = 4
const HISTORY_MAX = 12
const CARRY_MAX = 30
const MAX_ITEMS_PER_TASK = 40
const ERROR_SNIPPET = 600
const CONTEXT_MAX = 12000
const FAILED_STATUSES = new Set(['failed', 'error', 'timeout'])
const MODEL_UNAVAILABLE_CODES = new Set(['ROUTE_UNAVAILABLE', 'MODEL_UNAVAILABLE', 'INVALID_ROUTE', 'PROVIDER_UNAVAILABLE'])
const RETRY_CODES = new Set(['DELIVERY_UNCERTAIN', 'HOST_NOT_READY', 'TASK_BUSY'])

const env = {
  now: () => Date.now(),
  lang: () => {
    try { return String(globalThis.navigator?.language || 'zh').toLowerCase().startsWith('zh') ? 'zh' : 'en' } catch { return 'zh' }
  }
}

// ---------------------------------------------------------------- config

function defaultConfig() {
  return { intervalMinutes: DEFAULT_INTERVAL, scope: 'all', selected: [], route: null, notifyInstruction: '', localEnabled: false, autoFix: false }
}

function normalizeRoute(route) {
  if (!route || typeof route !== 'object') return null
  const { agentKind, providerId, model } = route
  if (typeof agentKind !== 'string' || !agentKind || typeof model !== 'string' || !model) return null
  const out = { agentKind, model, providerId: typeof providerId === 'string' ? providerId : '' }
  out.effort = typeof route.effort === 'string' ? route.effort : ''
  out.fastMode = route.fastMode === true || route.fastMode === 'ultrafast' ? route.fastMode : false
  if (typeof route.agentDeviceId === 'string' && route.agentDeviceId) out.agentDeviceId = route.agentDeviceId
  if (typeof route.modelGroup === 'string' && route.modelGroup) out.modelGroup = route.modelGroup
  return out
}

function normalizeConfig(input, base = defaultConfig()) {
  const src = input && typeof input === 'object' ? input : {}
  const out = { ...defaultConfig(), ...base }
  if (src.intervalMinutes !== undefined) {
    const n = Math.round(Number(src.intervalMinutes))
    out.intervalMinutes = Number.isFinite(n) ? Math.min(MAX_INTERVAL, Math.max(MIN_INTERVAL, n)) : DEFAULT_INTERVAL
  }
  if (src.scope !== undefined) out.scope = src.scope === 'selected' ? 'selected' : 'all'
  if (src.selected !== undefined) {
    out.selected = Array.isArray(src.selected)
      ? [...new Set(src.selected.filter(v => typeof v === 'string' && v.includes('::') && v.length <= 300))].slice(0, 500)
      : []
  }
  if (src.route !== undefined) out.route = normalizeRoute(src.route)
  if (src.notifyInstruction !== undefined) out.notifyInstruction = String(src.notifyInstruction || '').slice(0, 1000)
  if (src.localEnabled !== undefined) out.localEnabled = src.localEnabled === true
  if (src.autoFix !== undefined) out.autoFix = src.autoFix === true
  return out
}

function emptyState() {
  return { v: SCHEMA, config: defaultConfig(), marks: {}, overdue: {}, baselineAt: 0, lastCycleAt: 0, lastCycle: null, history: [], carry: [], pending: null, role: null, seq: 0 }
}

// ---------------------------------------------------------------- pure helpers

function codeError(code, message) {
  return Object.assign(new Error(message || code), { code })
}

function parseToolResult(result) {
  if (!result || typeof result !== 'object') throw codeError('HOST_CALL_FAILED', 'Empty host tool result')
  const text = Array.isArray(result.content) ? result.content.filter(c => c && c.type === 'text').map(c => c.text).join('') : ''
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = null }
  if (result.isError) {
    const code = data?.errorCode || data?.code || 'HOST_TOOL_ERROR'
    throw codeError(code, data?.message || text || code)
  }
  if (data && data.ok === false) throw codeError(data.errorCode || data.code || 'HOST_TOOL_ERROR', data.message || data.errorCode || 'Tool failed')
  return data
}

function deviceGroups(listData) {
  if (Array.isArray(listData?.groups)) {
    return listData.groups.map(g => ({
      deviceId: String(g.deviceId || ''),
      deviceName: String(g.deviceName || g.deviceId || ''),
      local: g.local === true,
      available: g.available !== false && g.ok !== false,
      reason: String(g.unavailableReason || g.code || ''),
      schedules: Array.isArray(g.data) ? g.data : []
    }))
  }
  // Older shape: local list only.
  return [{ deviceId: 'local', deviceName: '', local: true, available: true, reason: '', schedules: Array.isArray(listData?.data) ? listData.data : [] }]
}

function scopeKey(deviceId, scheduleId) { return deviceId + '::' + scheduleId }

function inScope(config, group, schedule) {
  if (config.scope !== 'selected') return true
  const keys = new Set(config.selected)
  return keys.has(scopeKey(group.deviceId, schedule.id)) || (group.local && keys.has(scopeKey('local', schedule.id)))
}

function triggerLabel(run, lang) {
  const t = run.triggerSource || 'schedule'
  const zh = { webhook: 'Webhook 事件', manual: '手动运行', schedule: '定时或手动', pr: 'PR 事件' }
  return lang === 'zh' ? (zh[t] || t) : t
}

function iso(ms) { return ms ? new Date(ms).toISOString() : '' }

function snippet(text, max) {
  const s = String(text || '').replace(/\r/g, '').trim()
  return s.length > max ? s.slice(0, max) + '…' : s
}

const EFFORT_ZH = { minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高', ultra: '极高' }
function effortName(effort, zh) {
  if (!effort || typeof effort !== 'string') return ''
  return zh ? (EFFORT_ZH[effort] || effort) : effort
}

// Smart routes (modelGroup) are passed to cindy.tasks unchanged: the route picks the source when the
// task is created. The concrete model fields are only the route's current pick / fallback.
function routeLabel(route, groupName, zh) {
  if (!route) return ''
  if (route.modelGroup) {
    const name = groupName || route.modelGroup.slice(0, 8)
    const effort = effortName(route.effort, zh)
    return zh
      ? `智能路由：${name}（${effort ? '强度 ' + effort + '，' : ''}当前来源 ${route.model}）`
      : `Smart route: ${name} (${effort ? 'effort ' + effort + ', ' : ''}current source ${route.model})`
  }
  return [route.model, route.agentKind, route.providerId, route.effort, route.agentDeviceId ? '@' + route.agentDeviceId.slice(0, 12) : ''].filter(Boolean).join(' · ')
}

function permissionLadder(caps, autoFix) {
  if (caps?.createPermissionMode !== true) return []
  return autoFix ? ['bypassPermissions', 'auto'] : ['auto']
}

function isPermissionCap(err) {
  return err?.code === 'PERMISSION_DENIED' || /exceeds plugin dispatch policy/i.test(String(err?.message || ''))
}

function sameRoute(a, b) {
  return !!(a && b && a.agentKind === b.agentKind && a.model === b.model && (a.providerId || '') === (b.providerId || ''))
}

// Collect new failures for one schedule from its recent runs, advancing its mark.
// mark = [processedFinishedAt, seenLastFiredAt, pending(0|1)]
function scanRuns(runs, mark, lastFiredAt) {
  let processed = mark[0]
  let pending = 0
  const failures = []
  for (const run of Array.isArray(runs) ? runs : []) {
    if (!run || typeof run !== 'object') continue
    const finishedAt = Number(run.finishedAt) || 0
    const firedAt = Number(run.firedAt) || 0
    if (!finishedAt) {
      if (firedAt > mark[0] || String(run.status || '') === 'running') pending = 1
      continue
    }
    if (finishedAt <= mark[0]) continue
    if (FAILED_STATUSES.has(String(run.status || '').toLowerCase())) failures.push(run)
    if (finishedAt > processed) processed = finishedAt
  }
  return { failures, mark: [processed, Math.max(mark[1], Number(lastFiredAt) || 0), pending] }
}

function isOverdue(schedule, now) {
  if (!schedule || schedule.status !== 'active' || schedule.manual === true) return false
  const next = Number(schedule.nextFireAt) || 0
  if (!next || next > now - OVERDUE_GRACE_MS) return false
  return (Number(schedule.lastFiredAt) || 0) < next
}

function buildTaskMessage({ findings, offline, patrolAt, hostName, notifyInstruction, lang, autoFix }) {
  const failures = findings.filter(f => f.kind === 'failure')
  const overdue = findings.filter(f => f.kind === 'overdue')
  const time = iso(patrolAt)
  const zh = lang === 'zh'
  const notice = String(notifyInstruction || '').trim()
  const notifyStep = notice
    ? (zh
        ? `4. 最后按我的通知说明发送一条汇总通知（不含密钥、本机路径和原始日志）：${notice}\n   如果说明里提到的插件或工具不存在、未启用或未完成设置（可用 ghost_info 核实），不要改用其他渠道，在回复里说明即可。`
        : `4. Finally send one summary notification as I describe (no secrets, local paths or raw logs): ${notice}\n   If a plugin or tool named there is missing, disabled or not set up (check with ghost_info), do not switch to another channel; just say so in your reply.`)
    : (zh
        ? '4. 在回复开头用一两句话汇总结论。我没有配置通知方式，不要调用任何外部通知工具。'
        : '4. Open your reply with a one- or two-sentence summary. I have not configured a notification channel, so do not call any external notification tool.')
  const head = zh
    ? `烽燧在 ${time} 的巡查发现 ${findings.length} 个自动化异常（运行失败 ${failures.length}，定时漏跑 ${overdue.length}），明细见附带资料。`
    : `Beacon's patrol at ${time} found ${findings.length} automation issue(s) (${failures.length} failed runs, ${overdue.length} overdue schedules); details are attached.`
  const verify = zh
    ? '1. 用 cindy_scheduler 的 schedule_get / schedule_list_runs 核实每个异常（远程电脑上的自动化要传 device），必要时查看相关仓库、日志或服务状态。'
    : '1. Verify each issue with cindy_scheduler schedule_get / schedule_list_runs (pass device for automations on other computers); check related repos, logs or services when useful.'
  const steps = autoFix
    ? (zh
        ? [head + '我已开启自动修复，请排查并尽量修好：', verify,
            '2. 你可以修改相关文件、配置和自动化，修好后可重新运行一次受影响的自动化来验证。不要删除自动化、运行记录或用户数据，不要 git push、发布或做其他不可撤回的外部操作；没把握的修复只给建议。',
            '3. 每个异常给出：原因（区分已确认与推测）、做了哪些修改（文件、配置或自动化）、验证结果、仍需我处理的事项。标注「已恢复」的简短带过。']
        : [head + ' Auto-fix is on: investigate and fix what you can:', verify,
            '2. You may change related files, configuration and automations, and re-run an affected automation once to verify. Do not delete automations, run records or user data, do not git push, publish or take other irreversible external actions; only suggest fixes you are unsure about.',
            '3. For each issue give: cause (confirmed vs. suspected), what you changed (files, config or automations), verification result and what is still left for me. Keep items marked "recovered" brief.'])
    : (zh
        ? [head + '请完成只读排查：', verify,
            '2. 只读：不要修改、暂停、恢复、删除或重新运行任何自动化，不要修改文件，也不要新建定时任务。',
            '3. 每个异常给出：结论（区分已确认与推测）、影响、建议我做的下一步。标注「已恢复」的简短带过。']
        : [head + ' Please investigate read-only:', verify,
            '2. Read-only: do not modify, pause, resume, delete or re-run any automation, do not edit files and do not create schedules.',
            '3. For each issue give: conclusion (confirmed vs. suspected), impact and the next step you recommend. Keep items marked "recovered" brief.'])
  const text = [...steps, notifyStep].join('\n')

  const lines = [zh ? `# 烽燧巡查明细（${time}）` : `# Beacon patrol details (${time})`]
  if (hostName) lines.push(zh ? `巡查主机：${hostName}` : `Patrol host: ${hostName}`)
  if (failures.length) {
    lines.push('', zh ? `## 运行失败（${failures.length}）` : `## Failed runs (${failures.length})`)
    failures.forEach((f, i) => {
      lines.push('', `### ${i + 1}. ${f.name}`,
        `- ${zh ? '电脑' : 'Computer'}: ${f.deviceName || f.deviceId} (device: ${f.local ? 'local' : f.deviceId})`,
        `- scheduleId: ${f.scheduleId}`, `- runId: ${f.runId}`,
        `- ${zh ? '触发来源' : 'Trigger'}: ${f.trigger}`,
        `- ${zh ? '开始 / 结束' : 'Started / finished'}: ${iso(f.firedAt)} / ${iso(f.finishedAt)}`,
        `- ${zh ? '已恢复' : 'Recovered'}: ${f.recovered ? (zh ? '是（之后已有成功运行）' : 'yes (a later run succeeded)') : (zh ? '否' : 'no')}`,
        `- ${zh ? '错误摘要' : 'Error excerpt'}:`, '```text', f.error || '(empty)', '```')
    })
  }
  if (overdue.length) {
    lines.push('', zh ? `## 定时漏跑（${overdue.length}）` : `## Overdue schedules (${overdue.length})`)
    overdue.forEach(f => lines.push(`- ${f.name} — ${zh ? '电脑' : 'computer'} ${f.deviceName || f.deviceId} (device: ${f.local ? 'local' : f.deviceId}), scheduleId ${f.scheduleId}, ${zh ? '计划时间' : 'due'} ${iso(f.nextFireAt)}, ${zh ? '上次触发' : 'last fired'} ${iso(f.lastFiredAt) || '-'}, cron ${f.cronExpr || '-'} ${f.timezone || ''}`))
  }
  if (offline.length) {
    lines.push('', zh ? '## 本轮未能巡查的电脑' : '## Computers skipped this patrol')
    offline.forEach(o => lines.push(`- ${o.deviceName || o.deviceId}: ${o.reason || 'unavailable'}`))
  }
  let context = lines.join('\n')
  if (context.length > CONTEXT_MAX) context = context.slice(0, CONTEXT_MAX) + '\n…'
  return { text, context }
}

// ---------------------------------------------------------------- engine

function createBeacon(cindy, deps = {}) {
  const now = deps.now || env.now
  const lang = deps.lang || env.lang
  const kvFetch = deps.fetch || ((...a) => globalThis.fetch(...a))
  const modelsFetch = deps.modelsFetch || (() => globalThis.fetch('/agent-models'))
  let groupName = { id: '', name: '' }
  const startedAt = now()
  let state = emptyState()
  let loaded = false
  let patrolling = null
  let saving = Promise.resolve()
  let channel = null
  const answered = new Map()

  async function load() {
    try {
      const res = await kvFetch('/kv')
      const raw = await res.json()
      if (raw && typeof raw === 'object' && raw.v === SCHEMA) {
        state = { ...emptyState(), ...raw, config: normalizeConfig(raw.config) }
      }
    } catch { /* keep defaults */ }
    loaded = true
    return state
  }

  function persist() {
    const snapshot = () => {
      let body = JSON.stringify(state)
      // Stay under the 64 KiB /kv ceiling: drop oldest history first.
      while (body.length > 60000 && state.history.length > 1) { state.history.pop(); body = JSON.stringify(state) }
      return body
    }
    saving = saving.then(() => kvFetch('/kv', { method: 'PUT', body: snapshot() })).catch(() => {})
    return saving
  }

  async function callScheduler(tool, args) {
    if (typeof cindy.host?.call !== 'function') throw codeError('HOST_TOOLS_UNSUPPORTED', 'cindy.host.call unavailable')
    return parseToolResult(await cindy.host.call('cindy_scheduler', tool, args))
  }

  async function listSchedules() {
    try {
      return await callScheduler('schedule_list', { device: 'all', compact: true })
    } catch (err) {
      // `compact` arrived in 0.1.160 and the scheduler schema is strict.
      if (/compact|INVALID|unrecognized|unknown/i.test(String(err.code) + ' ' + err.message)) return callScheduler('schedule_list', { device: 'all' })
      throw err
    }
  }

  async function listRuns(scheduleId, group) {
    const base = { scheduleId }
    if (!group.local) base.device = group.deviceId
    try {
      return await callScheduler('schedule_list_runs', { ...base, limit: RUNS_LIMIT })
    } catch (err) {
      if (/limit|INVALID|unrecognized|unknown/i.test(String(err.code) + ' ' + err.message)) return callScheduler('schedule_list_runs', base)
      throw err
    }
  }

  async function resolveRole() {
    if (typeof cindy.deviceSync === 'function') {
      let r
      try { r = await cindy.deviceSync({ op: 'automationHost' }) } catch (err) { r = { ok: false, errorCode: err?.code || 'SYNC_ERROR' } }
      if (r && r.ok === true) {
        const role = { mode: 'account', active: r.isPrimary === true, selected: r.selected === true, deviceName: r.deviceName || '', deviceId: r.deviceId || '', revision: r.revision, at: now() }
        state.role = role
        return role
      }
      const code = r?.errorCode || 'SYNC_ERROR'
      if (code !== 'UNSUPPORTED_CAPABILITY') {
        const cached = state.role
        if (cached?.mode === 'account' && now() - (cached.at || 0) < ROLE_CACHE_MS) return { ...cached, stale: true, error: code }
        return { mode: 'account', active: false, error: code }
      }
    }
    return { mode: 'local', active: state.config.localEnabled === true }
  }

  async function selectHost(useThisDevice) {
    const current = await resolveRole()
    if (current.mode !== 'account') {
      state.config = normalizeConfig({ localEnabled: useThisDevice }, state.config)
      await persist()
      broadcastState()
      return resolveRole()
    }
    const r = await cindy.deviceSync({ op: 'selectAutomationHost', revision: current.revision ?? 0, useThisDevice })
    if (!r || r.ok !== true) throw codeError(r?.errorCode || 'SYNC_ERROR', r?.errorCode || 'Host selection failed')
    state.role = null
    const role = await resolveRole()
    await persist()
    broadcastState()
    return role
  }

  async function taskCaps() {
    if (!cindy.tasks || typeof cindy.tasks.capabilities !== 'function') return null
    try { return await cindy.tasks.capabilities() } catch { return null }
  }

  async function dispatch(findings, offline, patrolAt, role, cycleId, reuse) {
    const route = reuse ? reuse.route : state.config.route
    if (!route) return { status: 'skipped', reason: 'no-model' }
    const caps = await taskCaps()
    if (!caps) return { status: 'skipped', reason: 'tasks-unsupported' }
    const ops = Array.isArray(caps.operations) ? caps.operations : []
    if (route.agentDeviceId && caps.remoteRoutes !== true) return { status: 'skipped', reason: 'model-unavailable' }
    if (!reuse && !route.agentDeviceId && !route.modelGroup && (ops.length === 0 || ops.includes('models')) && typeof cindy.tasks.models === 'function') {
      try {
        const list = await cindy.tasks.models()
        const items = Array.isArray(list?.models) ? list.models : Array.isArray(list) ? list : []
        if (items.length && !items.some(m => sameRoute(m.route || m, route))) return { status: 'skipped', reason: 'model-unavailable' }
      } catch { /* create re-validates the route */ }
    }
    const pending = reuse || (() => {
      const autoFix = state.config.autoFix === true
      const message = buildTaskMessage({ findings, offline, patrolAt, hostName: role.deviceName || '', notifyInstruction: state.config.notifyInstruction, lang: lang(), autoFix })
      const stamp = new Date(patrolAt).toISOString().slice(0, 16).replace('T', ' ')
      return {
        cycleId,
        createKey: `beacon-${cycleId}-create`,
        sendKey: `beacon-${cycleId}-send`,
        title: (lang() === 'zh' ? (autoFix ? '烽燧 · 自动化异常修复 · ' : '烽燧 · 自动化异常排查 · ') : (autoFix ? 'Beacon · automation fix · ' : 'Beacon · automation triage · ')) + stamp + ' UTC',
        text: message.text,
        context: message.context,
        route,
        autoFix,
        permIdx: 0,
        taskId: null
      }
    })()
    state.pending = pending
    await persist()
    try {
      if (!pending.taskId) {
        // Auto-fix asks for full access, triage for Auto. When the user's 「模型与任务」 card caps
        // permissions lower, step down the ladder; a rejected request created nothing, so each
        // step uses a fresh request key.
        const ladder = permissionLadder(caps, pending.autoFix)
        let task
        for (;;) {
          const mode = ladder[pending.permIdx || 0]
          const args = { requestKey: pending.createKey, title: pending.title, route: pending.route }
          if (mode) args.permissionMode = mode
          try {
            task = await cindy.tasks.create(args)
            break
          } catch (err) {
            if (!mode || !isPermissionCap(err)) throw err
            pending.permIdx = (pending.permIdx || 0) + 1
            pending.createKey = pending.createKey.replace(/-p\d+$/, '') + '-p' + pending.permIdx
            await persist()
          }
        }
        pending.permission = ladder[pending.permIdx || 0] || 'default'
        pending.taskId = task.taskId
        pending.revision = task.revision
        await persist()
      }
      const sendArgs = { taskId: pending.taskId, requestKey: pending.sendKey, text: pending.text }
      if (pending.revision !== undefined) sendArgs.expectedRevision = pending.revision
      if (caps.messageContext === true) sendArgs.context = pending.context
      else sendArgs.text = (pending.text + '\n\n' + pending.context).slice(0, 32000)
      const run = await cindy.tasks.send(sendArgs)
      state.pending = null
      return { status: 'dispatched', taskId: pending.taskId, runId: run?.runId || '', title: pending.title, openable: ops.includes('open'), autoFix: pending.autoFix === true, permission: pending.permission || 'default' }
    } catch (err) {
      const code = err?.code || 'TASK_FAILED'
      if (MODEL_UNAVAILABLE_CODES.has(code)) { state.pending = null; return { status: 'skipped', reason: 'model-unavailable', code } }
      // Unknown or transient outcome: keep `pending` and its request keys for the next patrol.
      if (RETRY_CODES.has(code) || err?.retryable === true) return { status: 'retry', code, taskId: pending.taskId }
      state.pending = null
      return { status: 'failed', code, message: snippet(err?.message, 200), taskId: pending.taskId }
    }
  }

  async function signal(outcome, findings) {
    const zh = lang() === 'zh'
    const n = findings.length
    let summary
    const kind = outcome.autoFix ? (zh ? '修复任务' : 'fix task') : (zh ? '排查任务' : 'triage task')
    if (outcome.status === 'dispatched' && outcome.permission === 'default') summary = zh ? `发现 ${n} 个自动化异常，已新建${kind}（默认权限，可能要你批准）` : `${n} issue(s); ${kind} opened with default permission`
    else if (outcome.status === 'dispatched' && outcome.autoFix && outcome.permission !== 'bypassPermissions') summary = zh ? `发现 ${n} 个自动化异常，已新建修复任务（权限上限为自动审批）` : `${n} issue(s); fix task capped at Auto approval`
    else if (outcome.status === 'dispatched') summary = zh ? `发现 ${n} 个自动化异常，已新建${kind}` : `${n} automation issue(s); ${kind} opened`
    else if (outcome.reason === 'no-model') summary = zh ? `发现 ${n} 个自动化异常；未选择排查模型，未排查` : `${n} automation issue(s); no triage model selected`
    else if (outcome.reason === 'model-unavailable') summary = zh ? `发现 ${n} 个自动化异常；所选模型不可用，已跳过排查` : `${n} automation issue(s); selected model unavailable`
    else if (outcome.status === 'retry') summary = zh ? `发现 ${n} 个自动化异常；排查任务结果未知，下轮继续` : `${n} automation issue(s); triage pending, retrying next patrol`
    else summary = zh ? `发现 ${n} 个自动化异常；排查任务未能创建` : `${n} automation issue(s); triage task not created`
    try { await cindy.send({ type: 'badge', unread: true, summary: summary.slice(0, 80) }) } catch { /* optional */ }
    if (outcome.status !== 'dispatched') {
      try { await cindy.send({ type: 'notify', text: (zh ? '烽燧：' : 'Beacon: ') + summary, tone: 'warning' }) } catch { /* optional */ }
    }
  }

  async function finishCycle(cycle) {
    state.lastCycle = cycle
    state.lastCycleAt = cycle.at
    await persist()
    broadcastState()
    return cycle
  }

  async function patrolOnce(trigger) {
    if (!loaded) await load()
    const patrolAt = now()
    const role = await resolveRole()
    const cycle = { at: patrolAt, trigger, role: role.mode, host: role.deviceName || '', status: 'ok', failures: 0, overdue: 0, devices: 0, offline: [], errors: 0, items: [], outcome: null }
    if (!role.active) {
      cycle.status = 'not-host'
      if (role.error) cycle.error = role.error
      return finishCycle(cycle)
    }

    let listData
    try { listData = await listSchedules() } catch (err) {
      cycle.status = 'error'
      cycle.error = err.code || 'LIST_FAILED'
      return finishCycle(cycle)
    }
    const groups = deviceGroups(listData)
    const marks = state.marks || {}
    const overdueSeen = state.overdue || {}
    const baseline = !state.baselineAt
    // Last time the automation lists were read successfully: anything first seen now on an
    // already-known device was created after it, so its runs since then are new, not history.
    const listedAt = state.marksAt || state.lastCycleAt || 0
    const findings = []
    const jobs = []
    const seenDevices = new Set()

    for (const g of groups) {
      seenDevices.add(g.deviceId)
      if (!g.available) { cycle.offline.push({ deviceId: g.deviceId, deviceName: g.deviceName, reason: g.reason }); continue }
      cycle.devices++
      const knownDevice = !!marks[g.deviceId]
      const deviceMarks = marks[g.deviceId] || (marks[g.deviceId] = {})
      const present = new Set()
      for (const s of g.schedules) {
        if (!s || typeof s.id !== 'string') continue
        present.add(s.id)
        const fired = Number(s.lastFiredAt) || 0
        const mark = deviceMarks[s.id]
        const createdAt = Number(s.createdAt) || 0
        if (!baseline && !mark && knownDevice && listedAt && inScope(state.config, g, s) && (!createdAt || createdAt > listedAt)) {
          // Created since the previous patrol: report its runs since then.
          const fresh = [listedAt, 0, 0]
          deviceMarks[s.id] = fresh
          jobs.push({ g, s, mark: fresh })
          continue
        }
        if (baseline || !mark || !inScope(state.config, g, s)) {
          // Out-of-scope, first patrol, or first seen on a new device: watch from now, never report history.
          deviceMarks[s.id] = [patrolAt, fired, 0]
          continue
        }
        if (fired > mark[1] || mark[2]) jobs.push({ g, s, mark })
        const okey = g.deviceId + '::' + s.id
        if (isOverdue(s, patrolAt) && overdueSeen[okey] !== s.nextFireAt) {
          overdueSeen[okey] = s.nextFireAt
          findings.push({ kind: 'overdue', deviceId: g.deviceId, deviceName: g.deviceName, local: g.local, scheduleId: s.id, name: s.name || s.id, nextFireAt: s.nextFireAt, lastFiredAt: s.lastFiredAt, cronExpr: s.cronExpr, timezone: s.timezone })
        }
      }
      for (const id of Object.keys(deviceMarks)) if (!present.has(id)) delete deviceMarks[id]
      for (const k of Object.keys(overdueSeen)) if (k.startsWith(g.deviceId + '::') && !present.has(k.slice(g.deviceId.length + 2))) delete overdueSeen[k]
    }
    for (const d of Object.keys(marks)) if (!seenDevices.has(d)) delete marks[d]

    let cursor = 0
    async function worker() {
      while (cursor < jobs.length) {
        const job = jobs[cursor++]
        try {
          const data = await listRuns(job.s.id, job.g)
          const runs = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : []
          const { failures, mark } = scanRuns(runs, job.mark, job.s.lastFiredAt)
          marks[job.g.deviceId][job.s.id] = mark
          for (const run of failures) {
            findings.push({
              kind: 'failure', deviceId: job.g.deviceId, deviceName: job.g.deviceName, local: job.g.local,
              scheduleId: job.s.id, name: job.s.name || job.s.id, runId: String(run.id || ''),
              firedAt: run.firedAt, finishedAt: run.finishedAt, trigger: triggerLabel(run, lang()),
              recovered: run.failureRecovered === true, error: snippet(run.errorMsg || run.error || run.resultText, ERROR_SNIPPET)
            })
          }
        } catch { cycle.errors++ }
      }
    }
    await Promise.all(Array.from({ length: Math.min(FETCH_CONCURRENCY, jobs.length) }, worker))

    state.marks = marks
    state.marksAt = patrolAt
    state.overdue = overdueSeen
    if (baseline) { state.baselineAt = patrolAt; cycle.status = 'baseline' }

    // Findings carried over from a patrol whose dispatch hit a transient error.
    const carried = Array.isArray(state.carry) ? state.carry : []
    const all = [...carried, ...findings].slice(0, MAX_ITEMS_PER_TASK)

    if (state.pending) {
      // A previous dispatch has an unknown outcome: finish it with the same request keys first.
      const prev = await dispatch([], [], patrolAt, role, state.pending.cycleId, state.pending)
      cycle.previous = prev
      if (prev.status === 'retry') {
        state.carry = all.slice(0, CARRY_MAX)
        cycle.status = 'waiting-previous'
        return finishCycle(cycle)
      }
    }

    cycle.failures = all.filter(f => f.kind === 'failure').length
    cycle.overdue = all.filter(f => f.kind === 'overdue').length
    cycle.items = all.map(f => ({ kind: f.kind, name: f.name, device: f.deviceName, error: snippet(f.error, 160), recovered: f.recovered === true }))
    state.carry = []
    if (all.length) {
      state.seq = (state.seq || 0) + 1
      const cycleId = `${patrolAt.toString(36)}-${state.seq}`
      const outcome = await dispatch(all, cycle.offline, patrolAt, role, cycleId, null)
      cycle.outcome = outcome
      await signal(outcome, all)
      state.history = [cycle, ...(state.history || [])].slice(0, HISTORY_MAX)
    }
    return finishCycle(cycle)
  }

  function patrol(trigger = 'timer') {
    if (patrolling) return patrolling
    patrolling = patrolOnce(trigger).finally(() => { patrolling = null })
    return patrolling
  }

  function nextDueAt() {
    const interval = state.config.intervalMinutes * 60 * 1000
    return state.lastCycleAt ? state.lastCycleAt + interval : startedAt + FIRST_PATROL_DELAY_MS
  }

  async function tick() {
    if (!loaded) await load()
    if (patrolling) return null
    if (now() >= nextDueAt()) return patrol('timer')
    return null
  }

  // ------------------------------------------------------------ UI bridge

  function broadcastState() {
    try { channel?.postMessage({ type: 'state', data: publicState() }) } catch { /* ignore */ }
  }

  function publicState() {
    return {
      config: state.config,
      baselineAt: state.baselineAt,
      lastCycleAt: state.lastCycleAt,
      nextDueAt: nextDueAt(),
      lastCycle: state.lastCycle,
      history: state.history,
      pending: state.pending ? { title: state.pending.title, taskId: state.pending.taskId } : null,
      role: state.role,
      patrolling: !!patrolling,
      routeLabel: routeLabel(state.config.route, groupName.id === state.config.route?.modelGroup ? groupName.name : '', lang() === 'zh')
    }
  }

  async function setAutoFix(enable) {
    if (enable && state.config.autoFix !== true) {
      if (typeof cindy.confirm !== 'function') throw codeError('UNSUPPORTED_CAPABILITY', 'confirm unavailable')
      const zh = lang() === 'zh'
      const r = await cindy.confirm({
        body: zh
          ? '开启后，烽燧新建的任务会以「完全访问」权限排查并修复自动化异常：可以修改文件、配置和自动化，并重跑验证。插件详情「模型与任务」卡的权限上限低于完全访问时会按上限降级。确定开启？'
          : 'Beacon tasks will run with Full access to investigate and fix automation issues: they may change files, configuration and automations and re-run them to verify. A lower cap in the plugin\'s Model & tasks card still applies. Turn on?',
        confirmText: zh ? '开启自动修复' : 'Turn on',
        danger: true
      })
      if (!r || r.ok !== true) throw codeError(r?.errorCode || 'CONFIRM_UNAVAILABLE', 'confirmation not obtained')
      if (r.confirmed !== true) return { ...publicState(), cancelled: true }
    }
    state.config = normalizeConfig({ autoFix: enable }, state.config)
    await persist()
    broadcastState()
    return publicState()
  }

  // Display only: resolve the smart route's name from /agent-models (older hosts lack modelGroups).
  async function resolveGroupName() {
    const id = state.config.route?.modelGroup
    if (!id || groupName.id === id) return
    try {
      const res = await modelsFetch()
      const body = await res.json()
      const hit = (Array.isArray(body?.modelGroups) ? body.modelGroups : []).find(g => g && g.id === id)
      groupName = { id, name: hit && typeof hit.name === 'string' ? hit.name.slice(0, 80) : '' }
    } catch { /* label falls back to the id prefix */ }
  }

  async function listAutomations() {
    const groups = deviceGroups(await listSchedules())
    return groups.map(g => ({
      deviceId: g.deviceId, deviceName: g.deviceName, local: g.local, available: g.available, reason: g.reason,
      items: g.schedules.filter(s => s && s.id).map(s => ({ id: s.id, name: s.name || s.id, status: s.status || '', executionMode: s.executionMode || '' }))
    }))
  }

  async function handleRequest(op, payload) {
    if (!loaded) await load()
    switch (op) {
      case 'get-state': {
        await resolveGroupName()
        const role = await resolveRole()
        const caps = await taskCaps()
        return {
          ...publicState(), role,
          caps: caps ? { tasks: true, remoteRoutes: caps.remoteRoutes === true, open: Array.isArray(caps.operations) && caps.operations.includes('open'), createPermissionMode: caps.createPermissionMode === true, messageContext: caps.messageContext === true } : { tasks: false },
          pickModel: typeof cindy.pickModel === 'function',
          deviceSync: typeof cindy.deviceSync === 'function'
        }
      }
      case 'save-config': {
        // autoFix only changes through set-auto-fix (enabling needs a host confirmation).
        const { autoFix: _ignored, ...patch } = payload?.config || {}
        state.config = normalizeConfig(patch, state.config)
        await persist()
        await resolveGroupName()
        broadcastState()
        return publicState()
      }
      case 'set-auto-fix': return setAutoFix(payload?.enable === true)
      case 'list-automations': return listAutomations()
      case 'select-host': return selectHost(payload?.useThisDevice === true)
      case 'scan-now': return patrol('manual')
      case 'open-task': {
        if (typeof cindy.tasks?.open !== 'function') throw codeError('UNSUPPORTED_CAPABILITY', 'tasks.open unavailable')
        return cindy.tasks.open({ taskId: String(payload?.taskId || '') })
      }
      case 'pick-model': {
        if (typeof cindy.pickModel !== 'function') throw codeError('UNSUPPORTED_CAPABILITY', 'pickModel unavailable')
        const caps = await taskCaps()
        const args = { allowRemote: caps?.remoteRoutes === true }
        if (state.config.route) args.initial = state.config.route
        if (payload?.mobilePageId) args.mobilePageId = payload.mobilePageId
        return cindy.pickModel(args)
      }
      default: throw codeError('UNKNOWN_OP', String(op))
    }
  }

  function attachChannel(Channel = globalThis.BroadcastChannel) {
    if (typeof Channel !== 'function') return
    channel = new Channel(CHANNEL)
    channel.onmessage = async ev => {
      const msg = ev?.data
      if (!msg || msg.type !== 'req' || typeof msg.reqId !== 'string') return
      if (answered.has(msg.reqId)) { const cached = answered.get(msg.reqId); if (cached) channel.postMessage(cached); return }
      answered.set(msg.reqId, null)
      let reply
      try { reply = { type: 'res', reqId: msg.reqId, ok: true, data: await handleRequest(msg.op, msg) } } catch (err) {
        reply = { type: 'res', reqId: msg.reqId, ok: false, error: { code: err?.code || 'ERROR', message: snippet(err?.message, 300) } }
      }
      answered.set(msg.reqId, reply)
      setTimeout(() => answered.delete(msg.reqId), 120000)
      channel.postMessage(reply)
    }
  }

  // ------------------------------------------------------------ agent tools

  async function handleTool(msg) {
    if (!loaded) await load()
    if (msg.tool === 'beacon_status') { await resolveGroupName(); return { ...publicState(), role: await resolveRole() } }
    if (msg.tool === 'beacon_patrol') return patrol('agent')
    throw codeError('UNKNOWN_TOOL', String(msg.tool))
  }

  return {
    load, patrol, tick, handleRequest, handleTool, attachChannel, publicState, resolveRole, nextDueAt,
    get state() { return state },
    set state(v) { state = v }
  }
}

// ---------------------------------------------------------------- boot

if (typeof cindy !== 'undefined' && cindy && typeof cindy.onHostMessage === 'function' && !globalThis.__BEACON_TEST__) {
  const beacon = createBeacon(cindy)
  beacon.attachChannel()
  beacon.load().then(() => setInterval(() => { beacon.tick().catch(() => {}) }, TICK_MS))
  cindy.onHostMessage(async msg => {
    if (!msg || msg.type !== 'tool-call') return
    let response
    try { response = { ok: true, result: await beacon.handleTool(msg) } } catch (err) {
      response = { ok: false, errorCode: 'BEACON_' + String(err?.code || 'ERROR').replace(/[^A-Z0-9_]/gi, '_').toUpperCase(), message: 'Beacon could not finish: ' + snippet(err?.message, 200) + '. Open Beacon settings to check the patrol host and triage model.' }
    }
    await cindy.send({ type: 'tool-result', callId: msg.callId, ...response })
  })
}

if (globalThis.__BEACON_TEST__) {
  globalThis.__BEACON__ = { createBeacon, normalizeConfig, normalizeRoute, scanRuns, isOverdue, deviceGroups, parseToolResult, buildTaskMessage, inScope, routeLabel, sameRoute, DEFAULT_INTERVAL, MIN_INTERVAL, MAX_INTERVAL }
}
