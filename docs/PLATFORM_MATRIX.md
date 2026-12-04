# 平台能力与接入矩阵（[DESIGN.md](DESIGN.md) §4.10）

| 平台界面 | 接入方式 | 执行主机 | 能力边界与降级（A7/A8） |
| --- | --- | --- | --- |
| DSH (`web` / `desktop` / `headless`) | 原生 Cordis 插件 (`index.js` + `client.js`) | 本机 Windows | 完整只读扫描、可信 `userQuestions`、M5 受控写入、M6 后端硬锁 |
| Codex CLI / IDE 扩展 | 本地 stdio MCP (`mcp/server.js --surface codex-cli`) + `AGENTS.md` | 本机 Windows | 复用同一 Core；无 `userQuestions` 时拒绝代填 B；无受控写入 UI 时仅给建议 |
| Codex Web | `platforms/codex/PROMPT_ONLY_WEB.md` (A7) | 云端 | 无本机通道：仅解释用户贴入的脱敏报告，不生成 A 级证据 |
| Antigravity IDE | 本地 stdio MCP (`--surface antigravity-ide`) + `.agents/rules/` | 本机 Windows | 复用同一 Core；拒权/无 MCP 时降级为 A7 纯文本解释 |
| Antigravity App | 本地 MCP 或 `claude-simulator.md` (A7) | 本机/远端 | 单独核实执行位置与拒权；不可调用时启用 A7 |
