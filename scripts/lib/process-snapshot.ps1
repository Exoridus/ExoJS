# Kernel process snapshot shared by the cleanup and diagnostics helpers.
# WMI (Get-CimInstance Win32_Process) can stall for seconds on a loaded runner,
# which used to leave owned process trees alive when the cleanup deadline hit.
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class ExoProcessSnapshot {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct PROCESSENTRY32W {
        public uint dwSize;
        public uint cntUsage;
        public uint th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID;
        public uint cntThreads;
        public uint th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string szExeFile;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct FILETIME {
        public uint dwLowDateTime;
        public uint dwHighDateTime;
    }

    private const uint TH32CS_SNAPPROCESS = 0x2;
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint processId);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool Process32FirstW(IntPtr snapshot, ref PROCESSENTRY32W entry);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool Process32NextW(IntPtr snapshot, ref PROCESSENTRY32W entry);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inheritHandle, uint processId);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetProcessTimes(IntPtr process, out FILETIME creation, out FILETIME exit, out FILETIME kernel, out FILETIME user);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    public static string[] Snapshot() {
        var results = new List<string>();
        IntPtr snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if (snapshot == new IntPtr(-1)) {
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        }
        try {
            var entry = new PROCESSENTRY32W();
            entry.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32W));
            if (Process32FirstW(snapshot, ref entry)) {
                do {
                    long creation = 0;
                    IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, entry.th32ProcessID);
                    if (process != IntPtr.Zero) {
                        FILETIME creationTime, exitTime, kernelTime, userTime;
                        if (GetProcessTimes(process, out creationTime, out exitTime, out kernelTime, out userTime)) {
                            creation = ((long)creationTime.dwHighDateTime << 32) | creationTime.dwLowDateTime;
                        }
                        CloseHandle(process);
                    }
                    if (entry.szExeFile == null) {
                        entry.szExeFile = "";
                    }
                    results.Add(entry.th32ProcessID.ToString() + "\t" + entry.th32ParentProcessID.ToString() + "\t" + creation.ToString() + "\t" + entry.szExeFile);
                } while (Process32NextW(snapshot, ref entry));
            }
        } finally {
            CloseHandle(snapshot);
        }
        return results.ToArray();
    }
}
'@

function Get-ExoProcessSnapshot {
    foreach ($line in [ExoProcessSnapshot]::Snapshot()) {
        $fields = $line.Split("`t", 4)
        $creation = [long]$fields[2]
        [pscustomobject]@{
            ProcessId = [int]$fields[0]
            ParentProcessId = [int]$fields[1]
            # Null for processes this account cannot open; the ownership rules treat them as unobservable.
            CreationDate = if ($creation -eq 0) { $null } else { [DateTime]::FromFileTimeUtc($creation) }
            Name = $fields[3]
        }
    }
}
