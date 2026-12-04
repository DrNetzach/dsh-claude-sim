#!/usr/bin/env node
/**
 * Local stdio JSON-RPC 2.0 MCP Server for dsh-claude-sim (M3, PLAN.md §4.10).
 * Reuses lib/core/service.js directly — zero rule forking, zero third-party deps.
 *
 * Usage: node mcp/server.js [--surface codex-cli|codex-ide|antigravity-ide|antigravity-app|mcp-stdio]
 */

import { createInterface } from 'node:readline'
import { FIXTURE_IDS } from '../lib/core/fixtures.js'
import { createClaudeSimCore } from '../lib/core/service.js'
import { createStore } from '../lib/core/store.js'
import { createWindowsCollector } from '../lib/core/windows-collector.js'

const surfaceIdx = process.argv.indexOf('--surface')
const SURFACE = surfaceIdx >= 0 && process.argv[surfaceIdx + 1] ? process.argv[surfaceIdx + 1] : 'mcp-stdio'
const MCP_SESSION_ID = `mcp-${SURFACE}-${process.pid}`

const store = createStore()
const collector = createWindowsCollector()
const core = createClaudeSimCore({ store, collector })

const MCP_TOOLS = [
  {
    name: 'claude_scan',
    description: '对当前 Windows 主机的 Claude 使用环境执行只读扫描（quick 或 full），或运行固定测试样例。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        mode: { type: 'string', enum: ['quick', 'full'] },
        expectedProxyDeclared: { type: 'boolean' },
        fixture: { type: 'string', enum: [...FIXTURE_IDS] },
      },
    },
  },
  {
    name: 'claude_evidence_status',
    description: '按 scanId 取回同一扫描快照，校验 14 项证据的范围、TTL 时效、缺失与冲突原因。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['scanId'],
      properties: { scanId: { type: 'string' } },
    },
  },
  {
    name: 'claude_verdict',
    description: '按 scanId 复用 Core 门禁计算，返回环境通过状态、阻断原因、独立露马脚计数与风险等级。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['scanId'],
      properties: {
        scanId: { type: 'string' },
      },
    },
  },
  {
    name: 'claude_report',
    description: '按 scanId 生成并保存中文只读体检报告（Markdown）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['scanId'],
      properties: {
        scanId: { type: 'string' },
      },
    },
  },
  {
    name: 'claude_guided_input',
    description: 'MCP 通道无原生 userQuestions 阻塞控件时，拒绝由模型代填 B 级证据，并返回引导提示。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['scanId', 'checkId'],
      properties: {
        scanId: { type: 'string' },
        checkId: { type: 'string', enum: ['B1', 'B2', 'B3', 'P1'] },
      },
    },
  },
  {
    name: 'claude_host_status',
    description: '返回当前 MCP 服务运行上下文、测量主机脱敏标识及能力边界。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
  },
]

async function handleToolCall(name, args = {}) {
  switch (name) {
    case 'claude_scan':
      return core.scan({
        mode: args.mode,
        expectedProxyDeclared: args.expectedProxyDeclared,
        fixture: args.fixture,
        ownerSessionId: MCP_SESSION_ID,
      })
    case 'claude_evidence_status':
      return core.evidenceStatus({ scanId: args.scanId, callerSessionId: MCP_SESSION_ID })
    case 'claude_verdict':
      return core.verdict({
        scanId: args.scanId,
        callerSessionId: MCP_SESSION_ID,
      })
    case 'claude_report':
      return core.report({
        scanId: args.scanId,
        callerSessionId: MCP_SESSION_ID,
      })
    case 'claude_guided_input':
      throw new Error(`MCP 通道（${SURFACE}）无宿主可信 userQuestions 通道，禁止由模型代填 B 级证据；请保留「未取得」并提示用户在浏览器自测。`)
    case 'claude_host_status':
      return {
        ...core.hostStatus({
          callerSessionId: MCP_SESSION_ID,
          capabilities: { userQuestions: false },
        }),
        surface: SURFACE,
        transport: 'mcp-stdio',
      }
    default:
      throw new Error(`未知工具：${name}`)
  }
}

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`)
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return
  const { id, method, params } = msg
  if (method === 'notifications/initialized' || id === undefined) return

  try {
    if (method === 'initialize') {
      return send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'dsh-claude-sim', version: '0.1.0' },
        },
      })
    }
    if (method === 'ping') {
      return send({ jsonrpc: '2.0', id, result: {} })
    }
    if (method === 'tools/list') {
      return send({ jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } })
    }
    if (method === 'tools/call') {
      try {
        const result = await handleToolCall(params?.name, params?.arguments || {})
        return send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
            isError: false,
          },
        })
      } catch (toolErr) {
        return send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: toolErr?.message || String(toolErr) }],
            isError: true,
          },
        })
      }
    }
    return send({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    })
  } catch (err) {
    return send({
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: err?.message || String(err) },
    })
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed || trimmed.startsWith('Content-Length:') || trimmed.startsWith('Content-Type:')) return
  try {
    const msg = JSON.parse(trimmed)
    void handleMessage(msg)
  } catch {
    // ignore malformed lines
  }
})
