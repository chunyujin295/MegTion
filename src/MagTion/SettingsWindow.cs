using System.Windows;
using System.Windows.Controls;

namespace MagTion;

internal sealed class SettingsWindow : Window
{
    public SettingsWindow(DesktopApp app)
    {
        Ui.WindowDefaults(this, "MagTion · 设置");
        Width = 410;
        Height = 560;
        MinWidth = 330;
        MinHeight = 335;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        var content = new StackPanel { Margin = new Thickness(19) };
        content.Children.Add(Ui.Text("设置", 23, true));
        Ui.Space(content, 9);
        var startup = new CheckBox
        {
            Content = "随 Windows 启动", IsChecked = DesktopApp.StartsWithWindows,
            Margin = new Thickness(0, 3, 0, 3)
        };
        startup.Click += (_, _) =>
        {
            if (!DesktopApp.SetStartup(startup.IsChecked == true)) startup.IsChecked = DesktopApp.StartsWithWindows;
        };
        content.Children.Add(startup);
        content.Children.Add(Ui.Check("移动时吸附到网格", app.State.Snap, value => { app.State.Snap = value; app.Changed(); }));
        if (app.HotkeyRegistered)
            content.Children.Add(Ui.Text("快速新建    Ctrl + Alt + N", 12));
        Ui.Space(content, 13);
        content.Children.Add(Ui.Text("新便签默认外观", 16, true));
        Ui.Space(content, 6);
        content.Children.Add(new AppearancePanel(app.State.Defaults, () => app.Changed()));
        Ui.Space(content, 13);
        content.Children.Add(Ui.Text("本地数据目录", 16, true));
        Ui.Space(content, 4);
        var path = Ui.Text(app.DataDirectory, 12);
        path.Foreground = Ui.Quiet;
        content.Children.Add(path);
        Ui.Space(content, 5);
        var open = Ui.Button("打开目录", app.OpenDataFolder);
        open.HorizontalAlignment = HorizontalAlignment.Left;
        content.Children.Add(open);
        Content = new ScrollViewer { Content = content, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
    }
}
