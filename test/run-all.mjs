#!/usr/bin/env node
/**
 * Test runner for dsh-claude-sim (M2 through M6).
 * Modes:
 *   --unit (default): pure unit/offline suites (safe in clean CI without DSH)
 *   --smoke:          real Windows + DSH smoke suites
 *   --all:            all suites
 */

import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const UNIT_SUITES = [
  'test/verify.mjs',
  'test/mcp-verify.mjs',
  'test/client-sim.mjs',
  'test/config-verify.mjs',
]

const SMOKE_SUITES = [
  'test/dsh-entry.mjs',
  'test/welfare-verify.mjs',
]

const arg = process.argv[2] || '--unit'
let suites
let label
if (arg === '--smoke') {
  suites = SMOKE_SUITES
  label = 'smoke'
} else if (arg === '--all') {
  suites = [...UNIT_SUITES, ...SMOKE_SUITES]
  label = 'all'
} else if (arg === '--unit') {
  suites = UNIT_SUITES
  label = 'unit'
} else {
  console.error(`Unknown test runner flag: ${arg}. Use --unit, --smoke, or --all.`)
  process.exit(2)
}

console.log(`Running dsh-claude-sim test suite (${label})...`)

let failed = 0
for (const suite of suites) {
  console.log(`\n>>> Running ${suite} ...`)
  const res = spawnSync(process.execPath, [join(process.cwd(), suite)], {
    stdio: 'inherit',
    windowsHide: true,
  })
  if (res.status !== 0) {
    failed += 1
    console.error(`<<< FAILED: ${suite} (exit ${res.status})`)
  }
}

console.log(`\n========================================`)
console.log(`Suites (${label}) finished: ${suites.length - failed}/${suites.length} passed`)
if (failed > 0) process.exit(1)
