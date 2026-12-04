# 安全与隐私说明（Security Policy）

## 本地数据与存储路径

- **默认存储目录**：`%USERPROFILE%\.dsh\claude-sim\`（可通过 `DSH_HOME` 环境变量重定向）。
  - `scans/`：脱敏后的扫描快照 JSON
  - `reports/`：脱敏后的中文 Markdown 报告
  - `backups/`：M5 配置协助变更前后的最小回滚备份
  - `welfare-sessions.json`：M6 独立模拟会话状态
- **默认保留期限**：扫描、报告、备份与 M6 彩蛋会话状态默认保留 **30 天**，到期后在运行时自动清理；用户也可直接删除上述目录以立即清除全部本地记录。
- **默认脱敏**：所有落盘与返回给模型的内容均经过 [lib/core/redact.js](lib/core/redact.js) 过滤，遮蔽原始 IPv4/IPv6（仅保留每次扫描随机加盐的单向摘要标签）、URL 凭据、API 密钥、本机用户名、主机名与家目录路径。

## 配置写入范围（M5）

- M5 受控配置协助**仅**允许修改用户级 Claude `settings.json` 中的白名单字段：
  - `env.HTTP_PROXY` / `env.HTTPS_PROXY`（仅限 `127.0.0.1`、`localhost`，禁止 URL 内嵌凭据）
  - `env.ANTHROPIC_BASE_URL`（仅限空值恢复官方，或无凭据 `https://` 端点）
  - 低影响遥测开关（`env.DISABLE_TELEMETRY`、`env.DISABLE_ERROR_REPORTING`、`env.DISABLE_BUG_COMMAND`、`env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`）
- 任何写入均需经过宿主可信确认通道（`ctx.userQuestions`）逐项确认；无确认通道的平台强制只读。
- 本插件**永不**提权，**永不**修改认证凭据、Windows 注册表、防火墙、Clash 或系统网络层。

## 漏洞报告

如果您发现脱敏绕过、路径越界、可信确认通道绕过或其他安全问题，请勿在公开 Issue 中贴出真实密钥或敏感环境细节，请通过 GitHub Security Advisories（Private Vulnerability Reporting）或仓库维护者联系方式私下提交复现步骤与影响范围。
