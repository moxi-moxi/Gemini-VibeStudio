import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopRoot = path.resolve(__dirname, '..');

function runElectronWindowE2E() {
  console.log('[1/2] 启动隔离 Electron 45 真实窗口端到端自测 (--handoff-window-e2e)...');
  const electronExe = path.join(desktopRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
  assert.ok(fs.existsSync(electronExe), `未找到 Electron 可执行文件：${electronExe}`);

  const resultFile = path.join(os.tmpdir(), `vibe-electron-e2e-result-${process.pid}-${Date.now()}.json`);
  let execErr = null;
  try {
    execFileSync(electronExe, [desktopRoot, '--handoff-window-e2e'], {
      cwd: desktopRoot,
      env: {
        ...process.env,
        VIBE_E2E_RESULT_FILE: resultFile,
      },
      encoding: 'utf8',
      timeout: 65000,
    });
  } catch (err) {
    execErr = err;
  }

  console.log('[2/2] 核对真实 Electron 45 窗口端到端实测结果...');
  try {
    if (!fs.existsSync(resultFile)) {
      if (execErr) throw execErr;
      assert.fail('Electron 自测未写出结果 JSON 文件');
    }
    const res = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    assert.ok(res && res.ok === true, `真实 Electron 窗口端到端失败：${res && res.error ? res.error : JSON.stringify(res)}`);
    if (execErr) throw execErr;
    assert.deepStrictEqual(res.steps, [
      'S1_ELECTRON45_CLIPBOARD_AND_IMAGE_OK',
      'S2_WEB_TO_CODE_CLIPBOARD_PLAN_OK',
      'S3_CODE_WORKBENCH_UI_AND_EXPORT_TO_WEB_OK',
      'S4_EXTERNAL_HANDOFF_UI_IMPORT_OK',
      'S5_RIGHT_DRAWER_TABS_AND_PREVIEW_OK',
      'S6_SETTINGS_CENTER_ALL_FIVE_PAGES_OK',
      'S7_COMMAND_PALETTE_PAYLOAD_OK',
    ]);
    console.log('  -> [S1] Electron 45 异步剪贴板文本读写 & ClipboardItem PNG 复制验证通过');
    console.log('  -> [S2] Gemini Web -> 编码工作台（切入隔离/弹窗防遮挡/方案 A 单入口/零 Promise）验证通过');
    console.log('  -> [S3] 编码工作台真人点按（权限联动 /plan /code/草稿隔离/斜杠与@菜单/右上角↑导出）验证通过');
    console.log('  -> [S4] 外部工具更新 HANDOFF.md + TASKS.md -> 双视图自适应 & 导入交接卡片通过');
    console.log('  -> [S5] 右侧工作台四页签真人点击（文件预览 / 过滤保留 / 回环代理 / 备份绑定）通过');
    console.log('  -> [S6] 设置中心 5 个一级页面 + 子页签 + 交接单弹窗 + 作者署名真机巡检通过');
    console.log('  -> [S7] Ctrl+K 命令面板载荷、中文策略描述与快捷指令覆盖校验通过');
  } finally {
    try {
      if (fs.existsSync(resultFile)) fs.unlinkSync(resultFile);
    } catch {
      // ignore
    }
  }
  console.log('\n[PASS] Gemini-VibeStudio 3.0 真实 Electron 45 窗口级跨视图交接与剪贴板 E2E 全部通过！');
}

runElectronWindowE2E();
