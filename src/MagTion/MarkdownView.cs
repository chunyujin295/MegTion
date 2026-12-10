using System;
using System.Diagnostics;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;
using Markdig;
using Markdig.Extensions.Tables;
using Markdig.Extensions.TaskLists;
using Markdig.Syntax;
using Markdig.Syntax.Inlines;
using Block = Markdig.Syntax.Block;
using Table = Markdig.Extensions.Tables.Table;
using TableCell = Markdig.Extensions.Tables.TableCell;
using TableRow = Markdig.Extensions.Tables.TableRow;

namespace MagTion;

internal sealed class MarkdownView(Action<int, bool>? toggleTask)
{
    private static readonly MarkdownPipeline Pipeline = new MarkdownPipelineBuilder()
        .DisableHtml().UsePipeTables().UseTaskLists().UseEmphasisExtras().UseAutoLinks().Build();
    private static readonly Brush Shade = Ui.Brush("#160D3629");
    private static readonly Brush Rule = Ui.Brush("#3520362D");
    private static readonly FontFamily Mono = new("Cascadia Mono, Consolas");

    internal static MarkdownDocument Parse(string source) => Markdown.Parse(source, Pipeline);

    internal FrameworkElement Render(Block block, double size) => block switch
    {
        HeadingBlock heading => Text(heading, size * (heading.Level == 1 ? 1.55 : heading.Level == 2 ? 1.32 : 1.15), true),
        CodeBlock code => Code(code, size),
        QuoteBlock quote => new Border
        {
            BorderBrush = Rule, BorderThickness = new Thickness(3, 0, 0, 0),
            Padding = new Thickness(9, 1, 0, 1), Child = Blocks(quote, size)
        },
        Table table => TableGrid(table, size),
        ListBlock list => List(list, size),
        ThematicBreakBlock => new Border { Height = 1, Background = Rule, Margin = new Thickness(0, 5, 0, 5) },
        LeafBlock leaf => Text(leaf, size),
        ContainerBlock container => Blocks(container, size),
        _ => new TextBlock()
    };

    private StackPanel Blocks(ContainerBlock block, double size)
    {
        var stack = new StackPanel();
        foreach (Block child in block) stack.Children.Add(Render(child, size));
        return stack;
    }

    private TextBlock Text(LeafBlock block, double size, bool heading = false)
    {
        var text = new TextBlock
        {
            TextWrapping = TextWrapping.Wrap, FontSize = size,
            FontWeight = heading ? FontWeights.SemiBold : FontWeights.Normal
        };
        if (block.Inline != null) Inlines(block.Inline, text.Inlines);
        else text.Text = block.Lines.ToString();
        return text;
    }

    private void Inlines(ContainerInline inline, InlineCollection target)
    {
        for (var child = inline.FirstChild; child != null; child = child.NextSibling)
        {
            switch (child)
            {
                case LiteralInline literal:
                    target.Add(new Run(literal.Content.ToString()));
                    break;
                case HtmlEntityInline entity:
                    target.Add(new Run(entity.Transcoded.ToString()));
                    break;
                case LineBreakInline lineBreak:
                    target.Add(lineBreak.IsHard ? new LineBreak() : new Run(" "));
                    break;
                case CodeInline code:
                    target.Add(new Run(code.Content) { FontFamily = Mono, Background = Shade });
                    break;
                case TaskList task:
                    var check = new CheckBox
                    {
                        IsChecked = task.Checked, IsEnabled = toggleTask != null,
                        VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 4, 0)
                    };
                    System.Windows.Automation.AutomationProperties.SetName(check, "切换任务完成状态");
                    check.Click += (_, _) => toggleTask?.Invoke(task.Span.Start, check.IsChecked == true);
                    target.Add(new InlineUIContainer(check) { BaselineAlignment = BaselineAlignment.Center });
                    break;
                case EmphasisInline emphasis:
                    Span span = emphasis.DelimiterChar == '~'
                        ? new Span { TextDecorations = TextDecorations.Strikethrough }
                        : emphasis.DelimiterCount == 2 ? new Bold() : new Italic();
                    Inlines(emphasis, span.Inlines);
                    target.Add(span);
                    break;
                case LinkInline { IsImage: true } image:
                    var alt = new Span();
                    Inlines(image, alt.Inlines);
                    target.Add(alt);
                    break;
                case LinkInline link:
                    if (Uri.TryCreate(link.Url, UriKind.Absolute, out var uri) && uri.Scheme is "https" or "http" or "mailto")
                        AddLink(uri, link, target);
                    else Inlines(link, target);
                    break;
                case AutolinkInline auto:
                    if (Uri.TryCreate(auto.IsEmail ? $"mailto:{auto.Url}" : auto.Url, UriKind.Absolute, out var autoUri)
                        && autoUri.Scheme is "https" or "http" or "mailto")
                        AddLink(autoUri, null, target, auto.Url);
                    else target.Add(new Run(auto.Url));
                    break;
                case ContainerInline container:
                    Inlines(container, target);
                    break;
            }
        }
    }

    private void AddLink(Uri uri, ContainerInline? content, InlineCollection target, string? label = null)
    {
        var hyperlink = new Hyperlink { NavigateUri = uri };
        if (content is not null) Inlines(content, hyperlink.Inlines);
        else hyperlink.Inlines.Add(new Run(label));
        hyperlink.RequestNavigate += (_, _) =>
        {
            try { Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true }); }
            catch (System.ComponentModel.Win32Exception) { }
        };
        target.Add(hyperlink);
    }

    private FrameworkElement List(ListBlock list, double size)
    {
        var stack = new StackPanel();
        int.TryParse(list.OrderedStart, out int ordinal);
        foreach (var child in list)
        {
            if (child is not ListItemBlock item) continue;
            bool hasTask = item.Count > 0 && item[0] is ParagraphBlock p && p.Inline?.FirstChild is TaskList;
            var row = new DockPanel { Margin = new Thickness(0, 0, 0, 3) };
            if (!hasTask)
            {
                row.Children.Add(new TextBlock
                {
                    Text = list.IsOrdered ? $"{ordinal++}." : "•",
                    FontSize = size, Margin = new Thickness(2, 0, 7, 0)
                });
            }
            row.Children.Add(Blocks(item, size));
            stack.Children.Add(row);
        }
        return stack;
    }

    private static FrameworkElement Code(CodeBlock code, double size)
    {
        var stack = new DockPanel();
        if (code is FencedCodeBlock { Info.Length: > 0 } fenced)
        {
            var language = new TextBlock
            {
                Text = fenced.Info, FontSize = size * .78, Opacity = .78,
                HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 0, 0, 4)
            };
            DockPanel.SetDock(language, Dock.Top);
            stack.Children.Add(language);
        }
        stack.Children.Add(new ScrollViewer
        {
            Focusable = false, HorizontalScrollBarVisibility = ScrollBarVisibility.Auto,
            VerticalScrollBarVisibility = ScrollBarVisibility.Disabled,
            Content = new TextBlock { Text = code.Lines.ToString(), FontFamily = Mono, FontSize = size * .91 }
        });
        return new Border { Background = Shade, Padding = new Thickness(9, 6, 9, 7), Child = stack };
    }

    private FrameworkElement TableGrid(Table table, double size)
    {
        var grid = new Grid();
        for (int column = 0; column < table.ColumnDefinitions.Count; column++)
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        int rowIndex = 0;
        foreach (var child in table)
        {
            if (child is not TableRow row) continue;
            grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            int columnIndex = 0;
            foreach (var item in row)
            {
                if (item is not TableCell cell) continue;
                if (columnIndex >= grid.ColumnDefinitions.Count) break;
                var content = Blocks(cell, size * .92);
                var alignment = table.ColumnDefinitions[columnIndex].Alignment;
                content.HorizontalAlignment = alignment switch
                {
                    TableColumnAlign.Right => HorizontalAlignment.Right,
                    TableColumnAlign.Center => HorizontalAlignment.Center,
                    _ => HorizontalAlignment.Stretch
                };
                var border = new Border
                {
                    Child = content, Padding = new Thickness(6, 4, 6, 4),
                    BorderBrush = Rule, Background = row.IsHeader ? Shade : null,
                    BorderThickness = new Thickness(columnIndex == 0 ? 1 : 0, rowIndex == 0 ? 1 : 0, 1, 1)
                };
                Grid.SetRow(border, rowIndex);
                Grid.SetColumn(border, columnIndex++);
                grid.Children.Add(border);
            }
            rowIndex++;
        }
        return grid;
    }
}
