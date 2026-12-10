using System;
using System.Collections.Generic;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using Markdig.Syntax;

namespace MagTion;

internal sealed class MarkdownEditor : ScrollViewer
{
    private sealed record Row(int Start, int End, Border Host);

    private readonly Note note;
    private readonly Action changed;
    private readonly StackPanel rows = new();
    private readonly List<Row> rendered = [];
    private readonly MarkdownView renderer;
    private readonly MarkdownView previewRenderer = new(null);
    private readonly DispatcherTimer previewTimer;
    private TextBox? editor;
    private StackPanel? preview;
    private Row? active;
    private string before = "";
    private string after = "";
    private string textAtStart = "";
    private double TextSize => 14 * note.Appearance.TextScale / 100d;

    public MarkdownEditor(Note note, Action changed)
    {
        this.note = note;
        this.changed = changed;
        renderer = new(ToggleTask);
        Content = rows;
        Padding = new Thickness(13, 9, 13, 8);
        VerticalScrollBarVisibility = ScrollBarVisibility.Auto;
        HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled;
        previewTimer = new DispatcherTimer(DispatcherPriority.Background)
        {
            Interval = TimeSpan.FromMilliseconds(48)
        };
        previewTimer.Tick += (_, _) => UpdatePreview();
        Render();
    }

    public void RefreshSize()
    {
        if (editor is not null)
        {
            editor.FontSize = TextSize;
            UpdatePreview();
            return;
        }
        Render();
    }

    public void FinishEdit()
    {
        if (editor == null) return;
        previewTimer.Stop();
        editor = null;
        preview = null;
        active = null;
        Render();
    }

    public void StartWriting()
    {
        if (editor != null) { editor.Focus(); return; }
        Begin(rendered[0]);
    }

    private void Render()
    {
        double offset = VerticalOffset;
        string content = note.Markdown;
        rows.Children.Clear();
        rendered.Clear();
        int end = 0;
        foreach (var block in MarkdownView.Parse(content))
        {
            int start = Math.Clamp(block.Span.Start, end, content.Length);
            // Keep indentation and block delimiters in the editable source.
            while (start > end && content[start - 1] is not '\n' and not '\r') start--;
            end = Math.Clamp(block.Span.End + 1, start, content.Length);
            while (end < content.Length && content[end] is not '\n' and not '\r') end++;
            AddRow(start, end, renderer.Render(block, TextSize));
        }
        AddRow(content.Length, content.Length, new TextBlock
        {
            Text = content.Length == 0 ? "输入 Markdown…" : "＋ 新段落",
            FontSize = TextSize, Opacity = .65
        });
        ScrollToVerticalOffset(offset);
    }

    private void AddRow(int start, int end, FrameworkElement display)
    {
        var host = new Border
        {
            Padding = new Thickness(3, 4, 3, 4), Background = Brushes.Transparent,
            Cursor = Cursors.IBeam, Child = display, Focusable = true
        };
        var row = new Row(start, end, host);
        host.PreviewMouseLeftButtonDown += (_, e) =>
        {
            if (active == row || IsInteractive(e.OriginalSource as DependencyObject, host)) return;
            Begin(row);
            e.Handled = true;
        };
        host.KeyDown += (_, e) =>
        {
            if (e.Key != Key.Enter || active == row) return;
            Begin(row);
            e.Handled = true;
        };
        rows.Children.Add(host);
        rendered.Add(row);
    }

    private void Begin(Row row)
    {
        if (active != null)
        {
            int shift = note.Markdown.Length - textAtStart.Length;
            int target = row.Start > active.Start || row.Start == textAtStart.Length ? row.Start + shift : row.Start;
            FinishEdit();
            row = rendered.Find(candidate => candidate.Start <= target && target < candidate.End) ?? rendered[^1];
        }

        string content = note.Markdown;
        textAtStart = content;
        before = content[..row.Start];
        after = content[row.End..];
        if (row.Start == content.Length && content.TrimEnd('\r', '\n').Length > 0)
        {
            if (!content.EndsWith("\n", StringComparison.Ordinal)) before += "\n\n";
            else if (!content.EndsWith("\n\n", StringComparison.Ordinal) &&
                !content.EndsWith("\r\n\r\n", StringComparison.Ordinal)) before += '\n';
        }

        active = row;
        preview = new StackPanel { Margin = new Thickness(1, 0, 0, 5) };
        editor = new TextBox
        {
            Text = content[row.Start..row.End], AcceptsReturn = true, TextWrapping = TextWrapping.Wrap,
            FontFamily = new FontFamily("Cascadia Mono, Microsoft YaHei UI, Consolas"),
            FontSize = TextSize, Padding = new Thickness(5), MinHeight = TextSize + 12,
            Background = Ui.Brush("#D9FFFFFF"), Foreground = Ui.Ink,
            BorderBrush = Ui.Brush("#816D8B7F"), MaxLines = 16, VerticalScrollBarVisibility = ScrollBarVisibility.Auto
        };
        System.Windows.Automation.AutomationProperties.SetName(editor, "Markdown 编辑");
        editor.TextChanged += (_, _) =>
        {
            note.Markdown = before + editor.Text + after;
            changed();
            if (!previewTimer.IsEnabled) previewTimer.Start();
        };
        editor.PreviewKeyDown += (_, e) =>
        {
            if (e.Key != Key.Escape && !(e.Key == Key.Enter && Keyboard.Modifiers.HasFlag(ModifierKeys.Control))) return;
            FinishEdit();
            Focus();
            e.Handled = true;
        };
        editor.LostKeyboardFocus += (_, _) => Dispatcher.BeginInvoke(DispatcherPriority.Background, () =>
        {
            if (editor is { IsKeyboardFocusWithin: false }) FinishEdit();
        });
        var stack = new StackPanel();
        stack.Children.Add(preview);
        stack.Children.Add(editor);
        row.Host.Child = stack;
        UpdatePreview();
        editor.Focus();
        editor.CaretIndex = editor.Text.Length;
        editor.BringIntoView();
    }

    private void UpdatePreview()
    {
        previewTimer.Stop();
        if (preview == null || editor == null) return;
        preview.Children.Clear();
        foreach (var block in MarkdownView.Parse(editor.Text))
        {
            var visual = previewRenderer.Render(block, TextSize);
            visual.IsHitTestVisible = false;
            preview.Children.Add(visual);
        }
        preview.Visibility = preview.Children.Count == 0 ? Visibility.Collapsed : Visibility.Visible;
    }

    private void ToggleTask(int index, bool isChecked)
    {
        if (active != null)
        {
            if (index >= active.End) index += note.Markdown.Length - textAtStart.Length;
            FinishEdit();
        }
        if ((uint)(index + 2) >= note.Markdown.Length ||
            note.Markdown[index] != '[' || note.Markdown[index + 2] != ']') return;
        note.Markdown = note.Markdown[..(index + 1)] + (isChecked ? "x" : " ") + note.Markdown[(index + 2)..];
        changed();
        Render();
    }

    private static bool IsInteractive(DependencyObject? target, Border host)
    {
        while (target != null && target != host)
        {
            if (target is ButtonBase or System.Windows.Documents.Hyperlink or ScrollBar) return true;
            target = target is ContentElement content
                ? ContentOperations.GetParent(content) ?? (content as FrameworkContentElement)?.Parent
                : VisualTreeHelper.GetParent(target);
        }
        return false;
    }
}
