#Requires -Version 5.1
# Gemini-VibeStudio 轻量托盘入口：托管 dashboard_server.py + 唤起现代控制面板与独立 Gemini 窗口
$ErrorActionPreference = "Continue"
$script:Root = Split-Path -Parent $PSScriptRoot
$script:Py = Join-Path $script:Root ".venv\Scripts\python.exe"
$script:DashScript = Join-Path $script:Root "launcher\dashboard_server.py"
$script:SessionFile = Join-Path $script:Root "state\dashboard.session.json"
$script:LogDir = Join-Path $script:Root "state\logs"
New-Item -ItemType Directory -Force -Path $script:LogDir | Out-Null
$script:DashProc = $null

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

function Write-Log([string]$msg) {
    try { Add-Content -Path (Join-Path $script:LogDir "launcher.log") -Value ("[{0}] {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $msg) -Encoding UTF8 } catch {}
}

function Show-Msg([string]$text, [string]$title = "Gemini-VibeStudio", [string]$icon = "Information") {
    [void][System.Windows.Forms.MessageBox]::Show($text, $title, "OK", $icon)
}

function Get-StudioCfg {
    return (Get-Content -Raw -Encoding UTF8 (Join-Path $script:Root "config\studio.json") | ConvertFrom-Json)
}

function Find-Browser {
    $cfg = Get-StudioCfg
    $cands = @()
    if ($cfg.browser.executable) { $cands += $cfg.browser.executable }
    $cands += @(
        "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
        "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
        "$env:LocalAppData\Google\Chrome\Application\chrome.exe",
        "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
        "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe")
    foreach ($c in $cands) { if ($c -and (Test-Path $c)) { return $c } }
    return $null
}

function Get-Session {
    if (-not (Test-Path $script:SessionFile)) { return $null }
    try { return (Get-Content -Raw -Encoding UTF8 $script:SessionFile | ConvertFrom-Json) } catch { return $null }
}

function Invoke-DashApi([string]$path, [string]$method = "GET", $bodyObj = $null) {
    $s = Get-Session
    if (-not $s) { return $null }
    $url = "http://{0}:{1}{2}" -f $s.host, $s.port, $path
    $hdrs = @{ "X-Studio-Token" = [string]$s.token }
    try {
        if ($method -eq "POST") {
            $json = if ($null -ne $bodyObj) { ConvertTo-Json -InputObject $bodyObj -Depth 6 -Compress } else { "{}" }
            $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
            return Invoke-RestMethod -Uri $url -Method Post -Headers $hdrs -ContentType "application/json; charset=utf-8" -Body $bytes -TimeoutSec 20
        }
        return Invoke-RestMethod -Uri $url -Method Get -Headers $hdrs -TimeoutSec 8
    } catch { Write-Log "API 失败 ($path): $_"; return $null }
}

function Start-Dashboard {
    if (-not (Test-Path $script:Py)) { Show-Msg "未找到 .venv。请先运行 scripts\doctor.ps1 初始化环境。" "环境缺失" "Error"; return $false }
    Remove-Item $script:SessionFile -ErrorAction SilentlyContinue
    $argStr = '"{0}"' -f $script:DashScript
    try {
        $script:DashProc = Start-Process -FilePath $script:Py -ArgumentList $argStr -WorkingDirectory $script:Root `
            -WindowStyle Hidden -PassThru `
            -RedirectStandardOutput (Join-Path $script:LogDir "dashboard.log") -RedirectStandardError (Join-Path $script:LogDir "dashboard.err.log")
        Write-Log "已启动 dashboard_server pid=$($script:DashProc.Id)"
    } catch { Write-Log "启动 dashboard_server 失败: $_"; return $false }

    for ($i = 0; $i -lt 50; $i++) {
        Start-Sleep -Milliseconds 250
        $s = Get-Session
        if ($s) {
            try {
                $h = Invoke-RestMethod -Uri ("http://{0}:{1}/api/health" -f $s.host, $s.port) -TimeoutSec 2
                if ($h.ok) { return $true }
            } catch {}
        }
    }
    Write-Log "等待 dashboard_server 就绪超时"
    return $false
}

function Stop-Dashboard {
    [void](Invoke-DashApi "/api/app/shutdown" "POST" @{})
    Start-Sleep -Milliseconds 300
    if ($script:DashProc -and -not $script:DashProc.HasExited) {
        & taskkill /PID $script:DashProc.Id /T /F 2>&1 | Out-Null
        Write-Log "已停止 dashboard_server pid=$($script:DashProc.Id)"
    }
    $script:DashProc = $null
}

function Open-Dashboard {
    $s = Get-Session
    $browser = Find-Browser
    if (-not $s -or -not $browser) { Show-Msg "控制中心服务尚未就绪或未找到 Chrome/Edge。" "提示" "Warning"; return }
    $dashProfile = Join-Path $script:Root "state\dashboard-profile"
    New-Item -ItemType Directory -Force -Path $dashProfile | Out-Null
    $url = "http://{0}:{1}/?token={2}" -f $s.host, $s.port, $s.token
    $args = @("--user-data-dir=`"$dashProfile`"", "--no-first-run", "--no-default-browser-check", "--window-size=1140,760", "--app=$url")
    Start-Process -FilePath $browser -ArgumentList $args
}

function Open-Gemini {
    param([switch]$ForceGuide)
    $r = Invoke-DashApi "/api/gemini/open" "POST" @{ force_guide = [bool]$ForceGuide }
    if ($r -and $r.guide) {
        Show-Msg ("首次使用需要给独立窗口加载一次扩展（以后自动记住）：`r`n`r`n" +
            "1. 在刚打开的 chrome://extensions 页面，打开右上角「开发者模式」`r`n" +
            "2. 点击「加载已解压的扩展程序」，粘贴路径（已复制到剪贴板）：`r`n   $($r.ext_dir)`r`n" +
            "3. 切到 Gemini 标签页登录 Google，在 MCP 侧边栏填入地址：`r`n   $($r.proxy_url)`r`n   选 Streamable HTTP 后点击 Connect。") "首次使用引导"
    }
}

# ---------------- 主流程 ----------------
$created = $false
$script:Mutex = New-Object System.Threading.Mutex($true, "Local\GeminiVibeStudioTrayHost", [ref]$created)
if (-not $created) {
    Write-Log "检测到已有实例，唤起 Gemini 窗口"
    Open-Gemini
    exit 0
}

if (-not (Start-Dashboard)) {
    Show-Msg "控制中心启动失败，请查看 state\logs\dashboard.err.log。" "启动失败" "Error"
    exit 1
}

$script:Tray = New-Object System.Windows.Forms.NotifyIcon
$iconPath = Join-Path $PSScriptRoot "icon.ico"
if (Test-Path $iconPath) { $script:Tray.Icon = New-Object System.Drawing.Icon($iconPath) } else { $script:Tray.Icon = [System.Drawing.SystemIcons]::Application }
$script:Tray.Text = "Gemini-VibeStudio"
$script:Tray.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$miDash = $menu.Items.Add("打开控制面板")
$miDash.Font = New-Object System.Drawing.Font($miDash.Font, [System.Drawing.FontStyle]::Bold)
$miOpen = $menu.Items.Add("打开 Gemini 窗口")
$miRestart = $menu.Items.Add("重启 MCP Proxy")
[void]$menu.Items.Add("-")
$miExit = $menu.Items.Add("退出（停止全部服务）")

$miDash.Add_Click({ Open-Dashboard })
$miOpen.Add_Click({ Open-Gemini })
$miRestart.Add_Click({
    $r = Invoke-DashApi "/api/proxy/restart" "POST" @{}
    $script:Tray.ShowBalloonTip(2500, "Gemini-VibeStudio", $(if ($r -and $r.running) { "Proxy 重启成功" } else { "Proxy 已触发重启" }), "Info")
})
$script:Tray.ContextMenuStrip = $menu
$script:Tray.Add_DoubleClick({ Open-Dashboard })

$script:Timer = New-Object System.Windows.Forms.Timer
$script:Timer.Interval = 4000
$script:ProxyUp = $false
$script:Timer.Add_Tick({
    $h = Invoke-DashApi "/api/health"
    $up = [bool]($h -and $h.proxy_running)
    if ($up -ne $script:ProxyUp) {
        $script:ProxyUp = $up
        $script:Tray.Text = if ($up) { "Gemini-VibeStudio - Proxy 运行中" } else { "Gemini-VibeStudio - Proxy 未运行" }
    }
})
$script:Timer.Start()

$miExit.Add_Click({
    $script:Timer.Stop()
    Stop-Dashboard
    $script:Tray.Visible = $false
    $script:Tray.Dispose()
    try { $script:Mutex.ReleaseMutex() } catch {}
    [System.Windows.Forms.Application]::Exit()
})

Open-Gemini
$script:Tray.BalloonTipTitle = "Gemini-VibeStudio 已就绪"
$script:Tray.BalloonTipText = "双击托盘图标打开全新控制面板"
$script:Tray.ShowBalloonTip(3500)
Write-Log "托盘已就绪"

[System.Windows.Forms.Application]::Run((New-Object System.Windows.Forms.ApplicationContext))
