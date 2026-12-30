#requires -Version 7.2
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateRange(1, 2147483647)][int]$TargetProcessId,
    [Parameter(Mandatory)][ValidateRange(1, 16384)][int]$ClientWidth,
    [Parameter(Mandatory)][ValidateRange(1, 16384)][int]$ClientHeight
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Native comparison window sizing requires Windows.' }

# The benchmark invokes this helper as a child of the same Node process that
# launched the host. A directly invoking PowerShell session is also accepted.
# This is deliberately not a general desktop-window automation entry point.
$targetProcess = [Diagnostics.Process]::GetProcessById($TargetProcessId)
try {
    $targetHandle = $targetProcess.Handle
    if ($targetProcess.HasExited) { throw 'The target host already exited.' }
    $caller = Get-CimInstance Win32_Process -Filter "ProcessId = $PID"
    $target = Get-CimInstance Win32_Process -Filter "ProcessId = $TargetProcessId"
    if (-not $target -or ($target.ParentProcessId -ne $PID -and $target.ParentProcessId -ne $caller.ParentProcessId)) {
        throw 'The target must be an owned child of the invoking Node or PowerShell process.'
    }

    if (-not ('ExoComparisonWindow' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class ExoComparisonWindow {
    [StructLayout(LayoutKind.Sequential)] public struct Rect {
        public int left, top, right, bottom;
        public int Width { get { return right - left; } }
        public int Height { get { return bottom - top; } }
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] private struct MonitorInfo {
        public uint size;
        public Rect monitor, work;
        public uint flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string device;
    }
    public sealed class Result {
        public int schemaVersion = 1;
        public int targetProcessId, clientWidth, clientHeight, iterations;
        public uint dpi;
        public string windowHandle, windowClass, monitorDevice;
        public Rect windowRect, monitorWorkArea;
    }
    private delegate bool EnumWindowsProc(IntPtr window, IntPtr context);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr context);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsZoomed(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window, uint command);
    [DllImport("user32.dll")] private static extern IntPtr GetMenu(IntPtr window);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool GetClientRect(IntPtr window, out Rect bounds);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool GetWindowRect(IntPtr window, out Rect bounds);
    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr GetWindowLongPtrW(IntPtr window, int index);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern bool GetMonitorInfoW(IntPtr monitor, ref MonitorInfo info);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassNameW(IntPtr window, StringBuilder name, int maximum);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool AdjustWindowRectExForDpi(ref Rect bounds, uint style, bool menu, uint extendedStyle, uint dpi);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool SetWindowPos(IntPtr window, IntPtr insertAfter, int x, int y, int width, int height, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll")] private static extern uint GetProcessId(IntPtr handle);

    private static void Require(bool condition, string operation) {
        if (!condition) throw new Win32Exception(Marshal.GetLastWin32Error(), operation);
    }
    private static void CheckOwner(IntPtr window, int processId, IntPtr process) {
        uint current;
        GetWindowThreadProcessId(window, out current);
        if (GetProcessId(process) != (uint)processId || current != (uint)processId || WaitForSingleObject(process, 0) != 258) {
            throw new InvalidOperationException("The owned host or window no longer exists.");
        }
        if (!IsWindowVisible(window) || IsIconic(window) || IsZoomed(window)) {
            throw new InvalidOperationException("Comparison window must be visible, restored and not maximized.");
        }
    }

    public static Result Resize(int processId, IntPtr process, int width, int height) {
        IntPtr previousDpi = SetThreadDpiAwarenessContext(new IntPtr(-4));
        Require(previousDpi != IntPtr.Zero, "Cannot enable physical-pixel DPI measurement.");
        try {
            var windows = new List<IntPtr>();
            EnumWindowsProc find = (window, context) => {
                uint owner;
                GetWindowThreadProcessId(window, out owner);
                if (owner == (uint)processId && IsWindowVisible(window) && GetWindow(window, 4) == IntPtr.Zero) windows.Add(window);
                return true;
            };
            Require(EnumWindows(find, IntPtr.Zero), "Cannot enumerate owned host windows.");
            if (windows.Count != 1) throw new InvalidOperationException("Expected exactly one visible, unowned top-level window for this host process.");
            IntPtr targetWindow = windows[0];
            CheckOwner(targetWindow, processId, process);
            uint dpi = GetDpiForWindow(targetWindow);
            if (dpi == 0) throw new InvalidOperationException("The host window has no valid DPI.");
            uint style = unchecked((uint)GetWindowLongPtrW(targetWindow, -16).ToInt64());
            uint extendedStyle = unchecked((uint)GetWindowLongPtrW(targetWindow, -20).ToInt64());
            if ((style & 0x00C00000) == 0) throw new InvalidOperationException("Fullscreen or borderless windows are outside the windowed comparison profile.");
            var monitor = new MonitorInfo { size = (uint)Marshal.SizeOf(typeof(MonitorInfo)), device = String.Empty };
            Require(GetMonitorInfoW(MonitorFromWindow(targetWindow, 2), ref monitor), "Cannot inspect the host monitor.");
            Rect original;
            Require(GetWindowRect(targetWindow, out original), "Cannot inspect native window bounds.");
            var desired = new Rect { left = 0, top = 0, right = width, bottom = height };
            Require(AdjustWindowRectExForDpi(ref desired, style, GetMenu(targetWindow) != IntPtr.Zero, extendedStyle, dpi), "Cannot calculate the native window frame.");
            int outerWidth = desired.Width, outerHeight = desired.Height;
            for (int attempt = 1; attempt <= 3; attempt++) {
                if (outerWidth <= 0 || outerHeight <= 0 || outerWidth > monitor.work.Width || outerHeight > monitor.work.Height) {
                    throw new InvalidOperationException("Requested physical client dimensions and window frame do not fit the monitor work area. Adjust the qualification display setup.");
                }
                int left = Math.Max(monitor.work.left, Math.Min(original.left, monitor.work.right - outerWidth));
                int top = Math.Max(monitor.work.top, Math.Min(original.top, monitor.work.bottom - outerHeight));
                CheckOwner(targetWindow, processId, process);
                Require(SetWindowPos(targetWindow, IntPtr.Zero, left, top, outerWidth, outerHeight, 0x0004 | 0x0010 | 0x0200), "Cannot resize the owned host window.");
                CheckOwner(targetWindow, processId, process);
                if (GetDpiForWindow(targetWindow) != dpi) throw new InvalidOperationException("Display DPI changed during viewport normalization.");
                Rect client, actual;
                Require(GetClientRect(targetWindow, out client), "Cannot measure the resized native client.");
                Require(GetWindowRect(targetWindow, out actual), "Cannot inspect the resized native frame.");
                if (actual.left < monitor.work.left || actual.top < monitor.work.top || actual.right > monitor.work.right || actual.bottom > monitor.work.bottom) {
                    throw new InvalidOperationException("The resized comparison window is clipped outside the monitor work area.");
                }
                if (client.Width == width && client.Height == height) {
                    var name = new StringBuilder(256);
                    GetClassNameW(targetWindow, name, name.Capacity);
                    return new Result { targetProcessId = processId, clientWidth = client.Width, clientHeight = client.Height,
                        iterations = attempt, dpi = dpi, windowHandle = "0x" + targetWindow.ToInt64().ToString("x"),
                        windowClass = name.ToString(), monitorDevice = monitor.device, windowRect = actual, monitorWorkArea = monitor.work };
                }
                // Chromium can use a custom non-client frame. Correct using
                // measured physical pixels instead of assuming standard borders.
                outerWidth = checked(actual.Width + width - client.Width);
                outerHeight = checked(actual.Height + height - client.Height);
            }
            throw new InvalidOperationException("The window did not accept the requested physical client dimensions.");
        } finally {
            SetThreadDpiAwarenessContext(previousDpi);
        }
    }
}
'@
    }
    $result = [ExoComparisonWindow]::Resize($TargetProcessId, $targetHandle, $ClientWidth, $ClientHeight)
    $result | ConvertTo-Json -Depth 6 -Compress
} finally {
    $targetProcess.Dispose()
}
