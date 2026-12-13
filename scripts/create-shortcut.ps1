#Requires -Version 5.1
<#
.SYNOPSIS
    为 Gemini-VibeStudio 3.0 创建带图标和 AppUserModelId 的 Windows 快捷方式 (.lnk)
.DESCRIPTION
    自动识别当前位于「工程开发态」(Start-VibeStudio-v3.vbs + app-icon.ico) 还是「便携分发态」(Gemini-VibeStudio.exe)，
    通过原生 Win32 COM IShellLinkW + IPropertyStore 写入快捷方式图标及 PKEY_AppUserModel_ID，
    确保任务栏分组、固定图标与高 DPI 图标正常显示。
#>
[CmdletBinding()]
param(
    [string[]]$Scope = @('Desktop'),

    [string]$OutputDir = '',

    [string]$RootDir = '',

    [string]$AppUserModelId = 'com.vibestudio.gemini.v3',

    [switch]$Json,

    [switch]$PauseOnExit
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$resolvedRoot = if (-not [string]::IsNullOrWhiteSpace($RootDir)) {
    (Resolve-Path -LiteralPath $RootDir).Path
} else {
    (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
}

$portableExe = Join-Path $resolvedRoot 'Gemini-VibeStudio.exe'
$vbsStarter = Join-Path $resolvedRoot 'Start-VibeStudio-v3.vbs'
$batStarter = Join-Path $resolvedRoot 'Start-VibeStudio-v3.bat'

$iconIco = Join-Path $resolvedRoot 'desktop\assets\app-icon.ico'
if (-not (Test-Path -LiteralPath $iconIco)) {
    $fallbackIco = Join-Path $resolvedRoot 'launcher\icon.ico'
    if (Test-Path -LiteralPath $fallbackIco) {
        $iconIco = $fallbackIco
    }
}

$targetPath = ''
$arguments = ''
$iconLocation = ''
$iconIndex = 0

if (Test-Path -LiteralPath $portableExe) {
    $targetPath = $portableExe
    $arguments = ''
    $iconLocation = $portableExe
    $iconIndex = 0
} elseif (Test-Path -LiteralPath $vbsStarter) {
    $wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
    $targetPath = $wscript
    $arguments = "//nologo `"$vbsStarter`""
    if (Test-Path -LiteralPath $iconIco) {
        $iconLocation = $iconIco
    }
} elseif (Test-Path -LiteralPath $batStarter) {
    $targetPath = $batStarter
    $arguments = ''
    if (Test-Path -LiteralPath $iconIco) {
        $iconLocation = $iconIco
    }
} else {
    throw "未找到启动入口 (Gemini-VibeStudio.exe / Start-VibeStudio-v3.vbs / Start-VibeStudio-v3.bat)，根目录：$resolvedRoot"
}

$csharp = @'
using System;
using System.Runtime.InteropServices;

public static class VibeShortcutCreator
{
    [ComImport]
    [Guid("00021401-0000-0000-C000-000000000046")]
    private class CShellLink {}

    [ComImport]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    [Guid("000214F9-0000-0000-C000-000000000046")]
    private interface IShellLinkW
    {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszFile, int cchMaxPath, IntPtr pfd, uint fFlags);
        void GetIDList(out IntPtr ppidl);
        void SetIDList(IntPtr pidl);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszName, int cchMaxName);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszDir, int cchMaxPath);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszArgs, int cchMaxPath);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
        void GetHotkey(out ushort pwHotkey);
        void SetHotkey(ushort wHotkey);
        void GetShowCmd(out int piShowCmd);
        void SetShowCmd(int iShowCmd);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszIconPath, int cchIconPath, out int piIcon);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, uint dwReserved);
        void Resolve(IntPtr hwnd, uint fFlags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
    }

    [ComImport]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    [Guid("0000010B-0000-0000-C000-000000000046")]
    private interface IPersistFile
    {
        void GetClassID(out Guid pClassID);
        [PreserveSig] int IsDirty();
        void Load([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, uint dwMode);
        void Save([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, [MarshalAs(UnmanagedType.Bool)] bool fRemember);
        void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string pszFileName);
        void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string ppszFileName);
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    private struct PROPERTYKEY
    {
        public Guid fmtid;
        public uint pid;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct PROPVARIANT
    {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(2)] public ushort wReserved1;
        [FieldOffset(4)] public ushort wReserved2;
        [FieldOffset(6)] public ushort wReserved3;
        [FieldOffset(8)] public IntPtr pwszVal;
    }

    [ComImport]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    [Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
    private interface IPropertyStore
    {
        void GetCount(out uint cProps);
        void GetAt(uint iProp, out PROPERTYKEY pkey);
        void GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
        void SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
        void Commit();
    }

    [DllImport("ole32.dll")]
    private static extern int PropVariantClear(ref PROPVARIANT pvar);

    [DllImport("shell32.dll")]
    private static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);

    private const ushort VT_LPWSTR = 31;
    private const int SW_SHOWNORMAL = 1;
    private const int SHCNE_ASSOCCHANGED = 0x08000000;
    private const uint SHCNF_IDLIST = 0x0000;

    public static void CreateShortcut(
        string lnkPath,
        string targetPath,
        string arguments,
        string workingDirectory,
        string description,
        string iconLocation,
        int iconIndex,
        string appUserModelId)
    {
        var link = (IShellLinkW)new CShellLink();
        link.SetPath(targetPath);
        if (!string.IsNullOrEmpty(arguments))
        {
            link.SetArguments(arguments);
        }
        if (!string.IsNullOrEmpty(workingDirectory))
        {
            link.SetWorkingDirectory(workingDirectory);
        }
        if (!string.IsNullOrEmpty(description))
        {
            link.SetDescription(description);
        }
        if (!string.IsNullOrEmpty(iconLocation))
        {
            link.SetIconLocation(iconLocation, iconIndex);
        }
        link.SetShowCmd(SW_SHOWNORMAL);

        if (!string.IsNullOrEmpty(appUserModelId))
        {
            var store = (IPropertyStore)link;
            var key = new PROPERTYKEY
            {
                fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"),
                pid = 5
            };
            var pv = new PROPVARIANT
            {
                vt = VT_LPWSTR,
                pwszVal = Marshal.StringToCoTaskMemUni(appUserModelId)
            };
            try
            {
                store.SetValue(ref key, ref pv);
                store.Commit();
            }
            finally
            {
                PropVariantClear(ref pv);
            }
        }

        var file = (IPersistFile)link;
        file.Save(lnkPath, true);
        Marshal.ReleaseComObject(link);
    }

    public static void NotifyShell()
    {
        SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, IntPtr.Zero, IntPtr.Zero);
    }
}
'@

Add-Type -TypeDefinition $csharp -Language CSharp

$allowedScopes = @('Desktop', 'ProjectRoot', 'StartMenu')
$normalizedScopes = New-Object System.Collections.Generic.List[string]
foreach ($item in $Scope) {
    foreach ($part in ($item -split ',')) {
        $trimmed = $part.Trim()
        if ([string]::IsNullOrWhiteSpace($trimmed)) { continue }
        if ($allowedScopes -notcontains $trimmed) {
            throw "不支持的快捷方式范围：$trimmed"
        }
        $normalizedScopes.Add($trimmed)
    }
}
if ($normalizedScopes.Count -eq 0) {
    $normalizedScopes.Add('Desktop')
}

$targetDirs = New-Object System.Collections.Generic.List[string]
if (-not [string]::IsNullOrWhiteSpace($OutputDir)) {
    if (-not (Test-Path -LiteralPath $OutputDir)) {
        New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
    }
    $targetDirs.Add((Resolve-Path -LiteralPath $OutputDir).Path)
} else {
    foreach ($s in $normalizedScopes) {
        switch ($s) {
            'Desktop' {
                $desktopDir = [Environment]::GetFolderPath('Desktop')
                if (-not [string]::IsNullOrWhiteSpace($desktopDir)) {
                    $targetDirs.Add($desktopDir)
                }
            }
            'ProjectRoot' {
                $targetDirs.Add($resolvedRoot)
            }
            'StartMenu' {
                $programsDir = [Environment]::GetFolderPath('Programs')
                if (-not [string]::IsNullOrWhiteSpace($programsDir)) {
                    $targetDirs.Add($programsDir)
                }
            }
        }
    }
}

$created = New-Object System.Collections.Generic.List[string]
$shortcutName = 'Gemini-VibeStudio 3.0.lnk'

foreach ($dir in ($targetDirs | Select-Object -Unique)) {
    if (-not (Test-Path -LiteralPath $dir)) {
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
    }
    $lnkPath = Join-Path $dir $shortcutName
    [VibeShortcutCreator]::CreateShortcut(
        $lnkPath,
        $targetPath,
        $arguments,
        $resolvedRoot,
        'Gemini-VibeStudio 3.0 - AI 协同与编码工作台',
        $iconLocation,
        $iconIndex,
        $AppUserModelId
    )
    $created.Add($lnkPath)
}

[VibeShortcutCreator]::NotifyShell()

if ($Json.IsPresent) {
    $payload = @{
        ok = $true
        paths = @($created)
        targetPath = $targetPath
        iconLocation = $iconLocation
        appUserModelId = $AppUserModelId
    }
    Write-Output ($payload | ConvertTo-Json -Compress)
} else {
    Write-Host ''
    Write-Host '============================================================'
    Write-Host '  Gemini-VibeStudio 3.0 快捷方式创建成功'
    Write-Host '============================================================'
    foreach ($p in $created) {
        Write-Host "  [OK] $p"
    }
    Write-Host "  启动目标: $targetPath"
    Write-Host "  图标资源: $iconLocation"
    Write-Host ''
}

if ($PauseOnExit.IsPresent) {
    [void](Read-Host '按回车键关闭窗口')
}
