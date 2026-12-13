---
name: agent-handoff
description: 在 Antigravity、WorkBuddy（含 VS Code 插件）、CodeBuddy 与 Gemini-VibeStudio 3.0 之间无损交接任务与会话状态。当用户说“更新交接单”“读交接单先汇报等我指令”“读交接单做下一条”“按交接单验收”“生成交接单”“切到另一个 Agent”“读取交接单继续”，或新会话发现项目根目录存在 .agent-handoff/HANDOFF.md 时使用。
---

# 多 Agent 无损交接协议（Antigravity / WorkBuddy / CodeBuddy / Gemini-VibeStudio 3.0）

所有状态以项目根目录下的 `.agent-handoff/`（以及规范化工程的 `conductor/`）纯 Markdown 目录为准，不绑定任何单个客户端的私有存储。

## 零门槛极简 3 口令

| 场景 | 用户口令 | 执行动作 |
|---|---|---|
| **切出 / 派单** | `更新交接单，写清白名单和验证命令` | 归档旧交接单 → 按项目模式写入 `.agent-handoff/HANDOFF.md` → 确保 `.git/info/exclude` 忽略 `.agent-handoff/` |
| **接棒 / 对账** | `读 AGENTS.md 和交接单，先汇报等我指令` | **只读不改码**：加载 `AGENTS.md`、`HANDOFF.md`（或 `conductor/` 对应 `spec.md`/`plan.md`）并核对 `git status` → 5 行内简明汇报现状、下一条待办、白名单/红线与拟用验证命令 → **停下等待用户明确回复“开始/继续”或下达新指令后再改代码**（仅当用户显式发送 `读 AGENTS.md 和交接单，直接做下一条` 时跳过等待直接执行） |
| **验收 / 复核** | `按交接单和 git diff 做验收` | 对照交接单白名单、红线约束与当前 `git diff` 逐项复核（SQL/事务/契约/越界改动）并输出验收结论 |

## 目录约定
- 根目录 `AGENTS.md`：项目静态地图、构建命令与协作红线（如有 `conductor/` 则作为其路由桥梁）
- `.agent-handoff/HANDOFF.md`：最新交接单（接棒首选入口）
- `.agent-handoff/MEMORY.md`：项目长期记忆、环境约定与踩坑记录（可选）
- `.agent-handoff/TASKS.md`：共享任务进度复选清单（普通模式使用；若启用了 `conductor/tracks.md`，任务真源以 `conductor/` 为准，不重复建清单）
- `.agent-handoff/history/`：历史交接单按时间戳归档

## 双模式自动识别（先查根目录是否存在 `conductor/tracks.md`）

### 模式 A：标准手术单模式（无 `conductor/tracks.md`，适用于老项目迭代 / 快速原型）
写入 `.agent-handoff/HANDOFF.md` 时务必包含：
1. 来源端 / 时间 / 工作区路径与分支、`git status --short` 摘要；
2. 任务目标、已完成改动与关键符号；
3. **本次手术单约束**：
   - **允许修改的白名单文件**（精确到文件或目录，白名单外禁止改动）；
   - **严禁触碰的红线**（如禁止修改的历史实体、统一返回体、拦截器或既有契约）；
   - **精确变更规格**与当前剩余步骤；
4. **单条可执行验证命令**（接棒端改完必须实测跑绿方可交差）。

### 模式 B：Conductor 极简指针模式（检测到 `conductor/tracks.md` 时自动启用）
1. **严禁重复抄写**：规范与任务总清单的唯一真源在 `conductor/`（`product.md`、`tech-stack.md`、`workflow.md`、`tracks.md` 及对应 Track 的 `spec.md`、`plan.md`），不要把 `plan.md` 整份抄进 `.agent-handoff/`；
2. **极简 10~15 行指针卡**：`.agent-handoff/HANDOFF.md` 只记录：来源端/时间/分支、当前 `track_id`、当前要执行的 Task 编号及分级标签（如 `[Ultra]` / `[Flash]`）、当前未提交改动摘要、本步验证命令与临时注意事项；
3. **接棒与勾选规则**：接棒端先只读加载 `AGENTS.md`、`conductor/tech-stack.md`、`conductor/workflow.md` 及当前 Track 的 `spec.md` / `plan.md`，简明汇报现状与待办并**等待用户指令再动手**；获准执行且实测验绿后，**直接更新对应 `plan.md` 的复选框为 `[x]`**。

## 1. 切出前：生成或更新交接单
在切换客户端或账号前执行：
1. 若处于 Git 仓库，先确保 `.git/info/exclude` 中包含 `.agent-handoff/`，避免将交接文件误提交到业务分支。
2. 如 `.agent-handoff/HANDOFF.md` 已存在，优先按 `HANDOFF-YYYYMMDD-HHMMSS.md` 备份到 `.agent-handoff/history/`。
3. 根据上述双模式更新 `.agent-handoff/HANDOFF.md`：
   - **在 Antigravity / WorkBuddy / CodeBuddy（含 VS Code 插件）中**：按模式 A（手术单）或模式 B（Conductor 指针）提纯写入 `.agent-handoff/HANDOFF.md`；
   - **在 Gemini-VibeStudio 3.0 中（支持 Gemini API 与兼容 OpenAI 双协议通道）**：
     - 长会话优先在当前会话发指令让编码工作台提纯总结后直接写入 `.agent-handoff/HANDOFF.md`（若需同步 `TASKS.md` / `MEMORY.md` 请直接发口令 `更新交接单，写清白名单和验证命令`）；
     - 常规会话可直接点击对话区右上或会话项悬停 **`↑` 导出交接单**（或在输入框键入 **`/handoff`**）：先自动采集会话 `todoState` 与项目 `AGENTS.md`/原有 `HANDOFF.md` 脱敏参考，再先备份旧单后提纯写入并复制接力口令；离线兜底时顶栏交接菜单及「设置 → 常用项目 → 交接单」提供 **「写入离线快照」**（已有交接单时自带覆盖二次确认）。
4. 若为模式 A，同步把仍需保留的项目常识/踩坑记录追加到 `.agent-handoff/MEMORY.md` 并更新 `.agent-handoff/TASKS.md`；若为模式 B，直接更新对应 `conductor/tracks/<track_id>/plan.md` 复选框。
5. **脱敏红线**：严禁在交接单、记忆或任务清单中写入明文密码、API Key、Token 或 Cookie；易触发过滤器的敏感样例数据改用文件路径与条目索引指代。

## 2. 切入后：读取交接单先汇报，等指令再继续
1. 先确认两边打开的是**同一个本地项目根目录**，**默认只读加载，严禁未经用户确认擅自写文件或改代码**（除非用户首句显式要求 `直接做下一条`）：优先读取根目录 `AGENTS.md` 与 `.agent-handoff/HANDOFF.md`（模式 A 一并核对 `TASKS.md` 与 `MEMORY.md`；模式 B 顺着指针直读 `conductor/` 对应 `spec.md` 与 `plan.md`）并查看 `git status`：
   - **切入 Gemini-VibeStudio 3.0 编码工作台**：顶栏右侧有新交接单时可直接点击 **`@项目名 新交接单 · 导入新会话`**（或在左侧会话栏点 **「导入交接单」**，优先锁定所选文件或当前会话绑定项目且超长附补读提示），系统自动载入永久保活的交接单卡片并预填默认只读对账指令到输入框，核对底部项目、模型与右下角权限后按 `Enter` 先输出简明对账汇报，再按用户指示执行；
   - **切入 Gemini-VibeStudio 3.0 `Gemini Web`**：顶栏右侧自动亮起 **`@项目名 新交接单 · 复制文件`** 胶囊（或点顶栏交接文件图标打开系统原生菜单重取），点击即可将 `HANDOFF.md` 写入系统文件剪贴板，在网页新对话输入框直接 `Ctrl+V` 贴成附件并附一句「先读交接单汇报现状与待办，等我指令」发送即可（零风控，主画布无跳动）；
   - **切入 Antigravity / WorkBuddy / CodeBuddy（含 VS Code 插件）**：在同一项目根目录**新开干净会话**（切号时避免搬运冗长旧对话），读取 `AGENTS.md` 与 `.agent-handoff/HANDOFF.md` 并核查 `git status` 后，先用 5 行以内简明汇报现状、下一条待办、白名单/红线与拟用验证命令，等待用户指令后再按手术单白名单或 `plan.md` 规格动手。
2. 在 Antigravity 中（若启用了 `agy-memory`），可配合查阅 Project Blackboard；在 Gemini-VibeStudio 3.0 的「设置 → 扩展与技能」开启 `ext-agy-memory` 可同步读写该黑板。
