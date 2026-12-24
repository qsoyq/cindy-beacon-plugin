/* 烽燧 Beacon — settings page. All writes go through the logic page (single /kv writer). */
(function () {
  'use strict'
  var UI = window.BeaconUI
  var t = UI.t, el = UI.el
  var $ = function (s) { return document.querySelector(s) }
  var current = null
  var selected = new Set()
  var saveTimer = null

  Array.prototype.forEach.call(document.querySelectorAll('[data-t]'), function (n) { n.textContent = t(n.getAttribute('data-t')) })
  $('#notify').setAttribute('placeholder', t('notifyPlaceholder'))
  if (/^https:\/\//.test(UI.barkInstallUrl || '')) { $('#installBark').href = UI.barkInstallUrl; $('#installBark').hidden = false }

  function setStatus(text, warn) { var s = $('#status'); s.textContent = text || ''; s.className = 'status' + (warn ? ' warn' : '') }

  function save(patch) {
    setStatus(t('saving'))
    return UI.request('save-config', { config: patch }).then(function (data) {
      current = Object.assign({}, current || {}, data)
      setStatus(t('saved'))
      renderModel()
    }).catch(function (err) { setStatus(t('saveFailed') + (err.code || err.message), true) })
  }

  // Optional suggestion only: shown while no notification instruction is set.
  function renderSuggest() { $('#notifySuggest').hidden = !!$('#notify').value.trim() }

  function debounceSave(patch) {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(function () { save(patch) }, 500)
  }

  function renderHost(state) {
    var box = $('#hostBody')
    box.textContent = ''
    var role = state.role || {}
    if (role.mode === 'account') {
      var name = role.selected ? (role.deviceName || role.deviceId || '?') : t('hostNone')
      box.appendChild(el('span', { text: t('hostAccount') + name + (role.active ? t('hostThis') : '') + (role.stale ? t('hostStale') : '') }))
      if (role.error && !role.stale) box.appendChild(el('span', { class: 'warn', text: t('hostError') + role.error }))
      box.appendChild(el('button', {
        class: role.active ? '' : 'primary', text: role.active ? t('hostStop') : t('hostUse'),
        onclick: function (ev) { selectHost(!role.active, ev.target) }
      }))
    } else {
      var cb = el('input', { type: 'checkbox', id: 'localHost' })
      cb.checked = !!(state.config && state.config.localEnabled)
      cb.addEventListener('change', function () { selectHost(cb.checked, cb) })
      box.appendChild(el('label', { class: 'row' }, [cb, el('span', { text: t('hostLocal') })]))
    }
  }

  function selectHost(useThisDevice, control) {
    control.disabled = true
    UI.request('select-host', { useThisDevice: useThisDevice }, 120000).then(function () { return load() })
      .catch(function (err) { setStatus(t('saveFailed') + (err.code || err.message), true) })
      .then(function () { control.disabled = false })
  }

  function renderModel() {
    var cfg = (current && current.config) || {}
    $('#model').textContent = cfg.route ? (current.routeLabel || cfg.route.model) : t('modelNone')
    $('#clear').disabled = !cfg.route
    var canPick = (window.cindyUI && typeof window.cindyUI.pickModel === 'function') || (current && current.pickModel) || true
    $('#pick').disabled = !canPick
  }

  function pickModel(ev) {
    var cfg = (current && current.config) || {}
    var allowRemote = !!(current && current.caps && current.caps.remoteRoutes)
    var initial = cfg.route || undefined
    var done = function (result) {
      if (!result || !result.ok) { if (result && result.errorCode && result.errorCode !== 'CANCELLED') setStatus(result.message || result.errorCode, true); return }
      if (result.cleared) return save({ route: null })
      return save({ route: result.route })
    }
    if (window.cindyUI && typeof window.cindyUI.pickModel === 'function') {
      var r = ev.target.getBoundingClientRect()
      var args = { anchor: { x: r.x, y: r.y, width: r.width, height: r.height }, allowRemote: allowRemote }
      if (initial) args.initial = initial
      return window.cindyUI.pickModel(args).then(done).catch(function (err) { setStatus(err.message, true) })
    }
    var body = { allowRemote: allowRemote }
    if (initial) body.initial = initial
    return fetch('/model-picker', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (res) {
        if (res.status === 404) throw Object.assign(new Error('404'), { code: 'NO_ENDPOINT' })
        return res.json()
      })
      .then(done)
      .catch(function (err) {
        if (err.code !== 'NO_ENDPOINT') { setStatus(err.message, true); return }
        // Mobile / remote settings pages or old hosts: relay to the logic page's cindy.pickModel.
        return UI.request('pick-model', {}, 100000).then(done).catch(function () { setStatus(t('modelUnsupported'), true) })
      })
  }

  function renderDevices(groups) {
    var box = $('#devices')
    box.textContent = ''
    groups.forEach(function (g) {
      var wrap = el('div', { class: 'device' + (g.available ? '' : ' offline') })
      wrap.appendChild(el('div', { class: 'device-name', text: (g.deviceName || g.deviceId) + (g.local ? t('hostThis') : '') + (g.available ? '' : ' · ' + t('offline')) }))
      if (g.available && !g.items.length) wrap.appendChild(el('div', { class: 'hint', text: t('noItems') }))
      g.items.forEach(function (item) {
        var key = g.deviceId + '::' + item.id
        var cb = el('input', { type: 'checkbox' })
        cb.checked = selected.has(key)
        cb.addEventListener('change', function () {
          if (cb.checked) selected.add(key); else selected.delete(key)
          debounceSave({ selected: Array.from(selected) })
        })
        wrap.appendChild(el('label', { class: 'item' }, [cb, el('span', { text: item.name }), el('small', { text: item.status })]))
      })
      if (g.available || g.items.length) box.appendChild(wrap)
    })
  }

  function loadDevices() {
    $('#listStatus').textContent = t('loading')
    UI.request('list-automations', {}, 90000).then(function (groups) {
      $('#listStatus').textContent = ''
      renderDevices(groups.filter(function (g) { return g.available }))
    }).catch(function (err) { $('#listStatus').textContent = t('loadFailed') + (err.code || err.message) })
  }

  function applyScope(scope) {
    $('#picker').hidden = scope !== 'selected'
    if (scope === 'selected' && !$('#devices').childNodes.length) loadDevices()
  }

  function load() {
    setStatus(t('loading'))
    return UI.request('get-state').then(function (state) {
      current = state
      var cfg = state.config || {}
      selected = new Set(cfg.selected || [])
      $('#interval').value = cfg.intervalMinutes || 42
      Array.prototype.forEach.call(document.querySelectorAll('input[name=scope]'), function (r) { r.checked = r.value === (cfg.scope || 'all') })
      $('#notify').value = cfg.notifyInstruction || ''
      $('#autoFix').checked = cfg.autoFix === true
      renderSuggest()
      renderHost(state)
      renderModel()
      applyScope(cfg.scope || 'all')
      setStatus('')
    }).catch(function (err) { setStatus(t('loadFailed') + (err.code || err.message), true) })
  }

  $('#interval').addEventListener('change', function () { debounceSave({ intervalMinutes: Number($('#interval').value) }) })
  Array.prototype.forEach.call(document.querySelectorAll('input[name=scope]'), function (r) {
    r.addEventListener('change', function () { if (r.checked) { applyScope(r.value); save({ scope: r.value }) } })
  })
  $('#refresh').addEventListener('click', loadDevices)
  $('#pick').addEventListener('click', pickModel)
  $('#clear').addEventListener('click', function () { save({ route: null }) })
  $('#notify').addEventListener('input', function () { renderSuggest(); debounceSave({ notifyInstruction: $('#notify').value }) })
  $('#autoFix').addEventListener('change', function () {
    var box = $('#autoFix')
    var want = box.checked
    box.disabled = true
    setStatus(t('saving'))
    // Enabling goes through the logic page, which asks Cindy for a real confirmation click.
    UI.request('set-auto-fix', { enable: want }, 120000).then(function (data) {
      current = Object.assign({}, current || {}, data)
      box.checked = !!(data && data.config && data.config.autoFix)
      setStatus(data && data.cancelled ? '' : t('saved'))
    }).catch(function (err) {
      box.checked = !!(current && current.config && current.config.autoFix)
      setStatus((want ? t('fixConfirmUnavailable') : t('saveFailed')) + (err.code || err.message), true)
    }).then(function () { box.disabled = false })
  })
  $('#useBark').addEventListener('click', function () {
    $('#notify').value = t('barkTemplate')
    renderSuggest()
    clearTimeout(saveTimer)
    save({ notifyInstruction: $('#notify').value })
  })
  UI.onState(function (state) { if (current) { current = Object.assign({}, current, state); renderModel() } })
  load()
})()
