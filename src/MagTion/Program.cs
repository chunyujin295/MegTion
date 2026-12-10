using System;
using System.IO;
using System.Windows;

namespace MagTion;

internal static class Program
{
    [STAThread]
    private static int Main()
    {
        System.Windows.Forms.Application.SetHighDpiMode(System.Windows.Forms.HighDpiMode.PerMonitorV2);
        var application = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        var dataDirectory = Path.Combine(AppContext.BaseDirectory, "data");
        try
        {
            using var store = new NoteStore(dataDirectory);
            using var controller = new DesktopApp(application, store);
            return application.Run();
        }
        catch (IOException error) when ((error.HResult & 0xFFFF) is 32 or 33)
        {
            MessageBox.Show("这个目录中的 MagTion 已经在运行。请从系统托盘打开。", "MagTion");
            return 1;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            MessageBox.Show($"无法使用本地数据目录。\n\n{dataDirectory}\n{error.Message}",
                "MagTion", MessageBoxButton.OK, MessageBoxImage.Error);
            return 1;
        }
    }
}
