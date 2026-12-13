import assert from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const desktopRoot = path.resolve(__dirname, '..');
const projectRoot = path.resolve(desktopRoot, '..');

const { resolveStudioPaths } = require('../main/paths');
const {
  inspectWorkspaceHandoff,
  readWorkspaceHandoffContent,
  buildImportHandoffPrompt,
  buildExportHandoffPrompt,
  writeQuickHandoffSnapshot,
} = require('../main/handoff-manager');
const { validateSelectorsObject, runStartupHealthCheck } = require('../main/health-check');
import { buildPortable } from '../../scripts/build-portable.mjs';

function testM3Unit() {
  console.log('[1/4] 运行 M3 双态路径、跨 Agent 交接引擎与健康自检单元测试...');

  // 1. 双态路径解析测试
  const devPaths = resolveStudioPaths({ dirname: path.join('C:\\', 'Work', 'Vibe2', 'desktop', 'main') });
  assert.strictEqual(devPaths.isPortable, false);
  assert.strictEqual(devPaths.projectRoot, path.join('C:\\', 'Work', 'Vibe2'));

  const portablePaths = resolveStudioPaths({
    dirname: path.join('D:\\', 'Portable', 'Gemini-VibeStudio', 'resources', 'app', 'main'),
  });
  assert.strictEqual(portablePaths.isPortable, true);
  assert.strictEqual(portablePaths.projectRoot, path.join('D:\\', 'Portable', 'Gemini-VibeStudio'));
  assert.strictEqual(
    portablePaths.profileDir,
    path.join('D:\\', 'Portable', 'Gemini-VibeStudio', 'profile-electron')
  );

  // 2. 跨 Agent 交接闭环测试（隔离临时工作区）
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-m3-handoff-'));
  try {
    const emptySt = inspectWorkspaceHandoff(tmpWs, 'demo');
    assert.strictEqual(emptySt.exists, false);

    const snapRes = writeQuickHandoffSnapshot({
      workspaceRoot: tmpWs,
      alias: 'demo',
      gitBranch: 'feat/m3',
      policyMode: 'safe',
      executionHistory: [{ toolName: 'core-coder.read_file', status: 'done', timestamp: '12:00:00' }],
    });
    assert.strictEqual(snapRes.ok, true);
    assert.strictEqual(snapRes.status.exists, true);

    const readRes = readWorkspaceHandoffContent(tmpWs, 'demo');
    assert.strictEqual(readRes.ok, true);
    assert.ok(readRes.content.includes('@demo') && readRes.content.includes('feat/m3'));

    const imp = buildImportHandoffPrompt(tmpWs, 'demo');
    assert.strictEqual(imp.ok, true);
    assert.ok(imp.prompt.includes('HANDOFF.md') && imp.prompt.includes('@demo'));

    const exp = buildExportHandoffPrompt('demo');
    assert.ok(exp.includes("handoff_export") && exp.includes('@demo'));
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }

  // 3. 选择器校验与健康自检测试
  const badSel = validateSelectorsObject({ inputEditor: [] });
  assert.strictEqual(badSel.ok, false);

  const realSel = JSON.parse(fs.readFileSync(path.join(desktopRoot, 'bridge', 'selectors.json'), 'utf8'));
  assert.strictEqual(validateSelectorsObject(realSel).ok, true);

  const hc = runStartupHealthCheck({
    isPortable: false,
    projectRoot,
    desktopRoot,
    profileDir: path.join(projectRoot, 'profile-electron'),
    studioConfigPath: path.join(projectRoot, 'config', 'studio.json'),
    bridgeDir: path.join(desktopRoot, 'bridge'),
    officialBrowser: { found: true, name: 'Google Chrome' },
    backendStatus: { state: 'running', dashboardRunning: true, proxyRunning: true },
  });
  assert.strictEqual(hc.items.length, 9);
  assert.ok(hc.passedCount >= 8, `健康自检至少应通过 8/9 项，实际：${hc.passedCount}`);

  console.log('  -> M3 单元测试全部通过');
}

function testPs1EncodingAndDoctor() {
  console.log('[2/4] 验证 3.0 PowerShell 脚本编码规范 (UTF-8 BOM + CRLF) 与 doctor.ps1 实跑...');

  const psFiles = [
    path.join(projectRoot, 'Start-VibeStudio-v3.ps1'),
    path.join(projectRoot, 'scripts', 'doctor.ps1'),
    path.join(projectRoot, 'scripts', 'pack-portable.ps1'),
  ];

  for (const fp of psFiles) {
    assert.ok(fs.existsSync(fp), `缺少脚本：${fp}`);
    const buf = fs.readFileSync(fp);
    assert.ok(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, `${fp} 必须具备 UTF-8 BOM`);
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] === 0x0a) {
        assert.ok(i > 0 && buf[i - 1] === 0x0d, `${fp} 检测到裸 LF 换行符`);
      }
    }
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `$errs=$null;[System.Management.Automation.Language.Parser]::ParseFile('${fp}',[ref]$null,[ref]$errs)|Out-Null;if($errs.Count -gt 0){throw 'AST Error'}`,
      ],
      { stdio: 'pipe' }
    );
  }

  const docRes = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(projectRoot, 'scripts', 'doctor.ps1'), '-Fix:$false'],
    { encoding: 'utf8', windowsHide: true }
  );
  assert.strictEqual(docRes.status, 0, `doctor.ps1 退出码应为 0：${docRes.stderr}`);
  assert.ok(docRes.stdout.includes('Gemini-VibeStudio 3.0 环境体检'), 'doctor.ps1 输出应包含 3.0 体检标题');
  assert.ok(!docRes.stdout.includes('MCP-SuperAssistant-G'), '3.0 doctor 不应再检查 1.0 浏览器扩展');

  console.log('  -> PowerShell 编码/AST 与 3.0 doctor.ps1 实测全部通过');
}

function testPortableBuildAndLaunch() {
  console.log('[3/4] 执行绿色免安装便携发行版真实构建、脱敏扫描与 Gemini-VibeStudio.exe 启动验真...');

  const tmpOut = path.join(os.tmpdir(), `vibe-m3-portable-${process.pid}-${Date.now()}`);
  try {
    const built = buildPortable({ outDir: tmpOut, includeVenv: false });
    assert.ok(fs.existsSync(built.targetExe), 'Gemini-VibeStudio.exe 必须生成');
    assert.ok(fs.existsSync(path.join(tmpOut, 'resources', 'app', 'main', 'index.js')));
    assert.ok(fs.existsSync(path.join(tmpOut, 'scripts', 'doctor.ps1')));
    assert.ok(!fs.existsSync(path.join(tmpOut, 'config', 'databases.local.json')), '便携包严禁包含数据库密码文件');
    assert.ok(!fs.existsSync(path.join(tmpOut, 'config', 'workspaces.local.json')), '便携包严禁包含本机私有工作区');
    assert.ok(!fs.existsSync(path.join(tmpOut, 'state', 'dashboard.session.json')), '便携包严禁包含会话 Token');

    // 启动构建产物 Gemini-VibeStudio.exe --m0-self-test 实机验证可运行性与自适应便携路径
    const runRes = spawnSync(built.targetExe, ['--m0-self-test'], {
      cwd: tmpOut,
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
    });
    assert.strictEqual(runRes.status, 0, `便携 exe 自检失败: ${runRes.stderr || runRes.stdout}`);
    const match = (runRes.stdout || '').match(/M0_SELF_TEST_RESULT=(.+)/);
    assert.ok(match, '便携版 Gemini-VibeStudio.exe 未输出 M0_SELF_TEST_RESULT');
    const info = JSON.parse(match[1]);
    assert.strictEqual(info.pageProbe.webdriver, false, '便携版必须维持 webdriver === false 防风控');
    assert.strictEqual(
      path.resolve(info.resolvedProductionProfileDir),
      path.join(tmpOut, 'profile-electron'),
      '便携版必须自适应将持久化目录定位到 exe 同级 profile-electron/'
    );

    console.log(`  -> 绿色便携产物 Gemini-VibeStudio.exe (${built.sizeMb} MB, ${built.totalFiles} 文件) 启动与防风控实测通过！`);
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
}

function testM3Compliance() {
  console.log('[4/4] 执行 M3 合规与安全红线总检...');

  const scFiles = [
    path.join(desktopRoot, 'main', 'paths.js'),
    path.join(desktopRoot, 'main', 'handoff-manager.js'),
    path.join(desktopRoot, 'main', 'health-check.js'),
    path.join(projectRoot, 'scripts', 'build-portable.mjs'),
  ];
  const forbidden = [/setLoginItemSettings/i, /CurrentVersion\\+Run/i, /schtasks/i];
  for (const f of scFiles) {
    const txt = fs.readFileSync(f, 'utf8');
    for (const pat of forbidden) {
      assert.ok(!pat.test(txt), `检测到禁止的自启动模式 ${pat} 于 ${f}`);
    }
  }

  // 确认不引用产品 1.0 路径写入
  const mcpIpcCode = fs.readFileSync(path.join(desktopRoot, 'main', 'mcp-ipc.js'), 'utf8');
  assert.ok(mcpIpcCode.includes('startSelectorsWatcher'), 'mcp-ipc.js 必须具备 selectors.json 热监听');
  assert.ok(mcpIpcCode.includes('handoff:import-to-gemini'), 'mcp-ipc.js 必须注册交接单读入通道');
  assert.ok(mcpIpcCode.includes('health:check'), 'mcp-ipc.js 必须注册健康自检通道');

  console.log('  -> M3 合规与安全红线总检全部通过');
}

(async () => {
  try {
    testM3Unit();
    testPs1EncodingAndDoctor();
    testPortableBuildAndLaunch();
    testM3Compliance();
    console.log('\n[PASS] Gemini-VibeStudio v3 M3 全套自动化验证全部通过！');
  } catch (err) {
    console.error('\n[FAIL]', err);
    process.exit(1);
  }
})();
