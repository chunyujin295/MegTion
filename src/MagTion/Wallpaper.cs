using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Screen = System.Windows.Forms.Screen;

namespace MagTion;

internal sealed class Wallpaper
{
    private sealed record Source(string? Path, Native.Rect Region, WallpaperPosition Position, Color Background);
    private readonly List<Source> sources = [];
    private readonly Dictionary<Source, Task<BitmapSource?>> rendered = [];

    public void Invalidate()
    {
        sources.Clear();
        rendered.Clear();
    }

    public async Task<Brush?> FrostAsync(Native.Rect card)
    {
        if (sources.Count == 0) ReadSources();
        foreach (var source in sources)
        {
            var region = source.Region;
            if (!region.Drawing.Contains(card.Drawing)) continue;
            if (string.IsNullOrEmpty(source.Path)) return null;
            if (!rendered.TryGetValue(source, out var pending))
                rendered.Add(source, pending = Task.Run(() => Render(source)));
            if (await pending is not BitmapSource bitmap) return null;
            double xScale = bitmap.Width / region.Width;
            double yScale = bitmap.Height / region.Height;
            var result = new ImageBrush(bitmap)
            {
                ViewboxUnits = BrushMappingMode.Absolute,
                Viewbox = new Rect((card.Left - region.Left) * xScale, (card.Top - region.Top) * yScale,
                    card.Width * xScale, card.Height * yScale),
                Stretch = Stretch.Fill
            };
            result.Freeze();
            return result;
        }
        return null;
    }

    private void ReadSources()
    {
        object? instance = null;
        try
        {
            var type = Type.GetTypeFromCLSID(new Guid("C2CF3110-460E-4FC1-B9D0-8A1C0C9CC4BD"));
            if (type is null) return;
            instance = Activator.CreateInstance(type);
            if (instance is not IDesktopWallpaper desktop) return;
            desktop.GetBackgroundColor(out uint color);
            desktop.GetPosition(out var position);
            desktop.GetMonitorDevicePathCount(out uint count);
            var background = Color.FromRgb((byte)color, (byte)(color >> 8), (byte)(color >> 16));
            if (position == WallpaperPosition.Span)
            {
                desktop.GetWallpaper(null, out var path);
                var area = System.Windows.Forms.SystemInformation.VirtualScreen;
                sources.Add(new Source(path, new Native.Rect(area.Left, area.Top, area.Width, area.Height), position, background));
                return;
            }
            for (uint i = 0; i < count; i++)
            {
                desktop.GetMonitorDevicePathAt(i, out string monitor);
                desktop.GetMonitorRECT(monitor, out var region);
                desktop.GetWallpaper(monitor, out string path);
                sources.Add(new Source(path, region, position, background));
            }
        }
        catch (COMException) { }
        finally
        {
            if (instance != null) Marshal.FinalReleaseComObject(instance);
        }
        if (sources.Count == 0)
        {
            foreach (var screen in Screen.AllScreens)
            {
                var area = screen.Bounds;
                sources.Add(new Source(null, new Native.Rect(area.Left, area.Top, area.Width, area.Height),
                    WallpaperPosition.Fill, Colors.Black));
            }
        }
    }

    private static BitmapSource? Render(Source source)
    {
        try
        {
            if (source.Path is null || !File.Exists(source.Path)) return null;
            using var file = File.OpenRead(source.Path);
            var image = new BitmapImage();
            image.BeginInit();
            image.StreamSource = file;
            image.CacheOption = BitmapCacheOption.OnLoad;
            image.DecodePixelWidth = 600;
            image.EndInit();
            double scale = 360d / Math.Max(source.Region.Width, source.Region.Height);
            int width = Math.Max(1, (int)(source.Region.Width * scale));
            int height = Math.Max(1, (int)(source.Region.Height * scale));
            var canvas = new DrawingVisual();
            using (var draw = canvas.RenderOpen())
            {
                draw.DrawRectangle(Ui.Brush(source.Background), null, new Rect(0, 0, width, height));
                var box = new Rect(0, 0, width, height);
                if (source.Position == WallpaperPosition.Tile)
                {
                    double tileScale = Math.Max(scale, .025);
                    var tiles = new ImageBrush(image)
                    {
                        TileMode = TileMode.Tile, ViewportUnits = BrushMappingMode.Absolute,
                        Viewport = new Rect(0, 0, Math.Max(1, image.Width * tileScale), Math.Max(1, image.Height * tileScale))
                    };
                    draw.DrawRectangle(tiles, null, box);
                }
                else
                {
                    double fitX = width / image.Width;
                    double fitY = height / image.Height;
                    double zoom = source.Position switch
                    {
                        WallpaperPosition.Center => scale,
                        WallpaperPosition.Fit => Math.Min(fitX, fitY),
                        _ => Math.Max(fitX, fitY)
                    };
                    if (source.Position != WallpaperPosition.Stretch)
                    {
                        var w = image.Width * zoom;
                        var h = image.Height * zoom;
                        box = new Rect((width - w) / 2, (height - h) / 2, w, h);
                    }
                    draw.DrawImage(image, box);
                }
            }
            var target = new RenderTargetBitmap(width, height, 96, 96, PixelFormats.Pbgra32);
            target.Render(canvas);
            var pixels = new byte[width * height * 4];
            var scratch = new byte[pixels.Length];
            target.CopyPixels(pixels, width * 4, 0);
            const int radius = 3;
            Blur(pixels, scratch, width, height, radius, true);
            Blur(scratch, pixels, width, height, radius, false);
            var bitmap = BitmapSource.Create(width, height, 96, 96, PixelFormats.Pbgra32, null, pixels, width * 4);
            bitmap.Freeze();
            return bitmap;
        }
        catch (Exception error) when (error is IOException or NotSupportedException or ArgumentException
                                      or UnauthorizedAccessException or System.IO.FileFormatException or COMException)
        { return null; }
    }

    private static void Blur(byte[] source, byte[] destination, int width, int height, int radius, bool horizontal)
    {
        for (int y = 0; y < height; y++)
        for (int x = 0; x < width; x++)
        for (int channel = 0; channel < 4; channel++)
        {
            int total = 0;
            for (int offset = -radius; offset <= radius; offset++)
            {
                int cx = horizontal ? Math.Clamp(x + offset, 0, width - 1) : x;
                int cy = horizontal ? y : Math.Clamp(y + offset, 0, height - 1);
                total += source[(cy * width + cx) * 4 + channel];
            }
            destination[(y * width + x) * 4 + channel] = (byte)(total / (2 * radius + 1));
        }
    }

    private enum WallpaperPosition { Center, Tile, Stretch, Fit, Fill, Span }

    [ComImport, Guid("B92B56A9-8B55-4E14-9A89-0199BBB6F93B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IDesktopWallpaper
    {
        void SetWallpaper([MarshalAs(UnmanagedType.LPWStr)] string monitor, [MarshalAs(UnmanagedType.LPWStr)] string path);
        void GetWallpaper([MarshalAs(UnmanagedType.LPWStr)] string? monitor, [MarshalAs(UnmanagedType.LPWStr)] out string path);
        void GetMonitorDevicePathAt(uint index, [MarshalAs(UnmanagedType.LPWStr)] out string monitor);
        void GetMonitorDevicePathCount(out uint count);
        void GetMonitorRECT([MarshalAs(UnmanagedType.LPWStr)] string monitor, out Native.Rect rect);
        void SetBackgroundColor(uint color);
        void GetBackgroundColor(out uint color);
        void SetPosition(WallpaperPosition position);
        void GetPosition(out WallpaperPosition position);
    }
}
