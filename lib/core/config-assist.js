/**
 * M5 Controlled User-Level Claude Config Assistance (PLAN.md §6, R1).
 *
 * Strictly allowlisted fields in user-level settings.json:
 *   - env.HTTP_PROXY, env.HTTPS_PROXY (loopback / declared local endpoint only; no credentials)
 *   - env.ANTHROPIC_BASE_URL (empty/null to restore official, or HTTPS without credentials)
 *   - env.DISABLE_TELEMETRY, env.DISABLE_ERROR_REPORTING, env.DISABLE_BUG_COMMAND,
 *     env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC ("0" | "1" | null)
 *
 * Hard guarantees:
 *   - Never writes without trusted client confirmation (TRUSTED_CONFIRM_SYMBOL)
 *   - Disconnect-risk protection + offline recovery card before proxy/gateway writes
 *   - Atomic write + readback verification + single-use proposal + conflict-safe rollback
 *   - Rejects symlinks escaping configDir
 *
 * @module dsh-claude-sim/core/config-assist
 */

import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { redactText } from './redact.js'
import { assertInsideRoot } from './store.js'

export const TRUSTED_CONFIRM_SYMBOL = Symbol('dsh-claude-sim:trusted-config-confirm')

export function wrapTrustedConfirm(confirmed = true) {
  return { [TRUSTED_CONFIRM_SYMBOL]: true, confirmed: Boolean(confirmed) }
}

export function isTrustedConfirm(envelope) {
  return Boolean(envelope && typeof envelope === 'object' && envelope[TRUSTED_CONFIRM_SYMBOL] === true && envelope.confirmed === true)
}

const TELEMETRY_FIELDS = new Set([
  'env.DISABLE_TELEMETRY',
  'env.DISABLE_ERROR_REPORTING',
  'env.DISABLE_BUG_COMMAND',
  'env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
])

const PROXY_FIELDS = new Set(['env.HTTP_PROXY', 'env.HTTPS_PROXY'])
const GATEWAY_FIELD = 'env.ANTHROPIC_BASE_URL'

function sha256(str) {
  return createHash('sha256').update(str).digest('hex')
}

export function validateFieldAndValue(field, newValue, options = {}) {
  if (typeof field !== 'string') throw new Error('字段名必须是字符串')

  if (TELEMETRY_FIELDS.has(field)) {
    if (newValue === null || newValue === '0' || newValue === '1') {
      return newValue
    }
    throw new Error(`字段 ${field} 仅允许 "0"、"1" 或 null（删除）`)
  }

  if (PROXY_FIELDS.has(field)) {
    if (newValue === null || newValue === '') return null
    if (typeof newValue !== 'string') throw new Error(`${field} 必须是字符串或 null`)
    let u
    try {
      u = new URL(newValue.trim())
    } catch {
      throw new Error(`${field} 不是合法 URL`)
    }
    if (u.username || u.password) throw new Error(`拒绝在 ${field} 中嵌入凭据`)
    if (u.protocol !== 'http:') throw new Error(`${field} 仅允许 http:// 本地代理端点`)
    const host = u.hostname.toLowerCase()
    const allowedHosts = new Set(['127.0.0.1', 'localhost'])
    if (options.declaredLocalHost) allowedHosts.add(String(options.declaredLocalHost).toLowerCase())
    if (!allowedHosts.has(host)) {
      throw new Error(`拒绝未知远程代理主机：${host}`)
    }
    const port = Number(u.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`${field} 必须指定有效端口 (1–65535)`)
    }
    return `http://${host}:${port}`
  }

  if (field === GATEWAY_FIELD) {
    if (newValue === null || newValue === '') return null
    if (typeof newValue !== 'string') throw new Error(`${field} 必须是字符串或 null`)
    let u
    try {
      u = new URL(newValue.trim())
    } catch {
      throw new Error(`${field} 不是合法 URL`)
    }
    if (u.username || u.password) throw new Error(`拒绝在 ${field} 中嵌入凭据`)
    if (u.protocol !== 'https:') throw new Error(`${field} 仅允许 https:// 端点或空值（恢复官方）`)
    return u.toString().replace(/\/$/, '')
  }

  throw new Error(`拒绝修改白名单外字段：${field}`)
}

async function resolveSafeSettingsPath(configDir, defaultConfigDir) {
  const envDir = typeof process.env.CLAUDE_CONFIG_DIR === 'string' ? process.env.CLAUDE_CONFIG_DIR.trim() : ''
  const baseDir = resolve(configDir || defaultConfigDir || envDir || join(homedir(), '.claude'))
  const target = resolve(baseDir, 'settings.json')
  try {
    const st = await lstat(target)
    if (st.isSymbolicLink()) {
      const real = await realpath(target)
      const prefix = baseDir.endsWith(sep) ? baseDir : `${baseDir}${sep}`
      if (!real.toLowerCase().startsWith(prefix.toLowerCase())) {
        throw new Error('拒绝写入重解析到配置目录外的符号链接')
      }
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err
  }
  return { baseDir, settingsPath: target }
}

async function readSettingsSafe(settingsPath) {
  try {
    const raw = await readFile(settingsPath, 'utf8')
    const parsed = JSON.parse(raw)
    return { exists: true, raw, hash: sha256(raw), data: parsed }
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { exists: false, raw: '', hash: 'ENOENT', data: {} }
    }
    throw new Error(`读取 settings.json 失败：${err.message}`, { cause: err })
  }
}

async function writeAtomicJson(filePath, obj) {
  const tmp = `${filePath}.${randomUUID()}.tmp`
  await mkdir(dirname(filePath), { recursive: true })
  const content = `${JSON.stringify(obj, null, 2)}\n`
  try {
    await writeFile(tmp, content, { encoding: 'utf8', flag: 'wx' })
    await rename(tmp, filePath)
  } finally {
    await rm(tmp, { force: true })
  }
  return content
}

function getFieldValue(data, field) {
  const key = field.slice(4) // strip 'env.'
  if (!data?.env || typeof data.env !== 'object' || !(key in data.env)) {
    return { exists: false, value: undefined }
  }
  return { exists: true, value: data.env[key] }
}

function setFieldValue(data, field, value, hadEnv) {
  const key = field.slice(4)
  const next = structuredClone(data && typeof data === 'object' ? data : {})
  if (value === null) {
    if (next.env && typeof next.env === 'object') {
      delete next.env[key]
      if (!hadEnv && Object.keys(next.env).length === 0) {
        delete next.env
      }
    }
  } else {
    if (!next.env || typeof next.env !== 'object') next.env = {}
    next.env[key] = value
  }
  return next
}

function redactValForDisplay(v) {
  return redactText(String(v))
}

export function createConfigAssist({ store, defaultConfigDir, nowFn = () => Date.now(), writeJsonFn }) {
  const proposals = new Map()
  const writeJson = writeJsonFn ?? writeAtomicJson

  function backupsDir() {
    return assertInsideRoot(join(store.root(), 'backups'))
  }

  return {
    async proposeChange({ sessionId, field, newValue, configDir, currentSessionEnv = process.env, declaredLocalHost }) {
      const normalizedValue = validateFieldAndValue(field, newValue, { declaredLocalHost })
      const { baseDir, settingsPath } = await resolveSafeSettingsPath(configDir, defaultConfigDir)
      const current = await readSettingsSafe(settingsPath)
      const old = getFieldValue(current.data, field)
      const hadEnv = Boolean(current.data?.env && typeof current.data.env === 'object')

      const backupId = `bak-${randomUUID().slice(0, 8)}`
      const isNetworkField = PROXY_FIELDS.has(field) || field === GATEWAY_FIELD
      const activePathUsed = Boolean(
        currentSessionEnv?.HTTPS_PROXY || currentSessionEnv?.HTTP_PROXY || currentSessionEnv?.ANTHROPIC_BASE_URL,
      )
      const disconnectRisk = isNetworkField && activePathUsed
      const offlineRecoveryCard = disconnectRisk
        ? [
            '⚠️ 离线恢复卡（修改代理/网关前必读）',
            `- 备份编号：${backupId}`,
            `- 变更字段：${field}（文件：settings.json）`,
            `- 原值：${old.exists ? redactValForDisplay(old.value) : '（原先缺省）'}`,
            `- 恢复方式 1：执行 claude_rollback(backupId="${backupId}") 自动回滚；`,
            `- 恢复方式 2（若已断线）：手动打开 Claude 配置目录中的 settings.json，将 env.${field.slice(4)} 改回上述原值${old.exists ? '' : '（或删除该键）'}后重连。`,
          ].join('\n')
        : null

      const proposalId = `prop-${randomUUID().slice(0, 8)}`
      const nowMs = nowFn()
      const proposal = {
        proposalId,
        backupId,
        sessionId,
        field,
        oldValue: old.value,
        wasAbsent: !old.exists,
        hadEnv,
        newValue: normalizedValue,
        oldContentHash: current.hash,
        configDir: baseDir,
        disconnectRisk,
        requiresDisconnectAck: disconnectRisk,
        offlineRecoveryCard,
        expiresAtMs: nowMs + 5 * 60_000,
        used: false,
        cancelled: false,
      }
      proposals.set(proposalId, proposal)

      const redactedOld = old.exists ? redactValForDisplay(old.value) : null
      const redactedNew = normalizedValue === null ? null : redactValForDisplay(normalizedValue)
      return {
        proposalId,
        plannedBackupId: backupId,
        field,
        oldValue: redactedOld,
        wasAbsent: !old.exists,
        newValue: normalizedValue,
        disconnectRisk,
        requiresDisconnectAck: disconnectRisk,
        offlineRecoveryCard,
        diffPreview: `${field}: ${old.exists ? JSON.stringify(redactedOld) : '<缺省>'} -> ${redactedNew === null ? '<删除>' : JSON.stringify(redactedNew)}`,
      }
    },

    cancelSessionProposals(sessionId) {
      let count = 0
      for (const p of proposals.values()) {
        if (p.sessionId === sessionId && !p.used && !p.cancelled) {
          p.cancelled = true
          count += 1
        }
      }
      return { cancelledCount: count }
    },

    async applyProposal({ proposalId, sessionId, trustedConfirm, disconnectConfirmed = false, configDir }) {
      if (!isTrustedConfirm(trustedConfirm)) {
        throw new Error('拒绝写入：缺少可信客户端确认（禁止模型自我批准）')
      }
      const p = proposals.get(proposalId)
      if (!p) throw new Error(`未找到配置提案：${proposalId}`)
      if (p.sessionId !== sessionId) throw new Error('拒绝跨会话执行配置提案')
      if (p.cancelled) throw new Error('该配置提案已被用户取消（不动手）')
      if (p.used) throw new Error('该配置提案已使用，禁止重放')
      if (nowFn() >= p.expiresAtMs) throw new Error('该配置提案已过期，请重新发起确认')
      if (p.requiresDisconnectAck && !disconnectConfirmed) {
        throw new Error('检测到可能断线风险：必须由用户明确确认「可能断线」后才能写入')
      }

      if (configDir !== undefined && configDir !== null) {
        if (resolve(configDir).toLowerCase() !== p.configDir.toLowerCase()) {
          throw new Error('拒绝重定向配置目录：apply 目录与提案记录的目录不一致')
        }
      }

      const { settingsPath } = await resolveSafeSettingsPath(p.configDir)
      const latest = await readSettingsSafe(settingsPath)
      if (latest.hash !== p.oldContentHash) {
        throw new Error('写前检查失败：目标配置文件已被外部修改，已中止写入')
      }

      // B3: Write backup BEFORE mutating settings.json
      const backupId = p.backupId
      const backupFile = assertInsideRoot(join(backupsDir(), `${backupId}.json`))
      const preBackupRecord = {
        backupId,
        proposalId: p.proposalId,
        sessionId,
        field: p.field,
        oldValue: p.oldValue ?? null,
        oldContentHash: p.oldContentHash,
        wasAbsent: p.wasAbsent,
        hadEnv: p.hadEnv,
        newValue: p.newValue,
        afterWriteHash: null,
        status: 'pending_write',
        configDir: p.configDir,
        createdAt: new Date(nowFn()).toISOString(),
      }
      await writeJson(backupFile, preBackupRecord, { kind: 'backup-pre', backupId })

      p.used = true
      const updatedObj = setFieldValue(latest.data, p.field, p.newValue, p.hadEnv)
      const writtenContent = await writeJson(settingsPath, updatedObj, { kind: 'settings', backupId })
      const readback = await readSettingsSafe(settingsPath)
      const readbackField = getFieldValue(readback.data, p.field)
      const verified = p.newValue === null ? !readbackField.exists : readbackField.value === p.newValue
      if (!verified) {
        throw new Error('写后读回校验失败')
      }

      const finalBackupRecord = {
        ...preBackupRecord,
        afterWriteHash: sha256(writtenContent),
        status: 'applied',
      }
      await writeJson(backupFile, finalBackupRecord, { kind: 'backup-post', backupId })

      const redactedOld = p.wasAbsent ? null : redactValForDisplay(p.oldValue)
      const redactedNew = p.newValue === null ? null : redactValForDisplay(p.newValue)
      return {
        applied: true,
        backupId,
        field: p.field,
        readbackVerified: true,
        diff: `${p.field}: ${p.wasAbsent ? '<缺省>' : JSON.stringify(redactedOld)} -> ${redactedNew === null ? '<删除>' : JSON.stringify(redactedNew)}`,
      }
    },

    async rollbackBackup({ backupId, sessionId, trustedConfirm, configDir }) {
      if (!isTrustedConfirm(trustedConfirm)) {
        throw new Error('拒绝回滚：缺少可信客户端确认')
      }
      const backupFile = assertInsideRoot(join(backupsDir(), `${backupId}.json`))
      const backup = JSON.parse(await readFile(backupFile, 'utf8'))
      if (backup.sessionId !== sessionId) {
        throw new Error('拒绝跨会话执行回滚')
      }
      if (configDir !== undefined && configDir !== null && backup.configDir) {
        if (resolve(configDir).toLowerCase() !== resolve(backup.configDir).toLowerCase()) {
          throw new Error('拒绝重定向配置目录：rollback 目录与备份记录的目录不一致')
        }
      }

      const { settingsPath } = await resolveSafeSettingsPath(backup.configDir, defaultConfigDir)
      const current = await readSettingsSafe(settingsPath)
      if (backup.afterWriteHash) {
        if (current.hash !== backup.afterWriteHash) {
          return {
            status: 'conflict',
            preservedUserValue: true,
            reason: '检测到写入后用户又修改了配置文件，回滚已停在冲突状态并保留用户新值',
          }
        }
      } else {
        if (current.hash === backup.oldContentHash) {
          return {
            status: 'rolled_back',
            backupId,
            field: backup.field,
            restoredValue: backup.wasAbsent ? null : redactValForDisplay(backup.oldValue),
            incompleteBackupRecovered: true,
          }
        }
        const curField = getFieldValue(current.data, backup.field)
        const matchesNew = backup.newValue === null ? !curField.exists : curField.value === backup.newValue
        if (!matchesNew) {
          return {
            status: 'conflict',
            preservedUserValue: true,
            reason: '备份缺少写后哈希且当前字段值与预期写入值不符，为保护用户新值已停在冲突状态',
          }
        }
      }

      const restoredObj = setFieldValue(
        current.data,
        backup.field,
        backup.wasAbsent ? null : backup.oldValue,
        backup.hadEnv,
      )
      await writeJson(settingsPath, restoredObj, { kind: 'rollback', backupId })
      return {
        status: 'rolled_back',
        backupId,
        field: backup.field,
        restoredValue: backup.wasAbsent ? null : redactValForDisplay(backup.oldValue),
        ...(backup.afterWriteHash ? {} : { incompleteBackupRecovered: true }),
      }
    },
  }
}
