/**
 * 14-item check catalog, TTLs, and guided input prompts for M2 (PLAN.md §4.4–4.6).
 *
 * @module dsh-claude-sim/core/catalog
 */

export const RULE_VERSION = '0.8.0-m2'

export const TTL_MS = {
  A: 10 * 60 * 1000,
  B: 24 * 60 * 60 * 1000,
  C: 10 * 60 * 1000,
  D: 10 * 60 * 1000,
}

export const CHECK_MAP = {
  N1: {
    id: 'N1',
    question: '本次对 claude.ai 的终端探测出口是什么',
    d6: 'required_a',
    d6Label: '必取 A',
    source: 'auto',
    requiredGrade: 'A',
  },
  N2: {
    id: 'N2',
    question: '本次对 claude.com 的同类探测出口是什么',
    d6: 'required_a',
    d6Label: '必取 A',
    source: 'auto',
    requiredGrade: 'A',
  },
  N3: {
    id: 'N3',
    question: 'api.anthropic.com 能观察到哪个出口',
    d6: 'required_a',
    d6Label: '必取 A 出口',
    source: 'auto',
    requiredGrade: 'A',
    requiresVerifiedEgress: true,
  },
  N4: {
    id: 'N4',
    question: '三个目标在可比条件下的出口是否一致',
    d6: 'required_a',
    d6Label: '必取 A',
    source: 'derived',
    requiredGrade: 'A',
  },
  N5: {
    id: 'N5',
    question: '已测试地址族是否偏离用户声明的路径',
    d6: 'supplementary',
    d6Label: '补充',
    source: 'auto',
    requiredGrade: 'A',
  },
  N6: {
    id: 'N6',
    question: '本次终端是否观察到代理配置',
    d6: 'required_a',
    d6Label: '必取 A',
    source: 'auto',
    requiredGrade: 'A',
  },
  N7: {
    id: 'N7',
    question: 'Windows 时钟同步状态及本地时区是什么',
    d6: 'required_a',
    d6Label: '必取 A',
    source: 'auto',
    requiredGrade: 'A',
  },
  N8: {
    id: 'N8',
    question: '用户级 Claude 配置中允许读取的遥测项如何设置',
    d6: 'required_a',
    d6Label: '必取 A',
    source: 'auto',
    requiredGrade: 'A',
  },
  N9: {
    id: 'N9',
    question: '用户级配置中是否观察到网关或模型覆盖',
    d6: 'required_a',
    d6Label: '必取 A',
    source: 'auto',
    requiredGrade: 'A',
  },
  B1: {
    id: 'B1',
    question: '当前浏览器的 DNS 自测显示什么',
    d6: 'required_b_or_a',
    d6Label: '必取 B 或同对象 A',
    source: 'guided',
    requiredGrade: 'B',
  },
  B2: {
    id: 'B2',
    question: '当前浏览器出现何类 WebRTC 候选',
    d6: 'required_b_or_a',
    d6Label: '必取 B 或同对象 A',
    source: 'guided',
    requiredGrade: 'B',
  },
  B3: {
    id: 'B3',
    question: '浏览器语言及时区是什么',
    d6: 'optional',
    d6Label: '可选',
    source: 'guided',
    requiredGrade: 'B',
  },
  P1: {
    id: 'P1',
    question: '用户是否核对断线场景配置',
    d6: 'supplementary',
    d6Label: '补充',
    source: 'guided',
    requiredGrade: 'B',
  },
  P2: {
    id: 'P2',
    question: '是否有独立的 CLI 回退探针结果',
    d6: 'optional',
    d6Label: '可选',
    source: 'auto',
    requiredGrade: 'A',
  },
}

export const CHECKS = Object.values(CHECK_MAP)

export const REQUIRED_CHECK_IDS = CHECKS
  .filter((c) => c.d6 === 'required_a' || c.d6 === 'required_b_or_a')
  .map((c) => c.id)

export const GUIDED_PROMPTS = {
  B1: {
    header: 'B1 · 浏览器 DNS 自测（用户提供）',
    question: [
      '请在当前用于访问 Claude 的同一浏览器中查看 DNS 自测结果并录入。',
      '【隐私提示】若使用第三方浏览器自测页，该站点可看到你的连接 IP、DNS 出口与请求头信息。',
      '请直接选择或输入你实际观察到的 DNS 解析器归属/地区（例如：与代理一致 / 本地ISP直连 / 未启用加密DNS）。',
    ].join('\n'),
    options: [
      { label: 'DNS 与声明代理地区一致', description: '浏览器 DNS 自测显示出口/解析器与代理路径一致' },
      { label: 'DNS 显示本地直连/与代理预期冲突', description: '浏览器 DNS 解析落到本地 ISP 或与预期地区不一致' },
      { label: '取消/暂不录入', description: '保留为未取得，不伪造数据' },
    ],
  },
  B2: {
    header: 'B2 · 浏览器 WebRTC 候选（用户提供）',
    question: [
      '请在当前用于访问 Claude 的同一浏览器中查看 WebRTC ICE 候选类型并录入。',
      '【隐私提示】若使用第三方 WebRTC 检测页，该站点可看到你的连接信息与公开候选。',
      '注意：出现单个公网候选不等于必然泄漏，系统会记为 P1「待复核」。',
    ].join('\n'),
    options: [
      { label: '仅 mDNS / host 本地候选或已禁用', description: '未观察到可识别的公网 srflx 候选' },
      { label: '出现可识别的公网候选（srflx）', description: '观察到公网候选，需结合网络/代理证据复核' },
      { label: '仅中继候选（relay）', description: '仅观察到 relay 候选' },
      { label: '取消/暂不录入', description: '保留为未取得，不伪造数据' },
    ],
  },
  B3: {
    header: 'B3 · 浏览器语言与时区（可选）',
    question: '请自愿录入当前浏览器的语言与时区（例如 zh-CN / Asia/Shanghai）。真实偏好不判异常。',
    options: [
      { label: 'zh-CN / Asia/Shanghai', description: '常见中文环境' },
      { label: 'en-US / UTC', description: '英文环境' },
      { label: '取消/暂不录入', description: '可选项目，保留为未执行/未取得' },
    ],
  },
  P1: {
    header: 'P1 · 断线场景配置核对（补充清单）',
    question: '请核对代理断线/节点切换时 Claude 是否会回退直连（仅作清单记录，第三方评分标 C）。',
    options: [
      { label: '已核对：断线阻断/不回退直连', description: '用户自报已核对断线保护' },
      { label: '未核对/存在回退风险', description: '用户自报尚未核对或可能回退' },
      { label: '取消/暂不录入', description: '保留为未取得' },
    ],
  },
}
