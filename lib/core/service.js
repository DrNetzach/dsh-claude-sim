/**
 * Core facade for dsh-claude-sim M2 (PLAN.md §5).
 * Owns scan lifecycle, session ownership, evaluation, guided input, and report generation.
 *
 * @module dsh-claude-sim/core/service
 */

import { randomUUID } from 'node:crypto'
import { RULE_VERSION } from './catalog.js'
import { evaluateScan } from './evaluator.js'
import { buildFixtureScan, getFixtureEvalOptions } from './fixtures.js'
import { classifyGuidedReply, isTrustedReply } from './guided.js'
import { hostSummary, redactDeep } from './redact.js'
import { renderMarkdownReport } from './report.js'

const GUIDED_CHECK_IDS = new Set(['B1', 'B2', 'B3', 'P1'])

export function createClaudeSimCore({ store, collector, nowFn = () => Date.now() }) {
  function assertOwnership(scan, callerSessionId) {
    if (scan.ownerSessionId && callerSessionId && scan.ownerSessionId !== callerSessionId) {
      throw new Error(`拒绝跨会话访问 scanId "${scan.scanId}"`)
    }
  }

  async function loadOwnedScan(scanId, callerSessionId) {
    const scan = await store.loadScan(scanId)
    assertOwnership(scan, callerSessionId)
    return scan
  }

  return {
    async scan(params = {}) {
      await store.cleanupExpired().catch(() => {})

      const mode = params.mode === 'quick' ? 'quick' : 'full'
      const ownerSessionId = params.ownerSessionId || 'default-session'
      const scanId = params.scanId || `scan-${new Date(nowFn()).toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 6)}`

      let scanRecord
      let evalOptions = { nowMs: nowFn() }

      if (params.fixture) {
        scanRecord = buildFixtureScan(params.fixture, { scanId, ownerSessionId })
        evalOptions = getFixtureEvalOptions(params.fixture)
      } else {
        const collected = await collector.collect({
          mode,
          expectedProxyDeclared: Boolean(params.expectedProxyDeclared),
          expectedSameEgress: params.expectedSameEgress !== false,
          signal: params.signal,
        })
        scanRecord = {
          scanId,
          ownerSessionId,
          ruleVersion: RULE_VERSION,
          mode,
          expectedProxyDeclared: Boolean(params.expectedProxyDeclared),
          isTestData: false,
          createdAt: new Date(nowFn()).toISOString(),
          envFingerprint: collected.envFingerprint,
          host: hostSummary(),
          items: collected.items,
          findings: collected.findings,
        }
        evalOptions = { nowMs: nowFn(), currentEnvFingerprint: collected.envFingerprint }
      }

      await store.saveScan(scanRecord)
      const evaluation = evaluateScan(scanRecord, evalOptions)

      return redactDeep({
        scanId: scanRecord.scanId,
        ruleVersion: scanRecord.ruleVersion,
        mode: scanRecord.mode,
        isTestData: Boolean(scanRecord.isTestData),
        ...(scanRecord.testDataLabel ? { testDataLabel: scanRecord.testDataLabel } : {}),
        host: scanRecord.host,
        passed: evaluation.passed,
        riskLevel: evaluation.riskLevel,
        exposureCount: evaluation.exposureCount,
        coverage: evaluation.coverage,
        blockingReasons: evaluation.blockingReasons,
      })
    },

    async evidenceStatus(params = {}) {
      const scan = await loadOwnedScan(params.scanId, params.callerSessionId)
      const currentEnvFingerprint = params.currentEnvFingerprint
        ?? (scan.isTestData ? getFixtureEvalOptions(scan.fixtureId).currentEnvFingerprint : await collector.getEnvFingerprint())
      const nowMs = typeof params.nowMs === 'number'
        ? params.nowMs
        : (scan.isTestData ? getFixtureEvalOptions(scan.fixtureId).nowMs : nowFn())

      const evaluation = evaluateScan(scan, { nowMs, currentEnvFingerprint })
      return redactDeep({
        scanId: evaluation.scanId,
        ruleVersion: evaluation.ruleVersion,
        mode: evaluation.mode,
        isTestData: Boolean(scan.isTestData),
        coverage: evaluation.coverage,
        conflicts: evaluation.conflicts,
        ineligibleReasons: evaluation.ineligibleReasons,
        blockingReasons: evaluation.blockingReasons,
        items: Object.values(evaluation.items).map((it) => ({
          checkId: it.checkId,
          d6Label: it.d6Label,
          status: it.effectiveStatus,
          grade: it.grade,
          confidence: it.confidence,
          expired: it.expired,
          envInvalidated: it.envInvalidated,
          valid: it.valid,
          reason: it.effectiveReason || '',
          expiresAt: it.effectiveExpiresAt,
        })),
      })
    },

    async recordGuidedInput(params = {}) {
      const { scanId, callerSessionId, checkId, trustedReply } = params
      if (!GUIDED_CHECK_IDS.has(checkId)) {
        throw new Error(`不支持的引导录入项目 "${checkId}"，仅支持 B1, B2, B3, P1`)
      }
      if (!isTrustedReply(trustedReply)) {
        throw new Error('拒绝签发 B 级证据：必须通过宿主可信问答通道（ctx.userQuestions）获取真实用户回复')
      }

      const scan = await loadOwnedScan(scanId, callerSessionId)
      const currentEnvFingerprint = params.currentEnvFingerprint
        ?? (scan.isTestData ? getFixtureEvalOptions(scan.fixtureId).currentEnvFingerprint : await collector.getEnvFingerprint())
      const nowMs = typeof params.nowMs === 'number'
        ? params.nowMs
        : (scan.isTestData ? getFixtureEvalOptions(scan.fixtureId).nowMs : nowFn())

      if (scan.envFingerprint && currentEnvFingerprint && scan.envFingerprint !== currentEnvFingerprint) {
        throw new Error('当前网络/代理环境已与扫描时不同，拒绝将新录入绑定到旧扫描，请重新扫描')
      }

      const classified = classifyGuidedReply(checkId, trustedReply.replyText, {
        nowMs,
        envFingerprint: currentEnvFingerprint || scan.envFingerprint,
      })

      scan.items[checkId] = classified.item
      // Replace any previous findings from this checkId
      scan.findings = (scan.findings || []).filter(
        (f) => !(Array.isArray(f.relatedCheckIds) && f.relatedCheckIds.length === 1 && f.relatedCheckIds[0] === checkId),
      )
      scan.findings.push(...classified.findings)

      await store.saveScan(scan)
      const evaluation = evaluateScan(scan, { nowMs, currentEnvFingerprint: currentEnvFingerprint || scan.envFingerprint })

      return redactDeep({
        scanId: scan.scanId,
        checkId,
        status: classified.item.status,
        grade: classified.item.grade,
        reason: classified.item.reason || '',
        summary: classified.item.summary || '',
        passed: evaluation.passed,
        riskLevel: evaluation.riskLevel,
      })
    },

    async verdict(params = {}) {
      const scan = await loadOwnedScan(params.scanId, params.callerSessionId)
      const fixtureOpts = scan.isTestData ? getFixtureEvalOptions(scan.fixtureId) : {}
      const currentEnvFingerprint = params.currentEnvFingerprint
        ?? fixtureOpts.currentEnvFingerprint
        ?? await collector.getEnvFingerprint()
      const nowMs = typeof params.nowMs === 'number' ? params.nowMs : (fixtureOpts.nowMs ?? nowFn())

      const evaluation = evaluateScan(scan, {
        nowMs,
        currentEnvFingerprint,
        sessionId: params.callerSessionId,
      })

      return redactDeep({
        scanId: evaluation.scanId,
        ruleVersion: evaluation.ruleVersion,
        mode: evaluation.mode,
        isTestData: Boolean(scan.isTestData),
        passed: evaluation.passed,
        riskLevel: evaluation.riskLevel,
        exposureCount: evaluation.exposureCount,
        coverage: evaluation.coverage,
        blockingReasons: evaluation.blockingReasons,
        ineligibleReasons: evaluation.ineligibleReasons,
        simulationUnlockEligible: evaluation.simulationUnlockEligible,
        manualSimulationAckRecorded: evaluation.manualSimulationAckRecorded,
        findings: evaluation.deduplicatedFindings.map((f) => ({
          id: f.id,
          dedupKey: f.dedupKey,
          severity: f.severity,
          reviewStatus: f.reviewStatus,
          grade: f.grade,
          confidence: f.confidence,
          relatedCheckIds: f.relatedCheckIds,
          title: f.title,
        })),
      })
    },

    async report(params = {}) {
      const scan = await loadOwnedScan(params.scanId, params.callerSessionId)
      const fixtureOpts = scan.isTestData ? getFixtureEvalOptions(scan.fixtureId) : {}
      const currentEnvFingerprint = params.currentEnvFingerprint
        ?? fixtureOpts.currentEnvFingerprint
        ?? await collector.getEnvFingerprint()
      const nowMs = typeof params.nowMs === 'number' ? params.nowMs : (fixtureOpts.nowMs ?? nowFn())

      const evaluation = evaluateScan(scan, {
        nowMs,
        currentEnvFingerprint,
        sessionId: params.callerSessionId,
      })
      const generatedAt = new Date(nowMs).toISOString()
      const markdown = renderMarkdownReport(scan, evaluation, generatedAt)
      const path = await store.saveReport(scan.scanId, markdown)

      return redactDeep({
        scanId: scan.scanId,
        ruleVersion: scan.ruleVersion,
        isTestData: Boolean(scan.isTestData),
        passed: evaluation.passed,
        riskLevel: evaluation.riskLevel,
        exposureCount: evaluation.exposureCount,
        path,
        markdown,
      })
    },

    hostStatus(params = {}) {
      return redactDeep({
        ruleVersion: RULE_VERSION,
        milestone: 'M2-readonly',
        host: hostSummary(),
        sessionId: params.callerSessionId || 'unknown',
        capabilities: {
          readOnly: true,
          userQuestions: Boolean(params.capabilities?.userQuestions),
          systemPromptIsolation: true,
          configWriteEnabled: false,
          easterEggEnabled: false,
        },
      })
    },
  }
}
