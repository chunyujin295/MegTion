using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Forms = System.Windows.Forms;

namespace MagTion;

internal static class Ui
{
    public static readonly Uri IconUri = new("pack://application:,,,/MagTion;component/Assets/MagTion.ico");
    public static readonly Brush Ink = Brush("#20332C");
    public static readonly Brush Quiet = Brush("#53675E");
    public static readonly Brush Paper = Brush("#FCFDFB");
    public static readonly Brush Rule = Brush("#DCE8E1");
    public static readonly Brush Accent = Brush("#205747");
    public static readonly Brush Soft = Brush("#EDF4EF");
    private static readonly FontFamily Family = new("Segoe UI, Microsoft YaHei UI");

    public static SolidColorBrush Brush(string value) => Brush((Color)ColorConverter.ConvertFromString(value));

    public static SolidColorBrush Brush(Color value)
    {
        var brush = new SolidColorBrush(value);
        brush.Freeze();
        return brush;
    }

    public static void WindowDefaults(Window window, string title)
    {
        window.Title = title;
        window.FontFamily = Family;
        window.FontSize = 14;
        window.Background = Paper;
        window.Foreground = Ink;
        window.UseLayoutRounding = true;
        window.SnapsToDevicePixels = true;
        window.Icon = System.Windows.Media.Imaging.BitmapFrame.Create(IconUri);
    }

    public static Button Button(string label, Action action, bool primary = false)
    {
        var button = new Button
        {
            Content = label, Padding = new Thickness(11, 4, 11, 4), MinHeight = 29,
            Foreground = primary ? Brushes.White : Ink, Background = primary ? Accent : Soft,
            BorderBrush = primary ? Accent : Rule
        };
        button.Click += (_, _) => action();
        return button;
    }

    public static Button IconButton(string symbol, string label, Action action)
    {
        var button = Button(symbol, action);
        button.ToolTip = label;
        button.Width = 27;
        button.MinHeight = 25;
        button.Background = Brushes.Transparent;
        button.BorderBrush = Brushes.Transparent;
        button.Foreground = Brushes.Black;
        button.Padding = new Thickness(0);
        System.Windows.Automation.AutomationProperties.SetName(button, label);
        return button;
    }

    public static TextBlock Text(string value, double size = 14, bool emphasis = false) => new()
    {
        Text = value, FontSize = size, TextWrapping = TextWrapping.Wrap,
        VerticalAlignment = VerticalAlignment.Center,
        FontWeight = emphasis ? FontWeights.SemiBold : FontWeights.Normal
    };

    public static void Space(StackPanel stack, double height) => stack.Children.Add(new Border { Height = height });

    public static CheckBox Check(string label, bool value, Action<bool> changed)
    {
        var check = new CheckBox { Content = label, IsChecked = value, Margin = new Thickness(0, 3, 0, 3) };
        check.Click += (_, _) => changed(check.IsChecked == true);
        return check;
    }
}

internal sealed class AppearancePanel : StackPanel
{
    private static readonly (string Name, string Hex)[] Palette =
    [
        ("杏黄", "#FFEDBB"), ("薄荷", "#CFECD9"), ("浅紫", "#E9DDF6"),
        ("珊瑚", "#FADBD6"), ("天空", "#D9E9F8"), ("雾灰", "#E5EBE7")
    ];

    public AppearancePanel(NoteAppearance style, Action changed)
    {
        Children.Add(Ui.Text("颜色", 13, true));
        var swatches = new WrapPanel { Margin = new Thickness(0, 4, 0, 8) };
        var colorButtons = new Button[Palette.Length];
        void MarkSelection()
        {
            for (int n = 0; n < Palette.Length; n++)
                colorButtons[n].BorderBrush = Palette[n].Hex.Equals(style.Color, StringComparison.OrdinalIgnoreCase)
                    ? Ui.Accent : Ui.Rule;
        }
        for (int i = 0; i < Palette.Length; i++)
        {
            var (name, hex) = Palette[i];
            var swatch = Ui.Button("", () => { style.Color = hex; MarkSelection(); changed(); });
            swatch.Width = 25;
            swatch.MinHeight = 23;
            swatch.Padding = new Thickness(0);
            swatch.BorderThickness = new Thickness(2);
            swatch.Margin = new Thickness(0, 0, 4, 2);
            swatch.Background = Ui.Brush(hex);
            swatch.ToolTip = name;
            System.Windows.Automation.AutomationProperties.SetName(swatch, name);
            swatches.Children.Add(swatch);
            colorButtons[i] = swatch;
        }
        MarkSelection();
        swatches.Children.Add(Ui.Button("自定义", () =>
        {
            var rgb = style.BaseColor;
            using var picker = new Forms.ColorDialog
            {
                FullOpen = true, Color = System.Drawing.Color.FromArgb(rgb.R, rgb.G, rgb.B)
            };
            if (picker.ShowDialog() != Forms.DialogResult.OK) return;
            style.Color = $"#{picker.Color.R:X2}{picker.Color.G:X2}{picker.Color.B:X2}";
            MarkSelection();
            changed();
        }));
        Children.Add(swatches);
        AddRange("整体字号", style.TextScale, 80, 160, 5, value => { style.TextScale = value; changed(); });
        AddRange("背景不透明度", style.Opacity, 30, 100, 1, value => { style.Opacity = value; changed(); });
        var frosted = Ui.Check("磨砂背景", style.Frosted, value => { style.Frosted = value; changed(); });
        frosted.ToolTip = "背景不透明度低于 100% 时生效";
        Children.Add(frosted);
        Children.Add(Ui.Check("拟物风格", style.Paper, value => { style.Paper = value; changed(); }));
    }

    private void AddRange(string label, int value, int min, int max, int step, Action<int> change)
    {
        var line = new DockPanel();
        var percent = Ui.Text($"{value}%", 12);
        DockPanel.SetDock(percent, Dock.Right);
        line.Children.Add(percent);
        line.Children.Add(Ui.Text(label, 13, true));
        Children.Add(line);
        var slider = new Slider
        {
            Minimum = min, Maximum = max, Value = value, TickFrequency = step,
            IsSnapToTickEnabled = true, Margin = new Thickness(0, 3, 0, 6)
        };
        System.Windows.Automation.AutomationProperties.SetName(slider, label);
        slider.ValueChanged += (_, args) =>
        {
            int current = (int)args.NewValue;
            percent.Text = $"{current}%";
            change(current);
        };
        Children.Add(slider);
    }
}
