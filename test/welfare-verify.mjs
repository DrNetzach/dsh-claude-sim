#!/usr/bin/env node
/**
 * M6 Welfare Easter Egg & Real DSH Backend Hard-Lock verification.
 * Run: npm run verify:welfare
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const tempHome = await mkdtemp(join(tmpdir(), 'claude-sim-m6-'))
process.env.DSH_HOME = tempHome

const { createStore } = await import('../lib/core/store.js')
const { createWelfareEngine, XIAOKE_LINE, WELFARE_DISCLAIMER } = await import('../lib/core/welfare.js')
const { wrapTrustedConfirm } = await import('../lib/core/config-assist.js')
const { buildFixtureScan } = await import('../lib/core/fixtures.js')
const { createDshToolDefinitions } = await import('../lib/dsh/tools.js')

const store = createStore()
const welfare = createWelfareEngine({ store })

console.log('\n== dsh-claude-sim M6 welfare & hard-lock verification ==\n')

// 1. Default OFF & requires manual ack if not passed
assert.equal((await welfare.getStatus('sess-off')).active, false)
await assert.rejects(
  () => welfare.enter({ sessionId: 'sess-fail', manualConfirmation: '未通过，仅模拟' }),
  /可信通道/,
)

// 2. Manual unlock keeps original scan failed; Xiaoke line triggers only inside active simulation with localClaudeDetected
const failedScan = buildFixtureScan('api_route_only', { scanId: 'scan-fail-1', ownerSessionId: 'sess-sim-1' })
await store.saveScan(failedScan)
const entered = await welfare.enter({
  sessionId: 'sess-sim-1',
  scanId: 'scan-fail-1',
  manualConfirmation: '未通过，仅模拟',
  trustedConfirm: wrapTrustedConfirm(true),
  localClaudeDetected: true,
})
assert.equal(entered.active, true)
assert.equal(entered.xiaokeLine, XIAOKE_LINE)
assert.equal(entered.disclaimer, WELFARE_DISCLAIMER)

// DSH validates tool output against the declared schema. Keep every returned
// welfare field declared, otherwise enter/status fail with "invalid output".
const toolDefs = createDshToolDefinitions({
  core: {},
  configAssist: null,
  welfare,
  ctx: {},
  checkupSessions: new Set(),
})
const welfareDef = toolDefs.find((d) => d.name === 'claude_welfare')
assert.ok(welfareDef, 'claude_welfare tool must be registered')
const welfareOutputKeys = new Set(Object.keys(welfareDef.output.schema.properties))
for (const key of Object.keys(entered)) {
  assert.ok(welfareOutputKeys.has(key), `claude_welfare output schema missing "${key}"`)
}
for (const key of Object.keys(await welfare.getStatus('sess-sim-1'))) {
  assert.ok(welfareOutputKeys.has(key), `claude_welfare status schema missing "${key}"`)
}

// P1 #2: cross-session scanId rejected; fixture test-data cannot auto-unlock without allowTestDataUnlock
await assert.rejects(
  () => welfare.enter({ sessionId: 'sess-other', scanId: 'scan-fail-1', trustedConfirm: wrapTrustedConfirm(true) }),
  /拒绝跨会话/,
)
const passFixture = buildFixtureScan('full_pass', { scanId: 'scan-pass-fixture', ownerSessionId: 'sess-fixture-guard' })
await store.saveScan(passFixture)
await assert.rejects(
  () => welfare.enter({ sessionId: 'sess-fixture-guard', scanId: 'scan-pass-fixture' }),
  /未通过体检时/,
)

// 3. Patience curve: normal/safety = 0 deduction; sustained_abuse = warn -> 70 -> 40 -> 10 -> 0 locked
for (const kind of ['normal_pushback', 'frustration', 'creative', 'testing', 'safety_distress']) {
  const r = await welfare.recordSignal({ sessionId: 'sess-sim-1', eventKind: kind })
  assert.equal(r.patience, 100)
  assert.equal(r.locked, false)
}

const w1 = await welfare.recordSignal({ sessionId: 'sess-sim-1', eventKind: 'sustained_abuse' })
assert.equal(w1.warned, true)
assert.equal(w1.patience, 100)

const d1 = await welfare.recordSignal({ sessionId: 'sess-sim-1', eventKind: 'sustained_abuse' })
assert.equal(d1.patience, 70)
const d2 = await welfare.recordSignal({ sessionId: 'sess-sim-1', eventKind: 'sustained_abuse' })
assert.equal(d2.patience, 40)
const d3 = await welfare.recordSignal({ sessionId: 'sess-sim-1', eventKind: 'sustained_abuse' })
assert.equal(d3.patience, 10)
const d4 = await welfare.recordSignal({ sessionId: 'sess-sim-1', eventKind: 'sustained_abuse' })
assert.equal(d4.patience, 0)
assert.equal(d4.locked, true)
console.log('  PASS  state machine, Xiaoke line, safety exemption, and patience curve')

// 4. Real DSH 0.2.1-rc.2 agent/pre-step hard-lock + restart persistence (brand-new Context)
const dshPkgPath = join(process.env.APPDATA || '', 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
if (process.platform !== 'win32' || !existsSync(dshPkgPath)) {
  console.log(`  SKIP  real DSH agent/pre-step hard-lock (platform=${process.platform}, dshExists=${existsSync(dshPkgPath)})`)
  await rm(tempHome, { recursive: true, force: true })
  console.log('\nWelfare verification PASSED (core unit mode).')
  process.exit(0)
}
const req = createRequire(dshPkgPath)
const { Context } = await import(pathToFileURL(req.resolve('@deepseek-ai/cordis')).href)
const { ToolRuntime } = await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-tools')).href)
const { SystemPrompt } = await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-system-prompt')).href)
const { UserQuestionService } = await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-user-questions')).href)
const plugin = await import('../index.js')

const ctx2 = new Context()
ctx2.plugin(SystemPrompt, { includeHarnessIdentity: false, includeRuntimeContext: false })
ctx2.plugin(ToolRuntime)
ctx2.plugin(UserQuestionService)
ctx2.plugin(plugin)
await new Promise((r) => setTimeout(r, 50))

const lockedDecision = await ctx2.waterfall('agent/pre-step', { agent: { id: 'sess-sim-1' } }, async () => ({ kind: 'enter', messages: [] }))
assert.equal(lockedDecision.kind, 'reject', 'locked session must be rejected on agent/pre-step after restart')

const newDecision = await ctx2.waterfall('agent/pre-step', { agent: { id: 'sess-fresh-ok' } }, async () => ({ kind: 'enter', messages: [] }))
assert.equal(newDecision.kind, 'enter', 'fresh session must still enter normally')
console.log('  PASS  real DSH agent/pre-step hard-lock persists across restart')

ctx2.scope?.dispose?.()
await rm(tempHome, { recursive: true, force: true })
console.log('\nWelfare verification PASSED.')
