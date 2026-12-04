/**
 * Guided user input classification & anti-forgery token (PLAN.md §4.4, §4.5, §4.6).
 * B-grade evidence can ONLY be minted when passed a host-verified trusted envelope.
 *
 * @module dsh-claude-sim/core/guided
 */

import { TTL_MS } from './catalog.js'
import { redactText } from './redact.js'

export const TRUSTED_REPLY_SYMBOL = Symbol('dsh-claude-sim:trusted-user-reply')

export function wrapTrustedReply(replyText, channel = 'dsh-user-questions') {
  return {
    [TRUSTED_REPLY_SYMBOL]: true,
    channel,
    replyText: String(replyText ?? ''),
  }
}

export function isTrustedReply(envelope) {
  return Boolean(envelope && typeof envelope === 'object' && envelope[TRUSTED_REPLY_SYMBOL] === true)
}

const THIRD_PARTY_SCORE_RE = /(ippure|ping0|scamalytics|ipinfo|ipqualityscore|纯净度|风控分|风险分|评分|得分)/i
const CANCEL_RE = /^(取消|暂不录入|跳过|cancel|skip|no)$/i

/**
 * Classify a trusted user reply for B1/B2/B3/P1.
 * @param {'B1'|'B2'|'B3'|'P1'} checkId
 * @param {string} rawReply
 * @param {object} context
 */
export function classifyGuidedReply(checkId, rawReply, context = {}) {
  const nowMs = typeof context.nowMs === 'number' ? context.nowMs : Date.now()
  const observedAt = new Date(nowMs).toISOString()
  const cleanText = redactText(String(rawReply ?? '').trim())

  if (!cleanText || CANCEL_RE.test(cleanText) || cleanText.includes('取消/暂不录入')) {
    return {
      item: {
        checkId,
        status: 'unobtained',
        grade: null,
        reason: '用户取消录入',
        observedAt,
      },
      findings: [],
    }
  }

  // Third-party score/rating only -> Grade C (does NOT satisfy B/A)
  if (THIRD_PARTY_SCORE_RE.test(cleanText) && !/(dns|webrtc|srflx|mdns|host|relay|zh-|en-|asia|utc|断线|阻断)/i.test(cleanText)) {
    return {
      item: {
        checkId,
        status: 'obtained',
        grade: 'C',
        direct: false,
        observedAt,
        expiresAt: new Date(nowMs + TTL_MS.C).toISOString(),
        envFingerprint: context.envFingerprint,
        processScope: 'browser',
        summary: `第三方评价（C 级，不满足必取 B/A）：${cleanText.slice(0, 120)}`,
      },
      findings: [],
    }
  }

  const baseItem = {
    checkId,
    status: 'obtained',
    grade: 'B',
    direct: false,
    observedAt,
    expiresAt: new Date(nowMs + TTL_MS.B).toISOString(),
    envFingerprint: context.envFingerprint,
    processScope: 'browser',
  }

  if (checkId === 'B1') {
    const isConflict = /(本地直连|isp|冲突|偏离|不一致|leak|泄漏)/i.test(cleanText)
    const findings = isConflict
      ? [
          {
            id: 'F-B1-DNS',
            dedupKey: 'browser:dns-conflict',
            severity: 'P1',
            reviewStatus: 'confirmed',
            grade: 'B',
            confidence: 'medium',
            relatedCheckIds: ['B1'],
            title: '浏览器 DNS 读数与明确预期冲突',
            detail: `用户提供的浏览器 DNS 自测显示偏离预期：${cleanText.slice(0, 160)}`,
          },
        ]
      : []
    return {
      item: { ...baseItem, summary: `用户提供浏览器 DNS 自测：${cleanText.slice(0, 160)}` },
      findings,
    }
  }

  if (checkId === 'B2') {
    const hasPublicCandidate = /(公网|srflx|public|外网)/i.test(cleanText) && !/(未|无|没有|仅\s*mdns|仅\s*host|禁用)/i.test(cleanText)
    const findings = hasPublicCandidate
      ? [
          {
            id: 'F-B2-WEBRTC',
            dedupKey: 'browser:webrtc-public-candidate',
            severity: 'P1',
            reviewStatus: 'pending_review',
            grade: 'B',
            confidence: 'medium',
            relatedCheckIds: ['B2'],
            title: 'WebRTC 出现可识别的公网候选',
            detail: '单个公网候选不等于泄漏，记 P1「待复核」，需结合网络/代理证据排除。',
          },
        ]
      : []
    return {
      item: { ...baseItem, summary: `用户提供 WebRTC 候选：${cleanText.slice(0, 160)}` },
      findings,
    }
  }

  if (checkId === 'B3') {
    return {
      item: { ...baseItem, summary: `用户自愿录入浏览器语言/时区：${cleanText.slice(0, 120)}` },
      findings: [],
    }
  }

  // P1 disconnect checklist
  return {
    item: { ...baseItem, summary: `用户断线核对清单：${cleanText.slice(0, 120)}` },
    findings: [],
  }
}
