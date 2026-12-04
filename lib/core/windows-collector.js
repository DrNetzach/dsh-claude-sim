/**
 * Read-only Windows environment collector for M2.3 (PLAN.md §4.4, §4.4.1, §4.5, §6).
 * Never writes any Claude config, registry, firewall, Clash, or network layer.
 *
 * @module dsh-claude-sim/core/windows-collector
 */

import { execFile as execFileCb } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lookup as dnsLookup } from 'node:dns/promises'
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import { homedir, networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { TTL_MS } from './catalog.js'
import { checkN4Comparability } from './evaluator.js'
import { createScanSalt, egressTag, hostSummary } from './redact.js'

export const WININET_REG_PATH = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
export const REAL_CLAUDE_PROCESS_SCOPES = new Set(['claude-process', 'claude-proxy-log'])

const execFileAsync = promisify(execFileCb)
const gbkDecoder = new TextDecoder('gbk')

function decodeWinOutput(buf) {
  if (!buf) return ''
  if (typeof buf === 'string') return buf
  const utf8 = Buffer.from(buf).toString('utf8')
  if (!utf8.includes('\uFFFD')) return utf8
  try {
    return gbkDecoder.decode(buf)
  } catch {
    return utf8
  }
}

async function defaultRunCmd(file, args, timeoutMs = 4000) {
  try {
    const { stdout, stderr } = await execFileAsync(file, args, {
      encoding: 'buffer',
      timeout: timeoutMs,
      windowsHide: true,
    })
    return {
      ok: true,
      code: 0,
      stdout: decodeWinOutput(stdout).trim(),
      stderr: decodeWinOutput(stderr).trim(),
    }
  } catch (err) {
    return {
      ok: false,
      code: typeof err?.code === 'number' ? err.code : -1,
      errCode: typeof err?.code === 'string' ? err.code : undefined,
      stdout: decodeWinOutput(err?.stdout).trim(),
      stderr: decodeWinOutput(err?.stderr).trim(),
      message: err?.message || String(err),
    }
  }
}

function parseProxyUrl(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return null
  try {
    const u = new URL(raw.trim())
    const isLoopback = ['127.0.0.1', 'localhost', '::1'].includes(u.hostname.toLowerCase())
    return {
      valid: true,
      protocol: u.protocol,
      isLoopback,
      hasAuth: Boolean(u.username || u.password),
      url: u,
    }
  } catch {
    return { valid: false, protocol: 'unknown', isLoopback: false, hasAuth: false, url: null }
  }
}

/**
 * Probe a target host's /cdn-cgi/trace over optional HTTP CONNECT proxy or direct HTTPS.
 * Strictly follow: false (never attributes redirect target egress to original host).
 */
export async function defaultProbeTrace(host, options = {}) {
  const timeoutMs = options.timeoutMs ?? 6000
  const proxyRaw = options.proxyUrl ?? (process.env.HTTPS_PROXY || process.env.HTTP_PROXY || '')
  const parsedProxy = parseProxyUrl(proxyRaw)
  const useProxy = Boolean(parsedProxy?.valid && (parsedProxy.protocol === 'http:' || parsedProxy.protocol === 'https:'))

  const parseResponse = (statusCode, headers, body, viaProxy) => {
    const location = headers?.location ? String(headers.location) : null
    if (statusCode >= 300 && statusCode < 400 && location) {
      let redirectHost = 'invalid'
      try {
        redirectHost = new URL(location, `https://${host}`).hostname
      } catch {
        // ignore
      }
      return {
        ok: false,
        connected: true,
        viaProxy,
        statusCode,
        redirectHost,
        reason: `目标发生 ${statusCode} 跳转到 ${redirectHost}，不能归为原目标出口`,
      }
    }

    if (statusCode !== 200) {
      return {
        ok: false,
        connected: true,
        viaProxy,
        statusCode,
        reason: `目标返回 HTTP ${statusCode}，未提供有效 trace 出口回显`,
      }
    }

    const kv = Object.fromEntries(
      String(body || '')
        .split(/\r?\n/)
        .map((line) => line.split('='))
        .filter((parts) => parts.length === 2),
    )

    if (kv.h !== host) {
      return {
        ok: false,
        connected: true,
        viaProxy,
        statusCode,
        reason: `trace 响应归属校验失败（h=${kv.h || '缺失'}，预期 ${host}）`,
      }
    }

    const tag = egressTag(kv.ip, options.salt)
    if (!tag) {
      return {
        ok: false,
        connected: true,
        viaProxy,
        statusCode,
        reason: 'trace 响应缺少有效出口 IP',
      }
    }

    return {
      ok: true,
      connected: true,
      viaProxy,
      statusCode,
      egress: tag,
      loc: kv.loc || null,
    }
  }

  if (useProxy && parsedProxy?.url) {
    return new Promise((resolve) => {
      let settled = false
      const done = (res) => {
        if (settled) return
        settled = true
        resolve(res)
      }

      const proxyMod = parsedProxy.protocol === 'https:' ? https : http
      const connectReq = proxyMod.request({
        host: parsedProxy.url.hostname,
        port: parsedProxy.url.port || (parsedProxy.protocol === 'https:' ? 443 : 80),
        method: 'CONNECT',
        path: `${host}:443`,
        timeout: timeoutMs,
      })

      connectReq.on('connect', (res, rawSocket) => {
        if (res.statusCode !== 200) {
          rawSocket.destroy()
          return done({ ok: false, connected: false, viaProxy: true, reason: `代理 CONNECT 返回 ${res.statusCode}` })
        }

        const req = https.request(
          {
            host,
            port: 443,
            path: '/cdn-cgi/trace',
            method: 'GET',
            agent: false,
            timeout: timeoutMs,
            createConnection: () => tls.connect({ socket: rawSocket, servername: host, ALPNProtocols: ['http/1.1'] }),
            headers: {
              'User-Agent': 'dsh-claude-sim/0.1',
              'Accept-Encoding': 'identity',
              Connection: 'close',
            },
          },
          (resp) => {
            let body = ''
            resp.setEncoding('utf8')
            resp.on('data', (chunk) => {
              if (body.length < 16384) body += chunk
            })
            resp.on('end', () => {
              rawSocket.destroy()
              done(parseResponse(resp.statusCode || 0, resp.headers, body, true))
            })
          },
        )

        req.on('timeout', () => {
          req.destroy()
          rawSocket.destroy()
          done({ ok: false, connected: false, viaProxy: true, reason: '探测请求超时' })
        })
        req.on('error', (err) => {
          rawSocket.destroy()
          done({ ok: false, connected: false, viaProxy: true, reason: `探测失败：${err.code || err.message}` })
        })
        req.end()
      })

      connectReq.on('timeout', () => {
        connectReq.destroy()
        done({ ok: false, connected: false, viaProxy: true, reason: '代理连接超时' })
      })
      connectReq.on('error', (err) => {
        done({ ok: false, connected: false, viaProxy: true, reason: `代理连接失败：${err.code || err.message}` })
      })
      connectReq.end()
    })
  }

  // Direct HTTPS probe (no proxy)
  return new Promise((resolve) => {
    let settled = false
    const done = (res) => {
      if (settled) return
      settled = true
      resolve(res)
    }

    const req = https.request(
      {
        host,
        port: 443,
        path: '/cdn-cgi/trace',
        method: 'GET',
        family: options.family,
        timeout: timeoutMs,
        headers: {
          'User-Agent': 'dsh-claude-sim/0.1',
          'Accept-Encoding': 'identity',
          Connection: 'close',
        },
      },
      (resp) => {
        let body = ''
        resp.setEncoding('utf8')
        resp.on('data', (chunk) => {
          if (body.length < 16384) body += chunk
        })
        resp.on('end', () => {
          done(parseResponse(resp.statusCode || 0, resp.headers, body, false))
        })
      },
    )

    req.on('timeout', () => {
      req.destroy()
      done({ ok: false, connected: false, viaProxy: false, reason: '直连探测超时' })
    })
    req.on('error', (err) => {
      done({ ok: false, connected: false, viaProxy: false, reason: `直连探测失败：${err.code || err.message}` })
    })
    req.end()
  })
}

function normalizeArray(val) {
  if (Array.isArray(val)) return val
  if (val && typeof val === 'object') return [val]
  return []
}

function parsePowerShellJson(stdout) {
  const raw = String(stdout || '').trim()
  if (!raw) return null
  const idx = raw.indexOf('{')
  const jsonText = idx >= 0 ? raw.slice(idx) : raw
  try {
    return JSON.parse(jsonText)
  } catch {
    return null
  }
}

function isLoopbackAddress(addr) {
  const s = String(addr || '').trim().toLowerCase()
  return s === '127.0.0.1' || s === '::1' || s.startsWith('127.')
}

function buildClaudeProcessQueryScript() {
  return [
    "$ProgressPreference = 'SilentlyContinue'",
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "$excludeRe = 'dsh-claude-sim|Claude-Simulator|mcp[\\\\/]server\\.js|test[\\\\/](verify|dsh-entry|run-all)'",
    "$procs = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {",
    "  $n = [string]$_.Name",
    "  $cmd = [string]$_.CommandLine",
    "  if ($cmd -and ($cmd -match $excludeRe)) { return $false }",
    "  ($n -match '^claude(\\.exe)?$') -or ($n -match '^node(\\.exe)?$' -and $cmd -match '(@anthropic-ai[\\\\/])?claude-code|claude(\\.exe|\\.cmd|\\.js)?')",
    "} | Select-Object ProcessId, Name)",
    "$pids = @($procs | ForEach-Object { [int]$_.ProcessId })",
    "$conns = @()",
    "if ($pids.Count -gt 0) {",
    "  $conns = @(Get-NetTCPConnection -State Established,SynSent,CloseWait -ErrorAction SilentlyContinue | Where-Object {",
    "    $pids -contains [int]$_.OwningProcess",
    "  } | Select-Object OwningProcess, LocalAddress, LocalPort, RemoteAddress, RemotePort, State)",
    "}",
    "@{ processes = $procs; connections = $conns } | ConvertTo-Json -Depth 4 -Compress",
  ].join('\n')
}

async function correlateProxyLogRecord({ host, pids, connections, env, readFileFn, readProxyLog, nowMs }) {
  if (typeof readProxyLog === 'function') {
    return readProxyLog({ host, pids, connections, env, nowMs })
  }
  const logPath = typeof env?.CLAUDE_SIM_PROXY_LOG_PATH === 'string' ? env.CLAUDE_SIM_PROXY_LOG_PATH.trim() : ''
  if (!logPath) return null

  let raw
  try {
    raw = await readFileFn(logPath)
  } catch {
    return null
  }

  const pidSet = new Set(pids)
  const localPorts = new Set(connections.map((c) => Number(c.LocalPort)).filter((p) => Number.isInteger(p) && p > 0))
  const lines = String(raw || '').split(/\r?\n/).filter((l) => l.trim().length > 0)

  for (let i = lines.length - 1; i >= 0 && i >= lines.length - 200; i -= 1) {
    let entry
    try {
      entry = JSON.parse(lines[i])
    } catch {
      continue
    }
    if (!entry || entry.host !== host || entry.egressVerified !== true || !entry.egressIp) continue
    if (entry.observedAt) {
      const obsMs = Date.parse(entry.observedAt)
      if (!Number.isFinite(obsMs) || nowMs - obsMs > TTL_MS.A || obsMs - nowMs > 60_000) continue
    }
    if (entry.pid !== undefined && !pidSet.has(Number(entry.pid))) continue
    if (entry.localPort !== undefined && !localPorts.has(Number(entry.localPort))) continue
    return entry
  }
  return null
}

/**
 * Default read-only Windows N3 collector using Win32_Process + Get-NetTCPConnection
 * and optional opt-in proxy log correlation (`CLAUDE_SIM_PROXY_LOG_PATH` or `deps.readProxyLog`).
 * Never uses plugin-probe as N3 egress and never exposes raw IP addresses.
 */
export function createDefaultClaudeProcessEgressCollector(deps = {}) {
  const runCmd = deps.runCmd ?? defaultRunCmd
  const readFileFn = deps.readFileFn ?? ((p) => readFile(p, 'utf8'))
  const readProxyLog = deps.readProxyLog ?? null
  const resolveHost = deps.resolveHost ?? ((h) => dnsLookup(h, { all: true }))
  const baseEnv = deps.env ?? process.env
  const platform = deps.platform ?? process.platform
  const nowFn = deps.nowFn ?? (() => Date.now())

  return async function defaultCollectClaudeProcessEgress({ host, env = baseEnv, salt } = {}) {
    if (platform !== 'win32' && !deps.runCmd) {
      return {
        ok: false,
        processScope: 'claude-process',
        egressVerified: false,
        partialFacts: [],
        reason: '非 Windows 平台，未执行 Windows 进程与连接只读采集',
      }
    }

    const encoded = Buffer.from(buildClaudeProcessQueryScript(), 'utf16le').toString('base64')
    const res = await runCmd(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      6000,
    )

    if (!res.ok) {
      return {
        ok: false,
        processScope: 'claude-process',
        egressVerified: false,
        partialFacts: [],
        reason: `Windows 进程/连接只读查询失败(${res.errCode || res.code})，未关联真实 Claude 进程出口`,
      }
    }

    const parsed = parsePowerShellJson(res.stdout)
    if (!parsed || typeof parsed !== 'object') {
      return {
        ok: false,
        processScope: 'claude-process',
        egressVerified: false,
        partialFacts: [],
        reason: 'Windows 进程/连接输出解析失败，未关联真实 Claude 进程出口',
      }
    }

    const processes = normalizeArray(parsed.processes).filter((p) => Number.isInteger(Number(p?.ProcessId)))
    const pids = processes.map((p) => Number(p.ProcessId))
    const pidSet = new Set(pids)
    const connections = normalizeArray(parsed.connections).filter((c) => pidSet.has(Number(c?.OwningProcess)))

    if (processes.length === 0) {
      return {
        ok: false,
        processScope: 'claude-process',
        egressVerified: false,
        partialFacts: [{ grade: 'A', text: 'Windows 进程只读查询未发现运行中的 Claude 进程' }],
        reason: '未检测到运行中的真实 Claude 进程，N3 保持未取得',
      }
    }

    const loopbackConns = connections.filter((c) => isLoopbackAddress(c.RemoteAddress))
    const external443Conns = connections.filter(
      (c) => Number(c.RemotePort) === 443 && !isLoopbackAddress(c.RemoteAddress),
    )

    let target443Count = 0
    if (external443Conns.length > 0 && typeof resolveHost === 'function') {
      try {
        const resolved = await resolveHost(host)
        const targetIps = new Set(normalizeArray(resolved).map((r) => String(r?.address || '').trim()).filter(Boolean))
        target443Count = external443Conns.filter((c) => targetIps.has(String(c.RemoteAddress || '').trim())).length
      } catch {
        target443Count = 0
      }
    }

    const procNames = [...new Set(processes.map((p) => String(p.Name || 'claude')).filter(Boolean))].slice(0, 4)
    const partialFacts = [
      {
        grade: 'A',
        text: `检测到 ${processes.length} 个真实 Claude 进程（${procNames.join(', ')}），TCP 活跃连接 ${connections.length} 条（本地代理环回 ${loopbackConns.length} 条，外部 443 连接 ${external443Conns.length} 条${target443Count > 0 ? `，匹配目标解析 ${target443Count} 条` : ''}）`,
      },
    ]

    if (connections.length > 0) {
      const logEntry = await correlateProxyLogRecord({
        host,
        pids,
        connections,
        env,
        readFileFn,
        readProxyLog,
        nowMs: nowFn(),
      })
      if (logEntry) {
        const tag = egressTag(logEntry.egressIp, salt)
        if (tag) {
          const comparableProps =
            logEntry.comparable === true &&
            typeof logEntry.comparabilityEvidence === 'string' &&
            logEntry.comparabilityEvidence.trim().length > 0
              ? { comparable: true, comparabilityEvidence: logEntry.comparabilityEvidence.trim() }
              : {}
          return {
            ok: true,
            processScope: 'claude-proxy-log',
            egress: tag,
            egressVerified: true,
            viaProxy: logEntry.viaProxy !== false,
            loc: logEntry.loc || null,
            directBypassConfirmed: Boolean(logEntry.directBypassConfirmed),
            directBypassObserved: target443Count > 0,
            target443Count,
            ...comparableProps,
            partialFacts,
          }
        }
      }
    }

    return {
      ok: false,
      processScope: 'claude-process',
      egressVerified: false,
      directBypassObserved: target443Count > 0,
      target443Count,
      partialFacts,
      reason:
        connections.length > 0
          ? `已检测到真实 Claude 进程及 ${connections.length} 条 TCP 连接，但缺少可关联的只读代理出口日志，目标所见出口仍未证实（不以本地连接或插件探测冒充 N3）`
          : '已检测到真实 Claude 进程，但当前无活跃 TCP 连接，未观察到 api.anthropic.com 出口',
    }
  }
}

export function createWindowsCollector(deps = {}) {
  const runCmd = deps.runCmd ?? defaultRunCmd
  const probeTrace = deps.probeTrace ?? defaultProbeTrace
  const readFileFn = deps.readFile ?? ((p) => readFile(p, 'utf8'))
  const env = deps.env ?? process.env
  const getNetIfaces = deps.networkInterfaces ?? networkInterfaces
  const home = deps.homedir ?? homedir()
  const nowFn = deps.nowFn ?? (() => Date.now())
  const collectClaudeProcessEgress =
    'collectClaudeProcessEgress' in deps
      ? deps.collectClaudeProcessEgress
      : deps.runProcessCmd
        ? createDefaultClaudeProcessEgressCollector({
            runCmd: deps.runProcessCmd,
            readFileFn,
            readProxyLog: deps.readProxyLog,
            resolveHost: deps.resolveHost,
            env,
            platform: deps.platform,
            nowFn,
          })
        : !deps.runCmd
          ? createDefaultClaudeProcessEgressCollector({
              runCmd: defaultRunCmd,
              readFileFn,
              readProxyLog: deps.readProxyLog,
              resolveHost: deps.resolveHost,
              env,
              platform: deps.platform,
              nowFn,
            })
          : null

  async function computeEnvFingerprint() {
    const ifaces = getNetIfaces()
    const ifaceTypes = Object.entries(ifaces)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, list]) => {
        const families = [...new Set((list || []).filter((x) => !x.internal).map((x) => x.family))].sort()
        return `${name}:${families.join(',')}`
      })
    const proxySig = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']
      .map((k) => {
        const p = parseProxyUrl(env[k])
        return `${k}=${p?.valid ? (p.isLoopback ? 'loopback' : 'non-loopback') : 'none'}`
      })
      .join(';')

    const payload = JSON.stringify({
      hostTag: hostSummary().hostTag,
      ifaceTypes,
      proxySig,
    })
    return `env-${createHash('sha256').update(payload).digest('hex').slice(0, 12)}`
  }

  async function collectN6Proxy(observedAt, expiresAt, envFingerprint) {
    const envSummary = {}
    for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY']) {
      if (k === 'NO_PROXY') {
        envSummary.NO_PROXY = Boolean(env.NO_PROXY)
      } else {
        const p = parseProxyUrl(env[k])
        envSummary[k] = p ? (p.valid ? (p.isLoopback ? 'loopback' : 'configured') : 'invalid') : 'unset'
      }
    }

    const hasAnyProxyEnv = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'].some((k) => envSummary[k] !== 'unset')

    let winInet = 'unqueried'
    let regQueried = false
    let regOk = false
    let regHasProxy = false
    let regErrReason = ''

    if (process.platform === 'win32' || deps.runCmd) {
      regQueried = true
      const reg = await runCmd('reg.exe', ['query', WININET_REG_PATH])
      if (reg.ok) {
        regOk = true
        const enabled = /ProxyEnable\s+REG_DWORD\s+0x1/i.test(reg.stdout)
        const hasServer = /ProxyServer\s+REG_SZ\s+\S+/i.test(reg.stdout)
        const hasPac = /AutoConfigURL\s+REG_SZ\s+\S+/i.test(reg.stdout)
        regHasProxy = enabled || hasServer || hasPac
        winInet = regHasProxy
          ? `ProxyEnable=${enabled ? 1 : 0}, ProxyServer=${hasServer}, AutoConfig=${hasPac}`
          : '未观察到系统代理(ProxyEnable=0)'
      } else {
        regErrReason = `${reg.errCode || reg.code}`
        winInet = `查询失败(${regErrReason})`
      }
    }

    if (!hasAnyProxyEnv && !regOk) {
      return {
        checkId: 'N6',
        status: 'unobtained',
        grade: null,
        reason: regQueried
          ? `未检测到代理环境变量，且 WinINET 注册表查询失败(${regErrReason})`
          : '未检测到代理环境变量，且未查询系统代理配置',
        partialFacts: [{ grade: 'A', text: '环境变量未观察到 HTTP_PROXY / HTTPS_PROXY / ALL_PROXY' }],
      }
    }

    const summary =
      !hasAnyProxyEnv && regOk && !regHasProxy
        ? `未观察到代理配置（环境变量均未设置；WinINET：${winInet}）；配置存在不证明实际走向`
        : `环境变量(HTTPS_PROXY=${envSummary.HTTPS_PROXY}, HTTP_PROXY=${envSummary.HTTP_PROXY})；WinINET(${winInet})；配置存在不证明实际走向`

    return {
      checkId: 'N6',
      status: 'obtained',
      grade: 'A',
      direct: true,
      observedAt,
      expiresAt,
      envFingerprint,
      processScope: 'host',
      summary,
    }
  }

  async function collectN7Clock(observedAt, expiresAt, envFingerprint) {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'unknown'
    const offsetMin = -new Date(nowFn()).getTimezoneOffset()
    const offsetStr = `UTC${offsetMin >= 0 ? '+' : ''}${offsetMin / 60}`

    let w32tmState = '未查询'
    if (process.platform === 'win32' || deps.runCmd) {
      const res = await runCmd('w32tm', ['/query', '/status'])
      if (res.ok) {
        w32tmState = 'W32Time 运行中'
      } else if (/0x80070426/i.test(`${res.stdout} ${res.stderr} ${res.message}`)) {
        w32tmState = 'W32Time 服务未运行(0x80070426)'
      } else {
        w32tmState = `W32Time 查询返回(${res.code})`
      }
    }

    return {
      checkId: 'N7',
      status: 'obtained',
      grade: 'A',
      direct: true,
      observedAt,
      expiresAt,
      envFingerprint,
      processScope: 'host',
      summary: `系统时区 ${tz} (${offsetStr})；${w32tmState}`,
    }
  }

  async function collectN8N9ClaudeConfig(observedAt, expiresAt, envFingerprint) {
    const customDir = typeof env.CLAUDE_CONFIG_DIR === 'string' ? env.CLAUDE_CONFIG_DIR.trim() : ''
    const claudeDir = customDir || join(home, '.claude')
    const settingsPath = join(claudeDir, 'settings.json')
    let raw
    try {
      raw = await readFileFn(settingsPath)
    } catch (err) {
      if (err?.code === 'ENOENT') {
        const reason = '用户级 Claude 配置文件不存在（仅能证明不存在，无法确认遥测与覆盖行为）'
        const pathLabel = customDir ? '<CLAUDE_CONFIG_DIR>/settings.json 不存在' : '~/.claude/settings.json 不存在'
        return {
          N8: { checkId: 'N8', status: 'unobtained', grade: null, reason, partialFacts: [{ grade: 'A', text: pathLabel }] },
          N9: { checkId: 'N9', status: 'unobtained', grade: null, reason, partialFacts: [{ grade: 'A', text: pathLabel }] },
        }
      }
      if (err?.code === 'EACCES' || err?.code === 'EPERM') {
        const reason = '读取用户级 Claude 配置权限不足'
        return {
          N8: { checkId: 'N8', status: 'unobtained', grade: null, reason },
          N9: { checkId: 'N9', status: 'unobtained', grade: null, reason },
        }
      }
      const reason = `读取用户级 Claude 配置失败：${err.message}`
      return {
        N8: { checkId: 'N8', status: 'unobtained', grade: null, reason },
        N9: { checkId: 'N9', status: 'unobtained', grade: null, reason },
      }
    }

    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      const reason = '用户级 Claude 配置文件 JSON 解析失败'
      return {
        N8: { checkId: 'N8', status: 'unobtained', grade: null, reason },
        N9: { checkId: 'N9', status: 'unobtained', grade: null, reason },
      }
    }

    const envObj = parsed?.env && typeof parsed.env === 'object' ? parsed.env : {}
    const telemetryKeys = [
      'DISABLE_TELEMETRY',
      'DISABLE_ERROR_REPORTING',
      'DISABLE_BUG_COMMAND',
      'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
    ]
    const explicitTelemetry = telemetryKeys.filter((k) => envObj[k] !== undefined)

    const n8 =
      explicitTelemetry.length > 0
        ? {
            checkId: 'N8',
            status: 'obtained',
            grade: 'A',
            direct: true,
            observedAt,
            expiresAt,
            envFingerprint,
            processScope: 'host',
            summary: `已显式设置遥测项：${explicitTelemetry.map((k) => `${k}=${String(envObj[k])}`).join(', ')}`,
          }
        : {
            checkId: 'N8',
            status: 'unobtained',
            grade: null,
            reason: '配置文件存在但遥测字段缺省，有效行为无依据',
          }

    const hasBaseUrl = typeof envObj.ANTHROPIC_BASE_URL === 'string' && envObj.ANTHROPIC_BASE_URL.trim() !== ''
    const hasModelOverride = Boolean(
      envObj.ANTHROPIC_MODEL || envObj.ANTHROPIC_SMALL_FAST_MODEL || parsed?.model,
    )
    const hasApiKeyHelper = Boolean(parsed?.apiKeyHelper)
    const n9 = {
      checkId: 'N9',
      status: 'obtained',
      grade: 'A',
      direct: true,
      observedAt,
      expiresAt,
      envFingerprint,
      processScope: 'host',
      summary: `用户级配置覆盖状态：ANTHROPIC_BASE_URL=${hasBaseUrl ? '已设置(已脱敏)' : '未设置'}，模型覆盖=${hasModelOverride}，apiKeyHelper=${hasApiKeyHelper}`,
    }

    return { N8: n8, N9: n9 }
  }

  return {
    getEnvFingerprint: computeEnvFingerprint,

    async collect({ mode = 'full', expectedProxyDeclared = false } = {}) {
      const nowMs = nowFn()
      const observedAt = new Date(nowMs).toISOString()
      const expiresAt = new Date(nowMs + TTL_MS.A).toISOString()
      const envFingerprint = await computeEnvFingerprint()
      const scanSalt = createScanSalt()

      const items = {}
      const findings = []

      // N1, N2, N3 (probeTrace + optional real Claude process collector)
      const [r1, r2, r3, r3Proc] = await Promise.all([
        probeTrace('claude.ai', { env, salt: scanSalt }),
        probeTrace('claude.com', { env, salt: scanSalt }),
        probeTrace('api.anthropic.com', { env, salt: scanSalt }),
        collectClaudeProcessEgress
          ? collectClaudeProcessEgress({ host: 'api.anthropic.com', env, salt: scanSalt })
          : Promise.resolve(null),
      ])

      const toTerminalDomainItem = (id, host, res) => {
        if (res.ok && res.egress) {
          return {
            checkId: id,
            status: 'obtained',
            grade: 'A',
            direct: true,
            observedAt,
            expiresAt,
            envFingerprint,
            processScope: 'host',
            addressFamily: res.egress.family,
            egressKey: res.egress.egressKey,
            egressTag: res.egress.masked,
            viaProxy: Boolean(res.viaProxy),
            summary: `${host} 出口 ${res.egress.masked}${res.loc ? ` (${res.loc})` : ''}`,
          }
        }
        return {
          checkId: id,
          status: 'unobtained',
          grade: null,
          reason: res.reason || `${host} 未取得有效出口`,
          ...(res.connected ? { partialFacts: [{ grade: 'A', text: `已观察到发往 ${host} 的连接（探测进程）` }] } : {}),
        }
      }

      items.N1 = toTerminalDomainItem('N1', 'claude.ai', r1)
      items.N2 = toTerminalDomainItem('N2', 'claude.com', r2)

      const recordDirectObservedP1 = (proc) => {
        if (!expectedProxyDeclared || proc?.directBypassObserved !== true || proc?.directBypassConfirmed === true) return
        findings.push({
          id: 'F-P1-DIRECT-OBSERVED',
          dedupKey: 'conn:direct-target-observed:api.anthropic.com',
          severity: 'P1',
          reviewStatus: 'pending_review',
          grade: 'A',
          confidence: 'medium',
          partialFactBasis: true,
          relatedCheckIds: ['N3'],
          title: '观察到真实 Claude 进程直连目标端口，需代理日志复核',
          detail: '真实 Claude 进程存在发往 api.anthropic.com 解析地址的 443 连接；当前仅有 TCP 五元组，缺少 SNI/可关联代理日志，不能确证目标流量已直连外发，故标 P1 待复核。',
        })
      }

      // N3: A-grade egress MUST correlate to a real Claude process or proxy log (never plugin-probe alone)
      if (r3Proc && r3Proc.ok && r3Proc.egress && REAL_CLAUDE_PROCESS_SCOPES.has(r3Proc.processScope)) {
        const procComparableProps =
          r3Proc.comparable === true &&
          typeof r3Proc.comparabilityEvidence === 'string' &&
          r3Proc.comparabilityEvidence.trim().length > 0
            ? { comparable: true, comparabilityEvidence: r3Proc.comparabilityEvidence.trim() }
            : r3Proc.comparable === false
              ? { comparable: false }
              : {}
        items.N3 = {
          checkId: 'N3',
          status: 'obtained',
          grade: 'A',
          direct: true,
          observedAt,
          expiresAt,
          envFingerprint,
          processScope: r3Proc.processScope,
          addressFamily: r3Proc.egress.family,
          egressKey: r3Proc.egress.egressKey,
          egressTag: r3Proc.egress.masked,
          egressVerified: true,
          viaProxy: Boolean(r3Proc.viaProxy),
          ...procComparableProps,
          summary: `api.anthropic.com 出口 ${r3Proc.egress.masked}${r3Proc.loc ? ` (${r3Proc.loc})` : ''}（${r3Proc.processScope}）`,
        }
        if (expectedProxyDeclared && r3Proc.viaProxy === false && r3Proc.directBypassConfirmed === true) {
          findings.push({
            id: 'F-P0-DIRECT',
            dedupKey: 'conn:direct-bypass:api.anthropic.com',
            severity: 'P0',
            reviewStatus: 'confirmed',
            grade: 'A',
            confidence: 'high',
            relatedCheckIds: ['N3'],
            title: '确证目标流量违背声明代理路径直接外发',
            detail: '在用户声明应走代理的前提下，真实 Claude 进程流量未经过代理直接外发。',
          })
        }
        recordDirectObservedP1(r3Proc)
      } else {
        const partialFacts = [...(Array.isArray(r3Proc?.partialFacts) ? r3Proc.partialFacts : [])]
        if (r3.ok && r3.egress) {
          partialFacts.push({
            grade: 'A',
            text: `插件探测（plugin-probe）回显 ${r3.egress.masked}${r3.viaProxy ? '(viaProxy)' : '(direct)'}，未关联真实 Claude 进程`,
          })
        } else if (r3.connected) {
          partialFacts.push({
            grade: 'A',
            text: `已观察到发往 api.anthropic.com 的连接（plugin-probe，${r3.viaProxy ? 'viaProxy' : 'direct'}）`,
          })
        }
        const reasonParts = []
        if (r3Proc?.reason) reasonParts.push(r3Proc.reason)
        if (r3.ok && r3.egress) {
          reasonParts.push('仅取得插件自身探测回显（plugin-probe），未关联真实 Claude 进程连接或代理日志，不能作为真实 Claude 进程出口')
        } else if (r3.reason) {
          reasonParts.push(r3.reason)
        }
        items.N3 = {
          checkId: 'N3',
          status: 'unobtained',
          grade: null,
          egressVerified: false,
          processScope: 'plugin-probe',
          reason: reasonParts.join('；') || '未观察到可关联真实 Claude 进程的 api.anthropic.com 有效出口',
          ...(partialFacts.length > 0 ? { partialFacts } : {}),
        }
        recordDirectObservedP1(r3Proc)
      }

      // N4: 3-domain consistency (strict comparability shared with evaluator.checkN4Comparability)
      const n3Verified =
        items.N3.status === 'obtained' &&
        items.N3.egressVerified === true &&
        REAL_CLAUDE_PROCESS_SCOPES.has(items.N3.processScope)
      const n4Comp = checkN4Comparability(items.N1, items.N2, items.N3, n3Verified)
      if (n4Comp.comparable) {
        const keys = new Set([items.N1.egressKey, items.N2.egressKey, items.N3.egressKey])
        const consistent = keys.size === 1
        const includesDirectEgress = [items.N1, items.N2, items.N3].some((it) => it.viaProxy === false)
        items.N4 = {
          checkId: 'N4',
          status: 'obtained',
          grade: 'A',
          direct: true,
          observedAt,
          expiresAt,
          envFingerprint,
          processScope: items.N1.processScope === items.N3.processScope ? items.N3.processScope : 'host',
          addressFamily: items.N1.addressFamily,
          consistent,
          includesDirectEgress,
          summary: consistent
            ? `三域出口一致（${items.N1.egressTag}）`
            : `三域出口存在差异（claude.ai=${items.N1.egressTag}, claude.com=${items.N2.egressTag}, api.anthropic.com=${items.N3.egressTag}）`,
        }
        if (!consistent) {
          const isP0 = Boolean(expectedProxyDeclared && includesDirectEgress)
          findings.push({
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
            detail: items.N4.summary,
          })
        }
      } else {
        items.N4 = {
          checkId: 'N4',
          status: 'unobtained',
          grade: null,
          reason: n4Comp.reason,
        }
      }

      // N5: IPv4 / IPv6 dual-stack separate probing (single-stack or timeout is NOT a leak)
      const [n5v4, n5v6] = await Promise.all([
        probeTrace('claude.ai', { env, family: 4, timeoutMs: 3000, salt: scanSalt }),
        probeTrace('claude.ai', { env, family: 6, timeoutMs: 3000, salt: scanSalt }),
      ])
      const fmtStack = (r) =>
        r.ok && r.egress
          ? `${r.egress.masked}${r.viaProxy ? '(proxy)' : '(direct)'}`
          : `未取得(${r.reason || '单栈/超时'})`
      const n5Details = {
        ipv4: { ok: Boolean(n5v4.ok), viaProxy: Boolean(n5v4.viaProxy), reason: n5v4.reason || '' },
        ipv6: { ok: Boolean(n5v6.ok), viaProxy: Boolean(n5v6.viaProxy), reason: n5v6.reason || '' },
      }
      if (!n5v4.ok && !n5v6.ok) {
        items.N5 = {
          checkId: 'N5',
          status: 'unobtained',
          grade: null,
          details: n5Details,
          reason: `IPv4 与 IPv6 分栈探测均未取得有效出口（IPv4: ${n5v4.reason || '失败'}；IPv6: ${n5v6.reason || '失败'}）`,
          ...(n5v4.connected || n5v6.connected
            ? { partialFacts: [{ grade: 'A', text: '分栈探测观察到连接但未取得有效出口回显' }] }
            : {}),
        }
      } else {
        items.N5 = {
          checkId: 'N5',
          status: 'obtained',
          grade: 'A',
          direct: true,
          observedAt,
          expiresAt,
          envFingerprint,
          processScope: 'host',
          details: n5Details,
          summary: `IPv4=${fmtStack(n5v4)}；IPv6=${fmtStack(n5v6)}（单栈或超时不证明泄漏）`,
        }
      }

      // N6, N7, N8, N9
      items.N6 = await collectN6Proxy(observedAt, expiresAt, envFingerprint)
      items.N7 = await collectN7Clock(observedAt, expiresAt, envFingerprint)
      const { N8, N9 } = await collectN8N9ClaudeConfig(observedAt, expiresAt, envFingerprint)
      items.N8 = N8
      items.N9 = N9

      // Guided / Optional items
      items.B1 = {
        checkId: 'B1',
        status: 'unobtained',
        grade: null,
        reason: mode === 'quick' ? 'quick 模式不等待用户输入' : '待用户通过 claude_guided_input 录入浏览器 DNS 自测',
      }
      items.B2 = {
        checkId: 'B2',
        status: 'unobtained',
        grade: null,
        reason: mode === 'quick' ? 'quick 模式不等待用户输入' : '待用户通过 claude_guided_input 录入 WebRTC 候选',
      }
      items.B3 = {
        checkId: 'B3',
        status: 'unexecuted',
        grade: null,
        reason: '可选项目，未录入',
      }
      items.P1 = {
        checkId: 'P1',
        status: 'unexecuted',
        grade: null,
        reason: '补充清单，未录入',
      }
      items.P2 = {
        checkId: 'P2',
        status: 'unexecuted',
        grade: null,
        reason: 'M2 暂不启用独立 CLI 回退探针（M8 再评估）',
      }

      return { envFingerprint, items, findings }
    },
  }
}
