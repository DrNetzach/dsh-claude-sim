#!/usr/bin/env node
/**
 * Real DSH 0.2.1-rc.2 + Real Windows read-only smoke test (PLAN.md §11).
 * Run: npm run dsh-smoke
 */

import assert from 'node:assert/strict'
import { execFile as execFileCb } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { WININET_REG_PATH } from '../lib/core/windows-collector.js'

const execFileAsync = promisify(execFileCb)
const dshPkgPath = join(process.env.APPDATA || '', 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'package.json')

if (process.platform !== 'win32' || !existsSync(dshPkgPath)) {
  console.log(
    `SKIP: test/dsh-entry.mjs requires Windows and local DSH 0.2.x installation (platform=${process.platform}, dshExists=${existsSync(dshPkgPath)}).`,
  )
  process.exit(0)
}

async function snapshotHostState() {
  const claudeDir = existsSync(join(homedir(), '.claude'))
  const claudeJson = existsSync(join(homedir(), '.claude.json'))
  let winInet = ''
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync('reg.exe', ['query', WININET_REG_PATH], { windowsHide: true })
      winInet = stdout
    } catch {
      winInet = 'unqueried'
    }
  }
  return { claudeDir, claudeJson, winInet }
}

const tempHome = await mkdtemp(join(tmpdir(), 'dsh-claude-sim-smoke-'))
process.env.DSH_HOME = tempHome

const req = createRequire(dshPkgPath)
const { Context } = await import(pathToFileURL(req.resolve('@deepseek-ai/cordis')).href)
const { ToolRuntime } = await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-tools')).href)
const { SystemPrompt, renderPrompt } = await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-system-prompt')).href)
const { UserQuestionService } = await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-user-questions')).href)

const plugin = await import('../index.js')

const ctx = new Context()
ctx.plugin(SystemPrompt, { includeHarnessIdentity: false, includeRuntimeContext: false })
ctx.plugin(ToolRuntime)
ctx.plugin(UserQuestionService)
ctx.plugin(plugin)
await new Promise((r) => setTimeout(r, 50))

const checkupAgent = { id: 'agent-checkup-1' }
const normalAgent = { id: 'agent-normal-1' }

async function callTool(name, args, agent) {
  const res = await ctx.tools.execute({
    callId: `call-${Date.now()}`,
    name,
    arguments: args,
    agent,
    signal: new AbortController().signal,
  })
  assert.equal(res.isError, false, `${name} failed: ${JSON.stringify(res)}`)
  return res.value
}

console.log('\n== Real DSH 0.2.1-rc.2 + Real Windows Read-Only Smoke ==\n')

const beforeSnap = await snapshotHostState()
assert.notEqual(beforeSnap.winInet, 'unqueried', 'WinINET registry query must succeed on Windows')

const hostRes = await callTool('claude_host_status', {}, checkupAgent)
console.log('hostStatus:', hostRes.host.hostTag, hostRes.milestone)
assert.equal(hostRes.capabilities.userQuestions, true, 'userQuestions service must be injected')

// Real Windows read-only scan
const realScan = await callTool('claude_scan', { mode: 'full' }, checkupAgent)
console.log('realScan:', realScan.scanId, 'riskLevel=', realScan.riskLevel, 'coverage=', `${realScan.coverage.requiredValid}/${realScan.coverage.requiredTotal}`)
console.log('Note (M2 preview N3/N4): default collector reads Windows processes/TCP only; without an approved proxy log verifying target-seen egress, N3/N4 remain unobtained and D6 pass is not guaranteed.')
const realStatus = await callTool('claude_evidence_status', { scanId: realScan.scanId }, checkupAgent)
const realVerdict = await callTool('claude_verdict', { scanId: realScan.scanId }, checkupAgent)
const realReport = await callTool('claude_report', { scanId: realScan.scanId }, checkupAgent)

assert.equal(realStatus.scanId, realScan.scanId)
assert.equal(realVerdict.scanId, realScan.scanId)
assert.equal(realReport.scanId, realScan.scanId)
assert.equal(realVerdict.passed, false)
assert.equal(realVerdict.exposureCount.p0, 0)
assert.ok(realVerdict.coverage.missingIds.includes('N3'))
assert.ok(realVerdict.coverage.missingIds.includes('N4'))
assert.ok(realReport.markdown.includes('# Claude 使用环境体检报告（只读）'))

// Verify SystemPrompt isolation on real DSH SystemPrompt service
const checkupPrompt = renderPrompt(await ctx.systemPrompt.assemble({ scope: checkupAgent, agent: checkupAgent }))
const normalPrompt = renderPrompt(await ctx.systemPrompt.assemble({ scope: normalAgent, agent: normalAgent }))
assert.ok(checkupPrompt.includes('<claude-sim-checkup>'), 'checkup session must have checkup prompt')
assert.equal(normalPrompt.includes('<claude-sim-checkup>'), false, 'normal session must NOT have checkup prompt')
console.log('systemPrompt isolation: PASS (checkup active, normal empty)')

const afterSnap = await snapshotHostState()
assert.deepEqual(afterSnap, beforeSnap, 'real ~/.claude, ~/.claude.json, and WinINET registry must be unchanged')
console.log('read-only host integrity: PASS')

ctx.scope?.dispose?.()
await rm(tempHome, { recursive: true, force: true })

// Isolated DSH CLI composition check (--profile headless --dump-config in temp DSH_HOME)
const tempCliHome = await mkdtemp(join(tmpdir(), 'dsh-claude-sim-cli-'))
try {
  const binJs = join(process.env.APPDATA || '', 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  const { stdout } = await execFileAsync(
    process.execPath,
    [binJs, '--profile', 'headless', '--patch', join(process.cwd(), 'cordis.patch.yml'), '--dump-config'],
    { env: { ...process.env, DSH_HOME: tempCliHome }, windowsHide: true, timeout: 15000 },
  )
  assert.ok(stdout.includes('dsh-claude-sim'), 'DSH CLI --dump-config must include dsh-claude-sim')
  console.log('DSH CLI composition (--dump-config): PASS')
} finally {
  await rm(tempCliHome, { recursive: true, force: true })
}

console.log('\nReal DSH smoke test PASSED.')
