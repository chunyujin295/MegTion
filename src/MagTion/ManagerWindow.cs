using System;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;

namespace MagTion;

internal sealed class ManagerWindow : Window
{
    private sealed record NoteRow(Note Note, string Label);
    private readonly DesktopApp app;
    private readonly TextBox query = new();
    private readonly ListBox results = new();
    private readonly TextBlock empty = Ui.Text("");
    private readonly Button open;
    private readonly Button export;
    private readonly Button trash;
    private readonly Button restore;
    private readonly RadioButton all = new() { Content = "全部", IsChecked = true, Margin = new Thickness(0, 0, 17, 0) };
    private readonly RadioButton bin = new() { Content = "回收站" };

    public ManagerWindow(DesktopApp app)
    {
        this.app = app;
        Ui.WindowDefaults(this, "MagTion · 所有便签");
        Width = 570;
        Height = 510;
        MinWidth = 430;
        MinHeight = 350;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        var shell = new DockPanel { Margin = new Thickness(18) };
        var top = new StackPanel();
        top.Children.Add(Ui.Text("所有便签", 23, true));
        Ui.Space(top, 10);
        var navigation = new StackPanel { Orientation = Orientation.Horizontal };
        navigation.Children.Add(all);
        navigation.Children.Add(bin);
        top.Children.Add(navigation);
        Ui.Space(top, 9);
        var searchBar = new DockPanel { Margin = new Thickness(0, 0, 0, 9) };
        var add = Ui.Button("新建", app.Create, true);
        var import = Ui.Button("导入 Markdown…", app.Import);
        add.Margin = import.Margin = new Thickness(6, 0, 0, 0);
        DockPanel.SetDock(add, Dock.Right);
        DockPanel.SetDock(import, Dock.Right);
        searchBar.Children.Add(add);
        searchBar.Children.Add(import);
        query.Padding = new Thickness(7, 4, 7, 4);
        query.ToolTip = "搜索标题或正文";
        System.Windows.Automation.AutomationProperties.SetName(query, "搜索标题或正文");
        searchBar.Children.Add(query);
        top.Children.Add(searchBar);
        DockPanel.SetDock(top, Dock.Top);
        shell.Children.Add(top);

        var actions = new WrapPanel { Margin = new Thickness(0, 10, 0, 0) };
        open = Ui.Button("在桌面打开", () => WithSelected(app.Locate), true);
        export = Ui.Button("导出 Markdown…", () => WithSelected(app.Export));
        trash = Ui.Button("移到回收站", () => WithSelected(app.Trash));
        restore = Ui.Button("恢复便签", () => WithSelected(app.Restore), true);
        foreach (var button in new[] { open, restore, export, trash })
        {
            button.Margin = new Thickness(0, 0, 6, 2);
            actions.Children.Add(button);
        }
        DockPanel.SetDock(actions, Dock.Bottom);
        shell.Children.Add(actions);

        results.DisplayMemberPath = nameof(NoteRow.Label);
        results.BorderBrush = Ui.Rule;
        results.Background = System.Windows.Media.Brushes.White;
        ScrollViewer.SetHorizontalScrollBarVisibility(results, ScrollBarVisibility.Disabled);
        VirtualizingPanel.SetIsVirtualizing(results, true);
        VirtualizingPanel.SetVirtualizationMode(results, VirtualizationMode.Recycling);
        results.SelectionChanged += (_, _) => UpdateActions();
        results.MouseDoubleClick += (_, e) =>
        {
            if (e.OriginalSource is DependencyObject source &&
                ItemsControl.ContainerFromElement(results, source) is ListBoxItem && bin.IsChecked != true)
                WithSelected(app.Locate);
        };
        results.KeyDown += (_, e) =>
        {
            if (e.Key == Key.Enter && bin.IsChecked != true) WithSelected(app.Locate);
        };
        empty.IsHitTestVisible = false;
        empty.HorizontalAlignment = HorizontalAlignment.Center;
        empty.Foreground = Ui.Quiet;
        var listPanel = new Grid();
        listPanel.Children.Add(results);
        listPanel.Children.Add(empty);
        shell.Children.Add(listPanel);
        Content = shell;
        query.TextChanged += (_, _) => Refresh();
        all.Checked += (_, _) => Refresh();
        bin.Checked += (_, _) => Refresh();
        Refresh();
    }

    private void WithSelected(Action<Note> action)
    {
        if (results.SelectedItem is NoteRow selected) action(selected.Note);
    }

    public void Refresh()
    {
        bool archived = bin.IsChecked == true;
        var previous = (results.SelectedItem as NoteRow)?.Note;
        string filter = query.Text.Trim();
        var items = app.State.Notes
            .Where(note => note.Archived == archived)
            .Where(note => filter.Length == 0 || note.DisplayTitle.Contains(filter, StringComparison.CurrentCultureIgnoreCase)
                || note.Markdown.Contains(filter, StringComparison.CurrentCultureIgnoreCase))
            .Select(note => new NoteRow(note, $"{note.DisplayTitle}    ·    {(archived ? "回收站" : note.Hidden ? "已隐藏" : note.Folded ? "已折叠" : "桌面便签")}"))
            .ToArray();
        results.ItemsSource = items;
        if (items.Length > 0) results.SelectedItem = items.FirstOrDefault(row => row.Note == previous) ?? items[0];
        empty.Text = filter.Length > 0 ? "没有匹配的便签" : archived ? "回收站为空" : "还没有便签";
        empty.Visibility = items.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        UpdateActions();
    }

    private void UpdateActions()
    {
        bool archived = bin.IsChecked == true;
        bool selected = results.SelectedItem != null;
        open.Visibility = trash.Visibility = archived ? Visibility.Collapsed : Visibility.Visible;
        restore.Visibility = archived ? Visibility.Visible : Visibility.Collapsed;
        open.IsEnabled = trash.IsEnabled = export.IsEnabled = restore.IsEnabled = selected;
    }
}
