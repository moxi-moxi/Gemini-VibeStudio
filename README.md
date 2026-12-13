# Gemini-VibeStudio 3.0

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform: Windows](https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D4.svg)](#环境要求)
[![Electron](https://img.shields.io/badge/Electron-45.6.0-47848F.svg)](desktop/package.json)
[![Python MCP](https://img.shields.io/badge/MCP-Python%203.10%2B-3776AB.svg)](requirements.txt)

**Gemini-VibeStudio 3.0** 是一款专为 **Vibe Coding & 多 Agent 工程协作** 打造的 Windows 极简三栏桌面工作台：**左侧融合 `Gemini Web` 零风控方案讨论视图，右侧内置双协议原生本地编码工作台（`Gemini API` + 可选 OpenAI 兼容通道）**，直连本机代码仓、流式 Shell、Git 时光机、Office/PDF/OCR 工具链、标准 MCP 扩展生态与跨客户端无损交接协议（Author: **MOX**）。

---

## 核心亮点

- **双视图无损协同（`Ctrl+1` / `Ctrl+2`）**
  - **Gemini Web（`Ctrl+1`）**：基于独立 `WebContentsView` 的纯净官方网页浏览（**100% 零脚本注入、零 DOM 自动化、零 CDP 调试挂载**），内置 Chrome / Edge 官方登录桥接通道；支持对话区与 `/usage`、`/settings` 等官方子页的原生深/浅双主题无缝适配与三档字号缩放。
  - **编码工作台（`Ctrl+2`）**：原生 `Gemini API` 引擎（支持 Gemini 4 系列五档思考深度含 `极致 XHIGH`、月度订阅预算预设、已用账单校准与超限护栏）+ 可选 **OpenAI 兼容协议引擎**（内置 DeepSeek V4.1、硅基流动、阿里云百炼、OpenRouter、本地 Ollama 预设及自定义端点，独立记忆思考档位，密钥与月度预算严格隔离）。
- **完整本地工具链与实时工作台**
  - **多工作区与文件操作**：支持主工程 + 多参考副仓同时挂载、`@` 文件引用发送前预读、`/技能` 与 `AGENTS.md` / `CLAUDE.md` / `GEMINI.md` / `.cursor/rules` 自动发现；行级 Diff、修改前自动快照与单文件回滚保护。
  - **流式 Shell 与智能调度**：遵循 Windows PowerShell 5.1 规范执行命令；内置 **450ms 子进程 `exit` 宽限释放**与一键 **「转后台」**（启动本地 Dev Server 不卡死），支持运行中输入排队与 **「立即插队」**，配备内置 `RTK` 输出压缩器节省上下文 Token。
  - **右侧四页签工作台（`Ctrl+Shift+B`）**：**变更**（按文件筛选/单文件回滚）/ **文件**（工作区文件树与代码高亮预览）/ **预览**（本地静态与开发服务器回环代理，桌面/平板/手机视口切换、页面控制台报错一键发给 AI、保存热刷新）/ **备份**（Git Stash 时光机快照对比与还原）。
  - **Office / 浏览器 / MCP 扩展**：内置 `core_coder`、`core_exec`、`ext_office`（Word/Excel/PPT/PDF/OCR）与 `ext_browser`（DevTools 调试隔离独立 Profile），支持标准 `mcpServers` JSON 快速导入与多端配置互通。
- **跨 Agent 无损交接协议**
  - 原生兼容 `AGENTS.md` + `.agent-handoff/HANDOFF.md` 交接规范（支持常规手术单白名单模式与 `conductor/` 极简指针模式），可在 Antigravity、WorkBuddy、CodeBuddy、VS Code 插件与 VibeStudio 3.0 之间随时切换接力。
  - 提供一键 **AI 全量提纯导出**（自动纳入任务进度与规约约束并归档历史）、**离线状态快照兜底**（含覆盖二次确认）、顶栏新交接单智能胶囊感知，以及多项目归属优先识别与空白会话配置保留导入。
- **安全与工程红线**
  - 全部 API 密钥通过 Electron `safeStorage`（Windows DPAPI）系统级加密保存，日志、导出与诊断信息自动脱敏。
  - 本地控制中心与 MCP Proxy 强制绑定 `127.0.0.1` + Bearer Token + Origin 校验。
  - **零开机自启**（不写注册表 `Run`、启动文件夹或计划任务），按需手动启动。

---

## 目录结构

```text
Gemini-VibeStudio-v3/
├─ desktop/                            # Electron 桌面客户端主工程
│  ├─ package.json                     # 运行、全套自动化验收与便携打包脚本
│  ├─ main/                            # 主进程：编排器 / 双引擎 / 工具路由 / 安全凭据 / 交接 / 回滚
│  │  └─ engines/                      # 原生 Gemini API 与 OpenAI 兼容协议引擎
│  ├─ preload/                         # 上下文隔离预加载桥
│  ├─ bridge/                          # Gemini Web 双主题样式与选择器配置
│  ├─ renderer/                        # 三栏工作台、五页签设置中心、命令面板 UI
│  └─ scripts/                         # 全链路自动化验证与 Electron 真实窗口 E2E 脚本
├─ mcp/                                # 本地 Python MCP 工具服务（core_coder / core_exec / ext_office / _template）
├─ proxy/                              # 本地 MCP StreamableHTTP Proxy（默认端口 33006）
├─ launcher/                           # 控制中心后端（默认端口 33007）与配置渲染器
├─ config/                             # *.example.json 开源默认模板与通用策略文件
├─ prompts/                            # Gemini Web 方案协同 Gem 提示词模板
├─ skills/agent-handoff/               # 跨 Agent 无损交接通用技能（可一键同步至三端）
├─ scripts/                            # 环境体检 (doctor.ps1)、便携包构建与技能安装脚本
├─ runtime/rtk.exe                     # 预编译 RTK CLI 输出压缩器
├─ docs/                               # 架构文档、通用使用说明书与交接速查手册
├─ tests/                              # Python 后端与 MCP 协议单元测试
├─ Start-VibeStudio-v3.bat / .ps1 / .vbs
└─ LICENSE
```

> **说明**：本机运行配置 `config/studio.json`、`config/mcp-registry.json` 与浏览器持久化态 `profile-electron/`、`state/`、`.agent-handoff/` 均已在 `.gitignore` 中排除，不会随仓库提交；首次运行体检脚本或后端时会自动从 `config/*.example.json` 生成默认本地配置。

---

## 快速开始（从源码运行）

> **免安装开箱即用**：若不想配置 Node/Electron 开发依赖，也可直接从 GitHub Releases 下载已打包好的脱敏通用分发包 `Gemini-VibeStudio-v3-share.zip`（解压到纯英文目录 → 双击 `Init-Environment.bat` → 双击 `Gemini-VibeStudio.exe`）。

### 环境要求
- **操作系统**：Windows 10 / 11（64 位）
- **Python**：3.10 或更高版本（需包含 `venv` 模块）
- **Node.js**：**22+**（需加入系统 `PATH`）
- **浏览器**：Google Chrome 或 Microsoft Edge（用于官方安全登录桥及 DevTools 调试扩展）

### 启动步骤

1. **克隆仓库**
   ```powershell
   git clone https://github.com/moxi-moxi/Gemini-VibeStudio.git
   cd Gemini-VibeStudio
   ```

2. **初始化 Python 环境、Proxy 依赖与默认配置**（只需执行一次）
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\doctor.ps1
   ```
   该脚本会自动创建独立的 `.venv`、安装 `requirements.txt` 与 `proxy/` 依赖，并在缺失时从 `config/studio.example.json`、`config/mcp-registry.example.json` 复制生成本地配置文件（不会覆盖你已有的本地配置）。

3. **安装桌面端 Electron 依赖**
   ```powershell
   cd desktop
   # 国内网络如拉取 Electron 较慢，可先设置镜像（可选）：
   # $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
   npm install
   cd ..
   ```

4. **启动工作台**
   - 双击根目录 **`Start-VibeStudio-v3.bat`**（或 **`Start-VibeStudio-v3.vbs`** 无黑框启动，若 Electron 依赖尚未安装也会自动补齐）；
   - 如需在桌面生成正式图标快捷方式，可双击 `Create-Desktop-Shortcut.bat` 或在软件「设置 → 通用设置」内一键创建。
   - 默认本地端口：MCP Proxy `127.0.0.1:33006`、控制中心 `127.0.0.1:33007`。

5. **首次使用配置**
   - 打开左下角齿轮进入 **「设置 → 账号与模型」**：
     - **Gemini Web**：点击「用官方 Chrome / Edge 安全登录」完成授权，持久免登；
     - **Gemini API**：填入 `GEMINI_API_KEY`，选择默认模型（默认 `Gemini 4 Neon · 中`）及预算档位（`AI Pro $10` / `Ultra 5x $40` / `Ultra 20x $100` / 自定义 / 不限预算）；
     - **OpenAI 兼容通道（可选）**：展开同页「兼容 OpenAI 协议模型」，一键选用 DeepSeek、硅基流动、阿里云百炼、OpenRouter 或 Ollama，填入 Key 并拉取启用模型即可独立开工。

---

## 内置二进制依赖说明

- `runtime/rtk.exe`：开源命令行输出压缩器 [RTK](https://github.com/rtk-ai/rtk)（MIT License）的 Windows 预编译可执行文件，仅供工作台内置 `core-exec` 工具按需压缩冗长构建/测试/Git 输出以节省模型上下文与成本，不修改系统 `PATH` 或注册表；如不需要可自行替换或删除。

---

## 开发测试与便携包构建

### 桌面端自动化校验（在 `desktop/` 下执行）

```powershell
npm run check                  # 全量 35 个 JS 模块语法校验
npm run verify:m0              # Electron 45 基线、防风控与 Gemini Web 子页路由隔离守卫
npm run verify:m1              # 控制中心托管后端与协议解析基线
npm run verify:m2              # Diff、时光机、MCP 配置 API 与合规静态扫描
npm run verify:m3              # 绿色便携包构建与脱敏安全红线校验
npm run verify:m4              # DPAPI 密钥加密、Mock SSE/FC、压缩/交接注入与兜底验收
npm run verify:m7-1            # 规约与技能发现、动态工具路由与白名单
npm run verify:m7-2            # 时间线、Todo/Ask、流式 Shell 宽限释放/转后台与排队插队
npm run verify:m7-3            # 文件树、本地预览服务器与单文件回滚
npm run verify:m8              # @引用消歧、/技能直注、回环代理热刷新与全量回归
npm run verify:compat          # OpenAI 兼容协议引擎、5 大预设、密钥隔离与双引擎无损互切
npm run verify:e2e             # 跨 Agent 双模式双向交接与多端技能同步验收
npm run verify:deepseek-replay # DeepSeek 沙箱全链路工作流模拟（含可选真实 Key 冒烟）
npm run verify:electron-e2e    # 真实 Electron 45 窗口点击 E2E 与 UI 几何防回归验收
npm run verify:fullstack       # 全栈 VibeCoding 7 阶段综合闭环实战验收
```

### Python 后端测试（在项目根目录执行）

```powershell
.\.venv\Scripts\python.exe tests\test_dashboard.py
.\.venv\Scripts\python.exe tests\test_suite.py
```

### 构建绿色免安装分发包

```powershell
cd desktop
npm run build:portable         # 构建本地绿色便携包 -> dist/Gemini-VibeStudio-v3-portable/
npm run build:share            # 构建通用脱敏分发压缩包 -> dist/Gemini-VibeStudio-v3-share.zip
```

---

## 文档索引

| 文档 | 说明 |
|---|---|
| [架构与模块说明](docs/ARCHITECTURE-V3-DESKTOP.md) | 架构设计、主/渲染进程模块职责、安全红线与完整验证基线 |
| [通用分发版使用说明](docs/使用说明-通用分发版.md) | 面向终端使用者的图文操作指南与常见问题 |
| [跨 Agent 无损交接速查](docs/跨Agent交接速查.md) | Antigravity / WorkBuddy / CodeBuddy / Conductor 接力口令与最佳实践 |

---

## 开源协议与作者

- **License**: [MIT License](LICENSE)
- **Author**: **MOX**
- **安全提醒**：本项目集成的本地命令行与文件读写工具在启用高权限模式时可直接修改工作区文件并执行命令，请谨慎保管 API Key（勿明文提交至任何代码仓库），建议定期通过右侧「备份」页或 Git 提交保存代码快照。
