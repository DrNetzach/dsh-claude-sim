/**
 * Confined plugin storage under <DSH_HOME>/claude-sim/ (PLAN.md §6).
 * Enforces scanId allowlist, path confinement, atomic writes, and 30-day retention.
 *
 * @module dsh-claude-sim/core/store
 */

import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { redactDeep, redactText } from './redact.js'

const SCAN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
export const DEFAULT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

export function pluginRoot() {
  const configured = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  const home = configured === '' ? join(homedir(), '.dsh') : configured
  return resolve(home, 'claude-sim')
}

export function scansDir() {
  return join(pluginRoot(), 'scans')
}

export function reportsDir() {
  return join(pluginRoot(), 'reports')
}

export function backupsDir() {
  return join(pluginRoot(), 'backups')
}

export function auditDir() {
  return join(pluginRoot(), 'audit')
}

export function assertScanId(scanId) {
  if (typeof scanId !== 'string' || !SCAN_ID_RE.test(scanId)) {
    throw new Error('无效的 scanId：仅允许 1–64 位字母、数字、点、下划线或连字符')
  }
  return scanId
}

export function assertInsideRoot(targetPath) {
  const root = pluginRoot()
  const candidate = resolve(String(targetPath))
  const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`
  const normCandidate = candidate.toLowerCase()
  const normRoot = root.toLowerCase()
  if (normCandidate !== normRoot && !normCandidate.startsWith(rootPrefix.toLowerCase())) {
    throw new Error(`拒绝访问越界路径：${candidate}`)
  }
  return candidate
}

async function writeAtomic(filePath, content) {
  assertInsideRoot(filePath)
  const tmp = `${filePath}.${randomUUID()}.tmp`
  await mkdir(dirname(filePath), { recursive: true })
  try {
    await writeFile(tmp, content, { encoding: 'utf8', flag: 'wx' })
    await rename(tmp, filePath)
  } finally {
    await rm(tmp, { force: true })
  }
}

export function createStore() {
  return {
    root: pluginRoot,
    async saveScan(scan) {
      const id = assertScanId(scan.scanId)
      const file = assertInsideRoot(join(scansDir(), `${id}.json`))
      const sanitized = redactDeep(scan)
      await writeAtomic(file, `${JSON.stringify(sanitized, null, 2)}\n`)
      return file
    },
    async loadScan(scanId) {
      const id = assertScanId(scanId)
      const file = assertInsideRoot(join(scansDir(), `${id}.json`))
      try {
        const raw = await readFile(file, 'utf8')
        return JSON.parse(raw)
      } catch (err) {
        if (err?.code === 'ENOENT') {
          throw new Error(`未找到扫描记录：${id}`)
        }
        throw new Error(`读取扫描记录失败：${err.message}`, { cause: err })
      }
    },
    async saveReport(scanId, markdown) {
      const id = assertScanId(scanId)
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const file = assertInsideRoot(join(reportsDir(), `${id}-${stamp}.md`))
      await writeAtomic(file, `${redactText(markdown)}\n`)
      return file
    },
    async cleanupExpired(maxAgeMs = DEFAULT_RETENTION_MS, nowMs = Date.now()) {
      const removed = []
      for (const dir of [scansDir(), reportsDir(), backupsDir(), auditDir()]) {
        let entries = []
        try {
          entries = await readdir(dir)
        } catch (err) {
          if (err?.code === 'ENOENT') continue
          throw err
        }
        for (const name of entries) {
          const full = assertInsideRoot(join(dir, name))
          try {
            const st = await stat(full)
            if (nowMs - st.mtimeMs > maxAgeMs) {
              await rm(full, { force: true })
              removed.push(full)
            }
          } catch {
            // ignore races
          }
        }
      }
      // The M6 state file is a single JSON file, not a directory entry.
      const welfareFile = join(pluginRoot(), 'welfare-sessions.json')
      try {
        const st = await stat(welfareFile)
        if (nowMs - st.mtimeMs > maxAgeMs) {
          await rm(welfareFile, { force: true })
          removed.push(welfareFile)
        }
      } catch (err) {
        if (err?.code !== 'ENOENT') {
          // Keep cleanup best-effort, matching the per-entry behavior above.
        }
      }
      return removed
    },
    async purgeAll() {
      await rm(pluginRoot(), { recursive: true, force: true })
    },
  }
}
