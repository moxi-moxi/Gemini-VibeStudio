#Requires -Version 5.1
<#
.SYNOPSIS
    Gemini-VibeStudio 3.0 环境体检与自动修复脚本（兼容开发运行态与绿色便携态）
#>
[CmdletBinding()]
param([object]$Fix = $true)

$DoFix = $true
if ($Fix -is [bool]) {
    $DoFix = $Fix
} elseif ($null -ne $Fix) {
    $s = [string]$Fix
    if ($s -match '^(?i:0|false|\$false|no)$') {
        $DoFix = $false
    }
}

$ErrorActionPreference = "Continue"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$root = Split-Path -Parent $PSScriptRoot
$ok = $true

function Show-Item([string]$name, [bool]$pass, [string]$detail) {
    $mark = if ($pass) { "[OK]  " } else { "[缺失]" }
    $color = if ($pass) { "Green" } else { "Yellow" }
    Write-Host ("{0} {1}  {2}" -f $mark, $name, $detail) -ForegroundColor $color
    if (-not $pass) { $script:ok = $false }
}

Write-Host "=== Gemini-VibeStudio 3.0 环境体检 ===" -ForegroundColor Cyan
Write-Host "根目录: $root"

# 0. 若本地配置缺失且存在 *.example.json 模板，则自动复制初始化（绝不覆盖已有自用配置）
if ($DoFix) {
    foreach ($cfgName in @("studio.json", "mcp-registry.json")) {
        $cfgTarget = Join-Path $root ("config\" + $cfgName)
        $cfgExample = Join-Path $root ("config\" + ($cfgName -replace '\.json$', '.example.json'))
        if (-not (Test-Path -LiteralPath $cfgTarget) -and (Test-Path -LiteralPath $cfgExample)) {
            Copy-Item -LiteralPath $cfgExample -Destination $cfgTarget
            Write-Host "[初始化] 已从模板生成 config\$cfgName" -ForegroundColor Cyan
        }
    }
}

# 1. 桌面运行时（兼容绿色便携版 exe 与开发态 electron.exe）
$portableExe = Join-Path $root "Gemini-VibeStudio.exe"
$devExe = Join-Path $root "desktop\node_modules\electron\dist\electron.exe"
$runtimeExe = if (Test-Path -LiteralPath $portableExe) { $portableExe } elseif (Test-Path -LiteralPath $devExe) { $devExe } else { "" }
Show-Item "3.0 桌面端运行时" ([bool]$runtimeExe) $(if ($runtimeExe) { $runtimeExe } else { "未找到 Gemini-VibeStudio.exe 或 electron.exe" })

# 2. 独立 .venv 与 Python 依赖
$venvPy = Join-Path $root ".venv\Scripts\python.exe"
if (-not (Test-Path -LiteralPath $venvPy) -and $DoFix) {
    $cfgPath = Join-Path $root "config\studio.json"
    $sys = ""
    if (Test-Path -LiteralPath $cfgPath) {
        $cfg = Get-Content -Raw -Encoding UTF8 $cfgPath | ConvertFrom-Json
        if ($cfg.python -and $cfg.python.fallback_system_python) { $sys = $cfg.python.fallback_system_python }
    }
    if (-not ($sys -and (Test-Path -LiteralPath $sys))) {
        $cmd = Get-Command python -ErrorAction SilentlyContinue
        if ($cmd) { $sys = $cmd.Source }
    }
    if ($sys -and (Test-Path -LiteralPath $sys)) {
        Write-Host "正在使用 $sys 初始化独立 .venv ..." -ForegroundColor Cyan
        & $sys -m venv (Join-Path $root ".venv")
        & $venvPy -m pip install --upgrade pip
        & $venvPy -m pip install -r (Join-Path $root "requirements.txt")
    }
}
Show-Item "独立 Python .venv" (Test-Path -LiteralPath $venvPy) $venvPy
if (Test-Path -LiteralPath $venvPy) {
    $pyCheck = & $venvPy -c "import mcp, docx, openpyxl, pypdf, pptx, PIL, markdown, yaml, pypdfium2; print('deps-ok')" 2>&1 | Out-String
    Show-Item "Python 核心依赖" ($pyCheck -match "deps-ok") ($pyCheck.Trim())
}

# 3. Node 与本地 Proxy 依赖
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
Show-Item "Node.js 运行时" ([bool]$nodeCmd) $(if ($nodeCmd) { $nodeCmd.Source } else { "请安装 Node 22+（MCP Proxy 依赖）" })
$proxyEntry = Join-Path $root "proxy\node_modules\@srbhptl39\mcp-superassistant-proxy\dist\index.js"
if (-not (Test-Path -LiteralPath $proxyEntry) -and $DoFix -and (Get-Command npm -ErrorAction SilentlyContinue)) {
    Write-Host "正在安装本地 Proxy 依赖 ..." -ForegroundColor Cyan
    Push-Location (Join-Path $root "proxy")
    try { npm install --no-audit --no-fund } finally { Pop-Location }
}
Show-Item "本地 MCP Proxy 依赖" (Test-Path -LiteralPath $proxyEntry) $proxyEntry

# 4. RTK / Chrome / Git
$rtk = Join-Path $root "runtime\rtk.exe"
if (Test-Path -LiteralPath $rtk) {
    $rtkVer = (& $rtk --version 2>&1 | Out-String).Trim()
    Show-Item "RTK 压缩器" $true $rtkVer
} else {
    Show-Item "RTK 压缩器" $false "缺少 runtime\rtk.exe"
}

$chrome = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LocalAppData\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
Show-Item "官方浏览器安全登录桥" ([bool]$chrome) $(if ($chrome) { $chrome } else { "未找到 Chrome / Edge" })

$gitCmd = Get-Command git -ErrorAction SilentlyContinue
Show-Item "Git CLI" ([bool]$gitCmd) $(if ($gitCmd) { $gitCmd.Source } else { "未在 PATH（时光机功能受限）" })

# 5. 3.0 配置文件与选择器
$stuOk = Test-Path -LiteralPath (Join-Path $root "config\studio.json")
Show-Item "config\studio.json" $stuOk "3.0 主配置"
$regOk = Test-Path -LiteralPath (Join-Path $root "config\mcp-registry.json")
Show-Item "config\mcp-registry.json" $regOk "3.0 MCP 扩展注册表"
$selPath = if (Test-Path -LiteralPath (Join-Path $root "resources\app\bridge\selectors.json")) {
    Join-Path $root "resources\app\bridge\selectors.json"
} else {
    Join-Path $root "desktop\bridge\selectors.json"
}
Show-Item "VibeBridge 选择器" (Test-Path -LiteralPath $selPath) $selPath

# 6. Office / OCR / DB CLI 选装提示
$wordOk = $false; try { $wordOk = [bool][Type]::GetTypeFromProgID("Word.Application") } catch {}
Write-Host ("[信息] Word COM（docx 转 PDF 首选）: {0}" -f $(if ($wordOk) { "可用" } else { "不可用（将使用降级方案）" })) -ForegroundColor Gray
foreach ($c in @("ksql", "mysql", "redis-cli")) {
    $cli = Get-Command $c -ErrorAction SilentlyContinue
    Write-Host ("[信息] 数据库 CLI ($c): {0}" -f $(if ($cli) { $cli.Source } else { "未检出（按需使用）" })) -ForegroundColor Gray
}

Write-Host ""
if ($ok) { Write-Host "3.0 环境体检全部通过！" -ForegroundColor Green; exit 0 }
else { Write-Host "存在未就绪项，请按提示修复。" -ForegroundColor Yellow; exit 0 }
