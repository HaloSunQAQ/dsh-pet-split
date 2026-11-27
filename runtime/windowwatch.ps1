# dsh-pet-split window watcher.
#
# Streams the outer rect of the dsh-pet desktop pet window at roughly 16ms cadence, one JSON per line.
# It does not modify, inject into, or read the memory of dsh-pet: only EnumWindows / GetWindowRect.
#
# Line format: {"t":<unix ms>,"screen":[x,y,w,h],"w":[[hwnd,left,top,right,bottom],...]}
# All coordinates are Windows physical pixels; the Electron side converts them to DIP with scaleFactor.
#
# Window match: visible + title contains "dsh-pet" + process name is electron, with our own
# shadow-layer overlay window excluded (its title also contains dsh-pet). Windows are re-enumerated
# once per second so closed/rebuilt windows drop out naturally.
#
# NOTE: keep this file ASCII-only. Windows PowerShell 5.1 reads BOM-less files as ANSI, and a stray
# non-ASCII byte breaks parsing with "UnexpectedToken".

$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class PetWinWatch
{
    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll")]
    static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")]
    static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")]
    static extern int GetSystemMetrics(int nIndex);
    [DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    static bool IsElectron(uint pid)
    {
        try { return string.Equals(Process.GetProcessById((int)pid).ProcessName, "electron", StringComparison.OrdinalIgnoreCase); }
        catch { return false; }
    }

    static List<IntPtr> Scan()
    {
        List<IntPtr> found = new List<IntPtr>();
        EnumWindows(delegate(IntPtr h, IntPtr l)
        {
            if (!IsWindowVisible(h)) return true;
            int len = GetWindowTextLength(h);
            if (len <= 0) return true;
            StringBuilder sb = new StringBuilder(len + 2);
            GetWindowText(h, sb, sb.Capacity);
            string title = sb.ToString();
            if (title.IndexOf("dsh-pet", StringComparison.OrdinalIgnoreCase) < 0) return true;
            if (title.IndexOf("split", StringComparison.OrdinalIgnoreCase) >= 0) return true;
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            if (!IsElectron(pid)) return true;
            found.Add(h);
            return true;
        }, IntPtr.Zero);
        return found;
    }

    public static void Init()
    {
        // System-DPI awareness: without it GetSystemMetrics reports virtualized numbers while
        // GetWindowRect reports physical ones, and the rescue check compares two different spaces.
        try { SetProcessDPIAware(); } catch { }
    }

    public static void Run()
    {
        List<IntPtr> wins = Scan();
        long lastScan = Environment.TickCount;
        DateTime epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        TextWriter outw = Console.Out;
        int vx = GetSystemMetrics(76);
        int vy = GetSystemMetrics(77);
        int vw = GetSystemMetrics(78);
        int vh = GetSystemMetrics(79);
        string screenPart = ",\"screen\":[" + vx + "," + vy + "," + vw + "," + vh + "]";
        while (true)
        {
            long now = Environment.TickCount;
            if (now - lastScan >= 1000) { wins = Scan(); lastScan = now; }
            StringBuilder sb = new StringBuilder(256);
            sb.Append("{\"t\":").Append((long)(DateTime.UtcNow - epoch).TotalMilliseconds).Append(screenPart).Append(",\"w\":[");
            bool first = true;
            foreach (IntPtr h in wins)
            {
                RECT r;
                if (!GetWindowRect(h, out r)) continue;
                if (!first) sb.Append(',');
                first = false;
                sb.Append('[').Append(h.ToInt64()).Append(',').Append(r.Left).Append(',')
                  .Append(r.Top).Append(',').Append(r.Right).Append(',').Append(r.Bottom).Append(']');
            }
            sb.Append("]}");
            outw.WriteLine(sb.ToString());
            outw.Flush();
            Thread.Sleep(16);
        }
    }
}
'@ -Language CSharp

[PetWinWatch]::Init()
[PetWinWatch]::Run()
