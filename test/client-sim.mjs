#!/usr/bin/env node
/**
 * M4 Web Client offline smoke test (PLAN.md §4.8, §4.9).
 * Run: npm run verify:client
 */

import assert from 'node:assert/strict'

const memory = new Map()
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k),
}

let loaded
globalThis.window = {
  __ModuleLoader__: {
    load(mod) {
      loaded = mod
    },
  },
}

await import('../client.js')
assert.equal(loaded.id, 'dsh-claude-sim')

const calls = { create: [], opened: [], prompts: [] }
const registered = new Map()
let stateValues = []
let stateIdx = 0

const fakeReact = {
  createElement(type, props, ...children) {
    return { type, props: props || {}, children }
  },
  useState(init) {
    const idx = stateIdx++
    if (!(idx in stateValues)) {
      stateValues[idx] = typeof init === 'function' ? init() : init
    }
    return [stateValues[idx], (v) => { stateValues[idx] = v }]
  },
}

let readyDeferred = null
let nextPromptResult = { ok: true }

const ctx = {
  sessions: {
    async create(opts) {
      calls.create.push(opts)
      return 'sess-checkup-new'
    },
    async using(id, opts, fn) {
      const binding = {
        session: {
          async prompt(content, mode) {
            calls.prompts.push({ id, opts, content, mode })
            return nextPromptResult
          },
        },
      }
      return fn({ binding, ready: readyDeferred ? readyDeferred.promise : Promise.resolve() })
    },
  },
  workspaces: {
    list: {
      getSnapshot: () => ({
        items: [
          { workspaceId: 'ws-1', sessionIds: ['sess-1'] },
          { workspaceId: 'ws-2', sessionIds: ['sess-2'] },
        ],
      }),
    },
  },
  uiWorkspace: { openSession: (id) => calls.opened.push(id) },
  locale: {
    register: () => () => {},
    bind: () => (k) => k,
  },
  slots: {
    inject: (_name, factory) => factory(),
    register: (opts, component) => {
      registered.set(opts.name, { opts, component })
      return () => {}
    },
  },
  effect: (fn) => fn(),
}

const plugin = loaded.factory((id) => {
  if (id === 'react') return fakeReact
  throw new Error(`unexpected require: ${id}`)
})

plugin.apply(ctx)

assert.equal(registered.get('conversation.composer.dock').opts.id, 'claude-sim-checkup')
assert.equal(registered.get('settings.general.item').opts.id, 'claude-sim-settings')

function findAll(node, type) {
  const out = []
  const walk = (cur) => {
    if (Array.isArray(cur)) return cur.forEach(walk)
    if (!cur || typeof cur !== 'object') return
    if (cur.type === type) out.push(cur)
    for (const c of cur.children ?? []) walk(c)
  }
  walk(node)
  return out
}

stateIdx = 0
stateValues = []
let resolveReady
readyDeferred = { promise: new Promise((r) => { resolveReady = r }) }
const btn = findAll(registered.get('conversation.composer.dock').component({ sessionId: 'sess-2' }), 'button')[0]
const clickPromise = btn.props.onClick()
await new Promise((r) => setTimeout(r, 20))
assert.equal(calls.prompts.length, 0, 'must NOT send prompt before reference.ready resolves')
resolveReady()
await clickPromise
readyDeferred = null
assert.equal(calls.create[0].workspaceId, 'ws-2', 'must use current session workspace, not workspaces[0]')
assert.equal(calls.opened[0], 'sess-checkup-new')
assert.equal(calls.prompts[0].content[0].text.includes('expectedProxyDeclared=true'), false, 'must NOT default expectedProxyDeclared=true')
console.log('  PASS  composer dock button awaits ready, uses current workspace, and does not default expectedProxyDeclared=true')

// result.ok === false surfaces error state
nextPromptResult = { ok: false, error: { message: 'session busy' } }
stateIdx = 0
const btn2 = findAll(registered.get('conversation.composer.dock').component({ sessionId: 'sess-2' }), 'button')[0]
await btn2.props.onClick()
stateIdx = 0
const rerendered = registered.get('conversation.composer.dock').component({ sessionId: 'sess-2' })
const statusEl = findAll(rerendered, 'span').find((s) => s.props.role === 'status')
assert.ok(statusEl && statusEl.children.flat().join('').includes('session busy'), 'must render error when result.ok=false')
nextPromptResult = { ok: true }
console.log('  PASS  button surfaces error when result.ok=false')

stateIdx = 0
const settingsTree = registered.get('settings.general.item').component({})
const buttons = findAll(settingsTree, 'button')
const quickBtn = buttons.find((b) => b.children.flat().includes('settings.mode.quick'))
quickBtn.props.onClick()
assert.equal(JSON.parse(memory.get('dsh-claude-sim.settings.v1')).mode, 'quick')

const resetBtn = buttons.find((b) => b.children.flat().includes('settings.reset'))
resetBtn.props.onClick()
const resetSettings = JSON.parse(memory.get('dsh-claude-sim.settings.v1'))
assert.equal(resetSettings.mode, 'full')
assert.equal(resetSettings.expectedProxyDeclared, null)
assert.equal('showFullIpLocally' in resetSettings, false)
console.log('  PASS  settings pills persist to localStorage and reset cleanly')

// 3 card states via core buildReminderCard
const { buildReminderCard } = await import('../lib/core/report.js')
const cardZero = buildReminderCard({ isTestData: false }, { riskLevel: '低', exposureCount: { independentTotal: 0, p0: 0, p1: 0, p2: 0 }, coverage: { requiredValid: 10, requiredTotal: 10, missingIds: [], expiredIds: [], cOrDOnlyIds: [] }, deduplicatedFindings: [] })
const cardMissing = buildReminderCard({ isTestData: false }, { riskLevel: '证据不足', exposureCount: { independentTotal: 0, p0: 0, p1: 0, p2: 0 }, coverage: { requiredValid: 8, requiredTotal: 10, missingIds: ['N3'], expiredIds: [], cOrDOnlyIds: [] }, deduplicatedFindings: [] })
const cardRisk = buildReminderCard({ isTestData: false }, { riskLevel: '中', exposureCount: { independentTotal: 1, p0: 0, p1: 1, p2: 0 }, coverage: { requiredValid: 10, requiredTotal: 10, missingIds: [], expiredIds: [], cOrDOnlyIds: [] }, deduplicatedFindings: [{ grade: 'B', severity: 'P1', title: 'WebRTC', relatedCheckIds: ['B2'] }] })
const cardLedger = buildReminderCard({
  isTestData: false,
  items: {
    N1: { checkId: 'N1', status: 'obtained', grade: 'A' },
    N3: { checkId: 'N3', status: 'unobtained', grade: null },
    P2: { checkId: 'P2', status: 'unexecuted', grade: null },
  },
}, { riskLevel: '证据不足', exposureCount: { independentTotal: 0, p0: 0, p1: 0, p2: 0 }, coverage: { requiredValid: 1, requiredTotal: 2, missingIds: ['N3'], expiredIds: [], cOrDOnlyIds: [] }, deduplicatedFindings: [] })
assert.ok(cardZero.includes('⚠️ 封号风险提醒（模拟）'))
assert.ok(cardMissing.includes('N3'))
assert.ok(cardRisk.includes('B 级'))
assert.ok(cardLedger.includes('证据：A 1（N1）'), 'evidence ledger must be deterministic')
assert.ok(cardLedger.includes('未取得/未执行 2（N3、P2）'), 'missing ledger must include unobtained and unexecuted items')
console.log('  PASS  reminder card states and deterministic evidence ledger verified')
console.log('\nClient verification PASSED.')
