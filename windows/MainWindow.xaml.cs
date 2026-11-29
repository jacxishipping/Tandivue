using System.Diagnostics;
using System.Net.Http;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media.Imaging;
using QRCoder;
using Windows.ApplicationModel.DataTransfer;
using Windows.Storage.Streams;
namespace ScreenShare.Host;
public sealed partial class MainWindow : Window
{
    readonly HttpClient http = new() { Timeout = TimeSpan.FromSeconds(8) };
    readonly string key = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
    readonly string relayName = "tandivue-" + Guid.NewGuid().ToString("N")[..8];
    readonly DispatcherTimer timer = new() { Interval = TimeSpan.FromSeconds(3) };
    readonly SemaphoreSlim commands = new(1, 1);
    readonly System.Windows.Forms.NotifyIcon tray;
    CancellationTokenSource? startup;
    Task? starting;
    Process? bridge;
    bool ownsEngine, closing, updating;
    string share = "";
    int guestCount;

    public MainWindow()
    {
        InitializeComponent();
        AppWindow.Resize(new Windows.Graphics.SizeInt32(660, 960));
        ProjectPath.Text = Environment.GetEnvironmentVariable("TANDIVUE_ROOT") ?? Environment.GetEnvironmentVariable("SCREENSHARE_ROOT") ?? AppContext.BaseDirectory;
        HostKey.Text = key;
        http.DefaultRequestHeaders.Authorization = new("Bearer", key);
        tray = new() { Icon = System.Drawing.SystemIcons.Application, Text = "Tandivue", Visible = true };
        var menu = new System.Windows.Forms.ContextMenuStrip();
        menu.Items.Add("Open Tandivue", null, (_, _) => DispatcherQueue.TryEnqueue(() => { AppWindow.Show(); Activate(); }));
        menu.Items.Add("Pause / resume", null, (_, _) => DispatcherQueue.TryEnqueue(async () => await SafeAction("pause")));
        menu.Items.Add("End sharing", null, (_, _) => DispatcherQueue.TryEnqueue(async () => await EndSharing()));
        tray.ContextMenuStrip = menu;
        tray.DoubleClick += (_, _) => DispatcherQueue.TryEnqueue(() => { AppWindow.Show(); Activate(); });
        timer.Tick += async (_, _) => { if (!updating && !closing) await Refresh(); };
        AppWindow.Closing += async (_, args) =>
        {
            if (closing) return;
            args.Cancel = true;
            closing = true;
            startup?.Cancel();
            if (starting != null) await starting;
            try { await Stop(); }
            finally { tray.Dispose(); http.Dispose(); Close(); }
        };
    }

    string NodePath => System.IO.File.Exists(System.IO.Path.Combine(AppContext.BaseDirectory, "node.exe")) ? System.IO.Path.Combine(AppContext.BaseDirectory, "node.exe") : "node";
    async Task RunRelay(CancellationToken cancellation, params string[] args)
    {
        var info = new ProcessStartInfo(NodePath) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true, RedirectStandardOutput = true };
        info.ArgumentList.Add(System.IO.Path.Combine(ProjectPath.Text, "node_modules", "screen-relay", "dist", "cli", "relay.mjs"));
        foreach (var arg in args) info.ArgumentList.Add(arg);
        using var process = Process.Start(info) ?? throw new Exception("Cannot start Node.js");
        var stdout = process.StandardOutput.ReadToEndAsync();
        var stderr = process.StandardError.ReadToEndAsync();
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        timeout.CancelAfter(TimeSpan.FromMinutes(10));
        try { await process.WaitForExitAsync(timeout.Token); }
        catch { if (!process.HasExited) process.Kill(true); throw; }
        var error = await stderr;
        await stdout;
        if (process.ExitCode != 0) throw new Exception(error.Length > 0 ? error : "screen-relay exited unsuccessfully.");
    }

    async void Start_Click(object sender, RoutedEventArgs e)
    {
        if (starting is { IsCompleted: false } || closing) return;
        starting = StartSharing();
        await starting;
    }

    async Task StartSharing()
    {
        Start.IsEnabled = false;
        startup = new CancellationTokenSource();
        try
        {
            await Stop();
            if (!System.IO.File.Exists(System.IO.Path.Combine(ProjectPath.Text, "bridge", "server.mjs")))
                throw new Exception("Choose the Tandivue project folder in Connection settings, or run the prepared portable build.");
            Status.Title = "Starting desktop engine...";
            Status.Message = "First-time setup may take several minutes.";
            // Claim this unique name before starting so partially completed startup is cleaned up too.
            ownsEngine = true;
            await RunRelay(startup.Token, "up", "-d", "--yes", "--name", relayName, "--port", "8080");
            startup.Token.ThrowIfCancellationRequested();
            var info = new ProcessStartInfo(NodePath) { WorkingDirectory = ProjectPath.Text, UseShellExecute = false, CreateNoWindow = true };
            info.ArgumentList.Add("bridge/server.mjs");
            info.Environment["HOST_TOKEN"] = key;
            info.Environment["WEB_ORIGIN"] = WebOrigin.Text.TrimEnd('/');
            info.Environment["PUBLIC_BRIDGE_URL"] = PublicEndpoint.Text.TrimEnd('/');
            bridge = Process.Start(info) ?? throw new Exception("Cannot start the session gateway.");
            for (int attempt = 0; ; attempt++)
            {
                startup.Token.ThrowIfCancellationRequested();
                if (bridge.HasExited) throw new Exception("Gateway exited. Check that port 8090 is free and Node dependencies are installed.");
                try { await Act("start"); break; }
                catch when (attempt < 29) { await Task.Delay(300, startup.Token); }
            }
            timer.Start();
        }
        catch (Exception ex)
        {
            await Stop();
            if (ex is not OperationCanceledException) ShowError(ex);
        }
        finally { startup.Dispose(); startup = null; Start.IsEnabled = !closing; }
    }

    async Task Act(string action, bool? control = null)
    {
        await commands.WaitAsync();
        updating = true;
        try
        {
            using var response = await http.PostAsJsonAsync("http://127.0.0.1:8090/host", new { action, control });
            var text = await response.Content.ReadAsStringAsync();
            if (!response.IsSuccessStatusCode) throw new Exception(text);
            using var document = JsonDocument.Parse(text);
            await Apply(document.RootElement);
        }
        finally { updating = false; commands.Release(); }
    }

    async Task Refresh()
    {
        if (!await commands.WaitAsync(0)) return;
        updating = true;
        try { await Apply(await http.GetFromJsonAsync<JsonElement>("http://127.0.0.1:8090/host")); }
        catch (Exception ex) { ShowError(ex); }
        finally { updating = false; commands.Release(); }
    }

    async Task Apply(JsonElement session)
    {
        if (session.GetProperty("id").ValueKind == JsonValueKind.Null)
        {
            share = ""; Link.Text = ""; Qr.Source = null; guestCount = 0;
            Guests.ItemsSource = new[] { "No active session" };
            Status.Title = "Not sharing"; Status.Message = "Start sharing to invite a guest.";
            return;
        }
        var newShare = session.GetProperty("link").GetString()!;
        if (newShare != share)
        {
            share = newShare; Link.Text = share;
            using var generator = new QRCodeGenerator();
            using var data = generator.CreateQrCode(share, QRCodeGenerator.ECCLevel.Q);
            using var code = new PngByteQRCode(data);
            using var stream = new InMemoryRandomAccessStream();
            using (var writer = new DataWriter(stream)) { writer.WriteBytes(code.GetGraphic(8)); await writer.StoreAsync(); writer.DetachStream(); }
            stream.Seek(0);
            var image = new BitmapImage(); await image.SetSourceAsync(stream); Qr.Source = image;
        }
        Control.IsOn = session.GetProperty("control").GetBoolean();
        bool paused = session.GetProperty("paused").GetBoolean();
        Pause.Content = paused ? "Resume sharing" : "Pause sharing";
        Status.Severity = InfoBarSeverity.Success;
        Status.Title = paused ? "Sharing paused" : "Sharing your desktop";
        Status.Message = paused ? "Guests cannot see your screen." : "Only people with your private link can join.";
        var viewers = session.GetProperty("viewers").EnumerateArray().Select(v => v.GetProperty("name").GetString() + (v.GetProperty("controlling").GetBoolean() ? " - Controlling" : " - Watching")).ToArray();
        Guests.ItemsSource = viewers.Length > 0 ? viewers : new[] { "Waiting for your first guest" };
        if (viewers.Length > guestCount) tray.ShowBalloonTip(3000, "Tandivue", "A guest joined your session.", System.Windows.Forms.ToolTipIcon.Info);
        guestCount = viewers.Length;
    }

    async Task Stop()
    {
        timer.Stop();
        try { if (bridge is { HasExited: false }) await Act("end"); } catch { }
        if (bridge is { HasExited: false }) bridge.Kill(true);
        bridge?.Dispose(); bridge = null;
        if (ownsEngine)
        {
            try { await RunRelay(CancellationToken.None, "down", "--name", relayName); }
            catch (Exception ex) { ShowError(ex); }
            ownsEngine = false;
        }
        share = ""; Link.Text = ""; Qr.Source = null; guestCount = 0;
        Guests.ItemsSource = new[] { "No active session" };
        Status.Title = "Not sharing"; Status.Message = "Your session has ended.";
    }

    async Task SafeAction(string action, bool? control = null)
    {
        if (bridge == null || starting is { IsCompleted: false } || closing) return;
        try { await Act(action, control); } catch (Exception ex) { ShowError(ex); }
    }
    async Task EndSharing() { startup?.Cancel(); if (starting != null) await starting; await Stop(); }
    void ShowError(Exception ex) { Status.Severity = InfoBarSeverity.Error; Status.Title = "Connection needs attention"; Status.Message = ex.Message; }
    void Copy_Click(object sender, RoutedEventArgs e) { if (share.Length == 0) return; var data = new DataPackage(); data.SetText(share); Windows.ApplicationModel.DataTransfer.Clipboard.SetContent(data); }
    void Open_Click(object sender, RoutedEventArgs e) { if (share.Length > 0) Process.Start(new ProcessStartInfo(share) { UseShellExecute = true }); }
    async void Control_Toggled(object sender, RoutedEventArgs e) { if (!updating) await SafeAction("permission", Control.IsOn); }
    async void Pause_Click(object sender, RoutedEventArgs e) => await SafeAction("pause");
    async void End_Click(object sender, RoutedEventArgs e) => await EndSharing();
}
