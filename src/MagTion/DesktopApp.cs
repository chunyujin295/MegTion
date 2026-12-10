using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Threading;
using Microsoft.Win32;
using Forms = System.Windows.Forms;

namespace MagTion;

internal sealed class DesktopApp : IDisposable
{
    private const int NewNoteHotkey = 101;
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private readonly Application application;
    private readonly NoteStore store;
    private readonly Forms.NotifyIcon tray = new();
    private readonly Forms.ContextMenuStrip trayMenu = new();
    private readonly Forms.ToolStripMenuItem toggleAll;
    private readonly System.Drawing.Icon trayIcon;
    private readonly HwndSource messages;
    private readonly Native.EventProc foregroundCallback;
    private readonly nint foregroundHook;
    private readonly nint minimizeHook;
    private readonly int taskbarCreated = Native.RegisterWindowMessage("TaskbarCreated");
    private readonly Dictionary<Guid, NoteWindow> windows = [];
    private readonly HashSet<Guid> dirtyBodies = [];
    private readonly DispatcherTimer saveTimer;
    private SaveBatch? inFlight;
    private Task<Exception?>? pendingSave;
    private ManagerWindow? manager;
    private Window? settings;
    private bool dirty;
    private bool wasDesktop;
    private bool hiddenAll;
    private bool visibilityQueued;
    private bool saveErrorReported;
    private bool shuttingDown;
    private Note? focusWhenShowing;

    public DesktopApp(Application application, NoteStore store)
    {
        this.application = application;
        this.store = store;
        State = store.Load();
        saveTimer = new DispatcherTimer(DispatcherPriority.Background)
        {
            Interval = TimeSpan.FromMilliseconds(550)
        };
        saveTimer.Tick += SaveTick;

        using var packagedIcon = Application.GetResourceStream(Ui.IconUri).Stream;
        using var decodedIcon = new System.Drawing.Icon(packagedIcon);
        trayIcon = (System.Drawing.Icon)decodedIcon.Clone();
        tray.Icon = trayIcon;
        tray.Text = "MagTion 桌面便签";
        AddTray("新建便签", () => Create(), "Ctrl+Alt+N");
        AddTray("所有便签", OpenManager);
        AddTray("导入 Markdown…", Import);
        toggleAll = AddTray("暂时隐藏全部", () =>
        {
            hiddenAll = !hiddenAll;
            toggleAll!.Text = hiddenAll ? "恢复显示便签" : "暂时隐藏全部";
            QueueVisibility();
        });
        trayMenu.Items.Add(new Forms.ToolStripSeparator());
        AddTray("设置", OpenSettings);
        AddTray("退出", () => application.Shutdown());
        tray.ContextMenuStrip = trayMenu;
        tray.MouseDoubleClick += (_, e) =>
        {
            if (e.Button == Forms.MouseButtons.Left) OnUi(OpenManager);
        };
        tray.Visible = true;

        messages = new HwndSource(new HwndSourceParameters("MagTion 消息")
        {
            WindowStyle = unchecked((int)0x80000000), ExtendedWindowStyle = 0x08000080
        });
        messages.AddHook(MessageProc);
        HotkeyRegistered = Native.RegisterHotKey(messages.Handle, NewNoteHotkey, 0x4003, 'N');
        if (!HotkeyRegistered) ((Forms.ToolStripMenuItem)trayMenu.Items[0]).ShortcutKeyDisplayString = "";
        foregroundCallback = (_, _, _, _, _, _, _) => QueueVisibility();
        foregroundHook = Native.SetWinEventHook(Native.EventForeground, Native.EventForeground, 0, foregroundCallback, 0, 0, 0);
        minimizeHook = Native.SetWinEventHook(Native.EventMinimizeEnd, Native.EventMinimizeEnd, 0, foregroundCallback, 0, 0, 0);
        QueueVisibility();
    }

    public NoteState State { get; }
    public Wallpaper Wallpaper { get; } = new();
    public string DataDirectory => store.DirectoryPath;
    public bool HotkeyRegistered { get; }

    public void Changed(Note? body = null)
    {
        dirty = true;
        if (body != null) dirtyBodies.Add(body.Id);
        saveTimer.Stop();
        saveTimer.Start();
    }

    private void SaveTick(object? sender, EventArgs args)
    {
        saveTimer.Stop();
        if (pendingSave is { IsCompleted: false })
        {
            saveTimer.Start();
            return;
        }
        if (!CompleteSave()) return;
        if (!dirty) return;
        var batch = NoteStore.Snapshot(State, dirtyBodies);
        inFlight = batch;
        dirty = false;
        dirtyBodies.Clear();
        pendingSave = Task.Run(() => Write(batch));
        saveTimer.Start();
    }

    private Exception? Write(SaveBatch batch)
    {
        try { store.Save(batch); return null; }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return error; }
    }

    private bool CompleteSave()
    {
        if (pendingSave == null) return true;
        var error = pendingSave.GetAwaiter().GetResult();
        pendingSave = null;
        if (error == null)
        {
            inFlight = null;
            saveErrorReported = false;
            return true;
        }
        if (inFlight != null) dirtyBodies.UnionWith(inFlight.Bodies.Keys);
        inFlight = null;
        dirty = true;
        if (!saveErrorReported && !shuttingDown)
            tray.ShowBalloonTip(4000, "便签尚未写入磁盘", error.Message, Forms.ToolTipIcon.Warning);
        saveErrorReported = true;
        return false;
    }

    private Forms.ToolStripMenuItem AddTray(string title, Action action, string shortcut = "")
    {
        var item = new Forms.ToolStripMenuItem(title) { ShortcutKeyDisplayString = shortcut };
        item.Click += (_, _) => OnUi(action);
        trayMenu.Items.Add(item);
        return item;
    }

    private void OnUi(Action action) => application.Dispatcher.BeginInvoke(DispatcherPriority.Normal, action);

    private nint MessageProc(nint hwnd, int message, nint wParam, nint lParam, ref bool handled)
    {
        if (message == Native.WmHotKey && wParam == NewNoteHotkey)
        {
            OnUi(() => Create());
            handled = true;
        }
        if (message == Native.WmSettingChange && wParam == 0x14)
        {
            Wallpaper.Invalidate();
            foreach (var note in windows.Values) note.RefreshWallpaper();
        }
        if (message == Native.WmDisplayChange)
        {
            Wallpaper.Invalidate();
            foreach (var note in State.Notes)
                if (note.Bounds.Width > 0) note.Bounds = Native.FitToWorkArea(note.Bounds);
            foreach (var window in windows.Values) window.Close();
            windows.Clear();
            QueueVisibility();
            Changed();
        }
        if (message == taskbarCreated) QueueVisibility();
        return 0;
    }

    private void QueueVisibility()
    {
        if (visibilityQueued || shuttingDown) return;
        visibilityQueued = true;
        OnUi(() =>
        {
            visibilityQueued = false;
            UpdateVisibility();
        });
    }

    private void UpdateVisibility()
    {
        if (shuttingDown) return;
        nint foreground = Native.GetForegroundWindow();
        bool onDesktop = Native.IsDesktop(foreground) ||
            foreground != 0 && windows.Values.Any(window => Native.Handle(window) == foreground);
        if (Native.IsTaskbar(foreground)) onDesktop = wasDesktop;
        wasDesktop = onDesktop;
        if (!onDesktop || hiddenAll)
        {
            // When a focused note closes, Windows can briefly report its old HWND.
            foreach (var window in windows.Values) window.HideFromDesktop();
            return;
        }
        foreach (var note in State.Notes)
        {
            if (note.Hidden || note.Archived) continue;
            if (!windows.TryGetValue(note.Id, out var window))
            {
                if (note.Bounds.Width <= 0 || note.Bounds.Height <= 0) note.Bounds = Native.NewBounds(24 * (windows.Count % 7));
                note.Bounds = Native.FitToWorkArea(note.Bounds);
                windows.Add(note.Id, window = new NoteWindow(note, this));
            }
            window.ShowOnDesktop();
        }
        if (focusWhenShowing != null && windows.TryGetValue(focusWhenShowing.Id, out var focus))
        {
            focusWhenShowing = null;
            focus.FocusTitle();
        }
    }

    public void Create()
    {
        var note = AddNote("", "");
        Locate(note);
    }

    private Note AddNote(string title, string body)
    {
        var note = new Note
        {
            Title = title, Markdown = body, Appearance = State.Defaults.Copy(),
            Bounds = Native.NewBounds((State.Notes.Count % 8) * 24)
        };
        State.Notes.Insert(0, note);
        Changed(note);
        manager?.Refresh();
        return note;
    }

    public void Locate(Note note)
    {
        if (note.Archived) return;
        hiddenAll = false;
        toggleAll.Text = "暂时隐藏全部";
        note.Hidden = false;
        focusWhenShowing = note;
        manager?.Close();
        settings?.Close();
        if (!Native.IsDesktop(Native.GetForegroundWindow()) &&
            !windows.Values.Any(window => window.IsVisible) && (!Native.IsTaskbar(Native.GetForegroundWindow()) || !wasDesktop))
        {
            try { Native.RevealDesktop(); }
            catch (Exception error) when (error is COMException or TargetInvocationException)
            {
                tray.ShowBalloonTip(2500, "便签已就绪", "返回 Windows 桌面即可查看。", Forms.ToolTipIcon.Info);
            }
        }
        Changed();
        QueueVisibility();
    }

    public void Hide(Note note)
    {
        note.Hidden = true;
        RemoveWindow(note);
        Changed();
        manager?.Refresh();
    }

    public void Trash(Note note)
    {
        note.Archived = true;
        RemoveWindow(note);
        Changed();
        manager?.Refresh();
    }

    public void Restore(Note note)
    {
        note.Archived = false;
        note.Hidden = true;
        Changed();
        manager?.Refresh();
    }

    private void RemoveWindow(Note note)
    {
        if (focusWhenShowing == note) focusWhenShowing = null;
        if (windows.Remove(note.Id, out var window)) window.Close();
    }

    public void Import()
    {
        var dialog = new OpenFileDialog
        {
            Title = "导入 Markdown 便签", Multiselect = true, CheckFileExists = true,
            Filter = "Markdown 文件 (*.md;*.markdown;*.mdown)|*.md;*.markdown;*.mdown|所有文件|*.*"
        };
        bool? result = manager?.IsVisible == true ? dialog.ShowDialog(manager) : dialog.ShowDialog();
        if (result != true) return;
        var failures = new List<string>();
        Note? last = null;
        foreach (string path in dialog.FileNames)
        {
            try { last = ImportFile(path); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or System.Text.DecoderFallbackException)
            { failures.Add($"{Path.GetFileName(path)}：{error.Message}"); }
        }
        if (failures.Count != 0) Error("部分文件未导入", string.Join(Environment.NewLine, failures));
        if (last != null && manager?.IsVisible != true) Locate(last);
    }

    internal Note ImportFile(string path) => AddNote(Path.GetFileNameWithoutExtension(path),
        File.ReadAllText(path, new System.Text.UTF8Encoding(false, true)));

    public void Export(Note note)
    {
        var invalid = Path.GetInvalidFileNameChars().ToHashSet();
        var fileName = new string(note.DisplayTitle.Select(c => invalid.Contains(c) ? '_' : c).ToArray()).TrimEnd(' ', '.');
        var dialog = new SaveFileDialog
        {
            Title = "导出 Markdown", FileName = string.IsNullOrWhiteSpace(fileName) ? "便签" : fileName,
            Filter = "Markdown 文件 (*.md)|*.md", DefaultExt = ".md", AddExtension = true, OverwritePrompt = true
        };
        bool? result = manager?.IsVisible == true ? dialog.ShowDialog(manager) : dialog.ShowDialog();
        if (result != true) return;
        try { ExportFile(note, dialog.FileName); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { Error("导出失败", error.Message); }
    }

    internal void ExportFile(Note note, string path)
    {
        if (Path.GetFullPath(path).StartsWith(DataDirectory + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            throw new IOException("请选择便签数据目录之外的位置。");
        File.WriteAllText(path, note.Markdown, new System.Text.UTF8Encoding(false));
    }

    private void OpenManager()
    {
        if (manager == null)
        {
            manager = new ManagerWindow(this);
            manager.Closed += (_, _) => manager = null;
            manager.Show();
        }
        manager.Activate();
        QueueVisibility();
    }

    private void OpenSettings()
    {
        if (settings == null)
        {
            settings = new SettingsWindow(this);
            settings.Closed += (_, _) => settings = null;
            settings.Show();
        }
        settings.Activate();
        QueueVisibility();
    }

    public void OpenDataFolder()
    {
        try { Process.Start(new ProcessStartInfo(DataDirectory) { UseShellExecute = true }); }
        catch (System.ComponentModel.Win32Exception error) { Error("无法打开数据目录", error.Message); }
    }

    public static bool StartsWithWindows
    {
        get
        {
            using var run = Registry.CurrentUser.OpenSubKey(RunKey);
            return run?.GetValue("MagTion") is string;
        }
    }

    public static bool SetStartup(bool enabled)
    {
        try
        {
            using var run = Registry.CurrentUser.CreateSubKey(RunKey);
            if (!enabled) run.DeleteValue("MagTion", false);
            else run.SetValue("MagTion", $"\"{Environment.ProcessPath}\"");
            return true;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or System.Security.SecurityException)
        { Error("无法修改开机启动", error.Message); return false; }
    }

    private static void Error(string title, string description) =>
        System.Windows.MessageBox.Show(description, title, MessageBoxButton.OK, MessageBoxImage.Warning);

    public void Dispose()
    {
        shuttingDown = true;
        saveTimer.Stop();
        CompleteSave();
        if (dirty && Write(NoteStore.Snapshot(State, dirtyBodies)) is Exception error)
            Error("保存便签失败", error.Message);
        if (foregroundHook != 0) Native.UnhookWinEvent(foregroundHook);
        if (minimizeHook != 0) Native.UnhookWinEvent(minimizeHook);
        if (HotkeyRegistered) Native.UnregisterHotKey(messages.Handle, NewNoteHotkey);
        messages.Dispose();
        tray.Visible = false;
        tray.Dispose();
        trayMenu.Dispose();
        trayIcon.Dispose();
    }
}
