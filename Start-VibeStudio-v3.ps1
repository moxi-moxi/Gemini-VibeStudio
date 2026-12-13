#Requires -Version 5.1
<#
.SYNOPSIS
    手动静默启动 Gemini-VibeStudio 3.0 独立桌面客户端（零黑框）
    严守红线：不做任何随系统自启动，独立运行态落盘于 profile-electron/
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$DesktopDir = Join-Path $ProjectRoot 'desktop'
$ElectronExe = Join-Path $DesktopDir 'node_modules\electron\dist\electron.exe'

if (-not (Test-Path -LiteralPath $ElectronExe)) {
    Write-Host '[错误] 未检测到内置 Electron 运行时，正在自动执行依赖检查...' -ForegroundColor Yellow
    Push-Location $DesktopDir
    try {
        $env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
        npm install --no-audit --no-fund
    } finally {
        Pop-Location
    }
}

if (-not (Test-Path -LiteralPath $ElectronExe)) {
    Write-Host "[失败] 未找到 Electron 可执行文件: $ElectronExe" -ForegroundColor Red
    exit 1
}

Start-Process -FilePath $ElectronExe -ArgumentList "`"$DesktopDir`"" -WorkingDirectory $DesktopDir -WindowStyle Hidden | Out-Null
