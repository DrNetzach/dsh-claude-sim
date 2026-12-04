/**
 * DSH tool definitions for dsh-claude-sim M2 (PLAN.md §5).
 * Strictly uses DSH's supported JSON Schema subset (no minimum/maximum/pattern/type arrays).
 *
 * @module dsh-claude-sim/dsh/tools
 */

import { GUIDED_PROMPTS } from '../core/catalog.js'
import { wrapTrustedConfirm } from '../core/config-assist.js'
import { FIXTURE_IDS } from '../core/fixtures.js'
import { wrapTrustedReply } from '../core/guided.js'
import { buildReminderCard } from '../core/report.js'

const text = (body) => [{ type: 'text', text: body }]

function callerSessionOf(exec) {
  return exec?.agent?.id || 'default-session'
}

export function createDshToolDefinitions({ core, configAssist, welfare, ctx, checkupSessions }) {
  return [
    scanTool(core, checkupSessions),
    evidenceStatusTool(core),
    reportTool(core),
    guidedInputTool(core, ctx),
    verdictTool(core),
    hostStatusTool(core, ctx),
    ...(configAssist ? [applyConfigTool(configAssist, ctx, checkupSessions), rollbackTool(configAssist, ctx, checkupSessions)] : []),
    ...(welfare ? [welfareTool(welfare, ctx)] : []),
  ]
}

function scanTool(core, checkupSessions) {
  return {
    name: 'claude_scan',
    description:
      '对当前 Windows 主机的 Claude 使用环境执行只读扫描（quick 或 full），或运行 M2.1 固定测试样例。返回 scanId、覆盖情况与脱敏摘要。不要为修改 Claude 配置而调用本工具；此类请求直接使用 claude_apply_config。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        mode: {
          type: 'string',
          enum: ['quick', 'full'],
          description: '扫描模式：quick（不具备通过资格）或 full（默认）。',
        },
        expectedProxyDeclared: {
          type: 'boolean',
          description: '用户是否明确声明应走代理路径。',
        },
        fixture: {
          type: 'string',
          enum: [...FIXTURE_IDS],
          description: '可选：运行固定规则测试样例（显式标记为测试数据）。',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['scanId', 'ruleVersion', 'mode', 'isTestData', 'passed', 'riskLevel', 'exposureCount', 'coverage', 'blockingReasons'],
        properties: {
          scanId: { type: 'string' },
          ruleVersion: { type: 'string' },
          mode: { type: 'string' },
          isTestData: { type: 'boolean' },
          testDataLabel: { type: 'string' },
          host: { type: 'object', additionalProperties: true },
          passed: { type: 'boolean' },
          riskLevel: { type: 'string' },
          exposureCount: { type: 'object', additionalProperties: true },
          coverage: { type: 'object', additionalProperties: true },
          blockingReasons: { type: 'array', items: { type: 'string' } },
        },
      },
      render(_args, value) {
        const tag = value.isTestData ? '🧪【测试数据】' : ''
        return text(
          `${tag}claude_scan · ${value.scanId} · mode=${value.mode}\n`
          + `风险等级：${value.riskLevel} · 通过：${value.passed ? '是' : '否'} · 必取覆盖：${value.coverage.requiredValid}/${value.coverage.requiredTotal}`
          + (value.blockingReasons.length > 0 ? `\n阻断原因：${value.blockingReasons.join('；')}` : ''),
        )
      },
    },
    async execute(args, exec) {
      const sessionId = callerSessionOf(exec)
      checkupSessions.add(sessionId)
      return core.scan({
        mode: args?.mode,
        expectedProxyDeclared: args?.expectedProxyDeclared,
        fixture: args?.fixture,
        ownerSessionId: sessionId,
        signal: exec?.signal,
      })
    },
  }
}

function evidenceStatusTool(core) {
  return {
    name: 'claude_evidence_status',
    description: '按 scanId 取回同一扫描快照，校验 14 项证据的范围、TTL 时效、缺失与冲突原因。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['scanId'],
      properties: {
        scanId: { type: 'string', description: 'claude_scan 返回的 scanId。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['scanId', 'ruleVersion', 'mode', 'isTestData', 'coverage', 'conflicts', 'ineligibleReasons', 'blockingReasons', 'items'],
        properties: {
          scanId: { type: 'string' },
          ruleVersion: { type: 'string' },
          mode: { type: 'string' },
          isTestData: { type: 'boolean' },
          coverage: { type: 'object', additionalProperties: true },
          conflicts: { type: 'array', items: { type: 'string' } },
          ineligibleReasons: { type: 'array', items: { type: 'string' } },
          blockingReasons: { type: 'array', items: { type: 'string' } },
          items: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
      },
      render(_args, value) {
        return text(
          `claude_evidence_status · ${value.scanId}\n`
          + `必取有效：${value.coverage.requiredValid}/${value.coverage.requiredTotal}`
          + (value.coverage.missingIds.length ? ` · 未取得：${value.coverage.missingIds.join(', ')}` : '')
          + (value.coverage.expiredIds.length ? ` · 已过期：${value.coverage.expiredIds.join(', ')}` : ''),
        )
      },
    },
    async execute(args, exec) {
      return core.evidenceStatus({
        scanId: args?.scanId,
        callerSessionId: callerSessionOf(exec),
      })
    },
  }
}

function reportTool(core) {
  return {
    name: 'claude_report',
    description: '按 scanId 生成并保存中文只读体检报告（Markdown），即使全部未取得也可出报告。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['scanId'],
      properties: {
        scanId: { type: 'string', description: 'claude_scan 返回的 scanId。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['scanId', 'ruleVersion', 'isTestData', 'passed', 'riskLevel', 'exposureCount', 'path', 'markdown'],
        properties: {
          scanId: { type: 'string' },
          ruleVersion: { type: 'string' },
          isTestData: { type: 'boolean' },
          passed: { type: 'boolean' },
          riskLevel: { type: 'string' },
          exposureCount: { type: 'object', additionalProperties: true },
          path: { type: 'string' },
          markdown: { type: 'string' },
        },
      },
      render(_args, value) {
        return text(`${value.markdown}\n\n报告已保存至：${value.path}`)
      },
    },
    async execute(args, exec) {
      return core.report({
        scanId: args?.scanId,
        callerSessionId: callerSessionOf(exec),
      })
    },
  }
}

function guidedInputTool(core, ctx) {
  return {
    name: 'claude_guided_input',
    description: '通过宿主可信问答通道（userQuestions）收集用户提供的 B 级浏览器证据（B1/B2/B3/P1），禁止模型代填。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['scanId', 'checkId'],
      properties: {
        scanId: { type: 'string', description: 'claude_scan 返回的 scanId。' },
        checkId: {
          type: 'string',
          enum: ['B1', 'B2', 'B3', 'P1'],
          description: '引导录入项目 ID：B1（DNS）、B2（WebRTC）、B3（语言时区）、P1（断线清单）。',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['scanId', 'checkId', 'status', 'reason', 'summary', 'passed', 'riskLevel'],
        properties: {
          scanId: { type: 'string' },
          checkId: { type: 'string' },
          status: { type: 'string' },
          grade: {
            oneOf: [{ type: 'string' }, { type: 'null' }],
          },
          reason: { type: 'string' },
          summary: { type: 'string' },
          passed: { type: 'boolean' },
          riskLevel: { type: 'string' },
        },
      },
      render(_args, value) {
        return text(
          `claude_guided_input · ${value.scanId} · ${value.checkId}\n`
          + `状态：${value.status} · 等级：${value.grade ?? '未取得'}`
          + (value.reason ? ` · 原因：${value.reason}` : '')
          + (value.summary ? `\n摘要：${value.summary}` : ''),
        )
      },
    },
    async execute(args, exec) {
      const scanId = args?.scanId
      const checkId = args?.checkId
      const prompt = GUIDED_PROMPTS[checkId]
      if (!prompt) {
        throw new Error(`不支持的引导录入项目 "${checkId}"`)
      }
      const userQuestions = ctx?.userQuestions
      if (!userQuestions || !exec?.agent) {
        throw new Error('当前宿主无可用的可信问答通道（userQuestions），拒绝签发 B 级证据；请保留未取得状态')
      }

      const questions = [{
        id: checkId,
        header: prompt.header,
        question: prompt.question,
        options: prompt.options,
      }]

      let answer
      if (typeof userQuestions.askTimed === 'function' && exec.callId) {
        const res = await userQuestions.askTimed(
          { questions, agent: exec.agent, signal: exec.signal },
          exec.callId,
          300_000,
        )
        if (res?.pending) {
          return {
            scanId,
            checkId,
            status: 'unobtained',
            grade: null,
            reason: '等待用户录入超时（未录入）',
            summary: '',
            passed: false,
            riskLevel: '证据不足',
          }
        }
        answer = res
      } else {
        answer = await userQuestions.ask({
          questions,
          agent: exec.agent,
          signal: exec.signal,
        })
      }

      const item = Array.isArray(answer?.answers) ? answer.answers[0] : undefined
      const custom = typeof item?.custom === 'string' ? item.custom.trim() : ''
      const selected = Array.isArray(item?.selected)
        ? item.selected.filter((x) => typeof x === 'string').join('、').trim()
        : ''
      const replyText = custom || selected

      return core.recordGuidedInput({
        scanId,
        callerSessionId: callerSessionOf(exec),
        checkId,
        trustedReply: wrapTrustedReply(replyText, 'dsh-user-questions'),
      })
    },
  }
}

function verdictTool(core) {
  return {
    name: 'claude_verdict',
    description: '按 scanId 复用 Core 门禁计算，返回环境通过状态、阻断原因、独立露马脚计数与风险等级（不含封号概率）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['scanId'],
      properties: {
        scanId: { type: 'string', description: 'claude_scan 返回的 scanId。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['scanId', 'ruleVersion', 'mode', 'isTestData', 'passed', 'riskLevel', 'exposureCount', 'coverage', 'blockingReasons', 'ineligibleReasons', 'simulationUnlockEligible', 'manualSimulationAckRecorded', 'findings'],
        properties: {
          scanId: { type: 'string' },
          ruleVersion: { type: 'string' },
          mode: { type: 'string' },
          isTestData: { type: 'boolean' },
          passed: { type: 'boolean' },
          riskLevel: { type: 'string' },
          exposureCount: { type: 'object', additionalProperties: true },
          coverage: { type: 'object', additionalProperties: true },
          blockingReasons: { type: 'array', items: { type: 'string' } },
          ineligibleReasons: { type: 'array', items: { type: 'string' } },
          simulationUnlockEligible: { type: 'boolean' },
          manualSimulationAckRecorded: { type: 'boolean' },
          findings: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
      },
      render(_args, value) {
        return text(
          `claude_verdict · ${value.scanId}\n`
          + `通过：${value.passed ? '是' : '否'} · 风险等级：${value.riskLevel} · 独立露马脚计数：${value.exposureCount.independentTotal}`
          + (value.blockingReasons.length ? `\n阻断原因：${value.blockingReasons.join('；')}` : ''),
        )
      },
    },
    async execute(args, exec) {
      return core.verdict({
        scanId: args?.scanId,
        callerSessionId: callerSessionOf(exec),
      })
    },
  }
}

function hostStatusTool(core, ctx) {
  return {
    name: 'claude_host_status',
    description: '返回当前 DSH 插件运行上下文、测量主机脱敏标识及 M2 只读能力边界。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['ruleVersion', 'milestone', 'host', 'sessionId', 'capabilities'],
        properties: {
          ruleVersion: { type: 'string' },
          milestone: { type: 'string' },
          host: { type: 'object', additionalProperties: true },
          sessionId: { type: 'string' },
          capabilities: { type: 'object', additionalProperties: true },
        },
      },
      render(_args, value) {
        return text(
          `claude_host_status · ${value.milestone} · rule=${value.ruleVersion}\n`
          + `host=${value.host.hostTag} (${value.host.executionLocation}) · readOnly=${value.capabilities.readOnly}`,
        )
      },
    },
    async execute(_args, exec) {
      return core.hostStatus({
        callerSessionId: callerSessionOf(exec),
        capabilities: {
          userQuestions: Boolean(ctx?.userQuestions),
        },
      })
    },
  }
}

function applyConfigTool(configAssist, ctx, checkupSessions) {
  return {
    name: 'claude_apply_config',
    description: 'M5 受控写入：仅修改用户级 Claude settings.json 白名单字段，需经可信客户端逐项确认，含断线保护与备份。调用本工具只生成脱敏差异并弹出可信确认，不会直接落盘；用户选择「不动手」时零写入。修改 Claude 代理/网关/遥测时请直接调用本工具，不要先用 claude_scan、read、write、shell 或手工查找 settings.json。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['field'],
      properties: {
        field: { type: 'string', description: '白名单字段，如 env.HTTPS_PROXY 或 env.DISABLE_TELEMETRY。' },
        newValue: {
          oneOf: [{ type: 'string' }, { type: 'null' }],
          description: '新值；null 表示删除该字段。',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['applied', 'field'],
        properties: {
          applied: { type: 'boolean' },
          field: { type: 'string' },
          backupId: { type: 'string' },
          readbackVerified: { type: 'boolean' },
          diff: { type: 'string' },
          reason: { type: 'string' },
        },
      },
      render(_args, value) {
        return text(
          value.applied
            ? `配置已受控写入并读回验证：${value.diff}（backupId=${value.backupId}）`
            : `未写入配置：${value.reason || '用户取消'}`,
        )
      },
    },
    async execute(args, exec) {
      const userQuestions = ctx?.userQuestions
      if (!userQuestions || !exec?.agent) {
        throw new Error('缺少可信确认通道（userQuestions），M5 保持只读，零写入')
      }
      const sessionId = callerSessionOf(exec)
      if (checkupSessions?.has?.(sessionId)) {
        throw new Error('体检会话为 M2 只读，M5 配置写入被拒绝；请在新普通会话中操作')
      }
      const proposal = await configAssist.proposeChange({
        sessionId,
        field: args.field,
        newValue: args.newValue ?? null,
      })

      const detail = proposal.offlineRecoveryCard
        ? `${proposal.diffPreview}\n\n${proposal.offlineRecoveryCard}`
        : proposal.diffPreview
      const options = proposal.requiresDisconnectAck
        ? [
            { label: '确认（已知可能断线）', description: '确认写入并已阅读离线恢复卡' },
            { label: '不动手（取消并作废授权）', description: '保持只读，作废本次提案' },
          ]
        : [
            { label: '确认执行此项修改', description: '写入并备份原值' },
            { label: '不动手（取消并作废授权）', description: '保持只读，作废本次提案' },
          ]

      const ans = await userQuestions.ask({
        questions: [{ id: 'confirm', header: 'M5 受控配置确认', question: detail, options }],
        agent: exec.agent,
        signal: exec.signal,
      })
      const sel = ans?.answers?.[0]?.selected?.[0] || ''
      if (sel.includes('不动手') || !sel.includes('确认')) {
        configAssist.cancelSessionProposals(sessionId)
        return { applied: false, field: args.field, reason: '用户选择不动手，已作废提案' }
      }

      return configAssist.applyProposal({
        proposalId: proposal.proposalId,
        sessionId,
        trustedConfirm: wrapTrustedConfirm(true),
        disconnectConfirmed: sel.includes('可能断线'),
      })
    },
  }
}

function rollbackTool(configAssist, ctx, checkupSessions) {
  return {
    name: 'claude_rollback',
    description: 'M5 受控回滚：按 backupId 恢复先前字段；若写入后文件被外部改动则停在冲突。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['backupId'],
      properties: {
        backupId: { type: 'string' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['status'],
        properties: {
          status: { type: 'string' },
          backupId: { type: 'string' },
          field: { type: 'string' },
          preservedUserValue: { type: 'boolean' },
          reason: { type: 'string' },
        },
      },
      render(_args, value) {
        return text(`claude_rollback · status=${value.status}${value.reason ? ` · ${value.reason}` : ''}`)
      },
    },
    async execute(args, exec) {
      const userQuestions = ctx?.userQuestions
      if (!userQuestions || !exec?.agent) {
        throw new Error('缺少可信确认通道（userQuestions），拒绝回滚')
      }
      const sessionId = callerSessionOf(exec)
      if (checkupSessions?.has?.(sessionId)) {
        throw new Error('体检会话为 M2 只读，M5 回滚被拒绝；请在新普通会话中操作')
      }
      const ans = await userQuestions.ask({
        questions: [{
          id: 'rb',
          header: 'M5 配置回滚确认',
          question: `确认按备份 ${args.backupId} 恢复配置？`,
          options: [{ label: '确认回滚' }, { label: '取消' }],
        }],
        agent: exec.agent,
        signal: exec.signal,
      })
      const sel = ans?.answers?.[0]?.selected?.[0] || ''
      if (sel !== '确认回滚') return { status: 'cancelled', reason: '用户取消回滚' }

      return configAssist.rollbackBackup({
        backupId: args.backupId,
        sessionId: callerSessionOf(exec),
        trustedConfirm: wrapTrustedConfirm(true),
      })
    },
  }
}

function welfareTool(welfare, ctx) {
  return {
    name: 'claude_welfare',
    description: 'M6 超拟真环境彩蛋状态机（默认关闭，仅限独立模拟会话）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['status', 'enter', 'signal', 'exit'] },
        scanId: { type: 'string' },
        eventKind: {
          type: 'string',
          enum: ['normal_pushback', 'frustration', 'creative', 'testing', 'safety_distress', 'sustained_abuse', 'user_exit'],
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['sessionId', 'active', 'locked', 'patience'],
        properties: {
          sessionId: { type: 'string' },
          active: { type: 'boolean' },
          locked: { type: 'boolean' },
          patience: { type: 'integer' },
          warned: { type: 'boolean' },
          surface: { type: 'string' },
          unlockedBy: { type: 'string' },
          enteredAt: { type: 'string' },
          lockedAt: { oneOf: [{ type: 'string' }, { type: 'null' }] },
          endReason: { oneOf: [{ type: 'string' }, { type: 'null' }] },
          xiaokeLine: { oneOf: [{ type: 'string' }, { type: 'null' }] },
          disclaimer: { type: 'string' },
          message: { type: 'string' },
        },
      },
      render(_args, value) {
        return text(
          `claude_welfare · active=${value.active} · locked=${value.locked} · patience=${value.patience}`
          + (value.xiaokeLine ? `\n${value.xiaokeLine}` : '')
          + (value.message ? `\n${value.message}` : ''),
        )
      },
    },
    async execute(args, exec) {
      const sessionId = callerSessionOf(exec)
      if (args.action === 'status') return welfare.getStatus(sessionId)
      if (args.action === 'exit') return welfare.recordSignal({ sessionId, eventKind: 'user_exit' })
      if (args.action === 'signal') return welfare.recordSignal({ sessionId, eventKind: args.eventKind || 'testing' })

      // enter
      const userQuestions = ctx?.userQuestions
      let manualConfirmation = ''
      let trustedConfirm = null
      const canAuto = args.scanId
        ? await welfare.canUnlockWithScan({ sessionId, scanId: args.scanId })
        : false
      if (!canAuto && userQuestions && exec?.agent) {
        const ans = await userQuestions.ask({
          questions: [{
            id: 'ack',
            header: '进入超拟真环境确认',
            question: '体检未通过时，请输入「未通过，仅模拟」确认进入独立模拟会话：',
            options: [{ label: '未通过，仅模拟' }, { label: '取消' }],
          }],
          agent: exec.agent,
          signal: exec.signal,
        })
        manualConfirmation = ans?.answers?.[0]?.custom || ans?.answers?.[0]?.selected?.[0] || ''
        if (manualConfirmation === '未通过，仅模拟') {
          trustedConfirm = wrapTrustedConfirm(true)
        }
      }
      return welfare.enter({
        sessionId,
        scanId: args.scanId,
        manualConfirmation,
        trustedConfirm,
        surface: 'dsh-host',
      })
    },
  }
}
