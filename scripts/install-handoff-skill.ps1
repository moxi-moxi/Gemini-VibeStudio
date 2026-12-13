#Requires -Version 5.1
<#
.SYNOPSIS
    将 Gemini-VibeStudio 3.0 内置的 agent-handoff 技能同步安装到本机各 Agent 全局技能目录
#>
[CmdletBinding()]
param(
    [string[]]$Targets = @('antigravity', 'workbuddy', 'codebuddy'),
    [string]$HomeOverride = ''
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$homeRoot = if ($HomeOverride -and $HomeOverride.Trim()) { $HomeOverride.Trim() } else { $env:USERPROFILE }
$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $root 'skills\agent-handoff\SKILL.md'
if (-not (Test-Path -LiteralPath $src)) {
    Write-Host "[失败] 未找到内置交接技能文件：$src" -ForegroundColor Red
    exit 1
}

$map = [ordered]@{
    'antigravity' = @{
        Name = 'Antigravity'
        Path = Join-Path $homeRoot '.agents\skills\agent-handoff\SKILL.md'
    }
    'gemini' = @{
        Name = 'Antigravity / Gemini Config'
        Path = Join-Path $homeRoot '.gemini\config\skills\agent-handoff\SKILL.md'
    }
    'workbuddy' = @{
        Name = 'WorkBuddy'
        Path = Join-Path $homeRoot '.workbuddy\skills\agent-handoff\SKILL.md'
    }
    'codebuddy' = @{
        Name = 'CodeBuddy / VS Code 插件'
        Path = Join-Path $homeRoot '.codebuddy\skills\agent-handoff\SKILL.md'
    }
}

$srcHash = (Get-FileHash -LiteralPath $src -Algorithm SHA256).Hash
Write-Host '=== 安装跨 Agent 交接技能 (agent-handoff) ===' -ForegroundColor Cyan
Write-Host "源文件：$src"
Write-Host "SHA256：$srcHash"
Write-Host ''

$seen = @{}
foreach ($raw in $Targets) {
    foreach ($seg in (([string]$raw) -split ',')) {
        $key = $seg.Trim().ToLowerInvariant()
        if (-not $key -or $seen.ContainsKey($key)) { continue }
        $seen[$key] = $true

        if (-not $map.Contains($key)) {
            Write-Host "[警告] 未知目标端：$seg（支持 antigravity / gemini / workbuddy / codebuddy）" -ForegroundColor Yellow
            continue
        }

        $info = $map[$key]
        $dest = $info.Path
        $destDir = Split-Path -Parent $dest
        if (-not (Test-Path -LiteralPath $destDir)) {
            New-Item -ItemType Directory -Force -Path $destDir | Out-Null
        }
        Copy-Item -LiteralPath $src -Destination $dest -Force
        $destHash = (Get-FileHash -LiteralPath $dest -Algorithm SHA256).Hash
        if ($destHash -ne $srcHash) {
            Write-Host "[失败] 哈希校验不一致：$dest" -ForegroundColor Red
            exit 1
        }
        Write-Host ("[OK] {0} -> {1}" -f $info.Name, $dest) -ForegroundColor Green
    }
}

Write-Host ''
Write-Host '已同步完成！重开或新建各端会话即可按 agent-handoff 协议无损交接。' -ForegroundColor Green
Write-Host '详细使用口令与操作步骤请查阅：docs\跨Agent交接速查.md' -ForegroundColor Cyan
exit 0
