# Claude 模拟器 · Codex 规则包

- **仅在用户主动要求检查 Claude 使用环境时触发**；普通对话不加载角色，不检查 GPT/Codex/Gemini。
- 调用本地 MCP 工具 `claude_scan` → `claude_evidence_status` → `claude_verdict` → `claude_report`。
- **禁止伪造数据**，禁止代填 B 级证据，禁止输出封号概率（只输出风险等级与独立露马脚计数）。
- 风险提醒卡固定标题：`⚠️ 封号风险提醒（模拟）`。
- 无可信确认通道时只提供文字建议，不写入任何配置。
