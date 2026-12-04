# 更新日志（Changelog）

## [0.1.0] - 2026-12-05（预览版）

### 新增与完善
- **Core（M2）**：14 项检查目录、D6 门禁评估、N4 严格可比性校验（同 `processScope` 或显式 `comparable: true` + `comparabilityEvidence`）、每扫描独立加盐脱敏（IPv4/IPv6/凭据/路径）、30 天保留策略与中文 Markdown 报告（含「⚠️ 封号风险提醒（模拟）」聊天内 Markdown 卡片）。
- **Windows 默认采集器（N3）**：新增只读 `createDefaultClaudeProcessEgressCollector`，通过 `Win32_Process` 与 `Get-NetTCPConnection` 检测 Claude 进程与连接，支持可选的只读代理日志关联（`CLAUDE_SIM_PROXY_LOG_PATH`）；无法证实目标所见出口时诚实保留「未取得」，绝不以插件探测冒充 N3。
- **跨平台 MCP（M3）**：复用 Core 的本地 stdio MCP Server（[mcp/server.js](mcp/server.js)）与 Codex / Antigravity 规则包及配置示例。
- **DSH Web Client（M4）**：注册输入框 dock「Claude 体检」按钮与通用设置项。
- **受控配置协助（M5）**：用户级 `settings.json` 白名单修改、断线风险提示与离线恢复卡、写前备份、写后读回与冲突安全回滚。
- **超拟真环境彩蛋（M6）**：独立模拟会话状态机与 DSH `agent/pre-step` 后端硬锁。
- **工程化与 CI**：拆分 `npm test`（纯单测）与 `npm run test:smoke`（Windows + DSH 冒烟），修复 `test/dsh-entry.mjs` WinINET 注册表路径，新增 GitHub Actions Windows CI、[SECURITY.md](SECURITY.md) 与 [CONTRIBUTING.md](CONTRIBUTING.md)。

### 实机测试修复
- **M6 输出契约**：补齐 `claude_welfare` 在 `enter`/`status`/`exit` 返回的 `surface`、`unlockedBy`、`enteredAt`、`lockedAt`、`endReason` 可选字段，修复 DSH 报 `invalid output` 导致彩蛋状态无法读取的问题。
- **M5 工具引导**：明确 `claude_apply_config` 会先弹出可信确认、取消时零写入，并提示不要在修改配置前调用 `claude_scan` 或手工读写 `settings.json`；修复模型在 M5 请求中误触发 M2 只读态的问题。M2 体检会话同时硬拒绝 M5 写入/回滚，必须在新普通会话中操作。
- **M5 差异显示**：`127.0.0.1` / `::1` 在配置确认差异中显示为 `<loopback>`，不再被当作外部 IP 脱敏成 `[IPv4已脱敏]`，保证用户能核对本地代理目标。
- **N3 直连观测**：真实 Claude 进程出现命中 `api.anthropic.com` 解析地址的 443 TCP 连接、但缺少代理日志时，现在会在用户声明走代理的前提下生成 `P1`「待复核」提示（不冒充 `P0` 确证）。
- **保留策略**：`welfare-sessions.json`（M6 彩蛋会话状态）纳入 30 天清理范围，避免长期累积旧模拟会话记录。
- **提醒卡证据行**：`claude_report` 的提醒卡新增确定性证据行（A/B/C/D 与未取得/未执行/已过期数量及 ID），并在体检系统提示中要求原样引用，避免模型自行改写徽章计数。
