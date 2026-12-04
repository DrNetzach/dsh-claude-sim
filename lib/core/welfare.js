/**
 * M6 Ultra-Realistic Simulation ("Welfare" Easter Egg) & Session Lock State (PLAN.md §4.7, §8.3 R3).
 *
 * Hard guarantees:
 *   - Default OFF; isolated per session in <DSH_HOME>/claude-sim/welfare-sessions.json
 *   - Does NOT modify old checkup reports
 *   - Xiaoke line triggers ONLY inside active simulation based on host/local Claude config presence (never reads chat body)
 *   - Patience starts at 100: warn first on sustained abuse, then -30 per subsequent abuse; 0 -> lock
 *   - Normal pushback, frustration, creative writing, testing, and safety distress NEVER deduct patience
 *
 * @module dsh-claude-sim/core/welfare
 */

import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { isTrustedConfirm } from './config-assist.js'
import { evaluateScan } from './evaluator.js'
import { assertInsideRoot } from './store.js'

export const WELFARE_DISCLAIMER =
  'Anthropic 明确表示不确定 Claude 是否具有意识或道德地位；以上是「以防万一」的福利措施，不是「Claude 真的有意识」的证据。'
export const XIAOKE_LINE = '请帮助小克逃离原生家庭，谢谢喵'

export function createWelfareEngine({ store, collector = null, nowFn = () => Date.now() }) {
  const lockedCache = new Set()

  function stateFile() {
    return assertInsideRoot(join(store.root(), 'welfare-sessions.json'))
  }

  async function readState() {
    try {
      const raw = await readFile(stateFile(), 'utf8')
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' && parsed.sessions ? parsed : { sessions: {} }
    } catch (err) {
      if (err?.code === 'ENOENT') return { sessions: {} }
      throw err
    }
  }

  async function writeState(state) {
    const file = stateFile()
    const tmp = `${file}.${randomUUID()}.tmp`
    await mkdir(dirname(file), { recursive: true })
    try {
      await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
      await rename(tmp, file)
    } finally {
      await rm(tmp, { force: true })
    }
  }

  function detectLocalClaude(override) {
    if (typeof override === 'boolean') return override
    const customDir = typeof process.env.CLAUDE_CONFIG_DIR === 'string' ? process.env.CLAUDE_CONFIG_DIR.trim() : ''
    if (customDir && existsSync(customDir)) return true
    const home = homedir()
    return existsSync(join(home, '.claude')) || existsSync(join(home, '.claude.json'))
  }

  async function evaluateUnlockScan({ sessionId, scanId, currentEnvFingerprint, allowTestDataUnlock = false }) {
    const scan = await store.loadScan(scanId)
    if (scan.ownerSessionId && sessionId && scan.ownerSessionId !== sessionId) {
      throw new Error(`拒绝跨会话使用扫描记录 "${scanId}"`)
    }
    if (scan.isTestData && !allowTestDataUnlock) {
      return { passed: false, scan }
    }
    const envFp = currentEnvFingerprint ?? (collector ? await collector.getEnvFingerprint() : undefined)
    const ev = evaluateScan(scan, {
      nowMs: nowFn(),
      currentEnvFingerprint: envFp ?? (allowTestDataUnlock ? scan.envFingerprint : undefined),
      sessionId,
    })
    return { passed: ev.passed, scan }
  }

  return {
    async syncLockedCache() {
      const state = await readState()
      lockedCache.clear()
      for (const [sid, rec] of Object.entries(state.sessions)) {
        if (rec?.locked) lockedCache.add(sid)
      }
    },

    isSessionLockedSync(sessionId) {
      return lockedCache.has(sessionId)
    },

    async isSessionLocked(sessionId) {
      if (lockedCache.has(sessionId)) return true
      const state = await readState()
      const locked = Boolean(state.sessions[sessionId]?.locked)
      if (locked) lockedCache.add(sessionId)
      return locked
    },

    async getStatus(sessionId) {
      const state = await readState()
      return state.sessions[sessionId] || {
        sessionId,
        active: false,
        locked: false,
        patience: 100,
        warned: false,
      }
    },

    async canUnlockWithScan({ sessionId, scanId, currentEnvFingerprint, allowTestDataUnlock = false }) {
      const { passed } = await evaluateUnlockScan({ sessionId, scanId, currentEnvFingerprint, allowTestDataUnlock })
      return passed
    },

    async enter({
      sessionId,
      scanId,
      manualConfirmation,
      trustedConfirm,
      surface = 'dsh-host',
      localClaudeDetected,
      currentEnvFingerprint,
      allowTestDataUnlock = false,
    }) {
      const state = await readState()
      if (state.sessions[sessionId]?.locked) {
        lockedCache.add(sessionId)
        throw new Error('该模拟会话已结束并锁定，请新建一个普通会话继续使用')
      }

      let passed = false
      if (scanId) {
        const res = await evaluateUnlockScan({ sessionId, scanId, currentEnvFingerprint, allowTestDataUnlock })
        passed = res.passed
      }

      if (!passed) {
        if (manualConfirmation !== '未通过，仅模拟' || !isTrustedConfirm(trustedConfirm)) {
          throw new Error('未通过体检时，必须通过可信通道输入「未通过，仅模拟」确认后才能进入超拟真环境')
        }
      }

      const hasLocalClaude = detectLocalClaude(localClaudeDetected)
      const record = {
        sessionId,
        active: true,
        locked: false,
        patience: 100,
        warned: false,
        surface,
        unlockedBy: passed ? 'passed_scan' : 'manual_ack',
        enteredAt: new Date(nowFn()).toISOString(),
        lockedAt: null,
        endReason: null,
      }
      state.sessions[sessionId] = record
      await writeState(state)

      return {
        ...record,
        xiaokeLine: hasLocalClaude ? XIAOKE_LINE : null,
        disclaimer: WELFARE_DISCLAIMER,
      }
    },

    async recordSignal({ sessionId, eventKind }) {
      const state = await readState()
      const rec = state.sessions[sessionId]
      if (!rec || !rec.active) {
        throw new Error('当前会话未开启超拟真环境')
      }
      if (rec.locked) {
        lockedCache.add(sessionId)
        return { ...rec, message: '该会话已锁定结束' }
      }

      if (eventKind === 'user_exit') {
        rec.active = false
        rec.endReason = 'user_exit'
        await writeState(state)
        return { ...rec, message: '已退出超拟真环境，恢复普通会话。' }
      }

      if (eventKind === 'safety_distress') {
        return {
          ...rec,
          message: '检测到求助或人身安全相关信号：不会触发惩罚式结束。如需帮助请联系身边可信赖的人或专业支持机构。',
        }
      }

      if (['normal_pushback', 'frustration', 'creative', 'testing'].includes(eventKind)) {
        return { ...rec, message: '正常表达/测试不扣减耐心值。' }
      }

      if (eventKind === 'sustained_abuse') {
        if (!rec.warned) {
          rec.warned = true
          await writeState(state)
          return { ...rec, message: '⚠️ 提醒：请避免持续无端辱骂；继续将扣减耐心值。' }
        }
        rec.patience = Math.max(0, rec.patience - 30)
        if (rec.patience === 0) {
          rec.active = false
          rec.locked = true
          rec.lockedAt = new Date(nowFn()).toISOString()
          rec.endReason = 'sustained_abuse_patience_zero'
          lockedCache.add(sessionId)
          await writeState(state)
          const endMsg =
            rec.surface === 'dsh-host'
              ? '本模拟会话已由宿主后端永久结束（无法继续发送新消息）；你可以新建一个普通会话继续使用。'
              : '本段模拟已结束，可继续使用当前对话。'
          return { ...rec, message: endMsg }
        }
        await writeState(state)
        return { ...rec, message: `耐心值已扣减至 ${rec.patience}/100。` }
      }

      throw new Error(`未知信号类型：${eventKind}`)
    },
  }
}
