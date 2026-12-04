#!/usr/bin/env node
/**
 * M2 comprehensive self-verification suite (PLAN.md §11 exit criteria).
 * Run: npm run verify
 */

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { homedir, hostname, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'

const tempHome = await mkdtemp(join(tmpdir(), 'dsh-claude-sim-verify-'))
process.env.DSH_HOME = tempHome

const { apply, name } = await import('../index.js')
const { FIXTURE_IDS } = await import('../lib/core/fixtures.js')
const { createWindowsCollector } = await import('../lib/core/windows-collector.js')
const { createClaudeSimCore } = await import('../lib/core/service.js')
const { createStore } = await import('../lib/core/store.js')

let passed = 0
let failed = 0

async function step(label, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  PASS  ${label}`)
  } catch (err) {
    failed += 1
    console.log(`  FAIL  ${label}\n        ${err?.stack || err}`)
  }
}

/** DSH ToolRuntime JSON Schema subset validator */
function checkSchemaSubset(node, path, violations) {
  const ALLOWED = new Set([
    'type', 'oneOf', 'properties', 'required', 'additionalProperties',
    'items', 'enum', 'const', 'description', 'title', 'default', 'examples',
  ])
  const TYPES = ['string', 'number', 'integer', 'boolean', 'null', 'array', 'object']
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    violations.push(`${path}: must be schema object`)
    return
  }
  for (const k of Object.keys(node)) {
    if (!ALLOWED.has(k)) violations.push(`${path}.${k}: unsupported keyword`)
  }
  if ('type' in node && 'oneOf' in node) violations.push(`${path}: type and oneOf cannot coexist`)
  if ('oneOf' in node) {
    if (!Array.isArray(node.oneOf) || node.oneOf.length < 2) violations.push(`${path}.oneOf: invalid`)
    else node.oneOf.forEach((c, i) => checkSchemaSubset(c, `${path}.oneOf[${i}]`, violations))
    return
  }
  if (node.type !== undefined && !TYPES.includes(node.type)) violations.push(`${path}.type: unsupported`)
  if (node.type === 'object' && node.properties) {
    for (const [k, v] of Object.entries(node.properties)) {
      checkSchemaSubset(v, `${path}.properties.${k}`, violations)
    }
    if (Array.isArray(node.required)) {
      for (const r of node.required) {
        if (!(r in node.properties)) violations.push(`${path}.required: "${r}" undeclared`)
      }
    }
  }
  if (node.type === 'array' && node.items) checkSchemaSubset(node.items, `${path}.items`, violations)
}

function assertNoSensitiveLeak(text, contextLabel) {
  assert.equal(/\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(text), false, `${contextLabel}: leaked raw IPv4`)
  assert.equal(/\bsk-ant-[A-Za-z0-9_-]{8,}\b/.test(text), false, `${contextLabel}: leaked API key`)
  assert.equal(/封号概率\s*[:：]?\s*\d+|\d+\s*%.*封号/.test(text), false, `${contextLabel}: leaked ban probability`)
  const user = userInfo().username
  if (user && user.length > 2) {
    assert.equal(text.toLowerCase().includes(user.toLowerCase()), false, `${contextLabel}: leaked username`)
  }
  const host = hostname()
  if (host && host.length > 2) {
    assert.equal(text.toLowerCase().includes(host.toLowerCase()), false, `${contextLabel}: leaked hostname`)
  }
  assert.equal(text.toLowerCase().includes(homedir().toLowerCase()), false, `${contextLabel}: leaked homedir`)
}

// Mock DSH ctx
const tools = new Map()
const sections = []
let nextQuestionReply = { answers: [{ id: 'B1', selected: ['取消/暂不录入'] }] }

const ctx = {
  logger: { debug() {} },
  get(key) {
    return key === 'userQuestions' ? this.userQuestions : undefined
  },
  tools: {
    register(def) {
      tools.set(def.name, def)
      return () => tools.delete(def.name)
    },
  },
  systemPrompt: {
    section(sec) {
      sections.push(sec)
      return () => {}
    },
  },
  userQuestions: {
    async ask(req) {
      return typeof nextQuestionReply === 'function' ? nextQuestionReply(req) : nextQuestionReply
    },
    async askTimed(req) {
      return typeof nextQuestionReply === 'function' ? nextQuestionReply(req) : nextQuestionReply
    },
  },
}

apply(ctx, { enabled: true })

console.log('\n== dsh-claude-sim M2 self-verification ==\n')

await step('1. plugin wiring & DSH JSON Schema subset validation', () => {
  assert.equal(name, 'dsh-claude-sim')
  assert.deepEqual([...tools.keys()], [
    'claude_scan',
    'claude_evidence_status',
    'claude_report',
    'claude_guided_input',
    'claude_verdict',
    'claude_host_status',
    'claude_apply_config',
    'claude_rollback',
    'claude_welfare',
  ])
  const violations = []
  for (const def of tools.values()) {
    checkSchemaSubset(def.parameters, `${def.name}.parameters`, violations)
    checkSchemaSubset(def.output.schema, `${def.name}.output.schema`, violations)
    assert.equal(typeof def.output.render, 'function')
    assert.equal(typeof def.execute, 'function')
  }
  assert.deepEqual(violations, [], `schema violations: ${violations.join('; ')}`)
  // B1 & B2: sensitive params must NOT be exposed to the model
  assert.equal('manualSimulationAck' in tools.get('claude_verdict').parameters.properties, false)
  assert.equal('manualSimulationAck' in tools.get('claude_report').parameters.properties, false)
  assert.equal('configDir' in tools.get('claude_apply_config').parameters.properties, false)
  assert.equal('configDir' in tools.get('claude_rollback').parameters.properties, false)
})

await step('2. all 12 M2.1 fixtures pass full pipeline (scan -> status -> verdict -> report)', async () => {
  const exec = { agent: { id: 'session-fixture' }, callId: 'c-1', signal: new AbortController().signal }
  for (const fid of FIXTURE_IDS) {
    const scanRes = await tools.get('claude_scan').execute({ fixture: fid }, exec)
    assert.equal(scanRes.isTestData, true, `${fid}: must be marked isTestData`)
    const statusRes = await tools.get('claude_evidence_status').execute({ scanId: scanRes.scanId }, exec)
    const verdictRes = await tools.get('claude_verdict').execute({ scanId: scanRes.scanId }, exec)
    const reportRes = await tools.get('claude_report').execute({ scanId: scanRes.scanId }, exec)

    assert.equal(statusRes.scanId, scanRes.scanId)
    assert.equal(verdictRes.scanId, scanRes.scanId)
    assert.equal(reportRes.scanId, scanRes.scanId)
    assert.equal(reportRes.passed, verdictRes.passed)
    assert.equal(reportRes.riskLevel, verdictRes.riskLevel)
    assert.ok(reportRes.markdown.includes('测试数据'), `${fid}: markdown must mark 测试数据`)
    assert.ok(reportRes.markdown.includes('⚠️ 封号风险提醒（模拟）'), `${fid}: markdown must include reminder card`)
    assertNoSensitiveLeak(reportRes.markdown, `fixture:${fid}`)

    if (fid === 'full_pass') {
      assert.equal(verdictRes.passed, true)
      assert.equal(verdictRes.riskLevel, '低')
      assert.equal(verdictRes.exposureCount.independentTotal, 0)
    } else if (fid === 'api_route_only') {
      assert.equal(verdictRes.passed, false)
      assert.equal(verdictRes.riskLevel, '证据不足')
      assert.ok(verdictRes.coverage.missingIds.includes('N3'))
      assert.ok(verdictRes.coverage.missingIds.includes('N4'))
    } else if (fid === 'p0_direct_bypass') {
      assert.equal(verdictRes.passed, false)
      assert.equal(verdictRes.riskLevel, '临界')
      assert.equal(verdictRes.exposureCount.p0, 1)
    } else if (fid === 'dns_deviation_p1') {
      assert.equal(verdictRes.passed, false)
      assert.equal(verdictRes.riskLevel, '中')
      assert.equal(verdictRes.exposureCount.p1, 1)
    } else if (fid === 'c_grade_only') {
      assert.equal(verdictRes.passed, false)
      assert.equal(verdictRes.riskLevel, '证据不足')
      assert.deepEqual(verdictRes.coverage.cOrDOnlyIds, ['B1', 'B2'])
    } else if (fid === 'all_unobtained') {
      assert.equal(verdictRes.passed, false)
      assert.equal(verdictRes.riskLevel, '证据不足')
      assert.ok(reportRes.markdown.includes('未取得'))
    } else if (fid === 'webrtc_public_candidate') {
      assert.equal(verdictRes.passed, false)
      assert.equal(verdictRes.riskLevel, '中')
      assert.equal(verdictRes.exposureCount.p1PendingReview, 1)
    } else if (fid === 'quick_mode') {
      assert.equal(verdictRes.passed, false)
      assert.ok(verdictRes.ineligibleReasons.some((r) => r.includes('quick')))
    } else if (fid === 'expired_evidence') {
      assert.equal(verdictRes.passed, false)
      assert.ok(verdictRes.coverage.expiredIds.includes('N4'))
    } else if (fid === 'cross_environment') {
      assert.equal(verdictRes.passed, false)
      assert.ok(verdictRes.coverage.envInvalidatedIds.length > 0)
    } else if (fid === 'dedup_findings') {
      assert.equal(verdictRes.exposureCount.independentTotal, 1)
      assert.deepEqual(verdictRes.findings[0].relatedCheckIds, ['N3', 'N4', 'N5'])
    } else if (fid === 'user_cancelled_manual_unlock') {
      // B1: passing manualSimulationAck via tool args must be ignored/rejected
      const forgedVerdict = await tools.get('claude_verdict').execute(
        { scanId: scanRes.scanId, manualSimulationAck: '未通过，仅模拟' },
        exec,
      )
      assert.equal(forgedVerdict.passed, false)
      assert.equal(forgedVerdict.manualSimulationAckRecorded, false)
      assert.equal(forgedVerdict.simulationUnlockEligible, false)

      // Trusted userQuestions path in claude_welfare enter still works
      nextQuestionReply = { answers: [{ id: 'ack', selected: ['未通过，仅模拟'] }] }
      const wRes = await tools.get('claude_welfare').execute({ action: 'enter', scanId: scanRes.scanId }, exec)
      assert.equal(wRes.active, true)
      await tools.get('claude_welfare').execute({ action: 'exit' }, exec)
    } else if (fid === 'egress_mismatch') {
      assert.equal(verdictRes.passed, false)
      assert.ok(['中', '高', '临界'].includes(verdictRes.riskLevel), `expected riskLevel >= 中, got ${verdictRes.riskLevel}`)
      assert.ok(verdictRes.findings.some((f) => f.relatedCheckIds.includes('N4')), 'findings must include N4')
    } else if (fid === 'api_probe_only') {
      assert.equal(verdictRes.passed, false)
      assert.ok(verdictRes.coverage.missingIds.includes('N3'))
      assert.ok(verdictRes.coverage.missingIds.includes('N4'))
      assert.equal(verdictRes.exposureCount.p0, 0)
    } else if (fid === 'n6_registry_failure') {
      assert.equal(verdictRes.passed, false)
      assert.ok(verdictRes.coverage.missingIds.includes('N6'))
    }
  }
})

await step('3b. M2 checkup sessions cannot invoke M5 writes', async () => {
  const exec = { agent: { id: 'session-m5-guard' }, callId: 'c-m5-guard', signal: new AbortController().signal }
  await tools.get('claude_scan').execute({ fixture: 'all_unobtained' }, exec)
  await assert.rejects(
    () => tools.get('claude_apply_config').execute({ field: 'env.HTTPS_PROXY', newValue: 'http://127.0.0.1:7890' }, exec),
    /M2 只读/,
  )
  await assert.rejects(
    () => tools.get('claude_rollback').execute({ backupId: 'bak-any' }, exec),
    /M2 只读/,
  )
})

await step('3. session isolation: normal chat gets zero prompt/warnings; cross-session scanId rejected', async () => {
  const promptSec = sections[0]
  assert.equal(promptSec.text({ agent: { id: 'normal-chat-session' } }), '')
  assert.ok(promptSec.text({ agent: { id: 'session-fixture' } }).includes('<claude-sim-checkup>'))

  const scanA = await tools.get('claude_scan').execute({ fixture: 'full_pass' }, { agent: { id: 'sess-A' } })
  await assert.rejects(
    () => tools.get('claude_report').execute({ scanId: scanA.scanId }, { agent: { id: 'sess-B' } }),
    /拒绝跨会话访问/,
  )
})

await step('4. guided input: cancel, timeout, DNS conflict, WebRTC pending_review, C-grade only', async () => {
  const exec = { agent: { id: 'sess-guided' }, callId: 'c-guided', signal: new AbortController().signal }
  const s = await tools.get('claude_scan').execute({ fixture: 'all_unobtained' }, exec)

  // Cancel
  nextQuestionReply = { answers: [{ id: 'B1', selected: ['取消/暂不录入'] }] }
  const cancelled = await tools.get('claude_guided_input').execute({ scanId: s.scanId, checkId: 'B1' }, exec)
  assert.equal(cancelled.status, 'unobtained')
  assert.equal(cancelled.reason, '用户取消录入')

  // Timeout
  nextQuestionReply = { pending: true, callId: 'c-guided' }
  const timedOut = await tools.get('claude_guided_input').execute({ scanId: s.scanId, checkId: 'B1' }, exec)
  assert.equal(timedOut.status, 'unobtained')
  assert.ok(timedOut.reason.includes('超时'))

  // DNS conflict -> B + P1
  nextQuestionReply = { answers: [{ id: 'B1', selected: ['DNS 显示本地直连/与代理预期冲突'] }] }
  const dns = await tools.get('claude_guided_input').execute({ scanId: s.scanId, checkId: 'B1' }, exec)
  assert.equal(dns.grade, 'B')
  assert.equal(dns.riskLevel, '中')

  // WebRTC public candidate -> B + P1 pending_review
  nextQuestionReply = { answers: [{ id: 'B2', selected: ['出现可识别的公网候选（srflx）'] }] }
  const rtc = await tools.get('claude_guided_input').execute({ scanId: s.scanId, checkId: 'B2' }, exec)
  assert.equal(rtc.grade, 'B')
  const v = await tools.get('claude_verdict').execute({ scanId: s.scanId }, exec)
  assert.equal(v.exposureCount.p1PendingReview, 1)

  // C-grade third-party score only
  nextQuestionReply = { answers: [{ id: 'B3', selected: [], custom: 'ippure 纯净度 95 分' }] }
  const cOnly = await tools.get('claude_guided_input').execute({ scanId: s.scanId, checkId: 'B3' }, exec)
  assert.equal(cOnly.grade, 'C')
})

await step('5. Windows collector unit tests (mocked fs/cmd/probe)', async () => {
  const collector = createWindowsCollector({
    env: { HTTPS_PROXY: 'http://127.0.0.1:7890' },
    homedir: 'C:\\MockHome\\TestUser',
    networkInterfaces: () => ({ Ethernet: [{ family: 'IPv4', internal: false }] }),
    readFile: async () => {
      const e = new Error('ENOENT')
      e.code = 'ENOENT'
      throw e
    },
    runCmd: async (file, args) => {
      if (file === 'w32tm') return { ok: false, code: 1, stdout: '', stderr: '0x80070426', message: '0x80070426' }
      assert.equal(file, 'reg.exe')
      assert.deepEqual(args, ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'])
      return { ok: true, code: 0, stdout: 'ProxyEnable REG_DWORD 0x1', stderr: '' }
    },
    probeTrace: async (host) => {
      if (host === 'api.anthropic.com') {
        return { ok: false, connected: true, viaProxy: true, statusCode: 404, reason: '目标返回 HTTP 404，未提供有效 trace 出口回显' }
      }
      return { ok: true, connected: true, viaProxy: true, statusCode: 200, egress: { family: 'IPv4', egressKey: 'abc', masked: '<IPv4#abc>' }, loc: 'JP' }
    },
  })

  const core = createClaudeSimCore({ store: createStore(), collector })
  const res = await core.scan({ mode: 'full', ownerSessionId: 'sess-win-mock' })
  assert.equal(res.passed, false)
  assert.ok(res.coverage.missingIds.includes('N3'))
  assert.ok(res.coverage.missingIds.includes('N4'))
  assert.ok(res.coverage.missingIds.includes('N8'))
  assert.ok(res.coverage.missingIds.includes('N9'))
})

await step('5b. A1-A4 & P1 regressions (collector, evaluator, redact, report)', async () => {
  const { evaluateScan } = await import('../lib/core/evaluator.js')
  const { createScanSalt, egressTag } = await import('../lib/core/redact.js')
  const { renderMarkdownReport } = await import('../lib/core/report.js')

  // A3: no proxy env + expectedProxyDeclared=true + probe direct -> NO P0, riskLevel=证据不足, passed=false
  const probeDirectCollector = createWindowsCollector({
    env: {},
    homedir: 'C:\\MockHome\\TestUser',
    networkInterfaces: () => ({ Ethernet: [{ family: 'IPv4', internal: false }] }),
    readFile: async () => {
      const e = new Error('ENOENT')
      e.code = 'ENOENT'
      throw e
    },
    runCmd: async (file) => {
      if (file === 'reg.exe') return { ok: false, code: 1, stdout: '', stderr: 'ERROR' }
      return { ok: false, code: 1, stdout: '', stderr: '' }
    },
    probeTrace: async () => ({
      ok: true,
      connected: true,
      viaProxy: false,
      statusCode: 200,
      egress: { family: 'IPv4', egressKey: 'direct1', masked: '<IPv4#direct>' },
      loc: 'CN',
    }),
  })
  const coreA3 = createClaudeSimCore({ store: createStore(), collector: probeDirectCollector })
  const scanA3 = await coreA3.scan({ mode: 'full', expectedProxyDeclared: true, ownerSessionId: 'sess-a3' })
  assert.equal(scanA3.passed, false)
  assert.equal(scanA3.riskLevel, '证据不足')
  assert.equal(scanA3.exposureCount.p0, 0)
  assert.ok(scanA3.coverage.missingIds.includes('N3'))
  assert.ok(scanA3.coverage.missingIds.includes('N4'))
  // A4: no env + reg failure -> N6 unobtained
  assert.ok(scanA3.coverage.missingIds.includes('N6'))

  // P1 #14: random per-scan salt
  const s1 = createScanSalt()
  const s2 = createScanSalt()
  assert.notEqual(s1, s2)
  assert.equal(egressTag('1.2.3.4', s1).egressKey, egressTag('1.2.3.4', s1).egressKey)
  assert.notEqual(egressTag('1.2.3.4', s1).egressKey, egressTag('1.2.3.4', s2).egressKey)

  // P1 #13: report top3 sorted P0 > P1 > P2
  const validItem = (id, grade = 'A') => ({
    checkId: id,
    status: 'obtained',
    grade,
    direct: true,
    observedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    envFingerprint: 'env-1',
    processScope: id === 'N3' ? 'claude-process' : 'host',
    egressVerified: true,
  })
  const mockScan = {
    scanId: 'sort-test',
    ruleVersion: '0.8.0-m2',
    mode: 'full',
    createdAt: new Date().toISOString(),
    envFingerprint: 'env-1',
    items: {
      N3: validItem('N3', 'A'),
      B2: validItem('B2', 'B'),
      N9: validItem('N9', 'A'),
    },
    findings: [
      { id: 'f2', dedupKey: 'k2', severity: 'P2', reviewStatus: 'confirmed', grade: 'A', confidence: 'high', relatedCheckIds: ['N9'], title: 'LOW_P2' },
      { id: 'f1', dedupKey: 'k1', severity: 'P1', reviewStatus: 'pending_review', grade: 'B', confidence: 'medium', relatedCheckIds: ['B2'], title: 'MID_P1' },
      { id: 'f0', dedupKey: 'k0', severity: 'P0', reviewStatus: 'confirmed', grade: 'A', confidence: 'high', relatedCheckIds: ['N3'], title: 'CRIT_P0' },
    ],
  }
  const evSort = evaluateScan(mockScan, { nowMs: Date.now(), currentEnvFingerprint: 'env-1' })
  const mdSort = renderMarkdownReport(mockScan, evSort)
  assert.ok(mdSort.indexOf('CRIT_P0') < mdSort.indexOf('MID_P1'))
  assert.ok(mdSort.indexOf('MID_P1') < mdSort.indexOf('LOW_P2'))
})

await step('5c. default N3 Windows process collector & probe-only regression (测试数据)', async () => {
  const { createDefaultClaudeProcessEgressCollector } = await import('../lib/core/windows-collector.js')
  const { renderMarkdownReport } = await import('../lib/core/report.js')

  const makeMockWinCollector = ({ psPayload, readProxyLog }) =>
    createWindowsCollector({
      env: { HTTPS_PROXY: 'http://127.0.0.1:7890' },
      homedir: 'C:\\MockHome\\TestUser',
      networkInterfaces: () => ({ Ethernet: [{ family: 'IPv4', internal: false }] }),
      readFile: async () => JSON.stringify({ env: { DISABLE_TELEMETRY: '1' } }),
      runCmd: async (file) => {
        if (file === 'w32tm') return { ok: true, code: 0, stdout: '运行中', stderr: '' }
        return { ok: true, code: 0, stdout: 'ProxyEnable REG_DWORD 0x1', stderr: '' }
      },
      collectClaudeProcessEgress: createDefaultClaudeProcessEgressCollector({
        platform: 'win32',
        runCmd: async (file) => {
          assert.equal(file, 'powershell.exe')
          return { ok: true, code: 0, stdout: JSON.stringify(psPayload), stderr: '' }
        },
        resolveHost: async () => [{ address: '198.51.100.10', family: 4 }],
        readProxyLog,
      }),
      probeTrace: async () => ({
        ok: true,
        connected: true,
        viaProxy: false,
        statusCode: 200,
        egress: { family: 'IPv4', egressKey: 'probeonly1', masked: '<IPv4#probe1>' },
        loc: 'CN',
      }),
    })

  // Case 1: Claude process + loopback TCP observed, but NO proxy log -> N3/N4 unobtained, P0 = 0
  const cNoLog = makeMockWinCollector({
    psPayload: {
      processes: [{ ProcessId: 4321, Name: 'claude.exe' }],
      connections: [{ OwningProcess: 4321, LocalAddress: '127.0.0.1', LocalPort: 51234, RemoteAddress: '127.0.0.1', RemotePort: 7890, State: 'Established' }],
    },
    readProxyLog: async () => null,
  })
  const coreNoLog = createClaudeSimCore({ store: createStore(), collector: cNoLog })
  const scanNoLog = await coreNoLog.scan({ mode: 'full', expectedProxyDeclared: true, ownerSessionId: 'sess-n3-nolog' })
  assert.equal(scanNoLog.passed, false)
  assert.equal(scanNoLog.exposureCount.p0, 0)
  assert.ok(scanNoLog.coverage.missingIds.includes('N3'))
  assert.ok(scanNoLog.coverage.missingIds.includes('N4'))
  const statusNoLog = await coreNoLog.evidenceStatus({ scanId: scanNoLog.scanId, callerSessionId: 'sess-n3-nolog' })
  const n3StatusNoLog = statusNoLog.items.find((it) => it.checkId === 'N3')
  assert.equal(n3StatusNoLog.status, 'unobtained')
  const reportNoLog = await coreNoLog.report({ scanId: scanNoLog.scanId, callerSessionId: 'sess-n3-nolog' })
  assertNoSensitiveLeak(reportNoLog.markdown, 'n3-default-nolog')

  // Case 1b: Claude process has a direct TCP connection to the resolved target, but no proxy log.
  // It must be visible as P1 pending review, never silently treated as "no risk" or as confirmed P0.
  const cDirect = makeMockWinCollector({
    psPayload: {
      processes: [{ ProcessId: 4321, Name: 'claude.exe' }],
      connections: [{ OwningProcess: 4321, LocalAddress: '192.0.2.10', LocalPort: 51234, RemoteAddress: '198.51.100.10', RemotePort: 443, State: 'Established' }],
    },
    readProxyLog: async () => null,
  })
  const coreDirect = createClaudeSimCore({ store: createStore(), collector: cDirect })
  const scanDirect = await coreDirect.scan({ mode: 'full', expectedProxyDeclared: true, ownerSessionId: 'sess-n3-direct' })
  assert.equal(scanDirect.passed, false)
  assert.equal(scanDirect.exposureCount.p0, 0)
  assert.equal(scanDirect.exposureCount.p1, 1)
  const verdictDirect = await coreDirect.verdict({ scanId: scanDirect.scanId, callerSessionId: 'sess-n3-direct' })
  assert.ok(verdictDirect.findings.some((f) => f.id === 'F-P1-DIRECT-OBSERVED' && f.reviewStatus === 'pending_review'))
  const reportDirect = await coreDirect.report({ scanId: scanDirect.scanId, callerSessionId: 'sess-n3-direct' })
  assertNoSensitiveLeak(reportDirect.markdown, 'n3-direct-p1')

  // Case 2: No running Claude process + plugin probe only -> N3/N4 unobtained, P0 = 0
  const cNoProc = makeMockWinCollector({
    psPayload: { processes: [], connections: [] },
    readProxyLog: async () => null,
  })
  const coreNoProc = createClaudeSimCore({ store: createStore(), collector: cNoProc })
  const scanNoProc = await coreNoProc.scan({ mode: 'full', expectedProxyDeclared: true, ownerSessionId: 'sess-n3-noproc' })
  assert.equal(scanNoProc.passed, false)
  assert.equal(scanNoProc.exposureCount.p0, 0)
  assert.ok(scanNoProc.coverage.missingIds.includes('N3'))
  assert.ok(scanNoProc.coverage.missingIds.includes('N4'))

  // Case 3: Claude process + TCP connection + correlated proxy log -> N3 obtained (claude-proxy-log), N4 obtained
  const cWithLog = makeMockWinCollector({
    psPayload: {
      processes: [{ ProcessId: 4321, Name: 'claude.exe' }],
      connections: [{ OwningProcess: 4321, LocalAddress: '127.0.0.1', LocalPort: 51234, RemoteAddress: '127.0.0.1', RemotePort: 7890, State: 'Established' }],
    },
    readProxyLog: async () => ({
      host: 'api.anthropic.com',
      egressVerified: true,
      egressIp: '198.51.100.42',
      viaProxy: true,
      loc: 'JP',
      comparable: true,
      comparabilityEvidence: '测试数据：代理日志证实与本机探测同出口',
    }),
  })
  const coreWithLog = createClaudeSimCore({ store: createStore(), collector: cWithLog })
  const scanWithLog = await coreWithLog.scan({ mode: 'full', expectedProxyDeclared: true, ownerSessionId: 'sess-n3-withlog' })
  const statusWithLog = await coreWithLog.evidenceStatus({ scanId: scanWithLog.scanId, callerSessionId: 'sess-n3-withlog' })
  assert.equal(statusWithLog.items.find((it) => it.checkId === 'N3').status, 'obtained')
  assert.equal(statusWithLog.items.find((it) => it.checkId === 'N4').status, 'obtained')
  const reportWithLog = await coreWithLog.report({ scanId: scanWithLog.scanId, callerSessionId: 'sess-n3-withlog' })
  assert.equal(reportWithLog.markdown.includes('198.51.100.42'), false, 'raw proxy-log IP must never appear in report')
  assert.equal(typeof renderMarkdownReport, 'function')
})

await step('5d. N4 strict comparability policy regression (测试数据)', async () => {
  const { evaluateScan } = await import('../lib/core/evaluator.js')
  const { buildFixtureScan, getFixtureEvalOptions } = await import('../lib/core/fixtures.js')
  const evalOpts = getFixtureEvalOptions('full_pass')

  // 1. Cross-scope (host vs claude-process) WITHOUT comparable+evidence -> N4 unobtained
  const crossWithoutProof = buildFixtureScan('full_pass', { scanId: 'n4-no-proof' })
  delete crossWithoutProof.items.N3.comparable
  delete crossWithoutProof.items.N3.comparabilityEvidence
  const evNoProof = evaluateScan(crossWithoutProof, evalOpts)
  assert.equal(evNoProof.items.N4.effectiveStatus, 'unobtained')
  assert.equal(evNoProof.passed, false)
  assert.ok(evNoProof.coverage.missingIds.includes('N4'))

  // 2. Cross-scope WITH comparable:true but empty comparabilityEvidence -> N4 unobtained
  const crossEmptyProof = buildFixtureScan('full_pass', { scanId: 'n4-empty-proof' })
  crossEmptyProof.items.N3.comparable = true
  crossEmptyProof.items.N3.comparabilityEvidence = '   '
  const evEmptyProof = evaluateScan(crossEmptyProof, evalOpts)
  assert.equal(evEmptyProof.items.N4.effectiveStatus, 'unobtained')
  assert.equal(evEmptyProof.passed, false)

  // 3. Cross-scope WITH comparable:true + non-empty evidence -> N4 obtained & passed
  const crossValidProof = buildFixtureScan('full_pass', { scanId: 'n4-valid-proof' })
  const evValidProof = evaluateScan(crossValidProof, evalOpts)
  assert.equal(evValidProof.items.N4.effectiveStatus, 'obtained')
  assert.equal(evValidProof.passed, true)

  // 4. Same processScope across N1/N2/N3 (without explicit comparable flag) -> N4 obtained & passed
  const sameScopeScan = buildFixtureScan('full_pass', { scanId: 'n4-same-scope' })
  sameScopeScan.items.N1.processScope = 'claude-proxy-log'
  sameScopeScan.items.N2.processScope = 'claude-proxy-log'
  sameScopeScan.items.N3.processScope = 'claude-proxy-log'
  delete sameScopeScan.items.N3.comparable
  delete sameScopeScan.items.N3.comparabilityEvidence
  const evSameScope = evaluateScan(sameScopeScan, evalOpts)
  assert.equal(evSameScope.items.N4.effectiveStatus, 'obtained')
  assert.equal(evSameScope.passed, true)

  // 5. Mismatched addressFamily -> N4 unobtained
  const mismatchFamily = buildFixtureScan('full_pass', { scanId: 'n4-family-mismatch' })
  mismatchFamily.items.N3.addressFamily = 'IPv6'
  const evMismatchFamily = evaluateScan(mismatchFamily, evalOpts)
  assert.equal(evMismatchFamily.items.N4.effectiveStatus, 'unobtained')
  assert.equal(evMismatchFamily.passed, false)
})

await step('6. static check: zero third-party imports', async () => {
  for (const rel of [
    'index.js',
    'mcp/server.js',
    'lib/dsh/tools.js',
    'lib/core/catalog.js',
    'lib/core/config-assist.js',
    'lib/core/evaluator.js',
    'lib/core/fixtures.js',
    'lib/core/guided.js',
    'lib/core/redact.js',
    'lib/core/report.js',
    'lib/core/service.js',
    'lib/core/store.js',
    'lib/core/welfare.js',
    'lib/core/windows-collector.js',
  ]) {
    const src = await readFile(join(process.cwd(), rel), 'utf8')
    const imports = [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1])
    for (const imp of imports) {
      assert.ok(imp.startsWith('node:') || imp.startsWith('.'), `${rel}: disallowed import "${imp}"`)
    }
  }
})

await rm(tempHome, { recursive: true, force: true })
console.log(`\nSummary: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
