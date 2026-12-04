/**
 * Chinese Markdown report & reminder card generator (PLAN.md §4.6, §4.8, §4.9).
 *
 * @module dsh-claude-sim/core/report
 */

import { CHECKS } from './catalog.js'
import { redactText } from './redact.js'

const STATUS_LABELS = {
  obtained: '已取得',
  unobtained: '未取得',
  unexecuted: '未执行',
}

const CONFIDENCE_LABELS = {
  high: '高',
  medium: '中',
  low: '低',
  none: '无',
}

const SEVERITY_ORDER = { P0: 3, P1: 2, P2: 1 }

function sortFindings(findings) {
  return [...findings].sort((a, b) => {
    const sDiff = (SEVERITY_ORDER[b.severity] ?? 0) - (SEVERITY_ORDER[a.severity] ?? 0)
    if (sDiff !== 0) return sDiff
    const aPending = a.reviewStatus === 'pending_review' ? 1 : 0
    const bPending = b.reviewStatus === 'pending_review' ? 1 : 0
    return aPending - bPending
  })
}

/**
 * Build the chat reminder card (`⚠️ 封号风险提醒（模拟）`) without any ban probability.
 * @param {object} scan
 * @param {object} evaluation
 */
export function buildReminderCard(scan, evaluation) {
  const { riskLevel, exposureCount, coverage, deduplicatedFindings } = evaluation
  const sortedFindings = sortFindings(deduplicatedFindings)
  const prefix = scan.isTestData ? '🧪【测试数据】\n' : ''
  const lines = [
    `${prefix}> **⚠️ 封号风险提醒（模拟）**`,
    `> 风险等级：**${riskLevel}**｜独立露马脚计数：**${exposureCount.independentTotal}**（P0=${exposureCount.p0}, P1=${exposureCount.p1}, P2=${exposureCount.p2}）｜必取覆盖：${coverage.requiredValid}/${coverage.requiredTotal}`,
  ]

  // Deterministic evidence ledger: the model must not be the source of A/B/C/D counts.
  const items = scan?.items && typeof scan.items === 'object' ? Object.values(scan.items) : []
  if (items.length > 0) {
    const groups = { A: [], B: [], C: [], D: [] }
    const missing = []
    const expired = []
    for (const item of items) {
      const id = item?.checkId
      if (!id) continue
      if (item.status === 'obtained' && groups[item.grade] && !item.expired && !item.envInvalidated) {
        groups[item.grade].push(id)
      } else if (item.status === 'obtained' && (item.expired || item.envInvalidated)) {
        expired.push(id)
      } else {
        missing.push(id)
      }
    }
    const gradeText = ['A', 'B', 'C', 'D']
      .map((grade) => `${grade} ${groups[grade].length}${groups[grade].length ? `（${groups[grade].join('、')}）` : ''}`)
      .join('｜')
    const missingText = `未取得/未执行 ${missing.length}${missing.length ? `（${missing.join('、')}）` : ''}`
    const expiredText = expired.length ? `｜已过期 ${expired.length}（${expired.join('、')}）` : ''
    lines.push(`> 证据：${gradeText}｜${missingText}${expiredText}`)
  }

  if (sortedFindings.length > 0) {
    const top3 = sortedFindings.slice(0, 3)
    for (const f of top3) {
      const reviewTag = f.reviewStatus === 'pending_review' ? '「待复核」' : ''
      const badge = `${f.grade || '未取得'} 级`
      lines.push(`> 发现（${f.severity}${reviewTag} · ${badge}）：${f.title}（关联：${f.relatedCheckIds.join(', ')}）`)
    }
  } else if (coverage.missingIds.length > 0 || coverage.expiredIds.length > 0 || coverage.cOrDOnlyIds.length > 0) {
    const missingDesc = [
      coverage.missingIds.length ? `未取得：${coverage.missingIds.join(', ')}` : '',
      coverage.cOrDOnlyIds.length ? `仅 C/D 级：${coverage.cOrDOnlyIds.join(', ')}` : '',
      coverage.expiredIds.length ? `已过期：${coverage.expiredIds.join(', ')}` : '',
    ]
      .filter(Boolean)
      .join('；')
    lines.push(`> 缺项：${missingDesc}。扫描已完成，可查看完整报告。`)
  } else {
    lines.push('> 证据：所有必取项均已取得且未发现已证实异常。')
  }

  lines.push('> 这不是 Anthropic 的判定，也不代表封号概率。')
  return redactText(lines.join('\n'))
}

/**
 * Render full Chinese Markdown report for one scan snapshot.
 * @param {object} scan
 * @param {object} evaluation
 * @param {string} [generatedAt]
 */
export function renderMarkdownReport(scan, evaluation, generatedAt = new Date().toISOString()) {
  const lines = []

  if (scan.isTestData) {
    lines.push(`> **🧪 测试数据**：${scan.testDataLabel || '固定规则样例，非实机采集'}`, '')
  }

  lines.push('# Claude 使用环境体检报告（只读）', '')
  lines.push(buildReminderCard(scan, evaluation), '')

  lines.push('## 1. 扫描元数据', '')
  lines.push(`- **scanId**：\`${scan.scanId}\``)
  lines.push(`- **规则版本**：\`${scan.ruleVersion}\``)
  lines.push(`- **扫描模式**：\`${scan.mode}\`${scan.mode === 'quick' ? '（quick 不具备环境通过资格）' : ''}`)
  lines.push(`- **扫描时间**：${scan.createdAt}`)
  lines.push(`- **报告生成时间**：${generatedAt}`)
  lines.push(`- **测量主机**：\`${scan.host?.hostTag || 'unknown'}\`（${scan.host?.platform || 'unknown'} / ${scan.host?.executionLocation || 'local'}）`)
  lines.push(`- **环境指纹**：\`${scan.envFingerprint || 'unknown'}\``)
  lines.push('')

  lines.push('## 2. 门禁判决与覆盖情况', '')
  lines.push(`- **环境通过（D6）**：**${evaluation.passed ? '通过' : '未通过'}**`)
  lines.push(`- **风险等级**：**${evaluation.riskLevel}**`)
  lines.push(
    `- **独立露马脚计数**：${evaluation.exposureCount.independentTotal}（P0=${evaluation.exposureCount.p0}，P1=${evaluation.exposureCount.p1}，其中待复核=${evaluation.exposureCount.p1PendingReview}，P2=${evaluation.exposureCount.p2}）`,
  )
  lines.push(`- **必取项覆盖**：${evaluation.coverage.requiredValid} / ${evaluation.coverage.requiredTotal}`)
  if (evaluation.blockingReasons.length > 0) {
    lines.push('- **阻断原因**：')
    for (const reason of evaluation.blockingReasons) {
      lines.push(`  - ${reason}`)
    }
  }
  lines.push('')

  lines.push('## 3. 14 项检查明细', '')
  lines.push('| ID | 检查问题 | D6 要求 | 状态 | 证据等级 | 置信度 | 有效期 | 摘要 / 原因 |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |')

  for (const def of CHECKS) {
    const item = evaluation.items[def.id]
    const statusText = STATUS_LABELS[item.effectiveStatus] || item.effectiveStatus
    const gradeText = item.grade ? `${item.grade}${item.expired ? '（已过期）' : ''}${item.envInvalidated ? '（环境变更失效）' : ''}` : '未取得'
    const confText = CONFIDENCE_LABELS[item.confidence] || '无'
    const expText = item.effectiveExpiresAt ? item.effectiveExpiresAt : '—'
    const note = item.effectiveStatus === 'obtained'
      ? (item.summary || '已记录')
      : (item.effectiveReason || '未取得')
    lines.push(`| ${def.id} | ${def.question} | ${def.d6Label} | ${statusText} | ${gradeText} | ${confText} | ${expText} | ${note.replace(/\|/g, '\\|')} |`)
  }
  lines.push('')

  lines.push('## 4. 已观察到的问题（去重后）', '')
  if (evaluation.deduplicatedFindings.length === 0) {
    lines.push('暂无已证实或待复核的问题。', '')
  } else {
    for (const f of sortFindings(evaluation.deduplicatedFindings)) {
      const review = f.reviewStatus === 'pending_review' ? '「待复核」' : '已证实'
      lines.push(`- **[${f.severity} · ${review}] ${f.title}**（等级：${f.grade}，置信度：${CONFIDENCE_LABELS[f.confidence] || f.confidence}，关联检查：${f.relatedCheckIds.join(', ')}）`)
      if (f.detail) lines.push(`  - ${f.detail}`)
    }
    lines.push('')
  }

  lines.push('## 5. 缺项与复测建议', '')
  const needGuidance = evaluation.coverage.missingIds.filter((id) => id === 'B1' || id === 'B2')
  if (needGuidance.length > 0) {
    lines.push('- **浏览器引导**：`B1`（浏览器 DNS 自测）与 `B2`（WebRTC 候选）需由用户在当前使用 Claude 的同一浏览器中查看并录入；可使用 `claude_guided_input` 完成录入。')
  }
  if (evaluation.coverage.missingIds.includes('N3')) {
    lines.push('- **API 出口提示**：`api.anthropic.com` 未回显出口 IP 时记为「未取得」，不会猜测或代填；若需证实，请结合可关联的代理日志。')
  }
  if (evaluation.mode === 'quick') {
    lines.push('- **模式提示**：当前为 `quick` 扫描，不具备通过资格；请运行 `full` 扫描并补齐必取项。')
  }
  if (
    needGuidance.length === 0 &&
    !evaluation.coverage.missingIds.includes('N3') &&
    evaluation.mode === 'full' &&
    evaluation.passed
  ) {
    lines.push('- 当前扫描已满足 D6 必取条件；若更换网络、节点或设备，请重新扫描。')
  }
  lines.push('', '> 本报告为只读环境体检结果；这不是 Anthropic 的判定，也不代表封号概率。')

  return redactText(lines.join('\n'))
}
