using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

[assembly: AssemblyTitle("XYZW 游戏管理助手")]
[assembly: AssemblyProduct("XYZW Game Manager")]
[assembly: AssemblyCompany("datouy")]
[assembly: AssemblyDescription("单文件 Windows 启动器")]

namespace XYZWLauncher
{
    internal static class Program
    {
        private const string PayloadResource = "XYZW.Payload.zip";
        private const int DefaultPort = 8123;
        private static Process childProcess;
        private static readonly ConsoleCtrlDelegate ConsoleHandler = OnConsoleControl;

        [DllImport("kernel32.dll")]
        private static extern bool SetConsoleCtrlHandler(ConsoleCtrlDelegate handler, bool add);

        private delegate bool ConsoleCtrlDelegate(uint ctrlType);

        [STAThread]
        private static int Main(string[] args)
        {
            try { Console.OutputEncoding = Encoding.UTF8; } catch { }
            Console.Title = "XYZW 游戏管理助手 " + LauncherInfo.Version;

            if (args.Length == 1 && (args[0] == "--help" || args[0] == "-h"))
            {
                PrintHelp();
                return 0;
            }

            SetConsoleCtrlHandler(ConsoleHandler, true);
            AppDomain.CurrentDomain.ProcessExit += delegate { StopChild(); };

            try
            {
                string appDir = EnsurePayload();
                int port = ReadPort(args);
                bool saltDaemon = HasArg(args, "--salt-daemon");
                bool binTool = HasArg(args, "--bin-tool");
                bool noBrowser = HasArg(args, "--no-browser");

                if (!saltDaemon && !binTool && IsServerRunning(port))
                {
                    Console.WriteLine("检测到 XYZW 服务已经在运行：http://127.0.0.1:" + port + "/");
                    if (!noBrowser) OpenBrowser(port);
                    return 0;
                }

                ProcessStartInfo startInfo = BuildStartInfo(appDir, args, port, saltDaemon, binTool);
                Console.WriteLine("启动目录：" + appDir);
                Console.WriteLine("启动命令：" + Path.GetFileName(startInfo.FileName) + " " + startInfo.Arguments);
                Console.WriteLine();

                childProcess = Process.Start(startInfo);
                if (childProcess == null) throw new InvalidOperationException("无法启动内置程序");

                if (!saltDaemon && !binTool && !noBrowser && !WaitForServer(port, 15000))
                {
                    Console.WriteLine("服务尚未响应，请查看下方启动日志。");
                }
                else if (!saltDaemon && !binTool && !noBrowser)
                {
                    OpenBrowser(port);
                }

                childProcess.WaitForExit();
                return childProcess.ExitCode;
            }
            catch (Exception error)
            {
                Console.Error.WriteLine();
                Console.Error.WriteLine("启动失败：" + error.Message);
                Console.Error.WriteLine("如问题持续，请从 GitHub Releases 重新下载完整 EXE。");
                if (!Console.IsInputRedirected)
                {
                    Console.Error.WriteLine("按任意键退出…");
                    try { Console.ReadKey(true); } catch { }
                }
                return 1;
            }
            finally
            {
                SetConsoleCtrlHandler(ConsoleHandler, false);
            }
        }

        private static bool OnConsoleControl(uint ctrlType)
        {
            StopChild();
            return false;
        }

        private static void StopChild()
        {
            try
            {
                if (childProcess != null && !childProcess.HasExited) childProcess.Kill();
            }
            catch { }
        }

        private static string EnsurePayload()
        {
            string appDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "XYZWGameManager",
                "app");
            string marker = Path.Combine(appDir, ".payload.sha256");
            string nodeExe = Path.Combine(appDir, "runtime", "node.exe");
            string serveScript = Path.Combine(appDir, "serve.mjs");

            using (Mutex mutex = new Mutex(false, "Local\\XYZWGameManagerPayload"))
            {
                bool hasMutex = false;
                try
                {
                    try { hasMutex = mutex.WaitOne(TimeSpan.FromMinutes(2)); }
                    catch (AbandonedMutexException) { hasMutex = true; }
                    if (!hasMutex) throw new TimeoutException("等待程序解包超时");

                    if (File.Exists(marker) && File.Exists(nodeExe) && File.Exists(serveScript))
                    {
                        string installedHash = File.ReadAllText(marker, Encoding.UTF8).Trim();
                        if (String.Equals(installedHash, LauncherInfo.PayloadSha256, StringComparison.OrdinalIgnoreCase))
                        {
                            return appDir;
                        }
                    }

                    Console.WriteLine("首次运行或版本更新，正在准备程序文件…");
                    Directory.CreateDirectory(appDir);
                    string tempZip = Path.Combine(Path.GetTempPath(), "xyzw-payload-" + Guid.NewGuid().ToString("N") + ".zip");
                    try
                    {
                        Assembly assembly = Assembly.GetExecutingAssembly();
                        using (Stream resource = assembly.GetManifestResourceStream(PayloadResource))
                        {
                            if (resource == null) throw new InvalidOperationException("EXE 中缺少应用文件");
                            using (FileStream output = File.Create(tempZip))
                            {
                                resource.CopyTo(output);
                            }
                        }

                        string extractedHash = ComputeSha256(tempZip);
                        if (!String.Equals(extractedHash, LauncherInfo.PayloadSha256, StringComparison.OrdinalIgnoreCase))
                        {
                            throw new InvalidDataException("内置应用文件校验失败");
                        }

                        ExtractArchive(tempZip, appDir);
                        File.WriteAllText(marker, LauncherInfo.PayloadSha256, new UTF8Encoding(false));
                    }
                    finally
                    {
                        try { if (File.Exists(tempZip)) File.Delete(tempZip); } catch { }
                    }

                    if (!File.Exists(nodeExe) || !File.Exists(serveScript))
                    {
                        throw new InvalidDataException("应用文件解包不完整");
                    }
                    Console.WriteLine("程序文件准备完成。");
                    Console.WriteLine();
                    return appDir;
                }
                finally
                {
                    if (hasMutex) mutex.ReleaseMutex();
                }
            }
        }

        private static ProcessStartInfo BuildStartInfo(string appDir, string[] args, int port, bool saltDaemon, bool binTool)
        {
            string nodeExe = Path.Combine(appDir, "runtime", "node.exe");
            string script = saltDaemon ? "salt-daemon.mjs" : (binTool ? "bin-tool.mjs" : "serve.mjs");
            StringBuilder arguments = new StringBuilder();
            arguments.Append(Quote(script));

            for (int index = 0; index < args.Length; index++)
            {
                string value = args[index];
                if (value == "--no-browser" || value == "--salt-daemon" || value == "--bin-tool") continue;
                if (value == "--port")
                {
                    index += 1;
                    continue;
                }
                if (value.StartsWith("--port=", StringComparison.OrdinalIgnoreCase)) continue;
                arguments.Append(' ').Append(Quote(value));
            }

            if (!saltDaemon && !binTool)
            {
                arguments.Append(" --port ").Append(port);
            }

            return new ProcessStartInfo
            {
                FileName = nodeExe,
                Arguments = arguments.ToString(),
                WorkingDirectory = appDir,
                UseShellExecute = false,
                CreateNoWindow = false
            };
        }

        private static void ExtractArchive(string zipFile, string targetDirectory)
        {
            string root = Path.GetFullPath(targetDirectory).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
            using (ZipArchive archive = ZipFile.OpenRead(zipFile))
            {
                foreach (ZipArchiveEntry entry in archive.Entries)
                {
                    string destination = Path.GetFullPath(Path.Combine(targetDirectory, entry.FullName));
                    if (!destination.StartsWith(root, StringComparison.OrdinalIgnoreCase))
                    {
                        throw new InvalidDataException("应用文件包含无效路径");
                    }
                    if (String.IsNullOrEmpty(entry.Name))
                    {
                        Directory.CreateDirectory(destination);
                        continue;
                    }
                    string parent = Path.GetDirectoryName(destination);
                    if (!String.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
                    entry.ExtractToFile(destination, true);
                }
            }
        }

        private static int ReadPort(string[] args)
        {
            for (int index = 0; index < args.Length; index++)
            {
                string value = args[index];
                if (value == "--port" && index + 1 < args.Length)
                {
                    int parsed;
                    if (Int32.TryParse(args[index + 1], out parsed) && parsed > 0 && parsed <= 65535) return parsed;
                }
                if (value.StartsWith("--port=", StringComparison.OrdinalIgnoreCase))
                {
                    int parsed;
                    if (Int32.TryParse(value.Substring(7), out parsed) && parsed > 0 && parsed <= 65535) return parsed;
                }
            }
            return DefaultPort;
        }

        private static bool WaitForServer(int port, int timeoutMs)
        {
            int waited = 0;
            while (waited < timeoutMs)
            {
                if (childProcess != null && childProcess.HasExited) return false;
                if (IsServerRunning(port)) return true;
                Thread.Sleep(250);
                waited += 250;
            }
            return false;
        }

        private static bool IsServerRunning(int port)
        {
            try
            {
                HttpWebRequest request = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/api/capture/status");
                request.Method = "GET";
                request.Timeout = 800;
                request.ReadWriteTimeout = 800;
                using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                using (StreamReader reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                {
                    string body = reader.ReadToEnd();
                    return response.StatusCode == HttpStatusCode.OK && body.IndexOf("certTrusted", StringComparison.Ordinal) >= 0;
                }
            }
            catch
            {
                return false;
            }
        }

        private static void OpenBrowser(int port)
        {
            try
            {
                Process.Start(new ProcessStartInfo("http://127.0.0.1:" + port + "/")
                {
                    UseShellExecute = true
                });
            }
            catch { }
        }

        private static string ComputeSha256(string file)
        {
            using (SHA256 sha = SHA256.Create())
            using (FileStream stream = File.OpenRead(file))
            {
                return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "");
            }
        }

        private static bool HasArg(string[] args, string expected)
        {
            foreach (string value in args)
            {
                if (String.Equals(value, expected, StringComparison.OrdinalIgnoreCase)) return true;
            }
            return false;
        }

        private static string Quote(string value)
        {
            return "\"" + value.Replace("\"", "\\\"") + "\"";
        }

        private static void PrintHelp()
        {
            Console.WriteLine("XYZW 游戏管理助手 " + LauncherInfo.Version);
            Console.WriteLine();
            Console.WriteLine("直接双击：启动本地控制台并打开浏览器。");
            Console.WriteLine("  --port <端口>       使用指定端口，默认 8123。");
            Console.WriteLine("  --no-browser        启动服务，但不自动打开浏览器。");
            Console.WriteLine("  --salt-daemon       启动盐罐守护，可继续附加守护参数。");
            Console.WriteLine("  --bin-tool          启动 bin 转换工具，可继续附加工具参数。");
            Console.WriteLine("  --help              显示帮助。");
        }
    }
}
