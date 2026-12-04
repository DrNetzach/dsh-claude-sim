/**
 * Redaction, IP masking, and host summary utilities (PLAN.md §6, D11).
 * Never stores or returns raw IPv4/IPv6 addresses, credentials, usernames, or home paths.
 *
 * @module dsh-claude-sim/core/redact
 */

import { createHash, randomBytes } from 'node:crypto'
import { isIP } from 'node:net'
import { arch, homedir, hostname, platform, release, userInfo } from 'node:os'

/**
 * Generate a random per-scan salt so egress tags cannot be reversed via IPv4 enumeration.
 */
export function createScanSalt() {
  return randomBytes(16).toString('hex')
}

/**
 * Convert a raw IPv4/IPv6 address into a deterministic, non-reversible egress tag.
 * @param {string} rawIp
 * @param {string} [salt]
 */
export function egressTag(rawIp, salt = createScanSalt()) {
  const familyNum = isIP(String(rawIp ?? '').trim())
  if (familyNum === 0) {
    return null
  }
  const family = familyNum === 4 ? 'IPv4' : 'IPv6'
  const hash = createHash('sha256')
    .update(`${salt}:${family}:${String(rawIp).trim()}`)
    .digest('hex')
  const egressKey = hash.slice(0, 16)
  return {
    family,
    egressKey,
    masked: `<${family}#${egressKey.slice(0, 6)}>`,
  }
}

function collectDynamicSecrets(extraSecrets = []) {
  const secrets = []
  try {
    const info = userInfo()
    if (info?.username) secrets.push({ value: info.username, replacement: '<USER>' })
  } catch {
    // ignore
  }
  try {
    const host = hostname()
    if (host) secrets.push({ value: host, replacement: '<HOST>' })
  } catch {
    // ignore
  }
  const homeCandidates = [
    homedir(),
    process.env.USERPROFILE,
    process.env.HOME,
    process.env.APPDATA,
    process.env.LOCALAPPDATA,
  ]
  for (const h of homeCandidates) {
    if (typeof h === 'string' && h.trim().length > 2) {
      secrets.push({ value: h.trim(), replacement: '<HOME>' })
      secrets.push({ value: h.trim().replace(/\\/g, '/'), replacement: '<HOME>' })
    }
  }
  for (const s of extraSecrets) {
    if (typeof s === 'string' && s.trim().length > 0) {
      secrets.push({ value: s.trim(), replacement: '[已脱敏]' })
    }
  }
  // Longest first so full paths replace before username substrings
  return secrets.sort((a, b) => b.value.length - a.value.length)
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Scrub IPs, credentials, tokens, usernames, hostnames, and home paths from text.
 * @param {string} input
 * @param {string[]} [extraSecrets]
 * @returns {string}
 */
export function redactText(input, extraSecrets = []) {
  if (typeof input !== 'string') return ''
  let out = input

  // 1. Dynamic local host/user secrets
  for (const { value, replacement } of collectDynamicSecrets(extraSecrets)) {
    const re = new RegExp(escapeRegExp(value), 'gi')
    out = out.replace(re, replacement)
  }

  // 2. URL credentials: https://user:pass@host -> https://[凭据已脱敏]@host
  out = out.replace(/(https?:\/\/)([^/\s:@]+:[^/\s@]+)@/gi, '$1[凭据已脱敏]@')

  // 3. API keys & bearer tokens
  out = out.replace(/\bsk-ant-[A-Za-z0-9_-]{8,}\b/g, '[密钥已脱敏]')
  out = out.replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[密钥已脱敏]')
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._-]{8,}/gi, '$1[密钥已脱敏]')
  out = out.replace(/\b(x-api-key\s*[:=]\s*)[^\s,;]+/gi, '$1[密钥已脱敏]')

  // 4a. Loopback is not an identifying external address; keep it readable in
  // config previews (e.g. http://127.0.0.1:7890 -> http://<loopback>:7890).
  out = out.replace(/\b127(?:\.\d{1,3}){3}\b/g, '<loopback>')
  out = out.replace(/(?<![0-9A-Fa-f:])::1(?![0-9A-Fa-f:])/g, '<loopback>')

  // 4b. IPv4 literals
  out = out.replace(/\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g, '[IPv4已脱敏]')

  // 5. IPv6 literals (full and compressed forms with at least 2 colons)
  out = out.replace(
    /(?<![A-Za-z0-9:])(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{0,4}(?:::[0-9a-fA-F]{0,4})?(?![A-Za-z0-9:])/g,
    (match) => (match.includes(':') && (isIP(match) === 6 || match.includes('::')) ? '[IPv6已脱敏]' : match),
  )

  return out
}

/**
 * Recursively redact all string values in a JSON-serializable structure.
 * @template T
 * @param {T} value
 * @param {string[]} [extraSecrets]
 * @returns {T}
 */
export function redactDeep(value, extraSecrets = []) {
  if (typeof value === 'string') return redactText(value, extraSecrets)
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, extraSecrets))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactDeep(v, extraSecrets)
    }
    return out
  }
  return value
}

/**
 * Return redacted host summary without raw hostname or username.
 */
export function hostSummary() {
  let rawHost = 'unknown-host'
  try {
    rawHost = hostname() || 'unknown-host'
  } catch {
    // ignore
  }
  const p = platform()
  const a = arch()
  const hash = createHash('sha256').update(`host:${rawHost}`).digest('hex').slice(0, 8)
  return {
    hostTag: `${p}-${a}#${hash}`,
    platform: p,
    arch: a,
    release: release(),
    executionLocation: p === 'win32' ? 'local-windows-host' : 'local-host',
  }
}
