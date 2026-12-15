#requires -Version 7.2
[CmdletBinding()]
param([Parameter(Mandatory)][ValidateRange(1, 2147483647)][int]$TargetProcessId)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Closing the native comparison window requires Windows.' }

# Only the benchmark's own child may receive a normal window-close request.
# A successful PostMessage queues WM_CLOSE; the caller must still observe exit.
$targetProcess = [Diagnostics.Process]::GetProcessById($TargetProcessId)
try {
    $targetHandle = $targetProcess.Handle
    if ($targetProcess.HasExited) { throw 'The target host already exited.' }
    $caller = Get-CimInstance Win32_Process -Filter "ProcessId = $PID"
    $target = Get-CimInstance Win32_Process -Filter "ProcessId = $TargetProcessId"
    if (-not $target -or ($target.ParentProcessId -ne $PID -and $target.ParentProcessId -ne $caller.ParentProcessId)) {
        throw 'The target must be an owned child of the invoking Node or PowerShell process.'
    }
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class ExoComparisonCloseWindow {
    public sealed class Result {
        public int schemaVersion = 1;
        public int targetProcessId;
        public bool closeRequested;
        public string method = "WM_CLOSE", windowHandle, windowClass;
    }
    private delegate bool EnumWindowsProc(IntPtr window, IntPtr context);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr context);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window, uint command);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassNameW(IntPtr window, StringBuilder name, int maximum);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool PostMessageW(IntPtr window, uint message, IntPtr wparam, IntPtr lparam);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll")] private static extern uint GetProcessId(IntPtr handle);

    public static Result Request(int processId, IntPtr process) {
        var windows = new List<IntPtr>();
        EnumWindowsProc find = (window, context) => {
            uint owner;
            GetWindowThreadProcessId(window, out owner);
            if (owner == (uint)processId && IsWindowVisible(window) && GetWindow(window, 4) == IntPtr.Zero) windows.Add(window);
            return true;
        };
        if (!EnumWindows(find, IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot enumerate owned host windows.");
        if (windows.Count != 1) throw new InvalidOperationException("Expected exactly one visible, unowned top-level window for this host process.");
        IntPtr targetWindow = windows[0];
        uint current;
        GetWindowThreadProcessId(targetWindow, out current);
        if (GetProcessId(process) != (uint)processId || current != (uint)processId || WaitForSingleObject(process, 0) != 258) {
            throw new InvalidOperationException("The owned host or window no longer exists.");
        }
        var name = new StringBuilder(256);
        GetClassNameW(targetWindow, name, name.Capacity);
        if (!PostMessageW(targetWindow, 0x0010, IntPtr.Zero, IntPtr.Zero)) {
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot request ordinary native window closure.");
        }
        return new Result { targetProcessId = processId, closeRequested = true,
            windowHandle = "0x" + targetWindow.ToInt64().ToString("x"), windowClass = name.ToString() };
    }
}
'@
    [ExoComparisonCloseWindow]::Request($TargetProcessId, $targetHandle) | ConvertTo-Json -Depth 3 -Compress
} finally {
    $targetProcess.Dispose()
}
