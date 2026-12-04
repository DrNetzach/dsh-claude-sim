/**
 * dsh-claude-sim — DSH native plugin entry for M2 (read-only Claude environment checkup).
 *
 * Hard guarantees (M2):
 *   - Read-only: never writes Claude/system config, registry, firewall, Clash, or network layer.
 *   - Session-isolated systemPrompt: normal chat receives "" (zero Claude role, zero warnings).
 *   - Claude is the sole checkup target; never inspects GPT/Gemini.
 *
 * @module dsh-claude-sim
 */

import { createConfigAssist } from './lib/core/config-assist.js'
import { createClaudeSimCore } from './lib/core/service.js'
import { createStore } from './lib/core/store.js'
import { createWelfareEngine } from './lib/core/welfare.js'
import { createWindowsCollector } from './lib/core/windows-collector.js'
import { createDshToolDefinitions } from './lib/dsh/tools.js'

export const name = 'dsh-claude-sim'

export const inject = ['tools', 'systemPrompt', 'userQuestions']

function createBoundedSessionSet({ ttlMs = 4 * 60 * 60 * 1000, maxSize = 200 } = {}) {
  const entries = new Map()
  const prune = (now = Date.now()) => {
    for (const [sid, exp] of entries) {
      if (exp <= now) entries.delete(sid)
    }
    while (entries.size > maxSize) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) break
      entries.delete(oldest)
    }
  }
  return {
    add(sid) {
      if (!sid) return
      const now = Date.now()
      prune(now)
      entries.delete(sid)
      entries.set(sid, now + ttlMs)
    },
    has(sid) {
      if (!sid) return false
      const exp = entries.get(sid)
      if (exp === undefined) return false
      if (exp <= Date.now()) {
        entries.delete(sid)
        return false
      }
      return true
    },
    delete(sid) {
      return entries.delete(sid)
    },
  }
}

const CHECKUP_SYSTEM_PROMPT = [
  '<claude-sim-checkup>',
  '当前会话已进入「Claude 使用环境体检（M2 只读）」模式。',
  '硬约束：',
  '1. 只检查 Claude 使用环境；不检查 GPT/Gemini，也不让其他模型扮演 Claude。',
  '2. 严禁伪造数据或代填 B 级证据；未取得项必须如实说明「未取得」及原因。',
  '3. 严禁输出封号概率；只输出风险等级（临界/高/中/低/证据不足）与独立露马脚计数。',
  '4. M2 阶段仅只读，不修改任何 Claude 或系统配置。若用户询问如何修改配置，切回普通助手语气做纯文字解释。',
  '5. 展示 claude_report 结果时，必须原样使用其返回的「⚠️ 封号风险提醒（模拟）」卡片，包括证据行、计数与风险等级；不得自行改写、重算或补造 A/B/C/D/未取得数量。',
  '</claude-sim-checkup>',
].join('\n')

export function apply(ctx, config = {}) {
  const enabled = config.enabled !== false
  const store = createStore()
  const collector = createWindowsCollector()
  const core = createClaudeSimCore({ store, collector })
  const configAssist = createConfigAssist({ store, defaultConfigDir: config.configDir })
  const welfare = createWelfareEngine({ store, collector })
  const checkupSessions = createBoundedSessionSet()

  void welfare.syncLockedCache().catch(() => {})

  const definitions = createDshToolDefinitions({ core, configAssist, welfare, ctx, checkupSessions })
  for (const definition of definitions) {
    ctx.tools.register(definition)
  }

  // M6 real DSH backend hard-lock: reject any further steps on locked simulation sessions
  if (typeof ctx.on === 'function') {
    ctx.on(
      'agent/pre-step',
      async (payload, next) => {
        const sid = payload?.agent?.id
        if (sid && (await welfare.isSessionLocked(sid))) {
          return { kind: 'reject' }
        }
        return next()
      },
      { prepend: true },
    )
  }
  if (typeof ctx.tools?.guard === 'function') {
    ctx.tools.guard((exec) => {
      const sid = exec?.agent?.id
      if (sid && welfare.isSessionLockedSync(sid)) {
        return '该模拟会话已由宿主后端锁定结束，无法继续执行工具'
      }
      return undefined
    })
  }

  if (enabled && ctx.systemPrompt?.section) {
    ctx.systemPrompt.section({
      name: 'claude-sim:mode',
      order: 5000,
      interpolate: false,
      text: (assembleCtx) => {
        const sid = assembleCtx?.agent?.id ?? assembleCtx?.scope?.id
        if (!sid || !checkupSessions.has(sid)) return ''
        return CHECKUP_SYSTEM_PROMPT
      },
    })
  }

  ctx.logger?.debug?.(`[dsh-claude-sim] registered ${definitions.map((d) => d.name).join(', ')}`)
}
