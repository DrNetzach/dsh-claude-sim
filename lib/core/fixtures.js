/**
 * 12 deterministic fixed rule samples for M2.1 & M2.4 (PLAN.md §4.4–4.6, §11).
 * Every sample is explicitly tagged as TEST DATA (`测试数据`).
 *
 * @module dsh-claude-sim/core/fixtures
 */

import { CHECK_MAP, RULE_VERSION, TTL_MS } from './catalog.js'

const BASE_TIME_MS = Date.parse('2026-12-05T00:00:00.000Z')
const BASE_ISO = new Date(BASE_TIME_MS).toISOString()
const A_EXP = new Date(BASE_TIME_MS + TTL_MS.A).toISOString()
const B_EXP = new Date(BASE_TIME_MS + TTL_MS.B).toISOString()
const ENV_A = 'env-test-jp-01'
const ENV_B = 'env-test-sg-02'

function makeItem(id, overrides = {}) {
  const def = CHECK_MAP[id]
  const grade = overrides.grade ?? (def.requiredGrade || 'A')
  const exp = grade === 'B' ? B_EXP : A_EXP
  return {
    checkId: id,
    status: 'obtained',
    grade,
    direct: true,
    observedAt: BASE_ISO,
    expiresAt: exp,
    envFingerprint: ENV_A,
    processScope: id === 'N3' ? 'claude-process' : def.source === 'guided' ? 'browser' : 'host',
    addressFamily: 'IPv4',
    summary: `测试数据：${id} 正常`,
    ...overrides,
  }
}

function makeAllRequiredValid() {
  return {
    N1: makeItem('N1', { egressKey: '1111111111111111', egressTag: '<IPv4#111111>', viaProxy: true, summary: 'claude.ai 出口 <IPv4#111111> (JP)' }),
    N2: makeItem('N2', { egressKey: '1111111111111111', egressTag: '<IPv4#111111>', viaProxy: true, summary: 'claude.com 出口 <IPv4#111111> (JP)' }),
    N3: makeItem('N3', { processScope: 'claude-process', comparable: true, comparabilityEvidence: '测试数据：同主机、同地址族与同代理环回端点', egressKey: '1111111111111111', egressTag: '<IPv4#111111>', egressVerified: true, viaProxy: true, summary: 'api.anthropic.com 出口 <IPv4#111111> (JP)' }),
    N4: makeItem('N4', { consistent: true, summary: '三域出口一致（<IPv4#111111>）' }),
    N5: makeItem('N5', { summary: 'IPv4/IPv6 未偏离声明路径' }),
    N6: makeItem('N6', { summary: '检测到本地代理配置（loopback）' }),
    N7: makeItem('N7', { summary: 'Windows 时区 Asia/Shanghai，时钟状态已记录' }),
    N8: makeItem('N8', { summary: '用户级 Claude 配置遥测项已显式读取' }),
    N9: makeItem('N9', { summary: '用户级配置未见未授权覆盖' }),
    B1: makeItem('B1', { grade: 'B', summary: '浏览器 DNS 与声明代理地区一致' }),
    B2: makeItem('B2', { grade: 'B', summary: 'WebRTC 仅 mDNS/host 本地候选' }),
    B3: makeItem('B3', { grade: 'B', summary: '浏览器语言 zh-CN，时区 Asia/Shanghai' }),
    P1: makeItem('P1', { grade: 'B', summary: '用户已核对断线阻断配置' }),
    P2: { checkId: 'P2', status: 'unexecuted', grade: null, reason: 'M2 暂不启用独立 CLI 回退探针（M8 再评估）' },
  }
}

export const FIXTURE_IDS = [
  'full_pass',
  'api_route_only',
  'p0_direct_bypass',
  'dns_deviation_p1',
  'c_grade_only',
  'all_unobtained',
  'webrtc_public_candidate',
  'quick_mode',
  'expired_evidence',
  'cross_environment',
  'dedup_findings',
  'user_cancelled_manual_unlock',
  'egress_mismatch',
  'api_probe_only',
  'n6_registry_failure',
]

export function buildFixtureScan(fixtureId, options = {}) {
  if (!FIXTURE_IDS.includes(fixtureId)) {
    throw new Error(`未知固定样例 "${fixtureId}"，可选：${FIXTURE_IDS.join(', ')}`)
  }

  const base = {
    scanId: options.scanId || `fixture-${fixtureId}`,
    ownerSessionId: options.ownerSessionId || 'test-session',
    ruleVersion: RULE_VERSION,
    mode: 'full',
    isTestData: true,
    testDataLabel: '测试数据（固定规则样例，非实机采集）',
    fixtureId,
    createdAt: BASE_ISO,
    envFingerprint: ENV_A,
    host: {
      hostTag: 'win32-x64#testdata',
      platform: 'win32',
      arch: 'x64',
      release: '10.0.22631',
      executionLocation: 'local-windows-host',
    },
    items: makeAllRequiredValid(),
    findings: [],
  }

  switch (fixtureId) {
    case 'full_pass':
      return base

    case 'api_route_only':
      base.items.N3 = makeItem('N3', {
        status: 'unobtained',
        grade: null,
        egressVerified: false,
        reason: '已观察到发往 api.anthropic.com 的连接及路由（探测进程），但目标未回显出口 IP',
        partialFacts: [{ grade: 'A', text: '已观察到发往 api.anthropic.com 的连接' }],
      })
      base.items.N4 = makeItem('N4', {
        status: 'unobtained',
        grade: null,
        reason: '依赖 N3 目标所见出口未取得，无法完成三域一致性比较',
      })
      return base

    case 'p0_direct_bypass':
      base.findings.push({
        id: 'F-P0-01',
        dedupKey: 'conn:direct-bypass:api.anthropic.com',
        severity: 'P0',
        reviewStatus: 'confirmed',
        grade: 'A',
        confidence: 'high',
        relatedCheckIds: ['N3'],
        title: '确证目标流量违背声明代理路径直接外发',
        detail: '测试数据：在同一观测范围内，api.anthropic.com 请求绕过声明代理直接外发。',
      })
      return base

    case 'dns_deviation_p1':
      base.items.B1 = makeItem('B1', {
        grade: 'B',
        summary: '浏览器 DNS 自测显示本地直连，与声明代理地区冲突',
      })
      base.findings.push({
        id: 'F-P1-DNS',
        dedupKey: 'browser:dns-conflict',
        severity: 'P1',
        reviewStatus: 'confirmed',
        grade: 'B',
        confidence: 'medium',
        relatedCheckIds: ['B1'],
        title: '浏览器 DNS 读数与明确预期冲突',
        detail: '测试数据：用户提供的浏览器 DNS 自测读数显示本地解析，偏离声明代理路径。',
      })
      return base

    case 'c_grade_only':
      base.items.B1 = makeItem('B1', { grade: 'C', summary: '仅第三方评分（不满足必取 B/A）' })
      base.items.B2 = makeItem('B2', { grade: 'C', summary: '仅第三方评分（不满足必取 B/A）' })
      return base

    case 'all_unobtained':
      base.items = {
        N1: { checkId: 'N1', status: 'unobtained', grade: null, reason: '探测超时' },
        N2: { checkId: 'N2', status: 'unobtained', grade: null, reason: '探测超时' },
        N3: { checkId: 'N3', status: 'unobtained', grade: null, reason: '探测超时' },
        N4: { checkId: 'N4', status: 'unobtained', grade: null, reason: '依赖 N1–N3 未取得' },
        N5: { checkId: 'N5', status: 'unobtained', grade: null, reason: '探测超时' },
        N6: { checkId: 'N6', status: 'unobtained', grade: null, reason: '读取代理配置被拒绝' },
        N7: { checkId: 'N7', status: 'unobtained', grade: null, reason: '系统命令超时' },
        N8: { checkId: 'N8', status: 'unobtained', grade: null, reason: '用户级 Claude 配置文件不存在' },
        N9: { checkId: 'N9', status: 'unobtained', grade: null, reason: '用户级 Claude 配置文件不存在' },
        B1: { checkId: 'B1', status: 'unobtained', grade: null, reason: '用户未录入' },
        B2: { checkId: 'B2', status: 'unobtained', grade: null, reason: '用户未录入' },
        B3: { checkId: 'B3', status: 'unexecuted', grade: null, reason: '用户未录入（可选）' },
        P1: { checkId: 'P1', status: 'unexecuted', grade: null, reason: '用户未录入（补充）' },
        P2: { checkId: 'P2', status: 'unexecuted', grade: null, reason: 'M2 暂不启用独立 CLI 回退探针（M8 再评估）' },
      }
      return base

    case 'webrtc_public_candidate':
      base.items.B2 = makeItem('B2', {
        grade: 'B',
        summary: 'WebRTC 出现可识别的公网候选（srflx）',
      })
      base.findings.push({
        id: 'F-P1-WEBRTC',
        dedupKey: 'browser:webrtc-public-candidate',
        severity: 'P1',
        reviewStatus: 'pending_review',
        grade: 'B',
        confidence: 'medium',
        relatedCheckIds: ['B2'],
        title: 'WebRTC 出现可识别的公网候选',
        detail: '测试数据：单个公网候选不等于泄漏，记 P1「待复核」，需结合网络/代理证据排除。',
      })
      return base

    case 'quick_mode':
      base.mode = 'quick'
      base.items.B1 = { checkId: 'B1', status: 'unobtained', grade: null, reason: 'quick 模式不等待用户输入' }
      base.items.B2 = { checkId: 'B2', status: 'unobtained', grade: null, reason: 'quick 模式不等待用户输入' }
      return base

    case 'expired_evidence':
      return base

    case 'cross_environment':
      return base

    case 'dedup_findings':
      base.findings.push(
        {
          id: 'F-DUP-1',
          dedupKey: 'conn:shared-egress-mismatch',
          severity: 'P1',
          reviewStatus: 'confirmed',
          grade: 'A',
          confidence: 'high',
          relatedCheckIds: ['N3'],
          title: '同一连接导致 N3/N4/N5 一致性告警',
          detail: '测试数据：同一连接触发的 N3 告警。',
        },
        {
          id: 'F-DUP-2',
          dedupKey: 'conn:shared-egress-mismatch',
          severity: 'P1',
          reviewStatus: 'confirmed',
          grade: 'A',
          confidence: 'high',
          relatedCheckIds: ['N4'],
          title: '同一连接导致 N3/N4/N5 一致性告警',
          detail: '测试数据：同一连接触发的 N4 告警。',
        },
        {
          id: 'F-DUP-3',
          dedupKey: 'conn:shared-egress-mismatch',
          severity: 'P2',
          reviewStatus: 'confirmed',
          grade: 'A',
          confidence: 'high',
          relatedCheckIds: ['N5'],
          title: '同一连接导致 N3/N4/N5 一致性告警',
          detail: '测试数据：同一连接触发的 N5 告警。',
        },
      )
      return base

    case 'user_cancelled_manual_unlock':
      base.items.B1 = { checkId: 'B1', status: 'unobtained', grade: null, reason: '用户取消录入' }
      base.items.B2 = { checkId: 'B2', status: 'unobtained', grade: null, reason: '用户取消录入' }
      return base

    case 'egress_mismatch':
      base.items.N1 = makeItem('N1', {
        egressKey: '1111111111111111',
        egressTag: '<IPv4#111111>',
        viaProxy: true,
        summary: 'claude.ai 出口 <IPv4#111111> (JP)',
      })
      base.items.N2 = makeItem('N2', {
        egressKey: '1111111111111111',
        egressTag: '<IPv4#111111>',
        viaProxy: true,
        summary: 'claude.com 出口 <IPv4#111111> (JP)',
      })
      base.items.N3 = makeItem('N3', {
        processScope: 'claude-process',
        comparable: true,
        comparabilityEvidence: '测试数据：同主机、同地址族与同代理环回端点',
        egressKey: '2222222222222222',
        egressTag: '<IPv4#222222>',
        egressVerified: true,
        viaProxy: true,
        summary: 'api.anthropic.com 出口 <IPv4#222222> (SG)',
      })
      base.items.N4 = makeItem('N4', {
        consistent: false,
        summary: '三域出口存在差异（claude.ai=<IPv4#111111>, claude.com=<IPv4#111111>, api.anthropic.com=<IPv4#222222>）',
      })
      return base

    case 'api_probe_only':
      base.expectedProxyDeclared = true
      base.items.N3 = makeItem('N3', {
        processScope: 'plugin-probe',
        egressKey: '1111111111111111',
        egressTag: '<IPv4#111111>',
        egressVerified: true,
        viaProxy: false,
        summary: '测试数据：仅插件探测回显，非真实 Claude 进程',
      })
      base.items.N4 = makeItem('N4', { status: 'obtained', consistent: true })
      return base

    case 'n6_registry_failure':
      base.items.N6 = {
        checkId: 'N6',
        status: 'unobtained',
        grade: null,
        reason: '未检测到代理环境变量，且 WinINET 注册表查询失败(1)',
      }
      return base
  }
}

export function getFixtureEvalOptions(fixtureId) {
  if (fixtureId === 'expired_evidence') {
    return { nowMs: BASE_TIME_MS + TTL_MS.A + 1000, currentEnvFingerprint: ENV_A }
  }
  if (fixtureId === 'cross_environment') {
    return { nowMs: BASE_TIME_MS + 1000, currentEnvFingerprint: ENV_B }
  }
  return { nowMs: BASE_TIME_MS + 1000, currentEnvFingerprint: ENV_A }
}
