using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace OkxQuantLauncher
{
    internal static class Program
    {
        private const string Url = "http://127.0.0.1:3888";
        private static Process _nodeProc;
        private static NotifyIcon _tray;
        private static string _baseDir;

        [STAThread]
        private static void Main()
        {
            bool createdNew;
            using (var mutex = new Mutex(true, "Local\\OkxQuantClientSingleInstance", out createdNew))
            {
                _baseDir = AppDomain.CurrentDomain.BaseDirectory;
                if (!createdNew)
                {
                    OpenAppWindow();
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);

                if (!StartNodeServer())
                {
                    return;
                }

                WaitForServerReady(6000);
                SetupTrayIcon();
                OpenAppWindow();

                Application.ApplicationExit += (s, e) => StopNodeServer();
                Application.Run();
            }
        }

        private static bool StartNodeServer()
        {
            StopNodeServer();
            string serverJs = Path.Combine(_baseDir, "server.js");
            if (!File.Exists(serverJs))
            {
                MessageBox.Show("未找到 server.js，请确保 exe 与项目文件在同一目录。", "欧易量化客户端",
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
                return false;
            }

            string nodeExe = FindNodeExe();
            if (string.IsNullOrEmpty(nodeExe))
            {
                MessageBox.Show("未找到 Node.js，请确认已安装 Node.js。", "欧易量化客户端",
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
                return false;
            }

            var psi = new ProcessStartInfo
            {
                FileName = nodeExe,
                Arguments = "\"" + serverJs + "\"",
                WorkingDirectory = _baseDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            };

            psi.EnvironmentVariables["NODE_USE_ENV_PROXY"] = "1";
            string proxy = GetWindowsProxyUrl();
            if (!string.IsNullOrEmpty(proxy))
            {
                if (string.IsNullOrEmpty(psi.EnvironmentVariables["HTTP_PROXY"]))
                    psi.EnvironmentVariables["HTTP_PROXY"] = proxy;
                if (string.IsNullOrEmpty(psi.EnvironmentVariables["HTTPS_PROXY"]))
                    psi.EnvironmentVariables["HTTPS_PROXY"] = proxy;
            }

            try
            {
                _nodeProc = Process.Start(psi);
                return _nodeProc != null;
            }
            catch (Exception ex)
            {
                MessageBox.Show("启动本地行情服务失败: " + ex.Message, "欧易量化客户端",
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
                return false;
            }
        }

        private static void StopNodeServer()
        {
            try
            {
                if (_nodeProc != null && !_nodeProc.HasExited)
                {
                    _nodeProc.Kill();
                    _nodeProc.WaitForExit(2000);
                }
            }
            catch { }
            finally
            {
                _nodeProc = null;
            }
        }

        private static void WaitForServerReady(int timeoutMs)
        {
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create(Url + "/api/state");
                    req.Timeout = 800;
                    using (var resp = (HttpWebResponse)req.GetResponse())
                    {
                        if ((int)resp.StatusCode == 200) return;
                    }
                }
                catch { }
                Thread.Sleep(200);
            }
        }

        private static void OpenAppWindow()
        {
            string browser = FindChromiumBrowser();
            string profileDir = Path.Combine(_baseDir, "data", "app_profile");
            try { Directory.CreateDirectory(profileDir); } catch { }

            if (!string.IsNullOrEmpty(browser))
            {
                var psi = new ProcessStartInfo
                {
                    FileName = browser,
                    Arguments = string.Format("--app={0} --user-data-dir=\"{1}\" --window-size=1460,920 --no-first-run --no-default-browser-check", Url, profileDir),
                    UseShellExecute = false
                };
                try
                {
                    var uiProc = Process.Start(psi);
                    if (uiProc != null)
                    {
                        uiProc.EnableRaisingEvents = true;
                        uiProc.Exited += (s, e) =>
                        {
                            // 若独立窗口关闭，自动退出后台服务，不留残留进程
                            try
                            {
                                if (_tray != null) _tray.Visible = false;
                                StopNodeServer();
                                Application.Exit();
                            }
                            catch { }
                        };
                    }
                    return;
                }
                catch { }
            }

            try
            {
                Process.Start(new ProcessStartInfo { FileName = Url, UseShellExecute = true });
            }
            catch { }
        }

        private static void SetupTrayIcon()
        {
            var menu = new ContextMenuStrip();
            menu.Items.Add("打开量化终端", null, (s, e) => OpenAppWindow());
            menu.Items.Add("重启实盘行情服务", null, (s, e) =>
            {
                StartNodeServer();
                WaitForServerReady(4000);
            });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出客户端", null, (s, e) =>
            {
                _tray.Visible = false;
                StopNodeServer();
                Application.Exit();
            });

            _tray = new NotifyIcon
            {
                Text = "OKX 实盘模拟量化终端 (BTC & 现货黄金)",
                Icon = CreateAppIcon(),
                ContextMenuStrip = menu,
                Visible = true
            };
            _tray.DoubleClick += (s, e) => OpenAppWindow();
        }

        private static Icon CreateAppIcon()
        {
            try
            {
                using (var bmp = new Bitmap(32, 32))
                using (var g = Graphics.FromImage(bmp))
                {
                    g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                    using (var bg = new SolidBrush(Color.FromArgb(16, 24, 38)))
                        g.FillEllipse(bg, 1, 1, 30, 30);
                    using (var pen = new Pen(Color.FromArgb(0, 208, 132), 2.5f))
                        g.DrawEllipse(pen, 2, 2, 28, 28);
                    using (var font = new Font("Segoe UI", 15, FontStyle.Bold, GraphicsUnit.Pixel))
                    using (var fg = new SolidBrush(Color.FromArgb(245, 185, 66)))
                        g.DrawString("Q", font, fg, 8, 6);
                    return Icon.FromHandle(bmp.GetHicon());
                }
            }
            catch
            {
                return SystemIcons.Application;
            }
        }

        private static string FindNodeExe()
        {
            string[] candidates = {
                @"C:\Program Files\nodejs\node.exe",
                @"C:\Program Files (x86)\nodejs\node.exe"
            };
            foreach (var p in candidates)
                if (File.Exists(p)) return p;
            return "node.exe";
        }

        private static string FindChromiumBrowser()
        {
            string[] candidates = {
                @"C:\Program Files\Google\Chrome\Application\chrome.exe",
                @"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
                @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files\Microsoft\Edge\Application\msedge.exe"
            };
            foreach (var p in candidates)
                if (File.Exists(p)) return p;
            return null;
        }

        private static string GetWindowsProxyUrl()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Internet Settings"))
                {
                    if (key == null) return null;
                    object enabled = key.GetValue("ProxyEnable");
                    if (enabled == null || Convert.ToInt32(enabled) != 1) return null;
                    string server = key.GetValue("ProxyServer") as string;
                    if (string.IsNullOrWhiteSpace(server)) return null;
                    server = server.Trim();
                    if (!server.StartsWith("http://", StringComparison.OrdinalIgnoreCase) &&
                        !server.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
                    {
                        server = "http://" + server;
                    }
                    return server;
                }
            }
            catch
            {
                return null;
            }
        }
    }
}
