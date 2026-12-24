/* 烽燧 Beacon — status panel. */
(function () {
  'use strict'
  var UI = window.BeaconUI
  var t = UI.t, el = UI.el
  var $ = function (s) { return document.querySelector(s) }
  var current = null

  Array.prototype.forEach.call(document.querySelectorAll('[data-t]'), function (n) { n.textContent = t(n.getAttribute('data-t')) })

  function setStatus(text, warn) { var s = $('#status'); s.textContent = text || ''; s.className = 'status' + (warn ? ' warn' : '') }

  function cycleLine(c) {
    if (!c) return t('never')
    var parts = [UI.fmtTime(c.at), t('cycle_' + c.status)]
    if (c.devices) parts.push(c.devices + ' ' + t('devices'))
    if (c.offline && c.offline.length) parts.push(c.offline.length + ' ' + t('offlineDevices'))
    if (c.error) parts.push(c.error)
    return parts.join(' · ')
  }

  function render(state) {
    current = state
    var role = state.role || {}
    $('#state').textContent = state.patrolling ? t('statusRunning') : (role.active ? t('statusIdle') : t('statusInactive'))
    $('#last').textContent = cycleLine(state.lastCycle)
    $('#next').textContent = role.active ? UI.fmtTime(state.nextDueAt) : '—'
    $('#model').textContent = state.routeLabel || t('modelNone')
    $('#scan').disabled = !!state.patrolling || !role.active
    $('#scan').textContent = state.patrolling ? t('scanning') : t('scanNow')
    var box = $('#history')
    box.textContent = ''
    var history = state.history || []
    if (!history.length) { box.appendChild(el('div', { class: 'hint', text: t('historyEmpty') })); return }
    history.forEach(function (c) {
      var o = c.outcome || {}
      var key = o.status === 'dispatched'
        ? (o.permission === 'default' ? 'outcome_dispatched_default' : o.autoFix ? (o.permission === 'bypassPermissions' ? 'outcome_dispatched_fix' : 'outcome_dispatched_capped') : 'outcome_dispatched') : o.reason ? 'outcome_' + o.reason : 'outcome_' + (o.status || 'failed')
      var head = el('div', { class: 'row' }, [
        el('strong', { text: UI.fmtTime(c.at) }),
        el('span', { class: 'badge', text: t('failures') + ' ' + (c.failures || 0) }),
        el('span', { class: 'badge', text: t('overdue') + ' ' + (c.overdue || 0) }),
        el('span', { class: o.status === 'dispatched' ? 'hint' : 'warn', text: t(key) })
      ])
      var wrap = el('div', { class: 'cycle' }, [head])
      if (o.taskId && current.caps && current.caps.open) {
        wrap.appendChild(el('div', {}, [el('button', { text: t('openTask'), onclick: function () {
          UI.request('open-task', { taskId: o.taskId }).catch(function (err) { setStatus(err.code || err.message, true) })
        } })]))
      } else if (o.title) {
        wrap.appendChild(el('div', { class: 'hint', text: o.title }))
      }
      var list = el('ul')
      ;(c.items || []).forEach(function (it) {
        var text = (it.kind === 'overdue' ? '⏰ ' : '✖ ') + it.name + (it.device ? ' · ' + it.device : '') + (it.recovered ? ' · ' + t('recovered') : '')
        var li = el('li', { text: text })
        if (it.error) li.appendChild(el('div', { class: 'hint', text: it.error }))
        list.appendChild(li)
      })
      wrap.appendChild(list)
      box.appendChild(wrap)
    })
  }

  function load() {
    return UI.request('get-state').then(render).catch(function (err) { setStatus(t('loadFailed') + (err.code || err.message), true) })
  }

  $('#scan').addEventListener('click', function () {
    $('#scan').disabled = true
    $('#scan').textContent = t('scanning')
    UI.request('scan-now', {}, 300000).then(load).catch(function (err) { setStatus(err.code || err.message, true); load() })
  })
  UI.onState(function (state) { render(Object.assign({}, current || {}, state)) })
  load()
  setInterval(load, 60000)
})()
