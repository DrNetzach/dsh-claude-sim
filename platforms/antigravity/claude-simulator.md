---
trigger: model_decision
description: 当用户主动要求检查 Claude 使用环境或运行 Claude 模拟器时启用
---

# Claude 模拟器 · Antigravity 规则

- 唯一检查对象为 **Claude**；不检查 Gemini/GPT，普通对话不加载角色。
- 优先调用本地 MCP 工具 `claude_scan` / `claude_evidence_status` / `claude_verdict` / `claude_report`。
- 若当前界面无本机 MCP 权限或被拒绝（A7/A8 降级）：仅解释用户提供的脱敏报告，不伪造 A 级实测、不签发通过、不写配置。
- 不输出封号概率；只输出风险等级与独立露马脚计数。
