/* 烽燧 Beacon — shared helpers for settings and panel pages (no inline scripts allowed). */
(function () {
  'use strict'
  var zh = String(navigator.language || 'zh').toLowerCase().indexOf('zh') === 0
  // Optional HTTPS share link of the bark-push marketplace listing (opens Cindy's install page).
  // Empty = the card only explains how to find it in the marketplace.
  var BARK_INSTALL_URL = 'https://market.cindy.dev/p/bark-push'
  var DICT = {
    zh: {
      saved: '已保存', saving: '保存中…', saveFailed: '保存失败：', loading: '读取中…', loadFailed: '读取失败：',
      hostTitle: '巡查主机', hostHint: '同一账号只需一台电脑巡查，它会查看所有在线电脑上的自动化。',
      hostAccount: '账号的巡查主机：', hostNone: '未指定', hostThis: '（就是这台电脑）',
      hostUse: '由这台电脑巡查', hostStop: '停止由这台电脑巡查', hostLocal: '在这台电脑上巡查（同一账号请只在一台电脑上开启）',
      hostError: '暂时无法读取巡查主机：', hostStale: '（沿用最近一次结果）',
      intervalTitle: '巡查间隔', intervalUnit: '分钟（5–1440，默认 42）',
      scopeTitle: '监控范围', scopeAll: '全部自动化', scopeSelected: '只监控选中的自动化', refresh: '刷新列表',
      offline: '离线', noItems: '没有自动化',
      modelTitle: '排查模型', modelNone: '未选择：发现异常时只提醒，不新建排查任务', modelPick: '选择模型', modelClear: '清除',
      modelUnsupported: '当前 Cindy 版本不支持选择模型，请升级到 0.1.120 或更高版本。',
      modelHint: '可以选固定模型，也可以选智能路由。智能路由在新建排查任务时由 Cindy 按路由规则选来源，推理强度也由路由决定（选择器里显示为「自动 · 中」等），要换强度请在 Cindy 设置的「智能路由」里修改该路由或改选另一条路由；选固定模型时可在选择器里直接选推理强度。固定模型执行前会重新核对，不可用时本轮跳过排查。',
      notifyTitle: '通知方式说明', notifyHint: '原样写进排查任务的提示词，可以写任何已安装通知插件的用法。留空时不发外部通知，只在 Cindy 里提醒。',
      notifyPlaceholder: '例如：用 Slack 插件给我发一条私信汇总',
      suggestTitle: '想在手机上收到提醒？',
      suggestBody: '可以安装 bark-push 插件，把汇总推送到 iPhone：点「一键安装」或在 Cindy 侧边栏「插件」的市场里搜索 bark-push，装好后在它的设置里填 Bark 设备密钥，再点「填入 bark-push 通知说明」。',
      suggestInstall: '一键安装 bark-push ↗',
      suggestUse: '填入 bark-push 通知说明',
      barkTemplate: '用 bark-push 插件的 bark_alert 发送一条汇总提醒，category 用 issue，summary 不超过 120 字。',
      permHint: '只读排查使用「自动审批」，自动修复使用「完全访问」；超出插件详情「模型与任务」卡的权限上限时按上限降级，旧版 Cindy 按默认权限创建。',
      fixTitle: '处理方式', fixLabel: '允许自动修复（完全访问）',
      fixHint: '默认关闭，排查任务只读。开启后任务以「完全访问」权限排查并修复：可以修改文件、配置和自动化，并重跑一次验证；提示词仍禁止删除自动化和数据、推送或发布。开启时 Cindy 会弹窗请你确认。',
      fixConfirmUnavailable: '无法弹出确认框，自动修复保持关闭：',
      outcome_dispatched_fix: '已新建修复任务（完全访问）',
      outcome_dispatched_capped: '已新建修复任务（「模型与任务」卡把权限限制在自动审批，修改时可能要你批准）',
      statusIdle: '待命', statusRunning: '巡查中…', statusInactive: '未启用：这台电脑不是巡查主机',
      lastPatrol: '上次巡查', nextPatrol: '下次巡查', never: '尚未巡查', model: '排查模型',
      scanNow: '立即巡查', scanning: '巡查中…', history: '最近发现', historyEmpty: '还没有发现异常。',
      openTask: '打开排查任务', failures: '运行失败', overdue: '定时漏跑', recovered: '已恢复',
      outcome_dispatched: '已新建排查任务', outcome_dispatched_default: '已新建排查任务（默认权限：工具调用可能要你批准。在插件详情的「模型与任务」卡把权限设为自动审批即可无人值守）', 'outcome_no-model': '未选择排查模型，未排查',
      'outcome_model-unavailable': '所选模型不可用，已跳过排查', 'outcome_tasks-unsupported': '当前 Cindy 版本不支持新建任务',
      outcome_retry: '排查任务结果未知，下轮继续', outcome_failed: '排查任务未能创建',
      cycle_baseline: '已建立起点（不补报以前的失败）', cycle_ok: '正常', 'cycle_not-host': '本机不是巡查主机，跳过',
      cycle_error: '巡查失败', 'cycle_waiting-previous': '等待上一轮排查任务结果',
      devices: '台电脑', offlineDevices: '台离线', settingsHint: '在插件详情页的设置里指定巡查主机和排查模型。'
    },
    en: {
      saved: 'Saved', saving: 'Saving…', saveFailed: 'Save failed: ', loading: 'Loading…', loadFailed: 'Load failed: ',
      hostTitle: 'Patrol host', hostHint: 'Only one computer per account patrols; it checks automations on every online computer.',
      hostAccount: 'Account patrol host: ', hostNone: 'not set', hostThis: ' (this computer)',
      hostUse: 'Patrol from this computer', hostStop: 'Stop patrolling from this computer', hostLocal: 'Patrol from this computer (enable on one computer only)',
      hostError: 'Cannot read the patrol host right now: ', hostStale: ' (using the last known result)',
      intervalTitle: 'Patrol interval', intervalUnit: 'minutes (5–1440, default 42)',
      scopeTitle: 'Scope', scopeAll: 'All automations', scopeSelected: 'Only selected automations', refresh: 'Refresh list',
      offline: 'offline', noItems: 'No automations',
      modelTitle: 'Triage model', modelNone: 'Not set: issues only raise an in-app alert, no triage task', modelPick: 'Choose model', modelClear: 'Clear',
      modelUnsupported: 'This Cindy version cannot pick models. Update to 0.1.120 or later.',
      modelHint: 'Pick a fixed model or a smart route. A smart route lets Cindy choose the source when the triage task is created and also sets the reasoning effort (shown as "Auto · Medium" etc.); to change it, edit that route in Cindy settings or pick another route. With a fixed model you choose the effort in the picker. A fixed model is re-checked first and the triage is skipped if it is unavailable.',
      notifyTitle: 'Notification instruction', notifyHint: 'Inserted into the triage prompt as-is; describe any installed notification plugin. Empty = no external notification, in-app alerts only.',
      notifyPlaceholder: 'e.g. DM me a summary with the Slack plugin',
      suggestTitle: 'Want alerts on your phone?',
      suggestBody: 'Install the bark-push plugin to push the summary to your iPhone: use "Install" or search bark-push in the marketplace under Plugins in the Cindy sidebar, enter your Bark device key in its settings, then click "Use bark-push".',
      suggestInstall: 'Install bark-push ↗',
      suggestUse: 'Use bark-push',
      barkTemplate: 'Send one summary alert with the bark-push plugin tool bark_alert, category issue, summary at most 120 characters.',
      permHint: 'Read-only triage uses Auto approval and auto-fix uses Full access; a lower cap in the plugin\'s Model & tasks card applies, and older Cindy versions use the default permission.',
      fixTitle: 'Handling', fixLabel: 'Allow auto-fix (Full access)',
      fixHint: 'Off by default: triage is read-only. When on, tasks run with Full access to investigate and fix: they may change files, configuration and automations and re-run once to verify; the prompt still forbids deleting automations or data, pushing or publishing. Cindy asks you to confirm when you turn it on.',
      fixConfirmUnavailable: 'Could not show the confirmation; auto-fix stays off: ',
      outcome_dispatched_fix: 'Fix task opened (Full access)',
      outcome_dispatched_capped: 'Fix task opened, capped at Auto approval by the Model & tasks card',
      statusIdle: 'Standing by', statusRunning: 'Patrolling…', statusInactive: 'Inactive: this computer is not the patrol host',
      lastPatrol: 'Last patrol', nextPatrol: 'Next patrol', never: 'Not yet', model: 'Triage model',
      scanNow: 'Patrol now', scanning: 'Patrolling…', history: 'Recent findings', historyEmpty: 'No issues found yet.',
      openTask: 'Open triage task', failures: 'Failed runs', overdue: 'Overdue', recovered: 'recovered',
      outcome_dispatched: 'Triage task opened', outcome_dispatched_default: 'Triage task opened with default permission: tool calls may need your approval. Set the permission to Auto in the plugin\'s Model & tasks card to run unattended', 'outcome_no-model': 'No triage model selected',
      'outcome_model-unavailable': 'Selected model unavailable, skipped', 'outcome_tasks-unsupported': 'This Cindy version cannot create tasks',
      outcome_retry: 'Triage outcome unknown, retrying next patrol', outcome_failed: 'Triage task not created',
      cycle_baseline: 'Baseline set (past failures are not reported)', cycle_ok: 'OK', 'cycle_not-host': 'Not the patrol host, skipped',
      cycle_error: 'Patrol failed', 'cycle_waiting-previous': 'Waiting for the previous triage task',
      devices: 'computers', offlineDevices: 'offline', settingsHint: 'Choose the patrol host and triage model in the plugin settings.'
    }
  }
  var dict = zh ? DICT.zh : DICT.en
  function t(key) { return Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : key }

  var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('beacon') : null
  var waiters = {}
  var listeners = []
  if (channel) {
    channel.onmessage = function (ev) {
      var m = ev && ev.data
      if (!m) return
      if (m.type === 'res' && waiters[m.reqId]) { waiters[m.reqId](m); return }
      if (m.type === 'state') listeners.forEach(function (fn) { try { fn(m.data) } catch (e) { /* ignore */ } })
    }
  }

  function request(op, payload, timeoutMs) {
    return new Promise(function (resolve, reject) {
      if (!channel) { reject(Object.assign(new Error('BroadcastChannel unavailable'), { code: 'UNSUPPORTED' })); return }
      var reqId = op + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
      var msg = Object.assign({}, payload || {}, { type: 'req', reqId: reqId, op: op })
      var resend, timer
      function done() { clearInterval(resend); clearTimeout(timer); delete waiters[reqId] }
      waiters[reqId] = function (res) {
        done()
        if (res.ok) resolve(res.data)
        else reject(Object.assign(new Error((res.error && res.error.message) || 'Request failed'), { code: res.error && res.error.code }))
      }
      fetch('/wake').catch(function () {}).then(function () {
        channel.postMessage(msg)
        resend = setInterval(function () { channel.postMessage(msg) }, 800)
      })
      timer = setTimeout(function () { done(); reject(Object.assign(new Error('Timed out'), { code: 'TIMEOUT' })) }, timeoutMs || 20000)
    })
  }

  function fmtTime(ms) {
    if (!ms) return t('never')
    try { return new Date(ms).toLocaleString(zh ? 'zh-CN' : undefined, { hour12: false }) } catch (e) { return new Date(ms).toISOString() }
  }

  function el(tag, attrs, children) {
    var node = document.createElement(tag)
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') node.textContent = attrs[k]
      else if (k === 'class') node.className = attrs[k]
      else if (k.indexOf('on') === 0) node.addEventListener(k.slice(2), attrs[k])
      else if (attrs[k] === true) node.setAttribute(k, '')
      else if (attrs[k] !== false && attrs[k] != null) node.setAttribute(k, attrs[k])
    })
    ;(children || []).forEach(function (c) { if (c != null) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c) })
    return node
  }

  window.BeaconUI = { t: t, zh: zh, barkInstallUrl: BARK_INSTALL_URL, request: request, onState: function (fn) { listeners.push(fn) }, fmtTime: fmtTime, el: el }
})()
