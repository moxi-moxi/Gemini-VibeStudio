import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROJECT_ROOT = path.resolve(__dirname, '..');
const DESKTOP_DIR = path.join(PROJECT_ROOT, 'desktop');

function parseArgs(argv) {
  let outDir = '';
  let includeVenv = false;
  let share = false;
  let zip = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out' && argv[i + 1]) {
      outDir = path.resolve(argv[i + 1]);
      i++;
    } else if (a === '--include-venv') {
      includeVenv = true;
    } else if (a === '--share') {
      share = true;
    } else if (a === '--zip') {
      zip = true;
    }
  }
  if (!outDir) {
    outDir = path.join(PROJECT_ROOT, 'dist', share ? 'Gemini-VibeStudio-v3-share' : 'Gemini-VibeStudio-v3-portable');
  }
  return { outDir, includeVenv, share, zip };
}

const EXCLUDE_DIR_NAMES = new Set([
  '__pycache__',
  '.pytest_cache',
  '.cache',
  '.git',
  'dist',
  'profile',
  'profile-electron',
  'code-sessions',
  'state',
  'logs',
  'memories',
  'bg_tasks',
]);

const EXCLUDE_FILE_NAMES = new Set([
  'databases.local.json',
  'workspaces.local.json',
  'dashboard.session.json',
  'window-state.json',
  'secrets.bin',
  'oauth_creds.json',
  'google_accounts.json',
  'usage-stats.json',
  'engine-config.json',
  'share-sanitize.local.json',
  'Cookies',
  'Cookies-journal',
  'Login Data',
  'Network Persistent State',
]);

function copyRecursive(src, dest, { excludeDirs = EXCLUDE_DIR_NAMES, excludeFiles = EXCLUDE_FILE_NAMES } = {}) {
  if (!fs.existsSync(src)) return 0;
  const stat = fs.statSync(src);
  if (stat.isFile()) {
    const base = path.basename(src);
    if (excludeFiles.has(base) || base.endsWith('.pyc') || base.endsWith('.pyo')) {
      return 0;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    return 1;
  }
  if (!stat.isDirectory()) return 0;

  const dirName = path.basename(src);
  if (excludeDirs.has(dirName)) return 0;

  fs.mkdirSync(dest, { recursive: true });
  let count = 0;
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (excludeDirs.has(entry.name)) continue;
      count += copyRecursive(path.join(src, entry.name), path.join(dest, entry.name), { excludeDirs, excludeFiles });
    } else if (entry.isFile()) {
      if (excludeFiles.has(entry.name) || entry.name.endsWith('.pyc') || entry.name.endsWith('.pyo')) continue;
      fs.copyFileSync(path.join(src, entry.name), path.join(dest, entry.name));
      count++;
    }
  }
  return count;
}

function scanPortableSecurity(rootDir) {
  const forbiddenNames = new Set([
    'databases.local.json',
    'workspaces.local.json',
    'dashboard.session.json',
    'secrets.bin',
    'oauth_creds.json',
    'google_accounts.json',
    'usage-stats.json',
    'engine-config.json',
    'Cookies',
    'Cookies-journal',
    'Login Data',
  ]);
  const leaks = [];
  let totalBytes = 0;
  let totalFiles = 0;

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        totalFiles++;
        totalBytes += fs.statSync(full).size;
        if (forbiddenNames.has(entry.name)) {
          leaks.push(full);
        }
      }
    }
  }
  walk(rootDir);
  return { leaks, totalFiles, totalBytes };
}

const SHARE_TEXT_EXTS = new Set([
  '.json',
  '.md',
  '.txt',
  '.ps1',
  '.bat',
  '.py',
  '.js',
  '.mjs',
  '.html',
  '.css',
]);

const BASE_SHARE_FORBIDDEN_PATTERNS = [
  /[A-Z]:[\\/]+Users[\\/]+(?!Public\b|Default\b)[^\\/\s"'`<>]+/i,
];

function loadLocalShareSanitizeConfig() {
  const localPath = path.join(PROJECT_ROOT, 'config', 'share-sanitize.local.json');
  try {
    if (!fs.existsSync(localPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(localPath, 'utf8').replace(/^\uFEFF/, ''));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function buildShareForbiddenPatterns() {
  const localCfg = loadLocalShareSanitizeConfig();
  const extras = Array.isArray(localCfg.extraForbiddenPatterns)
    ? localCfg.extraForbiddenPatterns.filter(Boolean).map((p) => new RegExp(String(p), 'i'))
    : [];
  return [...BASE_SHARE_FORBIDDEN_PATTERNS, ...extras];
}

function scanShareContentRedlines(rootDir) {
  const hits = [];
  const patterns = buildShareForbiddenPatterns();
  const proxyNodeModules = path.resolve(rootDir, 'proxy', 'node_modules');

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const resolved = path.resolve(full);
        if (resolved === proxyNodeModules) continue;
        walk(full);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!SHARE_TEXT_EXTS.has(ext)) continue;
        const text = fs.readFileSync(full, 'utf8');
        const lines = text.split(/\r?\n/);
        lines.forEach((line, idx) => {
          for (const pat of patterns) {
            if (pat.test(line)) {
              hits.push(`${path.relative(rootDir, full)}:${idx + 1}: [${pat}] ${line.trim().slice(0, 120)}`);
              break;
            }
          }
        });
      }
    }
  }

  walk(rootDir);
  return hits;
}

function readJsonWithExampleFallback(primaryName, exampleName) {
  const primaryPath = path.join(PROJECT_ROOT, 'config', primaryName);
  const examplePath = path.join(PROJECT_ROOT, 'config', exampleName);
  const target = fs.existsSync(primaryPath) ? primaryPath : examplePath;
  if (!fs.existsSync(target)) return {};
  return JSON.parse(fs.readFileSync(target, 'utf8').replace(/^\uFEFF/, ''));
}

function applyShareSanitization(outDir) {
  console.log('[3.6/5] 正在应用通用分发包脱敏规则与使用文档...');
  const localCfg = loadLocalShareSanitizeConfig();

  // 1. 移除特定项目目录与本地私有扩展/规则目录
  fs.rmSync(path.join(outDir, 'config', 'projects'), { recursive: true, force: true });
  fs.rmSync(path.join(outDir, 'config', 'share-sanitize.local.json'), { force: true });
  const extraRemoveDirs = Array.isArray(localCfg.extraRemoveDirs) ? localCfg.extraRemoveDirs : [];
  for (const relDir of extraRemoveDirs) {
    if (!relDir) continue;
    fs.rmSync(path.join(outDir, relDir), { recursive: true, force: true });
  }

  // 2. 生成脱敏通用版 config/studio.json
  const srcStudio = readJsonWithExampleFallback('studio.json', 'studio.example.json');
  const cleanStudio = {
    proxy: srcStudio.proxy || { host: '127.0.0.1', port: 33006, transport: 'streamableHttp', path: '/mcp' },
    dashboard: srcStudio.dashboard || { host: '127.0.0.1', port: 33007 },
    browser: srcStudio.browser || {
      executable: '',
      app_url: 'https://gemini.google.com',
      profile_dir: 'profile-electron',
      test_profile_dir: 'state/browser-test-profile',
    },
    python: {
      studio_venv: (srcStudio.python && srcStudio.python.studio_venv) || '.venv/Scripts/python.exe',
      fallback_system_python: '',
    },
    workspace_roots: [],
    named_workspaces: {},
    workspace_presets: {},
    external_skill_dirs: ['skills', '~/.agents/skills', '~/.workbuddy/skills', '~/.codebuddy/skills'],
    inject_workflow_rules: srcStudio.inject_workflow_rules !== false,
  };
  fs.writeFileSync(path.join(outDir, 'config', 'studio.json'), JSON.stringify(cleanStudio, null, 2), 'utf8');

  // 3. 生成脱敏通用版 config/mcp-registry.json
  const srcReg = readJsonWithExampleFallback('mcp-registry.json', 'mcp-registry.example.json');
  const excludedIds = new Set(Array.isArray(localCfg.extraExcludedMcpIds) ? localCfg.extraExcludedMcpIds : []);
  const cleanServers = (srcReg.servers || [])
    .filter((s) => !excludedIds.has(s.id))
    .map((s) => {
      const item = structuredClone(s);
      if (item.id === 'ext-agy-memory') {
        item.enabled = false;
        item.args = ['${USER_HOME}/.gemini/config/plugins/agy-memory/dist/mcp-server.mjs'];
      }
      return item;
    });
  fs.writeFileSync(
    path.join(outDir, 'config', 'mcp-registry.json'),
    JSON.stringify({ version: srcReg.version || 1, servers: cleanServers }, null, 2),
    'utf8'
  );

  // 4. 确保通用分发包内不保留任何数据库或本地 *.local.json / *.example.json 残留
  fs.rmSync(path.join(outDir, 'config', 'databases.example.json'), { force: true });
  const cfgOutDir = path.join(outDir, 'config');
  if (fs.existsSync(cfgOutDir)) {
    for (const fn of fs.readdirSync(cfgOutDir)) {
      if (fn.endsWith('.local.json')) {
        fs.rmSync(path.join(cfgOutDir, fn), { force: true });
      }
    }
  }

  // 5. 生成脱敏通用版 prompts/vibe-coder-gem.md
  const gemPath = path.join(outDir, 'prompts', 'vibe-coder-gem.md');
  if (fs.existsSync(gemPath)) {
    let gemText = fs.readFileSync(gemPath, 'utf8');
    const extraGemPatterns = Array.isArray(localCfg.extraGemLinePatterns) ? localCfg.extraGemLinePatterns : [];
    for (const pat of extraGemPatterns) {
      if (pat) gemText = gemText.replace(new RegExp(String(pat), 'g'), '');
    }
    fs.writeFileSync(gemPath, gemText, 'utf8');
  }

  // 6. 复制交接技能一键安装脚本与两个双击批处理入口
  const installSkillSrc = path.join(PROJECT_ROOT, 'scripts', 'install-handoff-skill.ps1');
  if (!fs.existsSync(installSkillSrc)) {
    throw new Error(`缺少跨 Agent 交接安装脚本：${installSkillSrc}`);
  }
  fs.mkdirSync(path.join(outDir, 'scripts'), { recursive: true });
  fs.copyFileSync(installSkillSrc, path.join(outDir, 'scripts', 'install-handoff-skill.ps1'));

  for (const batName of ['Init-Environment.bat', 'Install-Handoff-Skill.bat', 'Create-Desktop-Shortcut.bat']) {
    const batSrc = path.join(PROJECT_ROOT, 'scripts', 'share-assets', batName);
    if (!fs.existsSync(batSrc)) {
      throw new Error(`缺少通用分发包入口脚本：${batSrc}`);
    }
    fs.copyFileSync(batSrc, path.join(outDir, batName));
  }

  // 7. 复制详尽使用说明至根目录 使用说明.md
  const guideSrc = path.join(PROJECT_ROOT, 'docs', '使用说明-通用分发版.md');
  if (!fs.existsSync(guideSrc)) {
    throw new Error(`缺少通用分发使用说明：${guideSrc}`);
  }
  fs.copyFileSync(guideSrc, path.join(outDir, '使用说明.md'));

  // 8. 生成脱敏通用版 docs/跨Agent交接速查.md
  const handoffDocSrc = path.join(PROJECT_ROOT, 'docs', '跨Agent交接速查.md');
  if (!fs.existsSync(handoffDocSrc)) {
    throw new Error(`缺少跨 Agent 交接速查手册：${handoffDocSrc}`);
  }
  let handoffText = fs
    .readFileSync(handoffDocSrc, 'utf8')
    .replace(
      '本机三端全局技能路径已全部对齐同步：',
      '> **首次一键安装**：双击根目录 `Install-Handoff-Skill.bat`（或运行 `powershell -ExecutionPolicy Bypass -File .\\scripts\\install-handoff-skill.ps1`），即可将本工具内置技能自动同步安装到当前用户的以下三端全局路径：'
    );
  const extraPrefixes = Array.isArray(localCfg.extraUserHomePrefixes) ? localCfg.extraUserHomePrefixes : [];
  for (const pref of extraPrefixes) {
    if (!pref) continue;
    const replacement = pref.includes('\\') ? '%USERPROFILE%\\' : '%USERPROFILE%/';
    handoffText = handoffText.split(pref).join(replacement);
  }
  fs.mkdirSync(path.join(outDir, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(outDir, 'docs', '跨Agent交接速查.md'), handoffText, 'utf8');

  // 9. 生成简洁明了的 README-先看我.txt
  fs.writeFileSync(
    path.join(outDir, 'README-先看我.txt'),
    [
      'Gemini-VibeStudio 3.0 通用免安装分发包',
      '======================================',
      '详细图文与全流程操作指引请优先阅读同目录下的：《使用说明.md》',
      '',
      '【三步快速开始（解压即用，内置 Gemini API 编码工作台 + 本地工具服务）】',
      '1. 请先解压到纯英文、无空格、有写权限的本地目录（例如 D:\\Tools\\Gemini-VibeStudio-v3\\）。',
      '2. 首次运行前请双击 Init-Environment.bat（仅需一次），自动建立独立 Python .venv 并体检环境。',
      '3. 双击 Gemini-VibeStudio.exe 启动后，点击左下角齿轮打开「设置 -> 账号与模型」，先完成 Gemini Web 安全登录或配置 GEMINI_API_KEY 并选择新建会话默认模型（默认 Gemini 4 Neon）与思考深度，即可开始使用；同一页下方还提供可选折叠区「兼容 OpenAI 协议模型」（支持 DeepSeek / 硅基流动 / 阿里云百炼 / OpenRouter / 本地 Ollama 等），未配 Gemini Key 亦可独立开工且与 Gemini 月预算完全隔离。',
      '',
      '【双视图零风控协作 & 极简编码工作台】',
      '- 左侧图标轨提供「Gemini Web」(Ctrl+1 · 先方案，/usage 与 /settings 等官方子页原生无缝适配) 与「编码工作台」(Ctrl+2 · 原生 Gemini API) 互斥视图，互不干扰；',
      '- 新建会话自动沿用上次使用的文件夹，输入栏下方支持添加文件、切换项目文件夹、级联选择模型及思考档位，并在发送按钮旁切换三档权限（仅只读 / 每次确认 / 自动执行）；任务运行中支持输入排队与「立即插队」；',
      '- 首次双击 Install-Handoff-Skill.bat，可一键把交接协议同步安装到你本机的 Antigravity / WorkBuddy / CodeBuddy 全局技能目录；',
      '- 双击 Create-Desktop-Shortcut.bat（或在软件「设置中心 → 通用设置」内点击按钮），可在桌面一键创建带正式产品图标的快捷方式；',
      '- 会话栏支持「导入交接单」（按所选或当前会话项目优先载入并预填只读对账口令，超长附补读提示），会话顶部与列表支持 ↑ AI 提纯导出 .agent-handoff/HANDOFF.md（自动含任务进度与规约约束，离线快照自带覆盖二次确认）。',
      '',
      '【3.0 新增：对标主流 AI 编码客户端】',
      '- 扩展与技能：在「设置 -> 扩展与技能」可直接粘贴标准 mcpServers JSON 接入外部 MCP 服务及多端生态导入导出；首屏可预览任意项目的 AGENTS.md / CLAUDE.md / GEMINI.md / .agent-handoff/MEMORY.md / Rules 与多端 Skills 命中结果；输入框键入 / 唤起内置指令与技能，@ 引用的文件会在发送前自动预读；',
      '- 常用项目与诊断：在「设置 -> 常用项目」可按含交接单筛选并弹出管理交接单（打开目录 | 交接单 | 改别名 | 移除）；在「设置 -> 诊断与日志」一览四项运行态指标与双列环境健康自检；',
      '- 实时可视化：命令流式终端（可「中止命令」或「转后台」继续，启动后台服务 450ms 宽限不卡死）、动态 Todo、交互选择题卡片、截图原生看图、会话/项目两级命令免确认白名单（权限选择器底部可管理）；',
      '- 右侧工作台四页签：变更（增删汇总/展开折叠保持/查看文件/单文件回滚） / 文件（业务目录置顶、. 项显隐、过滤预览、定位打开、Java/TS/SQL 高亮） / 预览（真实平板手机视口、页面控制台报错一键发给 AI） / 备份（回车快照、对比高亮与还原同步刷新）；',
      '- 运行前提：本机需已安装 Node.js 22+ 并加入 PATH（Init-Environment.bat 会体检），Python 3.10+ 用于本地工具服务。',
      '',
    ].join('\r\n'),
    'utf8'
  );
}

export function buildPortable({ outDir, includeVenv = false, share = false, zip = false } = {}) {
  if (!outDir) {
    outDir = path.join(PROJECT_ROOT, 'dist', share ? 'Gemini-VibeStudio-v3-share' : 'Gemini-VibeStudio-v3-portable');
  }
  const electronDist = path.join(DESKTOP_DIR, 'node_modules', 'electron', 'dist');
  const electronExe = path.join(electronDist, 'electron.exe');
  if (!fs.existsSync(electronExe)) {
    throw new Error(`未找到内置 Electron 运行时：${electronExe}，请先在 desktop 目录执行 npm install`);
  }

  // 安全防线：清理并重建目标输出目录（绝不覆盖当前工程源码根目录）
  if (path.resolve(outDir) === PROJECT_ROOT || path.resolve(outDir) === DESKTOP_DIR) {
    throw new Error('输出目录不能指向工程源码目录');
  }
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  console.log(`[1/5] 复制 Electron 运行时到便携根目录：${outDir}`);
  copyRecursive(electronDist, outDir, { excludeDirs: new Set(), excludeFiles: new Set(['electron.exe']) });
  const targetExe = path.join(outDir, 'Gemini-VibeStudio.exe');
  fs.copyFileSync(electronExe, targetExe);

  const iconFile = path.join(DESKTOP_DIR, 'assets', 'app-icon.ico');
  const setIconPs1 = path.join(PROJECT_ROOT, 'scripts', 'set-exe-icon.ps1');
  if (fs.existsSync(iconFile) && fs.existsSync(setIconPs1)) {
    const desktopPkg = JSON.parse(fs.readFileSync(path.join(DESKTOP_DIR, 'package.json'), 'utf8'));
    const rawVer = String(desktopPkg.version || '3.0.0').trim();
    const quadVer = /^\d+\.\d+\.\d+\.\d+$/.test(rawVer) ? rawVer : `${rawVer.split('-')[0]}.0`;
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        setIconPs1,
        '-ExePath',
        targetExe,
        '-IconPath',
        iconFile,
        '-ProductName',
        'Gemini-VibeStudio',
        '-FileDescription',
        'Gemini-VibeStudio 3.0',
        '-FileVersion',
        quadVer,
        '-ProductVersion',
        rawVer,
        '-CompanyName',
        'MOX',
        '-LegalCopyright',
        'Copyright (C) 2026 MOX',
        '-OriginalFilename',
        'Gemini-VibeStudio.exe',
      ],
      { stdio: 'pipe' }
    );
  }

  const defaultAsar = path.join(outDir, 'resources', 'default_app.asar');
  if (fs.existsSync(defaultAsar)) {
    fs.rmSync(defaultAsar, { force: true });
  }

  console.log('[2/5] 组装独立桌面端核心代码 -> resources/app/...');
  const appOut = path.join(outDir, 'resources', 'app');
  fs.mkdirSync(appOut, { recursive: true });
  fs.copyFileSync(path.join(DESKTOP_DIR, 'package.json'), path.join(appOut, 'package.json'));
  for (const sub of ['main', 'preload', 'bridge', 'renderer', 'assets']) {
    copyRecursive(path.join(DESKTOP_DIR, sub), path.join(appOut, sub));
  }

  console.log('[3/5] 组装 MCP 后端、Proxy 依赖与默认脱敏配置...');
  const localSanitizeCfg = loadLocalShareSanitizeConfig();
  const extraCfgExcludes = Array.isArray(localSanitizeCfg.extraExcludeFiles) ? localSanitizeCfg.extraExcludeFiles : [];
  const baseExcludeFiles = new Set([...EXCLUDE_FILE_NAMES, ...extraCfgExcludes]);
  for (const sub of ['config', 'launcher', 'mcp', 'prompts', 'proxy', 'runtime', 'skills']) {
    const excludeDirs =
      sub === 'runtime' ? new Set([...EXCLUDE_DIR_NAMES, 'gemini-cli']) : EXCLUDE_DIR_NAMES;
    copyRecursive(path.join(PROJECT_ROOT, sub), path.join(outDir, sub), { excludeDirs, excludeFiles: baseExcludeFiles });
  }
  if (fs.existsSync(path.join(PROJECT_ROOT, 'requirements.txt'))) {
    fs.copyFileSync(path.join(PROJECT_ROOT, 'requirements.txt'), path.join(outDir, 'requirements.txt'));
  }
  const helperScripts = ['doctor.ps1', 'create-shortcut.ps1'];
  for (const scriptName of helperScripts) {
    const srcScript = path.join(PROJECT_ROOT, 'scripts', scriptName);
    if (fs.existsSync(srcScript)) {
      fs.mkdirSync(path.join(outDir, 'scripts'), { recursive: true });
      fs.copyFileSync(srcScript, path.join(outDir, 'scripts', scriptName));
    }
  }

  if (includeVenv && fs.existsSync(path.join(PROJECT_ROOT, '.venv'))) {
    console.log('[3.5/5] 正在随包附带 Python .venv（耗时约几秒）...');
    copyRecursive(path.join(PROJECT_ROOT, '.venv'), path.join(outDir, '.venv'), {
      excludeDirs: new Set(['__pycache__', '.pytest_cache']),
      excludeFiles: new Set(),
    });
  }

  if (share) {
    applyShareSanitization(outDir);
  }

  console.log('[4/5] 初始化全新空白状态目录与便携使用说明...');
  fs.mkdirSync(path.join(outDir, 'profile-electron'), { recursive: true });
  for (const sd of ['state', 'state/logs', 'state/bg_tasks', 'state/memories']) {
    fs.mkdirSync(path.join(outDir, sd), { recursive: true });
  }
  fs.writeFileSync(
    path.join(outDir, 'state', 'active_workspace.json'),
    JSON.stringify({ primary: '', mounted: [] }, null, 2),
    'utf8'
  );
  if (!share) {
    fs.writeFileSync(
      path.join(outDir, 'README-便携版说明.txt'),
      [
        'Gemini-VibeStudio 3.0 绿色免安装便携版',
        '======================================',
        '1. 双击本目录内的 Gemini-VibeStudio.exe 即可直接运行（不做任何随系统开机自启动）。',
        '2. 若目标机器尚未内置 .venv（或首次搬迁），可在 PowerShell 执行：',
        '   powershell -ExecutionPolicy Bypass -File .\\scripts\\doctor.ps1',
        '   会自动检查或初始化 Python .venv 与依赖。',
        '3. 登录态与工作区缓存保存在本目录 profile-electron/ 与 state/ 中，整目录拷贝即带走全部工作环境。',
        '4. Google 账号首次登录请使用内置「用官方 Chrome 安全登录」通道，持久免登。',
        '5. 本机需已安装 Node.js 22+（加入 PATH），本地 MCP Proxy 依赖它；proxy/node_modules 已内置，无需 npm install。',
        '',
      ].join('\r\n'),
      'utf8'
    );
  }

  console.log('[5/5] 执行脱敏安全红线扫描...');
  const scan = scanPortableSecurity(outDir);
  if (scan.leaks.length > 0) {
    throw new Error(`脱敏自检失败！检测到敏感文件泄露：${scan.leaks.join(', ')}`);
  }
  if (share) {
    const contentHits = scanShareContentRedlines(outDir);
    if (contentHits.length > 0) {
      throw new Error(`通用分发包内容红线扫描未通过：\n${contentHits.join('\n')}`);
    }
  }

  let zipPath = '';
  if (zip) {
    zipPath = `${outDir}.zip`;
    console.log(`[ZIP] 正在压缩生成通用分发压缩包：${zipPath}`);
    fs.rmSync(zipPath, { force: true });
    const escapedOut = outDir.replace(/'/g, "''");
    const escapedZip = zipPath.replace(/'/g, "''");
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory('${escapedOut}', '${escapedZip}', [System.IO.Compression.CompressionLevel]::Optimal, $true, [System.Text.Encoding]::UTF8)`,
      ],
      { stdio: 'pipe' }
    );
  }

  const sizeMb = (scan.totalBytes / (1024 * 1024)).toFixed(1);
  console.log(`\n[PASS] ${share ? '通用分发包' : '绿色便携包'}构建完成：${outDir}`);
  console.log(`       主程序：${targetExe}`);
  console.log(`       总文件数：${scan.totalFiles} · 总大小：${sizeMb} MB · 脱敏校验：0 泄漏`);
  if (zipPath && fs.existsSync(zipPath)) {
    const zipMb = (fs.statSync(zipPath).size / (1024 * 1024)).toFixed(1);
    console.log(`       压缩包：${zipPath} (${zipMb} MB)`);
  }
  return { outDir, targetExe, zipPath, totalFiles: scan.totalFiles, sizeMb };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isCli) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    buildPortable(opts);
  } catch (err) {
    console.error('[FAIL]', err.message || err);
    process.exit(1);
  }
}
