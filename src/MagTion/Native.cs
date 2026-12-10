using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows;
using System.Windows.Interop;
using Forms = System.Windows.Forms;

namespace MagTion;

internal static class Native
{
    internal const int WmNcHitTest = 0x84;
    internal const int WmEnterSizeMove = 0x231;
    internal const int WmExitSizeMove = 0x232;
    internal const int WmMoving = 0x216;
    internal const int WmDpiChanged = 0x02E0;
    internal const int WmHotKey = 0x312;
    internal const int WmSettingChange = 0x001A;
    internal const int WmDisplayChange = 0x007E;
    internal const uint EventForeground = 3;
    internal const uint EventMinimizeEnd = 0x17;

    [StructLayout(LayoutKind.Sequential)]
    internal struct Rect
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;

        internal Rect(int left, int top, int width, int height)
        {
            Left = left;
            Top = top;
            Right = left + width;
            Bottom = top + height;
        }

        internal readonly int Width => Right - Left;
        internal readonly int Height => Bottom - Top;
        internal readonly System.Drawing.Rectangle Drawing => new(Left, Top, Width, Height);
    }

    internal delegate void EventProc(nint hook, uint type, nint window, int objectId, int childId, uint thread, uint time);

    [DllImport("user32.dll")] internal static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] internal static extern nint GetShellWindow();
    [DllImport("user32.dll")] internal static extern bool GetWindowRect(nint window, out Rect rect);
    [DllImport("user32.dll")] internal static extern uint GetDpiForWindow(nint window);
    [DllImport("user32.dll")] internal static extern nint SetWinEventHook(uint first, uint last, nint module, EventProc callback, uint process, uint thread, uint flags);
    [DllImport("user32.dll")] internal static extern bool UnhookWinEvent(nint hook);
    [DllImport("user32.dll")] internal static extern bool RegisterHotKey(nint window, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] internal static extern bool UnregisterHotKey(nint window, int id);
    [DllImport("user32.dll")] internal static extern bool SetForegroundWindow(nint window);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(nint window, nint after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(nint window, out uint process);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(nint window, StringBuilder name, int length);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] internal static extern int RegisterWindowMessage(string name);

    internal static nint Handle(Window window) => new WindowInteropHelper(window).Handle;

    internal static void Place(nint handle, Rect rect) =>
        SetWindowPos(handle, 0, rect.Left, rect.Top, rect.Width, rect.Height, 0x14); // NOACTIVATE | NOZORDER

    internal static Point ScreenPoint(nint lParam)
    {
        long packed = lParam.ToInt64();
        return new Point(unchecked((short)packed), unchecked((short)(packed >> 16)));
    }

    internal static Rect FitToWorkArea(Rect rect)
    {
        var work = Forms.Screen.FromRectangle(rect.Drawing).WorkingArea;
        int width = Math.Clamp(rect.Width, 1, work.Width);
        int height = Math.Clamp(rect.Height, 1, work.Height);
        return new Rect(Math.Clamp(rect.Left, work.Left, work.Right - width),
            Math.Clamp(rect.Top, work.Top, work.Bottom - height), width, height);
    }

    internal static Rect NewBounds(int offset)
    {
        var work = Forms.Screen.FromPoint(Forms.Cursor.Position).WorkingArea;
        return FitToWorkArea(new Rect(work.Left + 45 + offset, work.Top + 55 + offset, 300, 245));
    }

    internal static bool IsDesktop(nint window)
    {
        nint shell = GetShellWindow();
        if (shell == 0 || window == 0) return false;
        if (window == shell) return true;
        GetWindowThreadProcessId(shell, out uint shellProcess);
        GetWindowThreadProcessId(window, out uint process);
        return process == shellProcess && ClassName(window) is "Progman" or "WorkerW";
    }

    internal static bool IsTaskbar(nint window) => ClassName(window) is "Shell_TrayWnd" or "Shell_SecondaryTrayWnd"
        or "NotifyIconOverflowWindow" or "TopLevelWindowForOverflowXamlIsland";

    private static string ClassName(nint window)
    {
        if (window == 0) return "";
        var name = new StringBuilder(128);
        GetClassName(window, name, name.Capacity);
        return name.ToString();
    }

    internal static void RevealDesktop()
    {
        var type = Type.GetTypeFromProgID("Shell.Application");
        if (type is null || Activator.CreateInstance(type) is not object instance) return;
        try { type.InvokeMember("ToggleDesktop", System.Reflection.BindingFlags.InvokeMethod, null, instance, null); }
        finally { Marshal.FinalReleaseComObject(instance); }
    }
}
