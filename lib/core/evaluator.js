/**
 * Deterministic D6 gate, TTL, scope, deduplication, and risk-level evaluator (PLAN.md §4.4–4.6).
 * Shared by claude_evidence_status, claude_verdict, and claude_report so they never diverge.
 *
 * @module dsh-claude-sim/core/evaluator
 */

import { CHECKS, REQUIRED_CHECK_IDS, TTL_MS } from './catalog.js'

const SEVERITY_RANK = { P0: 3, P1: 2, P2: 1 }
const REAL_CLAUDE_SCOPES = new Set(['claude-process', 'claude-proxy-log'])
const COMPARABLE_LOCAL_SCOPES = new Set(['host', 'terminal-probe', 'claude-process', 'claude-proxy-log'])

export const TRUSTED_MANUAL_ACK_SYMBOL = Symbol('dsh-claude-sim:trusted-manual-ack')

export function wrapTrustedManualAck(ackText, { scanId, sessionId } = {}) {
  return {
    [TRUSTED_MANUAL_ACK_SYMBOL]: true,
    ackText: String(ackText ?? '').trim(),
    scanId: scanId || null,
    sessionId: sessionId || null,
  }
}

export function isTrustedManualAck(envelope, scanId, sessionId) {
  if (!envelope || typeof envelope !== 'object' || envelope[TRUSTED_MANUAL_ACK_SYMBOL] !== true) {
    return false
  }
  if (envelope.ackText !== '未通过，仅模拟') return false
  if (envelope.scanId && scanId && envelope.scanId !== scanId) return false
  if (envelope.sessionId && sessionId && envelope.sessionId !== sessionId) return false
  return true
}

export function checkN4Comparability(n1, n2, n3, n3EgressVerified) {
  if (!n1 || n1.status !== 'obtained' || n1.grade !== 'A') {
    return { comparable: false, reason: '依赖 N1 有效出口未取得，无法完成三域一致性比较' }
  }
  if (!n2 || n2.status !== 'obtained' || n2.grade !== 'A') {
    return { comparable: false, reason: '依赖 N2 有效出口未取得，无法完成三域一致性比较' }
  }
  if (!n3EgressVerified) {
    return { comparable: false, reason: '依赖 N3 目标所见出口未取得，无法完成三域一致性比较' }
  }
  if (!n1.addressFamily || n1.addressFamily !== n2.addressFamily || n2.addressFamily !== n3.addressFamily) {
    return { comparable: false, reason: '三域观测的地址族不一致或缺失，无法完成一致性比较' }
  }
  if (n1.comparable === false || n2.comparable === false || n3.comparable === false) {
    return { comparable: false, reason: '三域观测中存在显式标记不可比的项，无法完成一致性比较' }
  }
  if (!REAL_CLAUDE_SCOPES.has(n3.processScope)) {
    return { comparable: false, reason: 'N3 未关联真实 Claude 进程或代理日志，无法完成一致性比较' }
  }

  const sameScope =
    n1.processScope === n2.processScope &&
    n2.processScope === n3.processScope &&
    REAL_CLAUDE_SCOPES.has(n1.processScope)

  const hasExplicitEvidence =
    n3.comparable === true &&
    typeof n3.comparabilityEvidence === 'string' &&
    n3.comparabilityEvidence.trim().length > 0

  const attestedCrossScope =
    n1.processScope === n2.processScope &&
    COMPARABLE_LOCAL_SCOPES.has(n1.processScope) &&
    hasExplicitEvidence

  if (!sameScope && !attestedCrossScope) {
    return {
      comparable: false,
      reason: '三域观测的进程范围不同且缺少显式可比性声明与证据（comparable: true + comparabilityEvidence），无法完成一致性比较',
    }
  }
  return { comparable: true, reason: '' }
}

/**
 * Compute confidence for a single evidence item.
 * @param {object} item
 */
export function confidenceForItem(item) {
  if (!item || item.status !== 'obtained' || !item.grade) return 'none'
  if (item.grade === 'A') return item.direct !== false ? 'high' : 'medium'
  if (item.grade === 'B' || item.grade === 'C') return 'medium'
  return 'low'
}

/**
 * Evaluate a scan snapshot at `nowMs` under `currentEnvFingerprint`.
 * @param {object} scan
 * @param {object} [options]
 * @param {number} [options.nowMs]
 * @param {string} [options.currentEnvFingerprint]
 * @param {string} [options.manualSimulationAck]
 */
export function evaluateScan(scan, options = {}) {
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now()
  const currentEnv = options.currentEnvFingerprint ?? scan.envFingerprint ?? null
  // B1: never accept raw string options.manualSimulationAck; require host-issued trusted envelope
  const manualAckValid = isTrustedManualAck(options.trustedManualAck, scan.scanId, options.sessionId)

  const rawItems = scan.items ?? {}
  const evaluatedItems = {}

  const requiredIds = [...REQUIRED_CHECK_IDS]
  const obtainedRequiredIds = []
  const missingIds = []
  const expiredIds = []
  const envInvalidatedIds = []
  const cOrDOnlyIds = []
  const unexecutedOptionalIds = []
  const conflicts = []

  // Detect conflicting envFingerprints within the same scan's obtained items
  const seenEnvs = new Set()
  for (const id of Object.keys(rawItems)) {
    const it = rawItems[id]
    if (it?.status === 'obtained' && it.envFingerprint) {
      seenEnvs.add(it.envFingerprint)
    }
  }
  const hasInternalEnvConflict = seenEnvs.size > 1
  if (hasInternalEnvConflict) {
    conflicts.push('同一扫描内存在不同网络/环境指纹的证据')
  }

  // First pass: compute effective expiry for N1..N9, B1..B3, P1..P2
  const effectiveExpiry = {}
  for (const def of CHECKS) {
    const item = rawItems[def.id]
    if (!item || item.status !== 'obtained' || !item.grade) continue
    const observedMs = Date.parse(item.observedAt)
    const defaultTtl = TTL_MS[item.grade] ?? TTL_MS.A
    const expMs = item.expiresAt ? Date.parse(item.expiresAt) : observedMs + defaultTtl
    effectiveExpiry[def.id] = expMs
  }

  // N4 expires no later than any of N1, N2, N3 (§4.5)
  if (effectiveExpiry.N4 !== undefined) {
    const deps = ['N1', 'N2', 'N3'].map((id) => effectiveExpiry[id]).filter((v) => typeof v === 'number')
    if (deps.length > 0) {
      effectiveExpiry.N4 = Math.min(effectiveExpiry.N4, ...deps)
    }
  }

  // Check N3 verified egress for N4 dependency (§4.4.1, A2: must be real Claude process, never plugin-probe)
  const n3Item = rawItems.N3
  const n3EgressVerified = Boolean(
    n3Item &&
    n3Item.status === 'obtained' &&
    n3Item.grade === 'A' &&
    n3Item.egressVerified === true &&
    REAL_CLAUDE_SCOPES.has(n3Item.processScope),
  )
  const n4Comp = checkN4Comparability(rawItems.N1, rawItems.N2, n3Item, n3EgressVerified)

  for (const def of CHECKS) {
    const item = rawItems[def.id] ?? {
      checkId: def.id,
      status: def.d6 === 'optional' ? 'unexecuted' : 'unobtained',
      grade: null,
      reason: '未采集',
    }

    let effectiveStatus = item.status
    let effectiveReason = item.reason ?? ''
    let expired = false
    let envInvalidated = false

    let effectiveConsistent = item.consistent

    // Enforce N3 -> N4 dependency and comparability (A1, A2)
    if (def.id === 'N4' && effectiveStatus === 'obtained') {
      if (!n3EgressVerified) {
        effectiveStatus = 'unobtained'
        effectiveReason = '依赖 N3 目标所见出口未取得，无法完成三域一致性比较'
      } else if (!n4Comp.comparable) {
        effectiveStatus = 'unobtained'
        effectiveReason = n4Comp.reason
      } else if (effectiveConsistent === undefined) {
        const k1 = rawItems.N1?.egressKey || rawItems.N1?.egressTag
        const k2 = rawItems.N2?.egressKey || rawItems.N2?.egressTag
        const k3 = n3Item?.egressKey || n3Item?.egressTag
        effectiveConsistent = k1 && k2 && k3 ? new Set([k1, k2, k3]).size === 1 : true
      }
    }

    // Enforce N3 verified egress requirement (A2: reject plugin-probe)
    if (def.id === 'N3' && effectiveStatus === 'obtained' && !n3EgressVerified) {
      effectiveStatus = 'unobtained'
      effectiveReason =
        item.processScope === 'plugin-probe'
          ? '仅取得插件自身探测回显（plugin-probe），未关联真实 Claude 进程出口'
          : effectiveReason || '仅观察到连接或路由，目标未回显真实 Claude 进程有效出口'
    }

    if (effectiveStatus === 'obtained') {
      const expMs = effectiveExpiry[def.id]
      if (typeof expMs === 'number' && Number.isFinite(expMs) && expMs <= nowMs) {
        expired = true
        expiredIds.push(def.id)
      }
      if (currentEnv && item.envFingerprint && item.envFingerprint !== currentEnv) {
        envInvalidated = true
        envInvalidatedIds.push(def.id)
      }
    }

    const valid = effectiveStatus === 'obtained' && !expired && !envInvalidated && !hasInternalEnvConflict
    const grade = effectiveStatus === 'obtained' ? item.grade : null

    if (def.d6 === 'required_a' || def.d6 === 'required_b_or_a') {
      const gradeEligible =
        def.d6 === 'required_a' ? grade === 'A' : grade === 'A' || grade === 'B'

      if (effectiveStatus !== 'obtained') {
        missingIds.push(def.id)
      } else if (!gradeEligible) {
        cOrDOnlyIds.push(def.id)
      } else if (valid) {
        obtainedRequiredIds.push(def.id)
      }
    } else {
      if (effectiveStatus !== 'obtained') {
        unexecutedOptionalIds.push(def.id)
      }
    }

    evaluatedItems[def.id] = {
      ...item,
      checkId: def.id,
      question: def.question,
      d6: def.d6,
      d6Label: def.d6Label,
      effectiveStatus,
      effectiveReason,
      grade,
      confidence: effectiveStatus === 'obtained' ? confidenceForItem(item) : 'none',
      expired,
      envInvalidated,
      valid,
      ...(def.id === 'N4' && effectiveStatus === 'obtained' ? { consistent: Boolean(effectiveConsistent) } : {}),
      effectiveExpiresAt:
        typeof effectiveExpiry[def.id] === 'number' ? new Date(effectiveExpiry[def.id]).toISOString() : item.expiresAt ?? null,
    }
  }

  // Synthesize N4 mismatch finding when N4 is valid and !consistent (A1)
  const synthesizedFindings = []
  if (evaluatedItems.N4?.valid && evaluatedItems.N4.consistent === false) {
    const includesDirect = Boolean(
      rawItems.N4?.includesDirectEgress ||
      rawItems.N1?.viaProxy === false ||
      rawItems.N2?.viaProxy === false ||
      rawItems.N3?.viaProxy === false,
    )
    const isP0 = Boolean(scan.expectedProxyDeclared && includesDirect)
    synthesizedFindings.push({
      id: 'F-N4-EGRESS-MISMATCH',
      dedupKey: 'conn:egress-mismatch',
      severity: isP0 ? 'P0' : 'P1',
      reviewStatus: isP0 ? 'confirmed' : 'pending_review',
      grade: 'A',
      confidence: 'high',
      relatedCheckIds: ['N1', 'N2', 'N3', 'N4'],
      title: isP0
        ? '三域出口不一致且含本地/直连出口（违背声明代理路径）'
        : '三域出口不一致（待复核）',
      detail: evaluatedItems.N4.summary || '三域在可比条件下观测到不同出口',
    })
  }

  // Filter findings constrained by TTL / env invalidation (P1 #1), then deduplicate (§4.6)
  const invalidatedFindings = []
  const dedupMap = new Map()
  for (const rawFinding of [...(scan.findings ?? []), ...synthesizedFindings]) {
    const relIds = rawFinding.relatedCheckIds ?? (rawFinding.checkId ? [rawFinding.checkId] : [])
    if (relIds.length > 0 && relIds.every((id) => !evaluatedItems[id]?.valid) && rawFinding.partialFactBasis !== true) {
      invalidatedFindings.push({
        ...rawFinding,
        relatedCheckIds: [...relIds],
        invalidationReason: '关联检查项已过期、环境失效或未取得',
      })
      continue
    }
    const key = rawFinding.dedupKey || `${rawFinding.severity}:${rawFinding.title}`
    const existing = dedupMap.get(key)
    const ids = new Set(relIds)
    if (!existing) {
      dedupMap.set(key, {
        ...rawFinding,
        dedupKey: key,
        relatedCheckIds: [...ids].sort(),
        reviewStatus: rawFinding.reviewStatus ?? 'confirmed',
      })
    } else {
      for (const id of ids) existing.relatedCheckIds.push(id)
      existing.relatedCheckIds = [...new Set(existing.relatedCheckIds)].sort()
      if ((SEVERITY_RANK[rawFinding.severity] ?? 0) > (SEVERITY_RANK[existing.severity] ?? 0)) {
        existing.severity = rawFinding.severity
      }
      if (rawFinding.reviewStatus === 'confirmed') {
        existing.reviewStatus = 'confirmed'
      }
    }
  }

  const deduplicatedFindings = [...dedupMap.values()]
  let p0 = 0
  let p1 = 0
  let p2 = 0
  let p1PendingReview = 0

  for (const f of deduplicatedFindings) {
    if (f.severity === 'P0') p0 += 1
    else if (f.severity === 'P1') {
      p1 += 1
      if (f.reviewStatus === 'pending_review') p1PendingReview += 1
    } else if (f.severity === 'P2') p2 += 1
  }

  const exposureCount = {
    p0,
    p1,
    p2,
    p1PendingReview,
    independentTotal: deduplicatedFindings.length,
  }

  // Risk level (§4.6)
  let riskLevel = '证据不足'
  if (p0 >= 1) riskLevel = '临界'
  else if (p1 >= 2) riskLevel = '高'
  else if (p1 === 1 || p2 >= 2) riskLevel = '中'
  else if (scan.mode === 'full' && obtainedRequiredIds.length === requiredIds.length && conflicts.length === 0) {
    riskLevel = '低'
  } else {
    riskLevel = '证据不足'
  }

  // D6 Gate (§4.4.1)
  const blockingReasons = []
  const ineligibleReasons = []

  if (scan.mode !== 'full') {
    ineligibleReasons.push('quick 模式不具备环境通过资格')
    blockingReasons.push('quick 模式不具备环境通过资格')
  }
  if (missingIds.length > 0) {
    blockingReasons.push(`必取证据未取得：${missingIds.join(', ')}`)
  }
  if (cOrDOnlyIds.length > 0) {
    blockingReasons.push(`必取项仅取得 C/D 级评价（不满足 A/B 要求）：${cOrDOnlyIds.join(', ')}`)
  }
  if (expiredIds.length > 0) {
    blockingReasons.push(`证据已过期：${expiredIds.join(', ')}`)
  }
  if (envInvalidatedIds.length > 0) {
    blockingReasons.push(`环境/网络上下文已变更，证据失效：${envInvalidatedIds.join(', ')}`)
  }
  if (conflicts.length > 0) {
    blockingReasons.push(...conflicts)
  }
  if (p0 > 0) {
    blockingReasons.push(`存在 ${p0} 项已证实 P0 风险`)
  }
  if (p1 > 0) {
    blockingReasons.push(
      p1PendingReview > 0
        ? `存在 ${p1} 项 P1 风险（含 ${p1PendingReview} 项「待复核」），需复核排除后才可通过`
        : `存在 ${p1} 项 P1 风险`,
    )
  }

  // Gate passed is strictly false if any blocking reason exists; manual unlock NEVER flips passed to true (§4.4.1 row 6)
  const passed = blockingReasons.length === 0
  const simulationUnlockEligible = passed || manualAckValid

  return {
    scanId: scan.scanId,
    ruleVersion: scan.ruleVersion,
    mode: scan.mode,
    passed,
    riskLevel,
    exposureCount,
    coverage: {
      requiredTotal: requiredIds.length,
      requiredValid: obtainedRequiredIds.length,
      obtainedRequiredIds,
      missingIds,
      expiredIds,
      envInvalidatedIds,
      cOrDOnlyIds,
      unexecutedOptionalIds,
    },
    conflicts,
    ineligibleReasons,
    blockingReasons,
    simulationUnlockEligible,
    manualSimulationAckRecorded: manualAckValid,
    deduplicatedFindings,
    invalidatedFindings,
    items: evaluatedItems,
  }
}
