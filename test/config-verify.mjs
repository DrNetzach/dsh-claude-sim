#!/usr/bin/env node
/**
 * M5 Controlled Config Assistance verification (TEMP DIR ONLY — never touches real ~/.claude).
 * Run: npm run verify:config
 */

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tempHome = await mkdtemp(join(tmpdir(), 'claude-sim-m5-dsh-'))
const tempClaudeDir = await mkdtemp(join(tmpdir(), 'claude-sim-m5-cfg-'))
process.env.DSH_HOME = tempHome

const { createStore } = await import('../lib/core/store.js')
const { createConfigAssist, wrapTrustedConfirm } = await import('../lib/core/config-assist.js')

let nowMs = Date.parse('2026-12-05T00:00:00.000Z')
const assist = createConfigAssist({ store: createStore(), nowFn: () => nowMs })

console.log('\n== dsh-claude-sim M5 config-assist verification (temp-dir only) ==\n')

// 1. Allowlist & rejections
await assert.rejects(
  () => assist.proposeChange({ sessionId: 's1', field: 'env.ANTHROPIC_API_KEY', newValue: 'test-value', configDir: tempClaudeDir }),
  /白名单外/,
)
await assert.rejects(
  () => assist.proposeChange({ sessionId: 's1', field: 'env.HTTPS_PROXY', newValue: 'http://user:pass@127.0.0.1:7890', configDir: tempClaudeDir }),
  /凭据/,
)
await assert.rejects(
  () => assist.proposeChange({ sessionId: 's1', field: 'env.HTTPS_PROXY', newValue: 'http://evil.example.com:7890', configDir: tempClaudeDir }),
  /远程代理/,
)
console.log('  PASS  allowlist rejects credentials, remote proxy, and arbitrary keys')

// 2. Telemetry write + readback + untrusted/replay/cancel guards
const p1 = await assist.proposeChange({
  sessionId: 's1',
  field: 'env.DISABLE_TELEMETRY',
  newValue: '1',
  configDir: tempClaudeDir,
  currentSessionEnv: {},
})
await assert.rejects(
  () => assist.applyProposal({ proposalId: p1.proposalId, sessionId: 's1', trustedConfirm: { confirmed: true } }),
  /禁止模型自我批准/,
)
const applied1 = await assist.applyProposal({
  proposalId: p1.proposalId,
  sessionId: 's1',
  trustedConfirm: wrapTrustedConfirm(true),
})
assert.equal(applied1.readbackVerified, true)
const disk1 = JSON.parse(await readFile(join(tempClaudeDir, 'settings.json'), 'utf8'))
assert.equal(disk1.env.DISABLE_TELEMETRY, '1')

// Replay blocked
await assert.rejects(
  () => assist.applyProposal({ proposalId: p1.proposalId, sessionId: 's1', trustedConfirm: wrapTrustedConfirm(true) }),
  /禁止重放/,
)
console.log('  PASS  atomic write, readback, anti-self-approval, and anti-replay')

// 3. Rollback restores absent key; conflict preserves user's later edit
const rb1 = await assist.rollbackBackup({
  backupId: applied1.backupId,
  sessionId: 's1',
  trustedConfirm: wrapTrustedConfirm(true),
})
assert.equal(rb1.status, 'rolled_back')
const diskAfterRb = JSON.parse(await readFile(join(tempClaudeDir, 'settings.json'), 'utf8'))
assert.equal(diskAfterRb.env, undefined)

// Proxy disconnect protection
const p2 = await assist.proposeChange({
  sessionId: 's1',
  field: 'env.HTTPS_PROXY',
  newValue: 'http://127.0.0.1:7890',
  configDir: tempClaudeDir,
  currentSessionEnv: { HTTPS_PROXY: 'http://127.0.0.1:7890' },
})
assert.equal(p2.disconnectRisk, true)
assert.ok(p2.offlineRecoveryCard.includes('离线恢复卡'))
await assert.rejects(
  () => assist.applyProposal({ proposalId: p2.proposalId, sessionId: 's1', trustedConfirm: wrapTrustedConfirm(true), disconnectConfirmed: false }),
  /可能断线/,
)
const applied2 = await assist.applyProposal({
  proposalId: p2.proposalId,
  sessionId: 's1',
  trustedConfirm: wrapTrustedConfirm(true),
  disconnectConfirmed: true,
})

// User edits file externally -> rollback stops at conflict
await writeFile(join(tempClaudeDir, 'settings.json'), JSON.stringify({ env: { HTTPS_PROXY: 'http://127.0.0.1:9999' } }), 'utf8')
const rbConflict = await assist.rollbackBackup({
  backupId: applied2.backupId,
  sessionId: 's1',
  trustedConfirm: wrapTrustedConfirm(true),
})
assert.equal(rbConflict.status, 'conflict')
assert.equal(rbConflict.preservedUserValue, true)
console.log('  PASS  disconnect protection + conflict-safe rollback')

// B2: configDir redirection rejected on apply & rollback
const tempOtherDir = await mkdtemp(join(tmpdir(), 'claude-sim-m5-other-'))
const pRedirect = await assist.proposeChange({
  sessionId: 's1',
  field: 'env.DISABLE_TELEMETRY',
  newValue: '0',
  configDir: tempClaudeDir,
})
await assert.rejects(
  () => assist.applyProposal({ proposalId: pRedirect.proposalId, sessionId: 's1', trustedConfirm: wrapTrustedConfirm(true), configDir: tempOtherDir }),
  /拒绝重定向配置目录/,
)
await assert.rejects(
  () => assist.rollbackBackup({ backupId: applied2.backupId, sessionId: 's1', trustedConfirm: wrapTrustedConfirm(true), configDir: tempOtherDir }),
  /拒绝重定向配置目录/,
)
console.log('  PASS  B2 configDir redirection rejected')

// B3: backup written BEFORE settings.json + recovery when backup-post fails
const order = []
const tempB3Dir = await mkdtemp(join(tmpdir(), 'claude-sim-m5-b3-'))
const { mkdir, rename } = await import('node:fs/promises')
const { dirname } = await import('node:path')
const assistB3 = createConfigAssist({
  store: createStore(),
  nowFn: () => nowMs,
  async writeJsonFn(filePath, obj, meta) {
    order.push(meta?.kind)
    if (meta?.kind === 'backup-post') {
      throw new Error('injected backup-post failure')
    }
    const content = `${JSON.stringify(obj, null, 2)}\n`
    await mkdir(dirname(filePath), { recursive: true })
    const tmp = `${filePath}.tmp`
    await writeFile(tmp, content, 'utf8')
    await rename(tmp, filePath)
    return content
  },
})
const pB3 = await assistB3.proposeChange({
  sessionId: 's-b3',
  field: 'env.DISABLE_TELEMETRY',
  newValue: '1',
  configDir: tempB3Dir,
})
await assert.rejects(
  () => assistB3.applyProposal({ proposalId: pB3.proposalId, sessionId: 's-b3', trustedConfirm: wrapTrustedConfirm(true) }),
  /injected backup-post failure/,
)
assert.deepEqual(order, ['backup-pre', 'settings', 'backup-post'])
const rbIncomplete = await assistB3.rollbackBackup({
  backupId: pB3.plannedBackupId,
  sessionId: 's-b3',
  trustedConfirm: wrapTrustedConfirm(true),
})
assert.equal(rbIncomplete.status, 'rolled_back')
assert.equal(rbIncomplete.incompleteBackupRecovered, true)
console.log('  PASS  B3 backup-before-write & incomplete backup rollback')

// P1 #7, #8: diff & offlineRecoveryCard redact credentials and reference settings.json/backupId
const tempRedactDir = await mkdtemp(join(tmpdir(), 'claude-sim-m5-redact-'))
await writeFile(join(tempRedactDir, 'settings.json'), JSON.stringify({ env: { HTTPS_PROXY: 'http://alice:secret123@127.0.0.1:7890' } }), 'utf8')
const pRedact = await assist.proposeChange({
  sessionId: 's-redact',
  field: 'env.HTTPS_PROXY',
  newValue: 'http://127.0.0.1:7891',
  configDir: tempRedactDir,
  currentSessionEnv: { HTTPS_PROXY: 'http://127.0.0.1:7890' },
})
assert.equal(pRedact.diffPreview.includes('secret123'), false)
assert.equal(pRedact.offlineRecoveryCard.includes('secret123'), false)
assert.equal(pRedact.offlineRecoveryCard.includes('Remove-Item Env:'), false)
assert.ok(pRedact.offlineRecoveryCard.includes(pRedact.plannedBackupId))
assert.ok(pRedact.diffPreview.includes('<loopback>'), 'loopback proxy target must stay readable in the confirmation diff')
assert.equal(pRedact.diffPreview.includes('[IPv4已脱敏]'), false, 'loopback must not be shown as a redacted external IP')
console.log('  PASS  P1 #7/#8 diff redaction & settings.json offline recovery card')

await rm(tempOtherDir, { recursive: true, force: true })
await rm(tempB3Dir, { recursive: true, force: true })
await rm(tempRedactDir, { recursive: true, force: true })
await rm(tempHome, { recursive: true, force: true })
await rm(tempClaudeDir, { recursive: true, force: true })
console.log('\nConfig-assist verification PASSED.')
