#Requires -Version 5.1
<#
.SYNOPSIS
    使用纯 Win32 API 将多分辨率 .ico 图标与正式产品 VS_VERSION_INFO 写入 Windows PE 可执行文件
.DESCRIPTION
    无外部工具依赖（无需 rcedit），通过 kernel32.dll BeginUpdateResourceW / UpdateResourceW /
    EndUpdateResourceW 枚举真实资源语言并替换 RT_ICON、RT_GROUP_ICON 及 RT_VERSION，
    完成后调用 SHChangeNotify 刷新资源管理器图标缓存。
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$ExePath,

    [Parameter(Mandatory = $true)]
    [string]$IconPath,

    [string]$ProductName = 'Gemini-VibeStudio',
    [string]$FileDescription = 'Gemini-VibeStudio 3.0',
    [string]$FileVersion = '3.0.0.0',
    [string]$ProductVersion = '3.0.0',
    [string]$CompanyName = 'VibeStudio',
    [string]$LegalCopyright = 'Copyright (C) 2026 VibeStudio',
    [string]$OriginalFilename = 'Gemini-VibeStudio.exe',
    [switch]$SkipVersionInfo
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $ExePath)) {
    throw "Executable not found: $ExePath"
}
if (-not (Test-Path -LiteralPath $IconPath)) {
    throw "Icon file not found: $IconPath"
}

$csharp = @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class PeIconUpdater
{
    private const uint RT_ICON = 3;
    private const uint RT_GROUP_ICON = 14;
    private const uint RT_VERSION = 16;
    private const ushort LANG_EN_US = 1033;
    private const uint LOAD_LIBRARY_AS_DATAFILE = 0x00000002;
    private const int SHCNE_ASSOCCHANGED = 0x08000000;
    private const uint SHCNF_IDLIST = 0x0000;

    private struct ResEntry
    {
        public IntPtr Name;
        public ushort Lang;
    }

    private delegate bool EnumResNameProc(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, IntPtr lParam);
    private delegate bool EnumResLangProc(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, ushort wIDLanguage, IntPtr lParam);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr LoadLibraryExW(string lpFileName, IntPtr hFile, uint dwFlags);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool FreeLibrary(IntPtr hLibModule);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool EnumResourceNamesW(IntPtr hModule, IntPtr lpszType, EnumResNameProc lpEnumFunc, IntPtr lParam);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool EnumResourceLanguagesW(IntPtr hModule, IntPtr lpszType, IntPtr lpName, EnumResLangProc lpEnumFunc, IntPtr lParam);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr BeginUpdateResourceW(string pFileName, bool bDeleteExistingResources);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool UpdateResourceW(IntPtr hUpdate, IntPtr lpType, IntPtr lpName, ushort wLanguage, byte[] lpData, uint cb);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool EndUpdateResourceW(IntPtr hUpdate, bool fDiscard);

    [DllImport("shell32.dll")]
    private static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);

    private static bool IsIntResource(IntPtr ptr)
    {
        return ((ulong)ptr.ToInt64() >> 16) == 0;
    }

    private static IntPtr CloneName(IntPtr lpName)
    {
        if (IsIntResource(lpName))
        {
            return lpName;
        }
        string s = Marshal.PtrToStringUni(lpName);
        return Marshal.StringToHGlobalUni(s);
    }

    private static void FreeClonedName(IntPtr lpName)
    {
        if (!IsIntResource(lpName) && lpName != IntPtr.Zero)
        {
            Marshal.FreeHGlobal(lpName);
        }
    }

    private static List<ResEntry> EnumExistingResources(string exePath, uint resType)
    {
        var result = new List<ResEntry>();
        IntPtr hMod = LoadLibraryExW(exePath, IntPtr.Zero, LOAD_LIBRARY_AS_DATAFILE);
        if (hMod == IntPtr.Zero) return result;
        try
        {
            var names = new List<IntPtr>();
            EnumResNameProc nameCb = (hm, tp, name, lp) =>
            {
                names.Add(CloneName(name));
                return true;
            };
            EnumResourceNamesW(hMod, (IntPtr)resType, nameCb, IntPtr.Zero);

            foreach (var resName in names)
            {
                bool anyLang = false;
                EnumResLangProc langCb = (hm, tp, name, lang, lp) =>
                {
                    anyLang = true;
                    result.Add(new ResEntry { Name = CloneName(resName), Lang = lang });
                    return true;
                };
                EnumResourceLanguagesW(hMod, (IntPtr)resType, resName, langCb, IntPtr.Zero);
                if (!anyLang)
                {
                    result.Add(new ResEntry { Name = resName, Lang = LANG_EN_US });
                }
                else
                {
                    FreeClonedName(resName);
                }
            }
        }
        finally
        {
            FreeLibrary(hMod);
        }
        return result;
    }

    private static void Align4(BinaryWriter bw)
    {
        long mod = bw.BaseStream.Position % 4;
        if (mod != 0)
        {
            for (long i = 0; i < 4 - mod; i++) bw.Write((byte)0);
        }
    }

    private static ushort[] ParseQuadVersion(string verText)
    {
        ushort[] parts = new ushort[4];
        if (string.IsNullOrWhiteSpace(verText)) return parts;
        string[] tokens = verText.Trim().Split('.');
        for (int i = 0; i < Math.Min(4, tokens.Length); i++)
        {
            ushort val;
            if (ushort.TryParse(tokens[i], out val))
            {
                parts[i] = val;
            }
        }
        return parts;
    }

    private static byte[] BuildStringBlock(string key, string value)
    {
        using (var ms = new MemoryStream())
        using (var bw = new BinaryWriter(ms, Encoding.Unicode))
        {
            string valStr = value ?? string.Empty;
            bw.Write((ushort)0);                       // wLength 占位
            bw.Write((ushort)(valStr.Length + 1));     // wValueLength: UTF-16 字符数含 '\0'
            bw.Write((ushort)1);                       // wType = 1 (Text)
            bw.Write(Encoding.Unicode.GetBytes(key + "\0"));
            Align4(bw);
            bw.Write(Encoding.Unicode.GetBytes(valStr + "\0"));
            ushort len = (ushort)ms.Length;
            ms.Position = 0;
            bw.Write(len);
            return ms.ToArray();
        }
    }

    private static byte[] BuildStringTableBlock(string langCodePage, Dictionary<string, string> entries)
    {
        using (var ms = new MemoryStream())
        using (var bw = new BinaryWriter(ms, Encoding.Unicode))
        {
            bw.Write((ushort)0);
            bw.Write((ushort)0);
            bw.Write((ushort)1);
            bw.Write(Encoding.Unicode.GetBytes(langCodePage + "\0"));
            foreach (var kv in entries)
            {
                Align4(bw);
                bw.Write(BuildStringBlock(kv.Key, kv.Value));
            }
            ushort len = (ushort)ms.Length;
            ms.Position = 0;
            bw.Write(len);
            return ms.ToArray();
        }
    }

    private static byte[] BuildStringFileInfoBlock(Dictionary<string, string> entries)
    {
        using (var ms = new MemoryStream())
        using (var bw = new BinaryWriter(ms, Encoding.Unicode))
        {
            bw.Write((ushort)0);
            bw.Write((ushort)0);
            bw.Write((ushort)1);
            bw.Write(Encoding.Unicode.GetBytes("StringFileInfo\0"));
            Align4(bw);
            bw.Write(BuildStringTableBlock("040904B0", entries));
            ushort len = (ushort)ms.Length;
            ms.Position = 0;
            bw.Write(len);
            return ms.ToArray();
        }
    }

    private static byte[] BuildVarFileInfoBlock()
    {
        using (var varMs = new MemoryStream())
        using (var varBw = new BinaryWriter(varMs, Encoding.Unicode))
        {
            varBw.Write((ushort)0);
            varBw.Write((ushort)4);  // sizeof(DWORD): Translation 4 字节
            varBw.Write((ushort)0);  // wType = 0 (Binary)
            varBw.Write(Encoding.Unicode.GetBytes("Translation\0"));
            Align4(varBw);
            varBw.Write((ushort)0x0409); // US English
            varBw.Write((ushort)0x04B0); // Unicode UTF-16LE (1200)
            ushort varLen = (ushort)varMs.Length;
            varMs.Position = 0;
            varBw.Write(varLen);

            using (var ms = new MemoryStream())
            using (var bw = new BinaryWriter(ms, Encoding.Unicode))
            {
                bw.Write((ushort)0);
                bw.Write((ushort)0);
                bw.Write((ushort)1);
                bw.Write(Encoding.Unicode.GetBytes("VarFileInfo\0"));
                Align4(bw);
                bw.Write(varMs.ToArray());
                ushort len = (ushort)ms.Length;
                ms.Position = 0;
                bw.Write(len);
                return ms.ToArray();
            }
        }
    }

    private static byte[] BuildVersionResource(
        string productName,
        string fileDescription,
        string fileVersion,
        string productVersion,
        string companyName,
        string legalCopyright,
        string originalFilename)
    {
        ushort[] fv = ParseQuadVersion(fileVersion);
        ushort[] pv = ParseQuadVersion(productVersion);
        uint fvMs = ((uint)fv[0] << 16) | fv[1];
        uint fvLs = ((uint)fv[2] << 16) | fv[3];
        uint pvMs = ((uint)pv[0] << 16) | pv[1];
        uint pvLs = ((uint)pv[2] << 16) | pv[3];

        var strings = new Dictionary<string, string>
        {
            { "CompanyName", companyName },
            { "FileDescription", fileDescription },
            { "FileVersion", fileVersion },
            { "InternalName", productName },
            { "LegalCopyright", legalCopyright },
            { "OriginalFilename", originalFilename },
            { "ProductName", productName },
            { "ProductVersion", productVersion },
        };

        using (var ms = new MemoryStream())
        using (var bw = new BinaryWriter(ms, Encoding.Unicode))
        {
            bw.Write((ushort)0);      // wLength 占位
            bw.Write((ushort)52);     // wValueLength = sizeof(VS_FIXEDFILEINFO) = 52 bytes
            bw.Write((ushort)0);      // wType = 0 (Binary Value)
            bw.Write(Encoding.Unicode.GetBytes("VS_VERSION_INFO\0"));
            Align4(bw);

            // VS_FIXEDFILEINFO (52 bytes)
            bw.Write((uint)0xFEEF04BD); // dwSignature
            bw.Write((uint)0x00010000); // dwStrucVersion
            bw.Write(fvMs);             // dwFileVersionMS
            bw.Write(fvLs);             // dwFileVersionLS
            bw.Write(pvMs);             // dwProductVersionMS
            bw.Write(pvLs);             // dwProductVersionLS
            bw.Write((uint)0x0000003F); // dwFileFlagsMask
            bw.Write((uint)0x00000000); // dwFileFlags
            bw.Write((uint)0x00040004); // dwFileOS = VOS_NT_WINDOWS32
            bw.Write((uint)0x00000001); // dwFileType = VFT_APP
            bw.Write((uint)0x00000000); // dwFileSubtype
            bw.Write((uint)0x00000000); // dwFileDateMS
            bw.Write((uint)0x00000000); // dwFileDateLS

            Align4(bw);
            bw.Write(BuildStringFileInfoBlock(strings));
            Align4(bw);
            bw.Write(BuildVarFileInfoBlock());

            ushort totalLen = (ushort)ms.Length;
            ms.Position = 0;
            bw.Write(totalLen);
            return ms.ToArray();
        }
    }

    public static void UpdateExecutableResources(
        string exePath,
        string iconPath,
        bool writeVersionInfo,
        string productName,
        string fileDescription,
        string fileVersion,
        string productVersion,
        string companyName,
        string legalCopyright,
        string originalFilename)
    {
        byte[] icoBytes = File.ReadAllBytes(iconPath);
        if (icoBytes.Length < 6) throw new InvalidDataException("Invalid .ico file");

        ushort reserved = BitConverter.ToUInt16(icoBytes, 0);
        ushort icoType = BitConverter.ToUInt16(icoBytes, 2);
        ushort count = BitConverter.ToUInt16(icoBytes, 4);
        if (reserved != 0 || icoType != 1 || count == 0)
        {
            throw new InvalidDataException("Unexpected ICO header");
        }

        var oldIcons = EnumExistingResources(exePath, RT_ICON);
        var oldGroups = EnumExistingResources(exePath, RT_GROUP_ICON);
        var oldVersions = writeVersionInfo ? EnumExistingResources(exePath, RT_VERSION) : new List<ResEntry>();

        IntPtr hUpdate = BeginUpdateResourceW(exePath, false);
        if (hUpdate == IntPtr.Zero)
        {
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "BeginUpdateResourceW failed");
        }

        bool committed = false;
        try
        {
            foreach (var item in oldIcons)
            {
                UpdateResourceW(hUpdate, (IntPtr)RT_ICON, item.Name, item.Lang, null, 0);
            }
            foreach (var item in oldGroups)
            {
                UpdateResourceW(hUpdate, (IntPtr)RT_GROUP_ICON, item.Name, item.Lang, null, 0);
            }
            foreach (var item in oldVersions)
            {
                UpdateResourceW(hUpdate, (IntPtr)RT_VERSION, item.Name, item.Lang, null, 0);
            }

            // 构造 GRPICONDIR（6 字节头 + 14 字节/条目）并强制 wPlanes >= 1
            byte[] groupBytes = new byte[6 + 14 * count];
            Buffer.BlockCopy(icoBytes, 0, groupBytes, 0, 6);

            for (int i = 0; i < count; i++)
            {
                int srcOff = 6 + 16 * i;
                int dstOff = 6 + 14 * i;
                uint bytesInRes = BitConverter.ToUInt32(icoBytes, srcOff + 8);
                uint imageOffset = BitConverter.ToUInt32(icoBytes, srcOff + 12);

                byte[] frameBytes = new byte[bytesInRes];
                Buffer.BlockCopy(icoBytes, (int)imageOffset, frameBytes, 0, (int)bytesInRes);

                ushort iconId = (ushort)(i + 1);
                if (!UpdateResourceW(hUpdate, (IntPtr)RT_ICON, (IntPtr)iconId, LANG_EN_US, frameBytes, bytesInRes))
                {
                    throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "Failed writing RT_ICON " + iconId);
                }

                // 拷贝宽高/色数/保留字节，保证 wPlanes=1、wBitCount 原样写入
                Buffer.BlockCopy(icoBytes, srcOff, groupBytes, dstOff, 4);
                ushort srcPlanes = BitConverter.ToUInt16(icoBytes, srcOff + 4);
                ushort planes = srcPlanes > 0 ? srcPlanes : (ushort)1;
                ushort bpp = BitConverter.ToUInt16(icoBytes, srcOff + 6);
                Buffer.BlockCopy(BitConverter.GetBytes(planes), 0, groupBytes, dstOff + 4, 2);
                Buffer.BlockCopy(BitConverter.GetBytes(bpp > 0 ? bpp : (ushort)32), 0, groupBytes, dstOff + 6, 2);
                Buffer.BlockCopy(icoBytes, srcOff + 8, groupBytes, dstOff + 8, 4);
                Buffer.BlockCopy(BitConverter.GetBytes(iconId), 0, groupBytes, dstOff + 12, 2);
            }

            if (!UpdateResourceW(hUpdate, (IntPtr)RT_GROUP_ICON, (IntPtr)1, LANG_EN_US, groupBytes, (uint)groupBytes.Length))
            {
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "Failed writing RT_GROUP_ICON");
            }

            if (writeVersionInfo)
            {
                byte[] verBytes = BuildVersionResource(
                    productName, fileDescription, fileVersion, productVersion,
                    companyName, legalCopyright, originalFilename);
                if (!UpdateResourceW(hUpdate, (IntPtr)RT_VERSION, (IntPtr)1, LANG_EN_US, verBytes, (uint)verBytes.Length))
                {
                    throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "Failed writing RT_VERSION");
                }
            }

            if (!EndUpdateResourceW(hUpdate, false))
            {
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "EndUpdateResourceW failed");
            }
            committed = true;
            SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, IntPtr.Zero, IntPtr.Zero);
        }
        finally
        {
            foreach (var item in oldIcons) FreeClonedName(item.Name);
            foreach (var item in oldGroups) FreeClonedName(item.Name);
            foreach (var item in oldVersions) FreeClonedName(item.Name);
            if (!committed)
            {
                EndUpdateResourceW(hUpdate, true);
            }
        }
    }
}
'@

Add-Type -TypeDefinition $csharp -Language CSharp
$resolvedExe = (Resolve-Path -LiteralPath $ExePath).Path
$resolvedIco = (Resolve-Path -LiteralPath $IconPath).Path

[PeIconUpdater]::UpdateExecutableResources(
    $resolvedExe,
    $resolvedIco,
    (-not $SkipVersionInfo.IsPresent),
    $ProductName,
    $FileDescription,
    $FileVersion,
    $ProductVersion,
    $CompanyName,
    $LegalCopyright,
    $OriginalFilename
)

Write-Host "[OK] Updated PE icon & version info: $resolvedExe"
