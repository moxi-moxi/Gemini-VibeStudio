# Gemini-VibeStudio 3.0 独立桌面客户端架构文档

## 1. 产品定位与设计原则
**Gemini-VibeStudio 3.0** 是基于 Electron（`45.6.0`）的极简三栏 AI 桌面工作台，聚焦**「`Gemini Web` 零风控方案讨论」**与**「双协议本地编码工作台（原生 `Gemini API` + 可选 OpenAI 兼容通道）」**双端协同，直连本机代码仓、Shell、Git 时光机、标准 MCP 扩展与 Office/OCR 工具链；3.0 在 2.0 基础上全面对标主流 AI 编码客户端（规约与技能、实时可视化、右侧工作台、权限与命令白名单）。

核心工程铁律：
- **完全独立自包含**：内置 Chromium 与离线 `proxy/node_modules`、`runtime/rtk.exe`；本地 MCP Proxy 与部分扩展通过 `node` 命令启动，**运行机需已安装 Node.js 22+ 并加入 `PATH`**（`scripts/doctor.ps1` 会体检）。
- **版本隔离红线**：产品 1.0 目录（`../Gemini-VibeStudio`）与 2.0 目录（`../Gemini-VibeStudio-v2`）仅作只读封存；3.0 在独立工作目录维护全部源码、配置、端口（`33006` MCP Proxy / `33007` 控制中心后端）与持久化状态（`profile-electron/`、`state/`）。
- **零随系统自启动**：严禁写入 Windows 启动文件夹、注册表 `Run` 或计划任务，客户端始终按需手动启动。
- **零账号风控红线（零自动化注入、零 CDP）**：严禁向 `gemini.google.com` 或 Google 认证域注入脚本桥、DOM 自动化或启用 `webContents.debugger`。
- **渲染层零内联事件**：HTML 与动态拼接的模板中不得出现 `onclick=` 等内联事件属性（`verify:m7-*` / `verify:m8` 会扫描）。

---

## 2. 双视图协同与核心技术架构

### 2.1 左视图：`Gemini Web` 官方网页端（`Ctrl+1`，先方案）
- 通过 `WebContentsView` 独立承载 `https://gemini.google.com`；
- `desktop/main/google-auth.js`：对齐净化 `User-Agent` 与 `Sec-CH-UA` Client Hints（`navigator.webdriver === false`），认证域零注入；新增并导出 `isGeminiChatThemeRoute(urlStr)`，将主视觉融合限制在对话工作区路由（`/`、`/app`、非功能子页的 `/app/*`、`/gem/*` 及 `/u/<n>` 前缀），访问 `/usage`、`/settings`、`/gems`、`/saved-info`、`/scheduled`、`/subscriptions` 等官方子页时自动退让；
- `desktop/main/browser-auth-bridge.js`：官方 Chrome / Edge 安全登录通道（持久化 `official-auth-profile/`）；
- `desktop/main/window.js` 通过 `themeSyncChain` 串行增量队列（配 `clearAppliedThemeCss`）与 `did-navigate-in-page` 实时响应 SPA 路由变更（`did-finish-load` 改为 `{ forceReapply: false }` 消除冷启动二次重插抖动，`trayController` 空指针全守卫）；配合 `desktop/bridge/gemini-theme-dark.css` & `gemini-theme-light.css` 的 `:root:has(chat-window, ...)` 双重守卫与 GM3/Material 3 背景 Token，对话页与官方功能子页均跟随 `nativeTheme` 无断层自适应切换与三档字号缩放（`85%` / `92%` / `100%`）；支持 Web 视图原生右键菜单、`will-download` 保存反馈与 `did-fail-load` 中文网络重连页；顶栏下方采用全局可见的「曜石星棱蓝青流光」加载进度条，顶栏右上收敛为**方案 A 单一交接入口**（移除左上重复按钮，`#topSmartPill` 与 `#btnTopHandoffTrigger` 互斥切换），且 `#btnToggleDrawer` 位于 `#btnCmdPalette` / `#btnThemeToggle` 左侧（无分割线，保障 `code` / `web` 双视图切换 0px 位移）。

### 2.2 右视图：原生 `Gemini API` 编码工作台（`Ctrl+2`，后编码）
- **安全凭据层**（`secret-store.js`）：Electron `safeStorage`（Windows DPAPI）加密保存 `GEMINI_API_KEY` 与各兼容 OpenAI 渠道 `compatKeys`（按渠道 ID 单独增删改），日志、快照与诊断输出自动脱敏绝不泄露明文。
- **双协议引擎层**（`engines/gemini-api-engine.js` & `engines/openai-compat-engine.js`）：
  - 原生 Gemini API：SSE 流式、Thinking 档位、JSON Schema 清洗、多轮 Function Calling、截图原生 `inlineData` 回传与 `plan` 只读按 `risk === 'read'` 过滤；
  - 轻量 OpenAI 兼容通道：`COMPAT_PROVIDER_PRESETS` 全面对齐 2026-12 最新旗舰预设（DeepSeek V4.1 `deepseek-flash`/`deepseek-v4-pro` 1M、硅基流动 `DeepSeek-V4.1-Flash`/`DeepSeek-V4-Pro`/`GLM-5.3` 1M、阿里云百炼 `qwen3-coder-plus`/`qwen3.7-plus`/`qwen-plus` 1M、OpenRouter `anthropic/claude-sonnet-5`/`openai/gpt-5.4`/`deepseek/deepseek-v4-flash` 1M、本地 Ollama `qwen3-coder:30b`/`glm-4.7-flash` 128K + 自定义）、HTTPS 与本机/局域网 HTTP 校验（127.0.0.1 环回直连/可选全局代理隧道）、小写 JSON Schema 清洗、SSE `reasoning_content` + 跨 chunk `<think>...</think>` 流式拆解、增量 `tool_calls` 聚合与参数 JSON 容错、**多轮工具调用原样回传 `reasoning_content`（兼容 DeepSeek V4.1 思考模式校验）**、支持 `max`（极致）及 `off -> none` 等 5 档思考映射，遇 400 自动按 `stream_options`、`reasoning_effort (max -> high -> 剥离)` 及纯文本模型 `image_url` 文字占位三级降级重试，以及 `generateText` 驱动 `/compact`/交接提纯；
  - 原生 Gemini API 与通用档位兜底：`DEFAULT_API_MODELS` 补齐 `gemini-4-carbon`/`gemini-4-hydrogen` 与 `gemini-4-neon`（默认首位不变）；`buildThinkingConfig` 原生支持 Gemini 4 五档映射（`off -> LOW (includeThoughts: false)`、`low|medium|high|max -> LOW|MEDIUM|HIGH|XHIGH`，Gemini 3 保持 `MINIMAL..HIGH`，2.5 保持 `24576`）并在遇到不支持 `XHIGH` 返回 400 时自动回退 `HIGH`；`estimateTurnCostUsd` 补充单次请求 `>200K` 长上下文阶梯单价（`$4/$18`），`runTurn` 逐轮累加当次费用避免跨轮次失真。
- **多会话编排器**（`code-orchestrator.js`）：
  - 会话通过 `compat:<providerId>:<modelId>` 统一路由至 `'openai-compat'` 或 `'api'`，支持纯兼容渠道无需 `GEMINI_API_KEY` 独立开工、同一会话 Gemini ↔ 兼容模型无损切换、及兼容调用次数/Token 与 Gemini 月预算独立统计隔离；`upsertCompatProvider` 保存上下文上限时同步调用 `syncSessionsMaxTokensForProvider` 刷新同渠道空闲会话的 `maxTokens`（不干扰密钥）；`apiBudgetPreset` 支持 `['pro', 'ultra5', 'ultra', 'custom', 'unlimited']` 五档（含 Google AI Ultra 5x `$40/$32` 与 20x `$100/$80`），新增 `calibrateApiMonthUsd()` 与 `engine:calibrate-usage` 支持用户手动校准 Google Cloud 月账单已用金额；
  - 新增 `modelThinkingPrefs` 持久化按模型独立记忆思考档位（DeepSeek 模型未定制时默认 `'high'`，Gemini 4 与兼容模型均支持保存 `'max'` 极致档位）；`saveEngineConfig` 强制 `apiWarnUsd <= apiMonthBudgetUsd` 并在修改默认模型/思考深度时双向同步 `thinkingLevel` 与 `modelThinkingPrefs[defaultApiModel]`（配合 `clampThinkingForModel` 与默认模型切换自动校准有效思考档位），消除设置页与工作台脱节；同时通过 `config-updated` 附带最新 `catalog` 实现设置的跨视图实时同步；
  - 会话/排队与插队：**单会话串行执行 + 内存态待发队列**——运行中调用 `sendTurn` 不再硬拦，默认入队 `queuedTurns`（按会话严格隔离、最多 10 条、**仅驻留内存不写磁盘 JSON** 防重启误发扣费），支持 `cancelQueuedTurn` 取消、`interruptAndSendQueuedTurn` 中止当前轮优先执行、`stopTurn` 清队列并无损返回 `restoredQueue` 退回前端草稿，以及单步 `detachRunningTool` 将常驻命令不杀进程放行进入下一步；
  - 权限与时间线：**权限口径唯一**——`permissionMode`（`read_only` / `safe` / `turbo`）是唯一运行态权限源，`mode`（`plan` / `code`）由其推导（`read_only` ↔ `plan`），`/plan`、`/code`、权限选择器、命令面板默认权限切换均走同一路径；助手输出为按时序的 `blocks[]`，内置工具 `update_todo`（Todo 清单）、`ask_question`（交互选择题）、`load_tool_group`（按需解锁工具组）、`read_skill`（读取已索引技能）；
  - 上下文注入：规约与技能模块（项目规约块 + Skills 索引）+ 工具路由说明 + Windows PowerShell 5.1 执行规范（禁 `&&`/`||`、禁多行/含引号 `python -c "..."`、运行 `.ps1` 直接 `& '路径'` 禁套 `Start-Process -Wait -RedirectStandardOutput`、纯探测可加 `; exit 0`）+ 可选「通用工程工作流规则」（`config/studio.json` 的 `inject_workflow_rules`，内置通用版「全面测试三层验收」条款：要求真交互实操、多状态/多视口覆盖与逐屏目视核查，严禁仅靠静态截图）；`/技能` 的 `SKILL.md` 正文与 `@` 引用文件内容由主进程**在发送前直接注入**；
  - 健壮性：应用重启后遗留的 `streaming` / `pending` 状态在读取会话时统一收口为已中断；API/网络/沙箱类英文报错统一翻译为中文提示（`friendlyErrorMessage`）；
  - 压缩与交接：`distillSessionContext` 统一驱动「导出交接单」「原地压缩」「带摘要新开会话」；`exportSessionToHandoff` 先于备份归档采集 `sess.todoState` 任务清单及脱敏后项目 `AGENTS.md` / 原有 `HANDOFF.md` / `TASKS.md` 参考；`importHandoffToSession` 与 `mcp-ipc.js` 协同遵循「明确文件所属 `matched.alias` > 当前会话绑定 `sess.workspace` / `workspaceAlias` > 全局主工作区」优先顺序（不误读其他项目），并在 `HANDOFF.md` 超过 `9500`/`12000` 字时附加显式 `read_files` 补读提示。
- **规约与技能**（`workspace-brain.js`）：扫描 `AGENTS.md` / `CLAUDE.md` / `GEMINI.md` / `.agent-handoff/MEMORY.md` / `.cursor/rules` / `.codebuddy/rules`（单文件与总量截断）与多端 Skills 分层索引（`name` + `description` + `SKILL.md` 路径）；`resolveSlashSkillPrompt` 直注技能正文；`readSkillContent` / `findSkillByName` 供 `read_skill` 使用（路径限定在已扫描索引内）。
- **`@` 文件引用**（`context-references.js`）：`@相对路径` 指主工作区、`@别名/路径` 指已挂载参考副仓；预读文本（单文件/总量上限、二进制跳过、越界拒绝），并把正文中的 `@` 前缀去掉以消除与后端 `@alias/path` 语法的歧义。
- **动态工具路由**（`tool-router.js`）：按意图加载工具组（`TOOL_GROUPS` 完整涵盖 `core`、`browser`、`office`、`memory`、`ops`），`hasSkills` 时附带 `read_skill`。
- **命令通道与白名单**：
  - `stream-command-runner.js`：策略校验（`config/policy.json`，引号内符号不误杀）、工作目录/删除目标沙箱校验、流式输出、中止进程树、**非零退出码标记失败**、写 `state/logs/audit.log`、Python 环境按 `<ws>/.venv → <ws>/venv → 系统 Python` 路由（不注入本工具自身 `.venv`）；新增 `child.on('exit')` 宽限释放机制（默认 `450ms` 内若 `close` 未到达则安全销毁管道句柄并 `child.unref()` 返还 `pipeInherited: true`，避免启动后台服务后因继承 stdout 死锁 `180s` 超时或误杀服务）及 `detachSignal` 手动转后台能力（不杀进程返还 `detached: true` + `pid`）；
  - `command-whitelist.js`：会话级 / 项目级免确认规则（匹配、链式与破坏性命令识别）；输入栏权限选择器底部可查看/撤销/清空两级规则，设置中心可管理项目级规则。
- **Diff 与回滚**（`diff-engine.js`、`workspace-explorer.js`）：行级红绿 Diff；编辑前快照（单文件 ≤64MB、单会话快照目录 ≤512MB，超限按时间裁剪旧快照；超大文件不留快照且回滚时明确提示改用 Git 备份，不会静默回退到 Git HEAD 覆盖其他未提交改动）与单文件回滚（新建文件回滚即清理；同一文件在本步之后若还有未回滚的写入，`rollbackToolFile` 返回 `LATER_EDITS` 要求确认，`force` 后将这些后续步骤标记为 `superseded`）；工作区目录懒加载与只读预览；本地预览 URL 校验（`localhost` / `127.0.0.1` / `[::1]`）、端口探测（IPv4 + IPv6）。
- **静态预览服务**（`workspace-explorer.js` 的 `createLocalPreviewServer`）：按项目根目录分配 token 隔离（`/<token>/相对路径`）；向托管的 HTML 注入 `__vibe/client.js`，把 `console` / 未捕获错误经 `postMessage` 回传右侧「预览」页签的**页面控制台**（宿主校验 `ev.source` 为预览 iframe），并通过 SSE（`__vibe/events`）监听项目文件保存（递归 `fs.watch`，忽略 `node_modules` / `.git` 等目录）实现热刷新；外部开发服务器跨源，不走此注入路径。
- **开发服务器回环代理**（`createDevPreviewProxyManager`）：对 `localhost` / `127.0.0.1` / `::1` 上的开发服务器，在 `127.0.0.1` 随机端口起反向代理（每个目标一个实例，页面仍位于代理根路径，绝对路径资源可正常加载）；对 `text/html` 响应注入仅含控制台回传的 `/__vibe/client.js`，其余内容原样透传，WebSocket Upgrade 透传以保证 HMR，改写 `Host` / `Origin` / `Referer` 与自指向的 `Location`；非回环地址与本工具自有端口不代理，代理失败时渲染层降级直连原地址。
- **灯箱图片操作 & Electron 45 异步剪贴板**：`mcp-ipc.js` / `window.js` 全量适配 Electron 45 异步 `clipboard` 读写与 `ClipboardItem` + `Blob`（`image:copy` 与 `image:save-as`）；`handoff-manager.js:copyFileToWindowsClipboard` 采用异步 `execFile` Promise 彻底解除 Win32 OLE 剪贴板死锁。
- **跨 Agent 交接**（`handoff-manager.js` / `app.js` / `settings-center.js`）：与 Antigravity / WorkBuddy / CodeBuddy 双向交接 `.agent-handoff/HANDOFF.md`（按视图区分静默策略，切入 Web 对齐基线哈希防误弹）；顶栏菜单与「设置 → 常用项目 → 交接单」弹窗的两处「写入离线快照」在目标文件已存在时均触发二次确认（`confirmDialog` 4 位置参数 / 内联 `.sc-hf-snap-warn` 提醒条）防止误覆盖人工或 AI 编写的详细交接单。

### 2.3 渲染层
- `renderer/index.html`：三栏工作台 + 全屏五页签设置中心（`通用设置 → 账号与模型 → 常用项目 → 扩展与技能 → 诊断与日志`，侧栏底部带 `Author · MOX` 署名）：
  - **通用设置**：Visual Studio Dark/Light 双主题、对话区字号比例、「编码执行与安全默认项」（默认权限 / 最大工具轮数 / 项目命令白名单）、桌面行为及「关于（作者：MOX）」卡片；
  - **账号与模型**：按「先 Gemini Web → 再 Gemini API（细分 `新建会话默认配置` 与 `本月用量与预算护栏`，模型数归位右上徽标，切换默认模型联动刷新可用思考深度芯片并双向同步记忆，用量行压成紧凑单行配 `校准已用` 且不限预算模式独立去护栏提示，订阅档位列齐 `AI Pro ($10)` / `Ultra 5x ($40)` / `Ultra 20x ($100)` / `自定义` / `不限预算` 五档，预算开关独立拨动即时落盘、严格校验 `提醒阈值 <= 月上限`，选不限预算隐藏限额行且切回自动恢复护栏；另经 `getSnapshotAuthSig` 消除自触发回声整页重建、配合 `modelsRenderSeq` 防止连续连点乱序重绘）→ 兼容 OpenAI 协议模型（可选折叠卡，多渠道管理弹窗与 5 大一键预设：未拉取先呈空态、拉取后统一纵向单行滚动列表且初始全为未选灰态→点选变绿、顶部已选绿色胶囊、>8 项自动显示搜索筛选、`>80` 项先展 60 项支持展开全部、预设推荐置顶一键勾选、底部手动 ID 栏与筛选 IME 守卫）→ 后网络代理」顺序排布；
  - **常用项目**：`打开目录 | 交接单 | 改别名 | 移除` 四按钮、按「含交接单」筛选及弹出式项目交接单管理；
  - **扩展与技能**：`MCP 服务 (enabled/total)`（内置扩展防误删、`mcpServers` JSON 快速粘贴与多端生态导入导出）与 `规约与技能`（命中预览置顶含显式项目下拉、`技能来源目录管理` 默认折叠）；
  - **诊断与日志**：4 张纯运行态 KPI（本地工具服务 → Gemini Web 会话 → Gemini API 通道 → 运行环境健康）、`运行环境健康` 默认展开双列网格、折叠标题栏一键 `复制脱敏诊断` 及双行日志检索工具栏；
  - 全站折叠区统一左侧 `▸` 箭头、全站切换统一 `.switch` 开关、高危弹窗统一精确确认动词，所有表单弹窗禁点遮罩误关（`closeOnBackdrop: false`）并补全全站中文 IME `isComposing || keyCode === 229` 防误触。
- `renderer/code-workbench.js`：会话列表（含 `.ss-item-title-text` 独立省略与项目归属次行标签及搜索框 IME 守卫）、Key 就绪 4 项快捷开工台、输入栏（`/` 菜单、`@` 补全并发防护、按会话 ID 隔离草稿/附件与运行中排队栏 `#cwQueueBar` 含「立即插队 / 取消」、运行态右侧保留 `#btnCwSend.is-queue` 与 `#btnCwStop` 双按钮并在停止时无损退回队列内容、`.cw-composer-bar` 在展开右侧工作台或窄中栏时自适应折行零碰撞、多图粘贴与压缩）、空白新会话无论点击左栏「导入交接单」或顶栏胶囊（`importHandoffByFile`）均智能复用并保留已选模型与权限、流式命令卡（并排「转后台 / 中止命令」与 `已转后台` 态展示）、交接单卡片（`.cw-msg.user` 纵向堆叠 + `.cw-handoff-card` `min(320px, 100%)` 防横挤溢屏）、时间线渲染（流式节流 + 选区保护）、Todo 停靠栏、交互卡片、图片灯箱（多图切换）、**输入栏底部 A/B 分类统一弹框体系**：A 类选择器（项目文件夹固定搜索头 `.cw-ws-head` + 中文 IME 守卫 + `wsPopoverSeq` 异步竞态隔离 + 局部重绘 + 打开自动居中滚动当前主项目 + 13.5px 单色线性 SVG 统一底栏；两级展开模型切换浮窗含 `modelFetchSeq` 竞态隔离、打开自动居中滚动至当前已选模型且重绘维持 `scrollTop`、彻底隐藏自定义 Gemini 模型输入入口、默认折叠非主力专项模型、左侧固定绿色 `✓` 预留槽对齐模型与右侧定宽档位、二级浮卡默认隐藏悬停展开/移开 `180ms` 自动收起、兼容渠道卡内原地切换 `64K~1M` 上下文窗口、Gemini 标注 `1M 官方固定`、在 `.code-workbench { overflow: visible }` + `:has(.cw-popover:not([hidden])) { z-index: 65 }` 与考虑右抽屉的 `syncModelPopoverLayoutMode()` 保障窄窗展开右抽屉下完整浮出无裁切叠放；执行权限 3 单选卡片并将白名单入口收进 `.cw-pop-footer`）与 B 类数据概览（上下文/预算双弹框：右上比例徽标 + `3px` 极细进度条 + 零左缩进 `.cw-meter-subhead` + 全宽 `--bg-surface` 通栏 `.cw-pop-footer` 配合 `GEAR_ICON_SVG` 并对齐 `14px` 左边距，且支持打开期间接收 `session-updated` / `quota-updated` / `config-updated` 实时刷新；配合 `ui-kit.js` `.vibe-toast-close` 阻止冒泡，关闭通知绝不误关正在操作的输入栏浮层）、命令白名单管理弹窗；
- `renderer/app.js` / `ui-kit.js` / `palette.js`：视图切换、`html.vibe-theme-switching` 零闪烁原子主题切换、`openModal` 自动隐藏 `geminiView` 防遮挡与 `confirmDialog` `onClose` 防悬空、`handleView` 惰性按需创建、顶栏状态按视图隐藏、Web 视图 `vibe:toast` 顶栏镜像、右侧工作台四页签（`变更 / 文件 / 预览 / 备份`，`320–960px` 拖拽调宽并记忆，冷启动默认收起且 `.inspector-drawer.collapsed` 设定 `visibility: hidden; pointer-events: none;` 防聚焦越界；含变更按文件筛选、文件树上下拖拽）、预览导航（后退/前进/刷新/加载提示）与 `Ctrl+K` 476px 悬浮命令面板（含中文输入法 Enter 防误触、关键词高亮与底部计数）；
- `renderer/settings-center.js`、`ui-kit.js`、`styles.css`（深/浅双主题灰阶变量体系，`:root` 补充 `--font-mono` 字体栈）。

### 2.4 托管后端与扩展层
- `backend-manager.js`：托管 `33006` MCP Proxy（`proxy/`）与 `33007` 控制中心后端（`launcher/dashboard_server.py`）；
- `launcher/render_config.py`：由 `config/mcp-registry.json` 渲染 `state/mcp-config.runtime.json`（优先遵循 `STUDIO_ROOT` 环境变量，保证测试隔离一致）；`build_runtime_servers()` 是**唯一事实来源**，控制中心据此判定「配置已修改」提示，避免与实际渲染结果不一致；
- `mcp/common/gitutil.py`：`create_stash_snapshot()` 仅读取 `stdout` 并正则校验 SHA，避免 Windows Git CRLF warning 污染 `git_checkpoint` 与右侧「备份」快照；
- `mcp/servers/core_exec/server.py`：`run_shell` 工具声明对齐 Windows PowerShell 5.1 执行规范（禁 `&&`/`||`、禁多行 `python -c "..."`、直接 `& '脚本'`、纯探测可补 `; exit 0`）；
- `mcp-client.js` & `mcp-ipc.js`：主进程直连本地 MCP 工具并做风险分级（`classifyToolRisk`：`http_request` 仅 GET/HEAD/OPTIONS 视为只读）；
- `tray.js`：系统托盘直达菜单。

---

## 3. 工程实际目录结构

```text
Gemini-VibeStudio-v3/
├─ desktop/
│  ├─ package.json                    # 脚本：start / check / verify:compat / verify:deepseek-replay / verify:m0~m4 / verify:m7-1~3 / verify:m8 / verify:e2e / verify:electron-e2e / verify:fullstack / build:portable / build:share
│  ├─ assets/
│  ├─ main/
│  │  ├─ index.js  paths.js  window.js  tray.js  command-palette.js
│  │  ├─ google-auth.js  browser-auth-bridge.js  secret-store.js
│  │  ├─ backend-manager.js  mcp-client.js  mcp-ipc.js  health-check.js
│  │  ├─ code-orchestrator.js         # 会话 / 权限 / 压缩 / 预算 / 交接编排
│  │  ├─ workspace-brain.js           # 项目规约 + Skills 索引 + 技能直注
│  │  ├─ context-references.js        # @ 文件引用预读与消歧
│  │  ├─ tool-router.js               # 动态工具组路由与内置元工具
│  │  ├─ command-whitelist.js         # 命令免确认白名单规则
│  │  ├─ stream-command-runner.js     # 流式命令执行器
│  │  ├─ workspace-explorer.js        # 文件树 / 预览 / 单文件回滚 / 本地预览服务
│  │  ├─ diff-engine.js  handoff-manager.js
│  │  └─ engines/gemini-api-engine.js  openai-compat-engine.js
│  ├─ preload/                        # shell / gemini / palette / handle
│  ├─ bridge/                         # 主题与字体 CSS（历史资产保留）
│  ├─ renderer/                       # index.html / app.js / code-workbench.js / settings-center.js / ui-kit.js / styles.css / palette.* / edge-handle.*
│  └─ scripts/verify-compat / verify-deepseek-platform-replay / verify-m0~m4 / verify:m7-1~3 / verify-m8 / verify-e2e-vibe-handoff / verify-electron-handoff-e2e / verify-vibecoding-fullstack .mjs
├─ mcp/                               # core_coder / core_exec / ext_office 及可扩展自定义本地 Python MCP
├─ proxy/  launcher/                  # 33006 Proxy、33007 控制中心后端
├─ runtime/rtk.exe
├─ config/                             # studio.example.json / mcp-registry.example.json 开源模板与通用策略（paths.py / render_config.py / dashboard_server.py / doctor.ps1 缺失时自动初始化且不覆盖已有配置）
├─ docs/  prompts/  skills/agent-handoff/  scripts/  tests/
├─ Start-VibeStudio-v3.bat / .ps1 / .vbs   # 开发态启动入口
├─ .gitignore  LICENSE  README.md     # 通配白名单 .gitignore（隔离本机配置/私有扩展/运行态）与 MIT 协议
└─ .agent-handoff/                    # 本工程自身交接单、记忆与任务清单（已在 .gitignore 排除）
```

---

## 4. 验证基线与分发包产出
在 `desktop/` 下执行：
- `npm run check`：35 个 JS 模块语法校验
- `npm run verify:compat`：OpenAI 兼容协议引擎（5 大最新预设校验、Mock SSE 思考/正文跨包、多轮 Tool Calls 回传 `reasoning_content`、`max` 极致思考及 400 三级降级、Plan 只读、限轮收尾、中止）、多渠道加密、预算独立隔离、按模型独立 `modelThinkingPrefs` 记忆、同会话 Gemini↔兼容互切及 AI 提纯验收
- `npm run verify:deepseek-replay`：模拟「交接接力 · platform」沙箱 8 大类工具全链路 + `load_tool_group(office/browser)` 动态扩容 + `ext-office` Word/PDF/ZIP 产出回放，以及在存在本机加密密钥时于隔离沙箱直连真实 `api.deepseek.com` `deepseek-flash`（`reasoning_effort="max"`）的多轮工具/截图回传/文件落盘冒烟验证
- `npm run verify:m0`：Electron / Chromium 基线、防风控与 `isGeminiChatThemeRoute` `/usage` 等路由隔离矩阵及 CSS/SPA 守卫自检
- `npm run verify:m1`：托管后端与端口基线
- `npm run verify:m2`：Diff 引擎、时光机/工作区与 MCP 配置 API、零自启动、零内联事件与合规扫描
- `npm run verify:m3`：绿色便携包构建与脱敏扫描
- `npm run verify:m4`：`secret-store`、Mock SSE/Function Calling、会话/压缩/导出交接注入 `todoState` 与 `AGENTS.md`/`HANDOFF.md`/`TASKS.md`（先采后归档）、删除兜底、零网页注入/零 CDP
- `npm run verify:m7-1`：规约与技能、工具路由、截图多模态、命令白名单
- `npm run verify:m7-2`：时间线 `blocks[]`、`update_todo`、`ask_question`、流式命令与中止、子进程继承 stdio 的 `exit` 宽限管道释放、`detachSignal` 转后台继续、以及 `code-orchestrator` 排队续发/取消/立即插队/`stopTurn` 无损退回队列
- `npm run verify:m7-3`：文件树 / 预览 / 单文件回滚 / 本地预览与 CSP
- `npm run verify:m8`：`@` 预读消歧、`/技能` 直注与 `read_skill`、风险分级、命令通道语义、权限口径唯一化、重启僵尸态收口、会话白名单管理、预览目录隔离、预览控制台注入与热刷新（SSE）、大文件快照回滚、开发服务器回环代理（含 WebSocket 透传）、回滚顺序保护、模型主力排序消歧、设置中心防抖与零跳动
- `npm run verify:e2e`：Antigravity / WorkBuddy / VS Code ↔ Gemini-VibeStudio 3.0 双模式双向交接、多项目按文件所属 `matched.alias` / 当前会话 `workspaceAlias` 导入优先级、超长 `HANDOFF.md` 显式补读提示、Python `core_coder` 多端技能与安装脚本验证
- `npm run verify:electron-e2e`：真实 Electron 45 窗口真人点击 E2E（S1–S7 全覆盖剪贴板、双视图交接、斜杠/`@` 菜单、导出/导入、右侧抽屉展开底栏不碰撞与文件预览、设置中心全部 5 页及弹窗、`Ctrl+K` 命令面板与 S2/S4/S5 几何防回归断言）
- `npm run verify:fullstack`：全栈 VibeCoding 7 阶段实战（前后端改码/回滚、SQLite 读写与 MCP JSON 注册、构建/单测修复与 Java 编译、Git 提交/checkpoint/风控、后台服务启停/端口/HTTP、`chrome-devtools-mcp` 无头浏览器 DOM/Console/截图、`ext-agy-memory` 直连黑板与交接）
- `npm run build:share`：生成通用脱敏压缩包 `dist/Gemini-VibeStudio-v3-share.zip`（含 `scanShareContentRedlines` 脱敏自检；支持通过可选本地 `config/share-sanitize.local.json`（已被 `.gitignore` 忽略）扩展私有目录/MCP/文本脱敏规则，且在缺少本地 `studio.json`/`mcp-registry.json` 时自动回退 `*.example.json` 模板）

后端测试（项目根目录，使用 `.venv`）：`.\.venv\Scripts\python.exe tests\test_dashboard.py`、`.\.venv\Scripts\python.exe tests\test_suite.py`。
