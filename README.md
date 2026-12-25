# Claude 模拟器（`dsh-claude-sim`）

非官方、Windows 优先的 Claude 使用环境只读体检与模拟提醒工具；提供 **DSH 原生插件**，并通过本地 **stdio MCP** 兼容 Codex 与 Antigravity。

> **免责声明（重要）**
> - 本项目为**非官方**社区工具，与 **Anthropic**、**OpenAI** 或 **Google** 均无任何关联或背书关系。`Claude` 为相关权利人的商标。
> - 本工具**不保证账号安全**，**不计算也不代表封号概率**，不构成合规、安全或法律建议；使用本工具及各 AI 服务须自行遵守对应服务条款。
> - 本工具的所有结论均基于当次可复核证据（A/B/C/D），没有证据的条目一律标为「未取得」。

---

## 当前状态（v0.1.0 预览版）

- **M2 只读体检与报告（核心）**：14 项检查目录（`N1–N9`、`B1–B3`、`P1–P2`）、确定性 D6 门禁评估、去重与脱敏、中文 Markdown 报告。
- **M3 跨平台 MCP**：复用同一 `lib/core/` 的本地 stdio MCP Server（[mcp/server.js](mcp/server.js)），配套 Codex 与 Antigravity 规则包。
- **M4 DSH Web Client 入口与聊天内卡片**：DSH 界面中的「Claude 体检」按钮与设置项（[client.js](client.js)）；风险提醒以**聊天内 Markdown 卡片**（「⚠️ 封号风险提醒（模拟）」）呈现（无独立弹窗或专用卡片 UI 组件）。
- **M5 受控用户级配置协助**：仅允许在经宿主可信确认后修改用户级 `settings.json` 的白名单字段，附写前检查、自动备份、写后读回与冲突安全回滚；请在普通会话发起，体检会话为 M2 只读，会拒绝写入与回滚。
- **M6 超拟真环境彩蛋**：默认关闭，独立会话隔离；主动退出会恢复普通会话，只有耐心归零的惩罚式结束才由 DSH `agent/pre-step` 后端硬锁；非 DSH 平台仅文字降级。
- **M2 预览版 N3/N4 限制**：N3/N4 的 A 级出口需要可关联的代理出口日志；默认采集器只读进程/连接，不会用插件探测冒充。真实扫描可能显示未取得，D6 环境通过暂不可保证（详见下方「已知限制」）。

更多架构与设计细节见 [docs/DESIGN.md](docs/DESIGN.md)。

---

## 运行要求

- **操作系统**：Windows 10 / 11（Windows 优先；部分只读检测依赖 Windows 命令与注册表）
- **运行时**：Node.js **20+**（零第三方运行时依赖，仅使用 `node:*` 内置模块）
- **DSH 原生插件模式**：DSH `0.2.x`（如 `desktop` / `web` / `headless` profile）
- **Codex / Antigravity 模式**：支持本地 stdio MCP 的桌面/IDE 客户端 + 对应规则包（无本机 MCP 权限的网页端自动降级为纯文本解释）

---

## 安装

### 1. DSH 原生插件

```powershell
# 克隆或下载仓库后，将其路径加入 DSH（以 desktop profile 为例，也可替换为 web / headless）
dsh plugin --profile desktop add <本仓库本地路径>
```

### 2. Codex / Antigravity（本地 stdio MCP + 规则包）

- **Codex CLI / IDE**：参考 [platforms/codex/config.toml.example](platforms/codex/config.toml.example) 配置 `~/.codex/config.toml`，并在工作区引入 [platforms/codex/AGENTS.md](platforms/codex/AGENTS.md)。Codex Web 无本机 MCP 时使用 [platforms/codex/PROMPT_ONLY_WEB.md](platforms/codex/PROMPT_ONLY_WEB.md)。
- **Antigravity IDE / App**：参考 [platforms/antigravity/mcp_config.json.example](platforms/antigravity/mcp_config.json.example) 配置 MCP，并配合 [platforms/antigravity/claude-simulator.md](platforms/antigravity/claude-simulator.md) 规则。

各端能力与降级规则见 [docs/PLATFORM_MATRIX.md](docs/PLATFORM_MATRIX.md)。

---

## 用法

1. **发起体检**：
   - 在已有会话（或先发送一条消息让输入区进入会话态）的输入框下方点击 **「Claude 体检」** 按钮（会创建独立会话，普通聊天不加载模拟角色与提示词）。
   - 或主动要求助手对 Claude 环境运行体检工具链：`claude_scan` → `claude_evidence_status` → `claude_verdict` → `claude_report`。
2. **`quick` 与 `full` 模式区别**：
   - `quick`：只执行自动终端探测与本机可读项，不等待浏览器引导录入；按 D6 规则**不具备「环境通过」资格**。
   - `full`：尝试全部必取项；对 `B1`（浏览器 DNS 自测）与 `B2`（WebRTC 候选）需要用户在**当前使用 Claude 的同一浏览器**中查看自测读数，并通过宿主可信问答通道（`claude_guided_input`）亲自录入，**禁止模型代填**。
3. **结果展示**：
   - 体检结果以中文 Markdown 报告和**聊天内 Markdown 卡片**（固定标题 `⚠️ 封号风险提醒（模拟）`）输出，展示风险等级、独立露马脚计数与 A/B/C/D 证据徽章。
   - 仅当用户主动开启「超拟真环境」彩蛋且本机存在 Claude 配置时才会出现虚构彩蛋文案；Anthropic 模型福利机制仅作为以防万一的预防性设计背景，**不表示 Claude 具有意识或道德地位**。

---

## 证据模型与门禁规则

- **证据等级与有效期（TTL）**：
  - `A`（10 分钟）：插件/宿主本次直接实测（如 `N1`、`N2`、`N6–N9` 等）。
  - `B`（24 小时）：用户通过可信通道实际提供的浏览器/清单读数（`B1`、`B2`、`B3`、`P1`）。
  - `C`：第三方评分或外部评价（不满足必取 A/B 要求，仅作参考）。
  - `D`：明确标记的推断。
  - **未取得**：缺少有效材料时单列原因，不分配等级，不编造结论。
- **不做封号概率**：判决与提醒卡片只给出风险等级（`临界` / `高` / `中` / `低` / `证据不足`）与去重后的独立露马脚计数（`P0`/`P1`/`P2`），绝不推算封号百分比。
- **N4 严格可比口径**：`N4`（三域出口一致性）仅在 `N1`、`N2`、`N3` 均取得有效 A 级出口、地址族（`IPv4`/`IPv6`）一致，且满足以下任一条件时才可比较：
  1. 三者属于同一 `processScope`（例如均为 `claude-proxy-log`）；或
  2. `N1`/`N2` 同属本地可比 scope，且 `N3` 显式提供 `comparable: true` 与非空 `comparabilityEvidence` 证据说明。
- **手动解锁规则**：当体检未通过（含证据未取得）时，只有通过宿主可信确认通道输入「`未通过，仅模拟`」才可进入独立模拟彩蛋会话；**原体检报告的「未通过」判决保持不变**。

---

## 隐私与安全边界

- **本地运行、无遥测**：所有扫描、评估、存储与脱敏都在本机执行，插件不上传任何使用遥测数据（仅在用户主动发起 `claude_scan` 时访问 `claude.ai` / `claude.com` / `api.anthropic.com` 的只读探测端点）。
- **默认脱敏**：出进程与落盘前自动遮蔽原始 IPv4/IPv6（仅保留单次扫描随机加盐的不可逆出口标签如 `<IPv4#a1b2c3>`）、URL 凭据、API 密钥、本机用户名、主机名与家目录路径。
- **本地存储与保留**：脱敏扫描记录、报告与配置备份存放在 `%USERPROFILE%\.dsh\claude-sim\`（可通过环境变量 `DSH_HOME` 重定向），默认保留 **30 天**并支持立即清理；详见 [SECURITY.md](SECURITY.md)。
- **M5 配置协助边界**：仅限用户级 Claude `settings.json` 中的白名单字段（`env.HTTP_PROXY`、`env.HTTPS_PROXY` 仅限 `127.0.0.1` / `localhost`；`env.ANTHROPIC_BASE_URL` 限空值或无凭据 HTTPS；以及低影响遥测开关）。绝不提权，绝不修改凭据、系统防火墙、Windows 注册表、Clash 或系统网络层。

---

## 已知限制

1. **N3 / N4 预览版限制**：默认 Windows 采集器通过只读 `Get-CimInstance Win32_Process` 与 `Get-NetTCPConnection` 检查 Claude 进程和连接，**严禁**用插件自身 `probeTrace` 冒充真实 Claude 进程出口。若未通过环境变量 `CLAUDE_SIM_PROXY_LOG_PATH` 提供可关联的只读代理出口日志（或宿主未注入等价采集器），则 `N3` 与 `N4` 会诚实保持「未取得」（同时保留进程/连接部分观测事实），**D6 环境通过暂不可保证**。即使进程/连接显示外部 443 连接，也仅作为部分事实，不单独判 `P0`；在用户声明走代理时会以 `P1`「待复核」提示，仍需可关联日志才能确证。
2. **平台限制**：首发面向 Windows；非 Windows 环境不执行 Windows 注册表与进程采集。
3. **M4.2 展示形态**：当前客户端仅提供按钮、设置面板与**聊天内 Markdown 卡片**，没有独立弹窗或富交互卡片组件。
4. **M5 与 M6 平台差异**：无宿主可信确认通道的 MCP 界面保持只读（M5 仅给出文字建议）；M6 的惩罚式结束硬锁仅在 DSH 宿主生效（主动退出不锁会话），Codex / Antigravity 仅在当前会话以文字提示降级。
5. **完整 IP 展示**：v0.1.0 全链路默认脱敏，不提供本机完整 IP 展示开关；后续版本如要展示，必须使用不进入模型、不写入持久日志的临时本地视图。

---

## 测试与开发

```powershell
# 纯单元测试（不依赖 DSH，适合干净环境与 CI）
npm test

# 本机 Windows + DSH 0.2.x 真实集成冒烟测试（无 DSH 或非 Windows 时自动 SKIP）
npm run test:smoke

# 运行全部 6 套测试
npm run test:all
```

单项校验脚本：`npm run verify`、`npm run verify:mcp`、`npm run verify:client`、`npm run verify:config`、`npm run verify:welfare`、`npm run dsh-smoke`。

所有固定规则样例均显式标有「**测试数据**」，不作为实机证据使用。

---

## 许可、来源与文档

- **许可证**：[MIT + No Capture License (MITNC-1.1)](LICENSE)（SPDX：`LicenseRef-MITNC-1.1`）。这是源码可用许可，不是 OSI 认可的开源许可。

此前已按 MIT 或 MITNC-1.0 发布的副本仍保有原许可。新版的排除条件以 LICENSE 第 2 条为准。
- **检查项来源说明**：[docs/ATTRIBUTION.md](docs/ATTRIBUTION.md)。本项目参考了 `Table-ClaudeGuide` 分别观察网页、终端、DNS 与浏览器行为的思路，但**未分发上游任何脚本、截图或表格**，所有检查项、数据格式、判据与中文文案均独立重写。
- **更多文档**：[设计文档](docs/DESIGN.md) · [平台矩阵](docs/PLATFORM_MATRIX.md) · [安全说明](SECURITY.md) · [贡献指南](CONTRIBUTING.md) · [更新日志](CHANGELOG.md) · [Git / GitHub 推送指南](GIT_PUSH_GUIDE.md)
