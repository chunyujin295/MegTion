using System;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Shapes;

namespace MagTion;

internal sealed class NoteWindow : Window
{
    private const int MinimumWidth = 176;
    private const int MinimumHeight = 98;
    private static readonly Brush Texture = CreateTexture();
    private readonly Note note;
    private readonly DesktopApp app;
    private readonly Border sheet = new();
    private readonly Border backdrop = new();
    private readonly Border grain = new();
    private readonly DockPanel header = new();
    private readonly TextBox title = new();
    private readonly Button foldButton;
    private readonly Button moreButton;
    private readonly Border tape;
    private readonly TextBlock resizeMark;
    private Popup? options;
    private MarkdownEditor? editor;
    private readonly Grid layout = new();
    private readonly Grid root = new();
    private int displayScale;
    private int wallpaperRequest;
    private bool moving;

    public NoteWindow(Note note, DesktopApp app)
    {
        this.note = note;
        this.app = app;
        Ui.WindowDefaults(this, note.DisplayTitle);
        WindowStyle = WindowStyle.None;
        AllowsTransparency = true;
        Background = Brushes.Transparent;
        ShowInTaskbar = false;
        ShowActivated = false;
        ResizeMode = ResizeMode.CanResize;
        Topmost = false;
        WindowStartupLocation = WindowStartupLocation.Manual;
        MinWidth = MinimumWidth;
        MinHeight = note.Folded ? 36 : MinimumHeight;
        Width = Math.Max(WidthOfNote(note), MinimumWidth);
        Height = note.Folded ? FoldHeight() : Math.Max(note.Bounds.Height, MinimumHeight);
        Left = note.Bounds.Left;
        Top = note.Bounds.Top;

        root.Children.Add(backdrop);
        root.Children.Add(sheet);
        root.Children.Add(grain);
        root.Children.Add(layout);
        layout.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        layout.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        layout.Children.Add(new Border
        {
            BorderThickness = new Thickness(0, 0, 0, 1), BorderBrush = Ui.Brush("#240E3023"),
            Child = header
        });

        header.Margin = new Thickness(7, 6, 7, 5);
        var grip = Ui.Text("⠿", 15);
        grip.Width = 20;
        grip.Cursor = Cursors.SizeAll;
        grip.ToolTip = "拖动移动便签";
        grip.MouseLeftButtonDown += (_, args) =>
        {
            if (args.ButtonState != MouseButtonState.Pressed) return;
            try { DragMove(); }
            catch (InvalidOperationException) { }
        };
        header.Children.Add(grip);
        moreButton = Ui.IconButton("⋯", "便签外观", ToggleOptions);
        DockPanel.SetDock(moreButton, Dock.Right);
        header.Children.Add(moreButton);
        foldButton = Ui.IconButton(note.Folded ? "＋" : "−", note.Folded ? "展开" : "折叠", ToggleFold);
        DockPanel.SetDock(foldButton, Dock.Right);
        header.Children.Add(foldButton);

        title.Text = note.Title;
        title.MaxLength = 120;
        title.FontWeight = FontWeights.SemiBold;
        title.BorderThickness = new Thickness(0);
        title.Background = Brushes.Transparent;
        title.Padding = new Thickness(2, 3, 3, 2);
        title.VerticalContentAlignment = VerticalAlignment.Center;
        title.ToolTip = "便签标题";
        System.Windows.Automation.AutomationProperties.SetName(title, "便签标题");
        title.TextChanged += (_, _) =>
        {
            note.Title = title.Text;
            Title = note.DisplayTitle;
            app.Changed();
        };
        title.KeyDown += (_, args) =>
        {
            if (args.Key != Key.Enter) return;
            if (note.Folded) ToggleFold();
            EnsureEditor().StartWriting();
            args.Handled = true;
        };
        header.Children.Add(title);

        tape = new Border
        {
            Width = 60, Height = 12, CornerRadius = new CornerRadius(0),
            Background = new LinearGradientBrush(Color.FromArgb(230, 254, 225, 172), Color.FromArgb(191, 220, 179, 111), 90),
            HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Top,
            Margin = new Thickness(0, 1, 0, 0), RenderTransform = new RotateTransform(-3, 30, 6),
            IsHitTestVisible = false
        };
        root.Children.Add(tape);
        resizeMark = Ui.Text("◢", 9);
        resizeMark.HorizontalAlignment = HorizontalAlignment.Right;
        resizeMark.VerticalAlignment = VerticalAlignment.Bottom;
        resizeMark.Margin = new Thickness(0, 0, 4, 3);
        resizeMark.IsHitTestVisible = false;
        resizeMark.Opacity = .42;
        root.Children.Add(resizeMark);

        Content = root;
        SourceInitialized += (_, _) => HwndSource.FromHwnd(Native.Handle(this))!.AddHook(WindowProc);
        Closed += (_, _) => { CloseOptions(); editor?.FinishEdit(); wallpaperRequest++; };
        ApplyAppearance();
    }

    private void ToggleOptions()
    {
        if (options != null)
        {
            options.IsOpen = !options.IsOpen;
            return;
        }

        var panel = new AppearancePanel(note.Appearance, () => { ApplyAppearance(); app.Changed(); });
        Ui.Space(panel, 7);
        panel.Children.Add(Ui.Button("导出 Markdown…", () => { CloseOptions(); app.Export(note); }));
        Ui.Space(panel, 4);
        panel.Children.Add(Ui.Button("从桌面隐藏", () => app.Hide(note)));
        Ui.Space(panel, 4);
        panel.Children.Add(Ui.Button("移到回收站", () => app.Trash(note)));
        options = new Popup
        {
            PlacementTarget = moreButton, Placement = PlacementMode.Bottom, StaysOpen = false,
            Child = new Border
            {
                Width = 262, Padding = new Thickness(10), Background = Ui.Paper,
                BorderBrush = Ui.Rule, BorderThickness = new Thickness(1),
                Child = new ScrollViewer
                {
                    MaxHeight = 440, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Content = panel
                }
            }
        };
        root.Children.Add(options);
        options.IsOpen = true;
    }

    private void CloseOptions()
    {
        if (options != null) options.IsOpen = false;
    }

    private static int WidthOfNote(Note note) => note.Bounds.Width > 0 ? note.Bounds.Width : 300;
    private int FoldHeight() => (int)Math.Ceiling(31 + 10 * note.Appearance.TextScale / 100d);

    public void ShowOnDesktop()
    {
        if (IsVisible) return;
        if (!note.Folded) EnsureEditor();
        Show();
        PlaceNote();
    }

    public void HideFromDesktop()
    {
        if (!IsVisible) return;
        CloseOptions();
        editor?.FinishEdit();
        Hide();
    }

    public void FocusTitle()
    {
        if (!IsVisible) return;
        Activate();
        title.Focus();
        title.SelectAll();
    }

    internal MarkdownEditor EnsureEditor()
    {
        if (editor != null) return editor;
        editor = new MarkdownEditor(note, () => app.Changed(note));
        Grid.SetRow(editor, 1);
        layout.Children.Add(editor);
        return editor;
    }

    private void ToggleFold()
    {
        CloseOptions();
        editor?.FinishEdit();
        note.Folded = !note.Folded;
        foldButton.Content = note.Folded ? "＋" : "−";
        foldButton.ToolTip = note.Folded ? "展开" : "折叠";
        System.Windows.Automation.AutomationProperties.SetName(foldButton, (string)foldButton.ToolTip);
        if (!note.Folded) EnsureEditor();
        if (editor != null) editor.Visibility = note.Folded ? Visibility.Collapsed : Visibility.Visible;
        resizeMark.Visibility = note.Folded ? Visibility.Collapsed : Visibility.Visible;
        PlaceNote();
        app.Changed();
    }

    private void PlaceNote()
    {
        MinHeight = note.Folded ? 36 : MinimumHeight;
        nint handle = Native.Handle(this);
        double dpi = Math.Max(96, Native.GetDpiForWindow(handle)) / 96d;
        var bounds = note.Bounds;
        if (note.Folded) bounds.Bottom = bounds.Top + (int)Math.Ceiling(FoldHeight() * dpi);
        Native.Place(handle, Native.FitToWorkArea(bounds));
        RefreshWallpaper();
    }

    private void ApplyAppearance()
    {
        var style = note.Appearance;
        var color = style.BaseColor;
        byte alpha = (byte)Math.Round(style.Opacity * 2.55);
        bool lightInk = (.21 * color.R + .72 * color.G + .07 * color.B) * style.Opacity / 100 + 56 * (1 - style.Opacity / 100d) < 132;
        var ink = lightInk ? Ui.Brush("#FFFDF5") : Ui.Ink;
        Foreground = ink;
        title.Foreground = ink;
        foldButton.Foreground = ink;
        resizeMark.Foreground = ink;
        foreach (UIElement child in header.Children)
            if (child is Control control) control.Foreground = ink;
        title.FontSize = 13 * style.TextScale / 100d;
        sheet.Background = Ui.Brush(Color.FromArgb(alpha, color.R, color.G, color.B));
        sheet.BorderThickness = style.Paper ? new Thickness(1, 1, 1, 2) : new Thickness(1);
        sheet.BorderBrush = Ui.Brush(style.Paper ? "#465F4826" : "#27FFFFFF");
        grain.Background = style.Paper || (style.Frosted && alpha < 255) ? Texture : null;
        grain.Opacity = style.Paper ? .23 : .17;
        grain.IsHitTestVisible = false;
        tape.Visibility = style.Paper ? Visibility.Visible : Visibility.Collapsed;
        resizeMark.Visibility = note.Folded ? Visibility.Collapsed : Visibility.Visible;
        if (displayScale != style.TextScale)
        {
            displayScale = style.TextScale;
            editor?.RefreshSize();
            if (note.Folded && IsVisible) PlaceNote();
        }
        RefreshWallpaper();
    }

    public async void RefreshWallpaper()
    {
        int request = ++wallpaperRequest;
        if (!note.Appearance.Frosted || note.Appearance.Opacity == 100)
        {
            backdrop.Background = null;
            return;
        }
        if (!IsVisible || !Native.GetWindowRect(Native.Handle(this), out var rect)) return;
        Brush? brush = await app.Wallpaper.FrostAsync(rect);
        if (request == wallpaperRequest) backdrop.Background = brush;
    }

    private nint WindowProc(nint hwnd, int message, nint wParam, nint lParam, ref bool handled)
    {
        if (message == Native.WmNcHitTest && !note.Folded && Native.GetWindowRect(hwnd, out var rect))
        {
            Point p = Native.ScreenPoint(lParam);
            int edge = (int)Math.Ceiling(Math.Max(96, Native.GetDpiForWindow(hwnd)) * 6d / 96);
            bool left = p.X - rect.Left < edge, right = rect.Right - p.X <= edge;
            bool top = p.Y - rect.Top < edge, bottom = rect.Bottom - p.Y <= edge;
            int zone = top ? left ? 13 : right ? 14 : 12 : bottom ? left ? 16 : right ? 17 : 15 : left ? 10 : right ? 11 : 0;
            if (zone != 0) { handled = true; return zone; }
        }
        if (message == Native.WmEnterSizeMove) moving = true;
        if (message == Native.WmMoving && app.State.Snap)
        {
            var target = Marshal.PtrToStructure<Native.Rect>(lParam);
            int left = (int)Math.Round(target.Left / 8d) * 8;
            int top = (int)Math.Round(target.Top / 8d) * 8;
            Marshal.StructureToPtr(new Native.Rect(left, top, target.Width, target.Height), lParam, false);
            handled = true;
            return 1;
        }
        if (message == Native.WmExitSizeMove && moving)
        {
            moving = false;
            if (Native.GetWindowRect(hwnd, out var current))
            {
                note.Bounds = note.Folded
                    ? new Native.Rect(current.Left, current.Top, current.Width, note.Bounds.Height)
                    : current;
                app.Changed();
                RefreshWallpaper();
            }
        }
        if (message == Native.WmDpiChanged && !moving)
            Dispatcher.BeginInvoke(() => { if (IsVisible) PlaceNote(); });
        return 0;
    }

    private static Brush CreateTexture()
    {
        var dots = new GeometryGroup();
        dots.Children.Add(new EllipseGeometry(new Point(1, 2), .45, .35));
        dots.Children.Add(new EllipseGeometry(new Point(3, 4), .36, .38));
        var tiles = new DrawingBrush(new GeometryDrawing(Ui.Brush("#715336"), null, dots))
        {
            TileMode = TileMode.Tile, ViewportUnits = BrushMappingMode.Absolute,
            Viewport = new Rect(0, 0, 6, 5), Stretch = Stretch.None
        };
        tiles.Freeze();
        return tiles;
    }
}
