using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Media;
using System.Windows.Threading;
using MagTion;
using Markdig.Extensions.Tables;
using Markdig.Syntax;

internal static class Program
{
    private const string Markdown = """
        ## 项目便签

        - [ ] 完成 **测试**

        | 功能 | 状态 |
        | :--- | ---: |
        | 表格 | 完成 |

        ```csharp
        Console.WriteLine("你好");
        ```

        > 引用
        """;

    [STAThread]
    private static void Main()
    {
        System.Windows.Forms.Application.SetHighDpiMode(System.Windows.Forms.HighDpiMode.PerMonitorV2);
        var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        string directory = Path.Combine(Path.GetTempPath(), "MagTion-smoke-" + Guid.NewGuid().ToString("N"));
        var id = VerifyStore(directory);
        using var store = new NoteStore(directory);
        using var desktop = new DesktopApp(app, store);
        var note = desktop.State.Notes.Single(n => n.Id == id);
        desktop.Trash(note);
        Check(note.Archived, "Move to trash");
        desktop.Restore(note);
        Check(!note.Archived && note.Hidden, "Restore from trash without showing on desktop");
        VerifyImportExport(desktop, directory + ".roundtrip.md");
        VerifyEditor(note);
        VerifyWindow(desktop, note);
        VerifyForeground(app, desktop, note);
        Benchmark(desktop);
        Console.WriteLine("PASS: storage, trash/restore, Markdown AST and live editing, native resize hit tests, fold/restore.");
        Console.WriteLine($"Explorer shell HWND: 0x{Native.GetShellWindow():X}");
    }

    private static Guid VerifyStore(string directory)
    {
        var note = new Note
        {
            Title = "烟雾测试", Markdown = Markdown, Archived = true, Bounds = new Native.Rect(112, 91, 420, 290)
        };
        var state = new NoteState { Notes = [note] };
        state.Defaults.TextScale = 125;
        state.Defaults.Frosted = true;
        using (var store = new NoteStore(directory))
        {
            store.Save(NoteStore.Snapshot(state, [note.Id]));
            note.Title = "更新后";
            store.Save(NoteStore.Snapshot(state, []));
        }
        using (var store = new NoteStore(directory))
        {
            var saved = store.Load();
            Check(saved.Notes.Count == 1 && saved.Notes[0].Markdown == Markdown, "exact Markdown round trip");
            Check(saved.Notes[0].Archived && saved.Notes[0].Bounds.Width == 420, "trash and dimensions survive restart");
            Check(saved.Defaults.TextScale == 125 && saved.Defaults.Frosted, "default style persists");
            File.WriteAllText(Path.Combine(directory, "state.json"), "{ invalid");
            Check(store.Load().Notes.Single().Title == "烟雾测试", "recover prior metadata");
            store.Save(NoteStore.Snapshot(state, []));
        }
        return note.Id;
    }

    private static void VerifyEditor(Note note)
    {
        var document = MarkdownView.Parse(note.Markdown);
        Check(document.OfType<Table>().Single().Count == 2, "Markdown table parsed");
        Check(document.OfType<FencedCodeBlock>().Single().Info == "csharp", "fenced language retained");
        var editor = new MarkdownEditor(note, () => { });
        var host = new Window { Content = editor, Width = 420, Height = 490, ShowActivated = false, ShowInTaskbar = false };
        host.Show();
        host.UpdateLayout();
        var rows = (StackPanel)editor.Content;
        var check = Descendants<CheckBox>(rows).Single();
        check.IsChecked = true;
        check.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
        Check(note.Markdown.Contains("- [x]"), "task checkbox writes Markdown");
        var blocks = MarkdownView.Parse(note.Markdown);
        var fence = blocks.OfType<FencedCodeBlock>().Single();
        int start = fence.Span.Start;
        int end = fence.Span.End + 1;
        Check(note.Markdown[start..end].StartsWith("```csharp") && note.Markdown[start..end].EndsWith("```"), "code source spans include fences");

        int i = blocks.IndexOf(fence);
        var codeRow = (Border)rows.Children[i];
        codeRow.RaiseEvent(new System.Windows.Input.KeyEventArgs(System.Windows.Input.Keyboard.PrimaryDevice,
            PresentationSource.FromVisual(host), 0,
            System.Windows.Input.Key.Enter) { RoutedEvent = System.Windows.Input.Keyboard.KeyDownEvent });
        var input = Descendants<TextBox>(codeRow).Single();
        Check(input.Text.Contains("```csharp"), "inline editor contains original code block");
        input.Text = input.Text.Replace("你好", "实时编辑");
        Pump(75);
        Check(note.Markdown.Contains("实时编辑") && note.Markdown.Contains("| 功能 | 状态 |"), "code edit leaves neighboring table source intact");
        editor.FinishEdit();
        host.Close();
    }

    private static void VerifyWindow(DesktopApp desktop, Note note)
    {
        var window = new NoteWindow(note, desktop);
        window.ShowOnDesktop();
        Pump(150);
        nint handle = Native.Handle(window);
        Check(Native.GetWindowRect(handle, out var rect), "note HWND");
        Check(Hit(handle, rect.Left + 2, rect.Top + 2) == 13, "top-left resize");
        Check(Hit(handle, rect.Right - 2, rect.Bottom - 2) == 17, "bottom-right resize");
        Check(Hit(handle, rect.Left + 2, rect.Top + rect.Height / 2) == 10, "left resize");
        Check(!window.Topmost && !window.ShowInTaskbar, "note is non-topmost and excluded from taskbar");
        Native.GetWindowRect(handle, out var old);
        var fold = Descendants<Button>(window).Single(button => Equals(button.Content, "−"));
        fold.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
        Native.GetWindowRect(handle, out var collapsed);
        Check(collapsed.Height < old.Height / 2 && note.Folded, "collapse");
        fold.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
        Native.GetWindowRect(handle, out var expanded);
        Check(expanded.Height == old.Height && expanded.Width == old.Width && !note.Folded, "restore note size");
        window.Close();
    }

    private static void VerifyImportExport(DesktopApp desktop, string path)
    {
        const string code = "\r\n## 有表格\r\n\r\n| 名称 | 值 |\r\n| --- | --- |\r\n| 表格 | √ |\r\n";
        File.WriteAllText(path, code);
        var imported = desktop.ImportFile(path);
        Check(imported.Markdown == code && imported.Appearance.TextScale == 125 && imported.Appearance.Frosted, "import exact source and apply defaults");
        desktop.Trash(imported);
        desktop.ExportFile(imported, path);
        Check(File.ReadAllText(path) == code && imported.Archived, "export exact source from trash");
        File.Delete(path);
    }

    private static void VerifyForeground(Application app, DesktopApp desktop, Note note)
    {
        nint shell = Native.GetShellWindow();
        nint original = Native.GetForegroundWindow();
        var ordinary = new Window { Title = "MagTion 前台检测", Width = 320, Height = 220, ShowInTaskbar = false };
        try
        {
            ordinary.Show();
            ordinary.Activate();
            Pump(200);
            if (shell == 0 || !Native.SetForegroundWindow(shell))
            {
                Console.WriteLine("SKIP: Windows did not grant the smoke process foreground access to Explorer.");
                return;
            }
            note.Hidden = false;
            Pump(350);
            Check(Native.IsDesktop(Native.GetForegroundWindow()), "Explorer is foreground");
            Check(app.Windows.OfType<NoteWindow>().Any(window => window.IsVisible), "show only on desktop");
            ordinary.Activate();
            Pump(250);
            Check(Native.GetForegroundWindow() == Native.Handle(ordinary), "test application came to foreground");
            Check(app.Windows.OfType<NoteWindow>().All(window => !window.IsVisible), "hide behind ordinary window");
            Console.WriteLine("PASS: Explorer foreground and ordinary-window transition.");
        }
        finally
        {
            desktop.Hide(note);
            ordinary.Close();
            if (original != 0) Native.SetForegroundWindow(original);
        }
    }

    private static void Benchmark(DesktopApp desktop)
    {
        using var process = Process.GetCurrentProcess();
        Pump(150);
        process.Refresh();
        long baseline = process.WorkingSet64;
        var windows = new List<NoteWindow>();
        var clock = Stopwatch.StartNew();
        for (int i = 0; i < 20; i++)
        {
            var note = new Note
            {
                Title = "性能采样", Markdown = Markdown, Bounds = Native.NewBounds(i * 12)
            };
            var window = new NoteWindow(note, desktop);
            windows.Add(window);
            window.ShowOnDesktop();
        }
        Pump(100);
        long opening = clock.ElapsedMilliseconds - 100;
        Pump(2500);
        process.Refresh();
        long visible = process.WorkingSet64;
        var cpu = process.TotalProcessorTime;
        clock.Restart();
        Pump(3000);
        process.Refresh();
        Console.WriteLine($"20 notes: {opening} ms window creation and first layout; working set {baseline / 1048576d:F1} -> {visible / 1048576d:F1} MiB.");
        Console.WriteLine($"Idle: {(process.TotalProcessorTime - cpu).TotalMilliseconds:F1} CPU ms in {clock.ElapsedMilliseconds} ms.");
        foreach (var window in windows) window.Close();
    }

    private static IEnumerable<T> Descendants<T>(DependencyObject root) where T : DependencyObject
    {
        if (root is T instance) yield return instance;
        for (int i = 0; i < VisualTreeHelper.GetChildrenCount(root); i++)
        foreach (var child in Descendants<T>(VisualTreeHelper.GetChild(root, i)))
            yield return child;
    }

    private static void Pump(int milliseconds)
    {
        var frame = new DispatcherFrame();
        var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(milliseconds) };
        timer.Tick += (_, _) => { timer.Stop(); frame.Continue = false; };
        timer.Start();
        Dispatcher.PushFrame(frame);
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern nint SendMessage(nint hwnd, int message, nint wParam, nint lParam);

    private static int Hit(nint window, int x, int y) => (int)SendMessage(window, Native.WmNcHitTest, 0, (x & 0xffff) | (y << 16));

    private static void Check(bool passed, string requirement)
    {
        if (!passed) throw new InvalidOperationException($"Failed: {requirement}");
    }
}
