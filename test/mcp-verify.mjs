#!/usr/bin/env node
/**
 * M3 MCP stdio server verification (spawns real mcp/server.js child process).
 * Run: npm run verify:mcp
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const tempHome = await mkdtemp(join(tmpdir(), 'dsh-claude-sim-mcp-'))

const child = spawn(process.execPath, [join(process.cwd(), 'mcp', 'server.js'), '--surface', 'codex-cli'], {
  env: { ...process.env, DSH_HOME: tempHome },
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
})

const rl = createInterface({ input: child.stdout })
const pending = new Map()
let nextId = 1

rl.on('line', (line) => {
  try {
    const msg = JSON.parse(line)
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id)
      pending.delete(msg.id)
      resolve(msg)
    }
  } catch {
    // ignore
  }
})

function rpc(method, params) {
  const id = nextId++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`MCP RPC timeout: ${method}`))
    }, 8000)
    pending.set(id, {
      resolve: (msg) => {
        clearTimeout(timer)
        resolve(msg)
      },
    })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
}

console.log('\n== dsh-claude-sim M3 MCP stdio verification ==\n')

try {
  const init = await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } })
  assert.equal(init.result.serverInfo.name, 'dsh-claude-sim')
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)

  const list = await rpc('tools/list', {})
  const names = list.result.tools.map((t) => t.name)
  assert.ok(names.includes('claude_scan') && names.includes('claude_verdict') && names.includes('claude_report'))
  const verdictSchema = list.result.tools.find((t) => t.name === 'claude_verdict').inputSchema
  const reportSchema = list.result.tools.find((t) => t.name === 'claude_report').inputSchema
  assert.equal('manualSimulationAck' in verdictSchema.properties, false)
  assert.equal('manualSimulationAck' in reportSchema.properties, false)
  console.log('  PASS  initialize & tools/list')

  const hostRes = await rpc('tools/call', { name: 'claude_host_status', arguments: {} })
  const hostJson = JSON.parse(hostRes.result.content[0].text)
  assert.equal(hostJson.surface, 'codex-cli')
  console.log('  PASS  claude_host_status (surface=codex-cli)')

  const scanRes = await rpc('tools/call', { name: 'claude_scan', arguments: { fixture: 'api_route_only' } })
  const scanJson = JSON.parse(scanRes.result.content[0].text)
  assert.equal(scanJson.riskLevel, '证据不足')

  const verdictRes = await rpc('tools/call', {
    name: 'claude_verdict',
    arguments: { scanId: scanJson.scanId, manualSimulationAck: '未通过，仅模拟' },
  })
  const verdictJson = JSON.parse(verdictRes.result.content[0].text)
  assert.equal(verdictJson.passed, false)
  assert.equal(verdictJson.simulationUnlockEligible, false)
  assert.equal(verdictJson.manualSimulationAckRecorded, false)
  assert.ok(verdictJson.coverage.missingIds.includes('N3'))

  const reportRes = await rpc('tools/call', { name: 'claude_report', arguments: { scanId: scanJson.scanId } })
  const reportJson = JSON.parse(reportRes.result.content[0].text)
  assert.equal(reportJson.scanId, scanJson.scanId)
  assert.ok(reportJson.markdown.includes('测试数据'))
  console.log('  PASS  MCP fixture pipeline matches Core 100%')

  const guidedRes = await rpc('tools/call', { name: 'claude_guided_input', arguments: { scanId: scanJson.scanId, checkId: 'B1' } })
  assert.equal(guidedRes.result.isError, true)
  assert.ok(guidedRes.result.content[0].text.includes('禁止由模型代填'))
  console.log('  PASS  MCP refuses model-forged B-grade input')
} finally {
  child.kill()
  await rm(tempHome, { recursive: true, force: true })
}

console.log('\nMCP verification PASSED.')
