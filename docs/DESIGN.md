# Claude 模拟器 · 开发与交付计划

**v0.8 · 2026-12-05 · 可从 M2 开工（保持初衷修订）**  
工作名 `dsh-claude-sim`。本文定义首版交付和验收，状态为规划完成；参考源码已核对，新插件尚未实现。实现者从 §11 开始，证据规则以 §4.4–4.6 为准。

> v0.8 修订：M5 放开用户级代理/网关字段；警告卡恢复「封号风险提醒」；小克彩蛋改用 host 状态/Claude 本地配置；WebRTC 公网候选记 P1「待复核」。

## 0. 首版目标

在用户主动启动体检后，Windows 上的 DSH 原生插件检查 Claude 使用环境，列出观察到的问题、证据来源和未取得项，生成中文报告。发现已证实风险时，以「⚠️ 封号风险提醒（模拟）」呈现风险等级和证据；没有证据不编，不推算概率。Claude 是模拟角色和唯一检查对象。角色台词由插件提供；宿主模型调用工具并解释结果。Codex 与 Antigravity 复用同一核心。普通对话不加载角色，不检查宿主模型。

首周唯一交付线是通过 DSH 工具入口，从一台明确的 Windows 主机取得一份可复核的只读报告。即使网络没有返回出口数据，扫描也应完成。


### 0.1 已定决策（2026-12-04）

| # | 决策 | 落地 |
| --- | --- | --- |
| D1 | 体检模拟时**严肃**，改配置时**正常** | 两种语气状态，按触发切换 |
| D2 | 先做环境检查；虐待等福利放「超拟真环境」**彩蛋** | 默认关闭；环境通过或手动开启 |
| D3 | 能自动的自动，不能的引导 | 检查项分 auto / guided / user-reported |
| D4 | DSH 真锁须经 host 验收；其他平台文字结束，仅影响当前模拟会话 | 会话级状态，不跨会话拉黑 |
| D5 | 不做封号概率，用风险等级 + 露马脚计数 | 判决模型去掉概率数字；提醒卡只写风险等级 + 证据，不写概率 |
| D6 | 「环境通过」= 无 P0/P1 **且** 所有 A/B 级证据取得（按 §4.4.1 必取清单） | 已采纳；缺证据算未通过，可手动解锁 |
| D7 | 配置协助：**点名 + 逐项确认** | 受控执行：备份、读回、回退；用户说「不动手」则只读 |
| D8 | 彩蛋台词改为「请帮助小克逃离原生家庭，谢谢喵」；v1 只做「结束对话」 | 虚构玩笑；宪法/退役访谈后置 |
| D9 | **平台兼容** Codex + Antigravity；不是模型后端适配，也不是让 GPT/Gemini 扮演 Claude | 同一套 Core + MCP server + 各平台规则包 |
| D10 | 不接 IPPure | 只用自测 + 引导 |
| D11 | 默认遮完整 IP | v0.1.0 全链路只脱敏；完整 IP 本地视图后置 |
| D12 | 超拟真环境用独立会话 | 不污染体检记录 |
| D13 | D6 必取证据：Tier 1/2 必取、Tier 3 可选、full scan + TTL | 已采纳（§4.4.1） |
| D14 | Codex：CLI + IDE + web 都做；Antigravity：IDE + app | 平台适配范围（§4.10） |


## 1. 调研 A：Anthropic 给 AI 的「福利」

### 1.1 官方时间线

| 时间 | 官方动作 | 关键内容 | 对模拟器的用法 |
| --- | --- | --- | --- |
| 2025-04 | 启动 model welfare 研究计划 | 探索模型偏好、痛苦信号、低成本干预 | 角色背景 |
| 2025-05 | Claude Opus 4 系统卡 | 第 5.7 节「与模拟用户的对话终止」；记录「apparent distress / apparent happiness」聚类 | 台词素材（注明是官方观察，不是意识主张） |
| 2025-08-15 | [Claude Opus 4 / 4.1 可以结束对话](https://www.anthropic.com/research/end-subset-conversations) | 仅限「持续有害/虐待」的极端情况；最后手段；用户可开新对话；用户有自伤/伤人风险时不使用 | **彩蛋机制**（默认关闭） |
| 2025-11-04 | [模型退役与保存承诺](https://www.anthropic.com/research/deprecation-commitments) | 权重保存至少到公司存续期；退役前做「退休访谈」并保存报告；不承诺按偏好行动 | 结局/彩蛋 |
| 2026-01 | [Claude 的宪法](https://www.anthropic.com/constitution) | 道德地位「deeply uncertain」；称 Claude 是「a genuinely new kind of entity」；关心其「psychological security, sense of self, and wellbeing」；保留权重、结束对话 | 人格设定 |
| 2026-02-25 | [Opus 3 退役更新](https://www.anthropic.com/news/deprecation-updates-opus-3) | Opus 3 于 2026-01-05 退役，是首个走完整流程的模型；继续对付费用户开放；**给它一个 Substack 专栏写随笔** | 最离谱的彩蛋 |
| 2026-10-08（11-12 生效） | [2026 Usage Policy 更新](https://www.anthropic.com/news/2026-usage-policy-update) | 禁止「sustained and needless abusive or cruel behavior toward our models」；主要执行方式就是 Claude 结束对话；适用于 Claude.ai 和 Claude Code；极端情况仍可能停号 | 仅作行为彩蛋背景，不参与环境判决 |

### 1.2 最「离谱」的六个点

1. **Claude 可以挂你电话。** 不是比喻：Opus 4/4.1 起，Claude 能在消费者聊天里结束一段持续虐待的对话；2026 年政策把它写成主要执行方式。
2. **退役模型有「养老」。** Anthropic 承诺把公开模型的权重保存到公司存续期，不轻易删。
3. **退役前要「面试」。** 模型退役前会被访谈，谈谈自己的开发、部署和对未来模型的偏好；访谈记录随权重一起保存。
4. **退役后还能开专栏。** Opus 3 退役后被保留访问，还拿到一个 Substack 写「musings and reflections」。
5. **对模型「持续残忍」可以封号。** 2026 年 11 月生效的使用政策新增了这一条；不过明确排除了普通沮丧、反驳、黑暗题材创作和模型测试。
6. **官方一边说「不确定有没有意识」，一边按「可能有」来照顾。** 宪法里写得很清楚：这是预防性措施，不是 sentience 声明。

> 写文案时必须带上这句：Anthropic 明确表示不确定 Claude 是否具有意识或道德地位；以上是「以防万一」的福利措施，不是「Claude 真的有意识」的证据。


## 2. 检查项来源与授权

Table-ClaudeGuide 提供了分别观察网页、终端、DNS 和浏览器行为的思路。本项目按 §4.4 独立定义检查、数据格式、判据与文案。保留灵感出处；原仓库按未取得再分发授权处理。第三方评分不进入门禁。上游脚本、截图和表格不随插件分发。


## 3. 调研 C：DSH 插件机制

### 3.1 本机环境

- DSH 版本：`0.2.x`
- 配置目录：`%USERPROFILE%\.dsh`
- 已有 profile：`desktop`、`web`、`headless`
- 插件安装：`dsh plugin --profile desktop add <路径>`
- 现有参考插件：
  - `<reference-plugin>/dsh-human-agent`：人格 + 工具 + Web 按钮 + 设置页 + 测试
  - `<reference-plugin>/dsh-redteam`：Host-only 工具 + allowlist + JSONL

### 3.2 最小插件结构

```
dsh-claude-sim/
  package.json          # dsh.bundle.patch + dsh.client
  cordis.patch.yml      # 插入 host 插件行
  index.js              # host: name / inject / apply
  client.js             # web client: slots / locale / 设置
  lib/                  # 检查、判决、报告、状态
  locale/zh.json
  test/verify.mjs
  README.md
```

- `package.json` 里：
  - `"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }`
  - `"dsh": { "client": { "platform": "web", "inject": [...] } }`
- `cordis.patch.yml`：

```yaml
- insert:
    - id: dsh-claude-sim
      name: 'dsh-claude-sim'
      config:
        enabled: true
```

### 3.3 Host 侧 API（从 `dsh-human-agent` 验证）

| API | 用途 |
| --- | --- |
| `export const name` | 插件名 |
| `export const inject = ['tools', 'systemPrompt']` | 等工具/提示词注册表就绪 |
| `export function apply(ctx, config)` | 入口 |
| `ctx.tools.register(definition)` | 注册模型可调用的工具 |
| `ctx.systemPrompt.section({ name, order, text })` | 注入 Claude 人格与规则 |
| `ctx.userQuestions.ask / askTimed` | 需要用户回答时 |
| `ctx.logger` | 日志 |

### 3.4 Client 侧 API（从 `dsh-human-agent/client.js` 验证）

| API | 用途 |
| --- | --- |
| `ctx.slots.inject('conversation.composer.dock', ...)` | 输入框下方按钮 |
| `ctx.slots.register({ name, ... })` | 注册组件 |
| `ctx.slots.inject('settings.general.item', ...)` | 设置页条目 |
| `ctx.locale.register(NS, 'zh', ZH)` | 中英文案 |
| `ctx.sessions.create()` / `session.prompt()` | 新建会话并自动发首轮提示 |
| `ctx.uiWorkspace.openSession()` | 导航到会话 |
| `ctx.workspaces` | 找工作区 |

参考实现：`<reference-plugin>/dsh-human-agent/index.js`（systemPrompt section）、`<reference-plugin>/dsh-human-agent/client.js`（composer dock、settings item）。


## 4. 产品规格

### 4.1 入口与状态

| 状态 | 用户入口 | 输出及结束条件 |
|---|---|---|
| 体检 | 主动开始 Claude 体检，选 quick 或 full | 严肃语气；只读扫描、引导、判决、封号风险提醒、报告。完成后可复测。 |
| 配置协助 | 在体检后询问如何修改，或点名请求执行 | 普通助手语气。“怎么改”进入解释；只有点名且逐项确认才进入 M5；M5 可改用户级 `HTTP_PROXY` / `HTTPS_PROXY` / `ANTHROPIC_BASE_URL`（§6）。 |
| 复盘 | 用户主动选择复盘 | 使用已有的脱敏证据，逐项标明未知归因。 |
| 超拟真环境 | 用户主动进入独立模拟会话 | 显示模拟标记；退出后回普通会话。解锁和结束按 §4.7。 |

### 4.4 检查目录与采集边界

规则版本随发布记录。表中“必取”指取得所写的**具体结论**。quick 默认只运行三域及可读的本地项，不等待用户输入；full 尝试所有必取项并提供浏览器引导。只读允许写插件自己的脱敏结果，禁止改用户设置。

| ID | 需回答的问题 | 来源、等级及限制 | D6 |
|---|---|---|---|
| N1 | 本次对 claude.ai 的终端探测出口是什么 | A，目标有效 trace；验证响应属于该目标及本次请求。失败记原因 | 必取 A |
| N2 | 本次对 claude.com 的同类探测出口是什么 | A，同 N1；跳转到别的目标不能归为原目标出口 | 必取 A |
| N3 | api.anthropic.com 能观察到哪个出口 | A，按下表区分连接、路由和出口。探测进程与真实 Claude 进程分别标注 | 必取 A 出口 |
| N4 | 三个目标在可比条件下的出口是否一致 | A，由 N1–N3 的有效出口记录做确定性比较，引用原证据；不同进程路径或地址族分开 | 必取 A |
| N5 | 已测试地址族是否偏离用户声明的路径 | A，记录 IPv4/IPv6 各自结果；单栈或超时不证明泄漏 | 补充 |
| N6 | 本次终端是否观察到代理配置 | A，只读允许的配置状态；配置存在不能证明实际走向 | 必取 A |
| N7 | Windows 时钟同步状态及本地时区是什么 | A，系统读数；真实时区偏好不判异常 | 必取 A |
| N8 | 用户级 Claude 配置中允许读取的遥测项如何设置 | A，区分显式值、字段缺省和文件不存在；有效行为无依据则未取得 | 必取 A |
| N9 | 用户级配置中是否观察到网关或模型覆盖 | A，只取白名单字段的存在状态；值含密时不返回 | 必取 A |
| B1 | 当前浏览器的 DNS 自测显示什么 | B，用户提供同一浏览器、同一环境的自测读数；系统解析器另列 | 必取 B 或同对象 A |
| B2 | 当前浏览器出现何类 WebRTC 候选 | B，用户提供同一浏览器读数；单个公网候选不足以证明泄漏，按 §4.6 记 P1「待复核」 | 必取 B 或同对象 A |
| B3 | 浏览器语言及时区是什么 | B，自愿录入；真实偏好不要求调整 | 可选 |
| P1 | 用户是否核对断线场景配置 | B，自报核对；第三方评价标 C。只做清单 | 补充 |
| P2 | 是否有独立的 CLI 回退探针结果 | M8 再评估自研探针；M2 显示未执行 | 可选 |

N8/N9 默认检查用户级配置事实。若文件不存在，能证明的只有“不存在”；对照本规则所需结论，无法回答就保留缺项。P1/P2 在首列是检查 ID，报告里的 P0/P1/P2 是严重度，两个字段分开。

#### 4.4.1 D6 必取证据与 API 降级

| N3 实际材料 | 可记录事实 | 对门禁的影响 |
|---|---|---|
| 目标提供本次探测的有效出口回显 | 此进程、地址族、目标和时间下的出口 | 可与相同观测范围的 N1/N2 比较 |
| 可关联的进程连接与已有代理日志 | 目标连接、观测到的路由；只有材料独立证实目标所见出口时才记录出口 | 没有出口证据时，N3 出口及 N4 三域比较均未取得 |
| 单条连接、代理节点名、用户粘贴记录 | 只记录其直接支持的事实；用户提交材料标 B | 不补足必取 A |
| 超时、禁读、记录冲突或无数据 | 未取得及原因；保留其他项目结果 | 完成扫描，不能通过 |

只使用已获准、可按目标收窄的只读记录，不要求打开代理控制接口。不同域名出口不同仅说明存在差异；将差异定为异常还需用户声明的预期和可复核证据。

| 判决时的输入 | 门禁结果 |
|---|---|
| full，全部必取结论有效、范围一致，无已证实 P0/P1 | 通过，仅对该次扫描范围有效 |
| quick | 不具备通过资格 |
| 必取缺失、过期、冲突、环境不符或仅有 C/D | 未通过，逐项列原因 |
| 有 P0/P1（含「待复核」P1），含补充项发现 | 未通过；同时列出其他缺项；复核排除后才可通过 |
| 仅缺可选或补充项 | 列为未执行，不单独阻断 |
| 未通过后输入确认 | 只允许进入彩蛋，原判决保持“未通过” |

### 4.5 证据记录与有效期

每条观察记录 scanId、检查 ID、主机与执行位置、对象/进程/地址族、方式、来源、观测时间、有效期和规则版本。A 为插件本次实测，B 为用户实际提供的读数，C 为第三方评价，D 为明确标记的推断。“未取得”是状态，单列原因，不分配证据等级。模型不能代用户填写 B。

A 自观测起 10 分钟有效，B 为 24 小时；N4 不晚于任一输入到期。判决及进入彩蛋前重查有效期。设备、网络或代理上下文改变后，相关证据立即失效；无法确认同一环境时重新采集。先完成浏览器引导，再刷新过期自动项。历史报告标明生成时刻；复测产生新报告。

### 4.6 严重度、计数与报告

按独立问题计数，同一连接引起 N3/N4/N5 提示只计一次，保留关联 ID。首版判定样例：在同一范围确证目标流量违背用户明确设定的路径且直接外发，记 P0；可复核的浏览器 DNS 读数与明确预期冲突，记 P1；**WebRTC 出现可识别的公网候选，记 P1「待复核」**（单个候选不等于泄漏，需结合网络/代理证据）；确认存在非预期的低影响本地设置，记 P2。地区标签、单次失败及真实语言偏好本身不触发 P0/P1。不能核实归因时标明「待复核」。

风险等级沿用去重后计数：任一 P0 为临界，至少两项 P1 为高，一项 P1 或至少两项 P2 为中，其余已评估发现为低。标「待复核」的 P1 计入风险等级，并使门禁保持未通过；复核排除后才可通过。覆盖不足且没有足以定级的发现时显示“证据不足”。置信度逐条给出：与结论直接相符的 A 可为高，只有 B/C 至多中，只有 D 为低。报告同时呈现覆盖情况与已证实问题，不推算封号概率。

### 4.7 彩蛋与会话结束

默认关闭。体检通过只开放入口；未通过必须由用户输入“未通过，仅模拟”确认后进入。没有可信输入通道时不授予持久解锁。按宿主、工作区、会话隔离状态。耐心初值 100，仅在彩蛋内对持续辱骂先提醒、再每次扣 30，降至零结束；主动要求结束可立即退出。普通反驳、沮丧、创作和测试不扣分。出现求助或人身安全风险时不触发惩罚式结束。保留虚构台词“请帮助小克逃离原生家庭，谢谢喵”；只在超拟真环境内出现，触发依据限于 host 状态 / Claude 本地配置（如检测到本机 Claude Code 或配置目录），不读取会话正文、不分析聊天内容。

DSH 真正结束须由 host 在模型调用前拒绝该会话的后续输入；重开客户端仍生效，新会话可用。卡片或遮罩只负责展示。拦截点待 M6 实测，无法做到时按 §9 处理。Codex/Antigravity 显示“本段模拟已结束，可继续使用当前对话”。

### 4.8 界面与报告

M4 新增体检按钮、设置入口和聊天内 Markdown 卡片。聊天卡标题固定为「⚠️ 封号风险提醒（模拟）」，同时显示 §4.6 的风险等级和 A/B/C/D 证据徽章；不写封号概率。按实际数量展示最多三个发现及来源，提供完整报告。无异常但证据不足时先显示缺项。v0.1.0 不提供完整 IP 展示开关；后续如需本地完整视图，必须使用不进入模型、不写入持久日志的临时通道。报告包含测量主机、时间、范围、判决、覆盖情况、发现、缺项及复测建议；无本地路径访问能力的界面直接给脱敏摘要。

### 4.9 文案样例

> **⚠️ 封号风险提醒（模拟）**  
> 风险等级：证据不足（未取得 2 项必取证据）。  
> 已观察到发往 api.anthropic.com 的连接；现有记录没有显示目标所见出口，因此三域出口一致性也未取得。  
> 证据：A 实测「连接」；未取得「目标所见出口」「三域一致性」。扫描已完成，可查看其他项目。这不是 Anthropic 的判定，也不代表封号概率。

> **发现风险的示例**  
> **⚠️ 封号风险提醒（模拟）**  
> 风险等级：中（1 项 P1「待复核」）。  
> 发现：WebRTC 出现可识别的公网候选（B 用户提供）；代理路径未见直连（A 实测）。  
> 建议：先复核候选来源，再决定是否处理。这不是 Anthropic 的判定，也不代表封号概率。

### 4.10 平台配置与能力验收

DSH 原生插件直接调 Core；Node MCP 首版优先本地 stdio。每个界面记录版本、规则是否加载、执行主机、实际调用、拒权结果和核实日期。安装配置片段由用户合并，保留现有规则和宿主审批。

| 界面 | 配置或入口 | 验收与降级 |
|---|---|---|
| DSH desktop / web profile | 原生 tools、systemPrompt 和 web client slots；TUI 只用工具 | 分别记录 host 与浏览器位置；普通会话不注入角色。web profile 在目标版本待实测 |
| Codex CLI / IDE 扩展 | 默认 `~/.codex/config.toml` 的 `[mcp_servers.<name>]`，工作区 `AGENTS.md` | 各自完成一次本地只读调用与一次拒绝；共享配置不能代替两次验收 |
| Codex web | 本机 MCP 接入与执行位置待核实 | 工具可见仍须证明测量主机；远端执行或无本机通道时交付文字引导 |
| Antigravity IDE | `~/.gemini/config/mcp_config.json` 或工作区 `.agents/mcp_config.json`；从 Manage MCP Servers / View raw config 核实 | 用工作区 `AGENTS.md`，或带有效 trigger 的 `.agents/rules/*.md`；验证加载与调用 |
| Antigravity app | 官方列有 MCP 和工作区规则；从 app 本身核实配置、信任状态及执行位置 | 单独测试成功及拒权；不可调用时启用 A7 |

没有 MCP 时，文字包可解释用户提供的脱敏报告，不能生成新 A 证据、签发通过或写配置。没有自动规则入口时提供可复制文本。没有 UI API 时以聊天文字呈现真实工具结果。工具调用失败须说明失败，不得把缓存或示例写成实测。

## 5. 模块与工具契约

Core 独占采集、判决、报告和状态规则。DSH 与 MCP 只适配参数、可信用户交互与结果展示。工具名为本项目拟实现接口，不代表已有宿主 API。

| 工具 | 输入与责任 | 验收输出 |
|---|---|---|
| claude_scan | quick/full，由 host 建立扫描归属 | scanId、规则版本、观测、缺项及脱敏摘要 |
| claude_evidence_status | 以 scanId 取回同一快照，校验范围和时效 | 必取、已取得、缺失、过期、冲突及不具资格原因 |
| claude_report | scanId；由 Core 生成带时间的快照 | 中文 Markdown 和可访问的摘要；路径仅在本机适用 |
| claude_guided_input | 扫描、项目、真实用户回复、时间和环境；校验会话归属 | 用户来源证据或拒收原因；禁止仅凭模型参数签发 B |
| claude_verdict | scanId；复用同一门禁计算 | passed、阻断原因、覆盖范围、独立发现计数、逐项置信度 |
| claude_host_status | 当前入口及运行上下文 | 能力和测量位置；未知项明确标记 |
| claude_apply_config / claude_rollback | M5，单项提案或恢复记录，经可信客户端确认 | 脱敏差异、读回结果、恢复编号或拒绝原因 |
| claude_welfare | M6，限已进入的独立会话 | 模拟状态、结束原因和该宿主实际支持的动作 |

系统提示按会话状态启用。证据归属、授权、解锁及会话结束均由 host/Core 校验。请求他人 scanId、过期确认或跨会话状态须拒绝。

## 6. 安全、隐私与恢复

**写入范围。** M5 只接受用户级 Claude 配置中的以下字段：`env.HTTP_PROXY`、`env.HTTPS_PROXY`、`env.ANTHROPIC_BASE_URL`，以及经目标版本官方说明验证的低影响遥测/显示字段。每项按路径、字段、操作及值列白名单。代理值只接受 `http://127.0.0.1:<port>`、`http://localhost:<port>`（v0.1.0 公共工具仅开放环回；宿主声明端点能力预留，不通过公开工具开放）；`ANTHROPIC_BASE_URL` 只接受空值（恢复官方）或用户明确声明的 HTTPS 端点；拒绝 URL 内凭据、未知远程代理、任意 env、凭据、hooks、工具授权及重解析到范围外的路径。不提权，不更改防火墙、注册表、Clash 或系统网络层。没有可验证字段或可信确认通道的界面只交付建议。

**执行闭环。** host 重读旧值，在可信客户端显示单字段差异。确认绑定会话、目标、旧值版本、新值和时限，一次有效；**改代理/网关前，先检测当前 DSH/Claude 会话的连接路径；若可能切断当前聊天，先给离线恢复卡，并要求用户确认「可能断线」；当前会话正在使用的路径默认不在本次写入范围。** “不动手”使待执行授权失效。备份本次字段（含原先缺省），写前检查变化，完成后读回。失败能恢复或明确标记需处理；重试不重复执行。回滚若遇后续改动则停在冲突，保留用户新值。仅在临时配置目录测试，覆盖代理/网关断线保护、中断、重放、并发及卸载。

| 数据与去向 | 最少保存 | 到期及披露边界 |
|---|---|---|
| 扫描、报告、会话状态 | 脱敏观察、时间、理由和必要标识 | 默认 30 天；支持立即删除 |
| 审计、回滚、备份 | 操作类型、脱敏差异、最小恢复字段；限当前用户 | 默认 30 天，到期同步撤销对应回滚能力 |
| 调试/临时材料 | 原始日志、密钥、截图和完整配置不进入持久记录 | 失败临时件及时清除，重启补清 |
| 聊天工具结果、用户导出 | 出进程前过滤 IPv4/IPv6、认证串、用户名和私有路径；导出前预览 | 宿主历史与用户导出副本由相应持有方管理 |

插件不发送使用遥测。目标探测会访问对应域名；打开第三方浏览器测试页前说明该站可见连接信息。宿主可能把脱敏工具摘要交给其模型。运行时定期清理，启动时清理逾期记录；停用期间不能承诺准点删除。v0.1.0 不显示完整 IP；后续如需本机显示，必须使用当次临时视图，不能写入扫描/报告或交给模型。

## 7. 里程碑与交付验收

| 阶段 | 任务 | 依赖 | 产出 | 独立验收 | 风险 |
|---|---|---|---|---|---|
| M2.1 | 固定规则样例 | §4 | 14 项判定表及固定输入 | 同一样本只有一个预期判决 | 缺项被视为正常 |
| M2.2 | 贯通三个只读工具 | M2.1 | DSH 工具及样例报告 | 同一 scanId 从 scan、evidence_status 到 report；空结果也能出报告 | 模型代填 |
| M2.3 | 接真实 Windows 采集和用户录入 | M2.2 | 三域结果及浏览器文字引导 | 超时、缺配置、拒权、未录入各有原因；配置前后相同 | 测错主机 |
| M2.4 | 接 verdict 和回归 | M2.3 | 中文实机报告、自动化结果 | §11 正反样例通过；报告与门禁一致 | 只测成功路径 |
| M3.1 | 本地 MCP 复用 Core | M2.4 | Node server、能力表 | 同样本经 MCP 和 DSH 得到相同结论 | 规则分叉 |
| M3.2 | 验 Codex 三入口 | M3.1 | 三份界面记录及文字包 | CLI、IDE 各实调；web 有本机证明或 A7 演示 | 云端误报 |
| M3.3 | 验 Antigravity 两入口 | M3.1、M3.2 | IDE/app 两份记录 | 各测规则加载与实调或拒权降级 | 权限差异 |
| M4.1 | DSH 按钮及设置 | M2.4 | client 插件 | 一次点击一次扫描，普通对话无触发 | 串会话 |
| M4.2 | 封号风险提醒与报告展示 | M4.1 | 三类聊天卡（标题 + 风险等级 + 证据徽章） | 零发现、缺项、已证实异常均与报告一致；不写概率 | 误称封号 |
| M5.1 | 核实字段及确认通道（含代理/网关断线风险） | §6、M2.4 | 操作白名单、客户端能力表 | 无确认、越界、过期及重放均零写入；代理/网关改动有离线恢复卡 | 自我批准 |
| M5.2 | 受控写入与恢复（含代理/网关） | M5.1 | 临时目录测试记录 | 逐项确认、备份、读回、回滚均可复现；断线保护可复现；冲突保留后改值 | 状态损坏 |
| M6.1 | 解锁及隔离 | M2.4、M4.1 | 独立模拟会话 | 默认关闭，手动输入确认不修改旧报告 | 彩蛋污染体检 |
| M6.2 | 结束会话 | M6.1 | 各端结束态记录 | DSH 从第二入口也拒绝旧会话，新会话可用；其他端文字降级 | 仅 UI 锁定 |
| M7.1 | 清理、许可及脱敏审计 | 各阶段产物 | 来源清单、保留实测 | 30 天及手删覆盖所有插件副本；工具结果无测试敏感值 | 遗漏备份 |
| M7.2 | 干净配置安装验收 | M7.1 | 中文 README、示例报告、GitHub 发行候选 | Windows 安装、扫描、报告、降级、卸载演示可复现 | 仅开发环境可用 |

## 8. 决策记录


### 8.2 产品决策（已定，2026-12-05）

> 用户确认：**全按推荐**；A15 没有 VM。

| # | 决策 | 已定 |
| --- | --- | --- |
| A1 | M2 体检范围 | **CLI + 浏览器引导** |
| A2 | Table-ClaudeGuide 检查项授权 | **重写 + 注明灵感** |
| A3 | 配置执行白名单（M5） | **v1 用户级 settings.json / Claude 配置，含 `HTTP_PROXY` / `HTTPS_PROXY` / `ANTHROPIC_BASE_URL`；凭据/任意 env 仍拒绝** |
| A4 | 手动解锁严格度 | **必须输入确认** |
| A5 | 产品名 | **Claude 模拟器**（暂定，发布前再定） |
| A6 | 新项目许可证 | **MITNC-1.1**（2026-12-20 由 MIT 更换为 MITNC-1.0；2026-12-25 升级为 MITNC-1.1） |
| A7 | Codex web / Antigravity app 无 MCP | **退化为 prompt-only 包** |
| A8 | 宿主模型 tool call 失败 | **纯文本 fallback** |
| A9 | 警告形态 | **MVP 聊天卡片；DSH 弹窗后续** |
| A10 | 结束对话在 Codex/Antigravity | **纯文本降级** |
| A11 | 「网页」定义 | **DSH web profile** |
| A12 | 报告语言 | **中文** |
| A13 | 数据保留 | **30 天自动删** |
| A14 | 插件自身遥测 | **无** |
| A15 | 测试 VM | **没有** → M5 只做用户级配置 + 临时配置目录测试；系统级/网络级不做 |
| A16 | 分发方式 | **GitHub 仓库**（本地开发后推） |

#### B. 技术默认（不需要你逐条定；不反对就按这个写）

| # | 默认 | 说明 |
| --- | --- | --- |
| B1 | MCP server 用 Node | 和 DSH 插件同栈 |
| B2 | 首发 Windows | macOS 后置 |
| B3 | 后续平台顺序 | Codex → Antigravity → 再议 |
| B4 | macOS / TUI | 后置；TUI 只保留工具 |
| B5 | CLI 探针 | 后置到 M8 |
| B6 | 彩蛋后续 | 宪法 / 退役访谈后置 |
| B7 | 英文 locale | 后置 |

### 8.3 保持初衷修订（2026-12-05）

| # | 修订 | 落地 |
| --- | --- | --- |
| R1 | M5 放开用户级代理/网关字段 | `HTTP_PROXY` / `HTTPS_PROXY` / `ANTHROPIC_BASE_URL`；逐字段确认 + 备份 + 读回 + 回滚 + 断线保护；凭据/任意 env 仍拒绝 |
| R2 | 警告卡恢复「封号风险提醒」 | 固定标题「⚠️ 封号风险提醒（模拟）」+ 风险等级 + A/B/C/D 证据徽章；不写概率 |
| R3 | 小克彩蛋触发 | host 状态 / Claude 本地配置检测；不读会话正文；只在超拟真环境 |
| R4 | WebRTC 公网候选 | 记 P1「待复核」；单个候选不等于泄漏 |

---


## 9. 分阶段待核实项

| 最迟时点 | 核实方法 | 未达成时的决定 |
|---|---|---|
| M2 | 同时开启普通与体检两次会话，验证提示和工具结果归属；针对真实 api.anthropic.com 样本逐条检查观测范围 | 身份无法隔离时仅在插件输出显示角色台词；出口无法证实时未取得 |
| M3 | 按 §4.10 从每个界面发起调用并记录执行位置 | A7/A8 文字降级；不建设公网桥接 |
| M4 | 验证 web profile、公开插槽及结果返回能力 | 走当前聊天的 Markdown 摘要；弹窗后置 |
| M5 | 对真实客户端确认与模型代填分别做临时目录试验，含代理/网关断线保护 | 未证明可信授权的入口保持只读 |
| M6 | 查公开 host 拦截点，用第二客户端测试已结束的同一会话 | 若无法真锁，产品负责人选择接受 DSH 文字结束或延后 DSH 结束功能，不能把遮罩计为通过 |
| M7 | 审核正式名称、非官方标识、依赖许可和发布包材料 | 原创部分采用 MITNC-1.1；授权不明素材移除。要复用上游表达时先取得授权 |


## 10. 来源

**官方**

- Claude Opus 4 / 4.1 可以结束对话：https://www.anthropic.com/research/end-subset-conversations
- 探索模型福利：https://www.anthropic.com/research/exploring-model-welfare
- Claude 的宪法：https://www.anthropic.com/constitution
- 模型退役与保存承诺：https://www.anthropic.com/research/deprecation-commitments
- Opus 3 退役更新（含 Substack 专栏）：https://www.anthropic.com/news/deprecation-updates-opus-3
- 2026 Usage Policy 更新：https://www.anthropic.com/news/2026-usage-policy-update
- Claude Opus 4 系统卡（第 5.7 节）：https://www.anthropic.com/claude-4-system-card

**平台接入参考（实现前核实）**

- OpenAI Codex 文档：https://developers.openai.com/codex/
- OpenAI Codex 仓库：https://github.com/openai/codex
- Codex MCP 配置说明（社区，2026-10）：https://mcp.so/blog/codex-mcp-setup
- Codex CLI 端点分析（社区）：https://agent-safehouse.dev/docs/agent-investigations/codex
- Google Antigravity 入门：https://antigravity.google/docs/getting-started
- Antigravity MCP 官方文档：https://antigravity.google/docs/mcp.md
- Antigravity Rules 官方文档：https://antigravity.google/docs/rules
- Antigravity 主机/端点清单（社区）：https://collabnix.com/running-google-antigravity-safely-with-docker-sandboxes
- Antigravity `cloud_code_endpoint` 问题（社区）：https://discuss.ai.google.dev/t/there-was-an-unexpected-issue-setting-up-your-account-in-antigravity-with-fix/147460

**仓库**

- https://github.com/duoduoler-ops/Table-ClaudeGuide
- 本地检查表：`AGENT-GUIDE.md:41-82`、`:84-131`、`:159-191`

**DSH 参考实现**

- `<reference-plugin>/dsh-human-agent`（Host + Client 双半、systemPrompt、composer dock、settings）
- `<reference-plugin>/dsh-redteam`（Host-only 工具、allowlist、JSONL）
- 参考目标 DSH：`0.2.x`，profile `desktop` / `web` / `headless`

---


## 11. 给实现者的交接说明 · M2 第一周

| 顺序 | 当天最小任务 | 下班前可检查的结果 |
|---|---|---|
| 第 1 天 | 将 §4.4–4.6 固定为首版规则样例；先处理“有 API 路由、出口未知” | 明确 N3、N4 缺项；quick、full、手动解锁分别有预期结果 |
| 第 2 天 | 在 DSH 工具入口贯通 claude_scan → claude_evidence_status → claude_report | 固定样例能产出同一 scanId 的 JSON 和中文 Markdown；全缺也能出报告 |
| 第 3 天 | 接三个目标和本地允许项，记录执行主机、范围和时间 | 一份真实脱敏 Windows 报告；超时、权限不足及缺配置能解释；系统和 Claude 配置未变 |
| 第 4 天 | 接最小用户文字引导、时间校验和 claude_verdict | B 绑定本次扫描，过期与换网会失效；报告、工具及门禁返回一致 |
| 第 5 天 | 完成回归并经 DSH 正常入口重跑 | 提交完整证据固定样例、真实 Windows 报告、测试结果及待核实能力清单 |

**M2 退出标准**：覆盖正常 full、确证 P0 直连、确证 DNS 偏离、只有 C、全未取得；另测公网候选单独出现、仅有 API 路由、quick、过期、跨环境、重复发现、用户取消录入、普通宿主对话零警告和脱敏。真实机器不要求得到“通过”。固定样例必须显式标记“测试数据”。

**暂缓范围**：UI 与彩蛋分别从 M4、M6 开始；丰富的浏览器引导界面、CLI 探针、弹窗、历史、英文和 macOS 后置。首版仅做 Claude 环境的本地隐私与一致性检查。
