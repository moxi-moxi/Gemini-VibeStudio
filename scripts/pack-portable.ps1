#Requires -Version 5.1
<#
.SYNOPSIS
    构建 Gemini-VibeStudio 3.0 绿色免安装便携版并压缩输出 ZIP
#>
[CmdletBinding()]
param([switch]$IncludeVenv = $false)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$root = Split-Path -Parent $PSScriptRoot
$distDir = Join-Path $root "dist"
$outFolder = Join-Path $distDir "Gemini-VibeStudio-v3-portable"
$zipPath = Join-Path $distDir "Gemini-VibeStudio-v3-portable.zip"

$buildScript = Join-Path $root "scripts\build-portable.mjs"
$argsList = @($buildScript, "--out", $outFolder)
if ($IncludeVenv) { $argsList += "--include-venv" }

& node @argsList
if ($LASTEXITCODE -ne 0) { throw "构建绿色便携目录失败，退出码：$LASTEXITCODE" }

if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
Compress-Archive -Path $outFolder -DestinationPath $zipPath -CompressionLevel Optimal
$zipMb = [math]::Round(((Get-Item -LiteralPath $zipPath).Length / 1MB), 1)
Write-Host ("[完成] 已生成绿色便携压缩包：{0} ({1} MB)" -f $zipPath, $zipMb) -ForegroundColor Green
