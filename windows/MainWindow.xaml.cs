using System.Diagnostics;
using System.Net.Http;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.UI.Composition.SystemBackdrops;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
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
    readonly SemaphoreSlim cleanup = new(1, 1);
    readonly System.Windows.Forms.NotifyIcon tray;
    CancellationTokenSource? startup;
    Task? starting;
    Process? bridge;
    WindowCaptureEngine? windowEngine;
    ViewerWindow? viewer;
    Task<string>? bridgeOutput, bridgeError;
    readonly string settingsPath = System.IO.Path.Combine(Environment.GetEnvironmentVariable("TANDIVUE_CONFIG_HOME") ?? System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Tandivue"), "connection.json");
    bool ownsEngine, closing, updating, startingUp;
    string share = "", hostAdmissionToken = "", activeEndpoint = "https://tandivue-edge.onrender.com", dashboardPairing = "";
    int guestCount, lobbyCount;
    sealed record LobbyGuestItem(string Id, string Name);

    public MainWindow()
    {
        InitializeComponent();
        TrySetMicaBackdrop();
        ExtendsContentIntoTitleBar = true;
        SetTitleBar(AppTitleBar);
        AppWindow.Resize(new Windows.Graphics.SizeInt32(1040, 860));
        var saved = HostStartup.LoadSettings(settingsPath, new(WebOrigin.Text, PublicEndpoint.Text, AppContext.BaseDirectory));
        WebOrigin.Text = Environment.GetEnvironmentVariable("TANDIVUE_WEB_ORIGIN") ?? saved.WebOrigin;
        PublicEndpoint.Text = Environment.GetEnvironmentVariable("TANDIVUE_GATEWAY_URL") ?? saved.PublicEndpoint;
        ProjectPath.Text = Environment.GetEnvironmentVariable("TANDIVUE_ROOT") ?? Environment.GetEnvironmentVariable("SCREENSHARE_ROOT") ?? saved.ProjectPath;
        PopulateCaptureTargets(saved.OutputDevice);
        Control.IsEnabled = false;
        WaitingRoom.IsEnabled = false;
        Pause.IsEnabled = false;
        EndSession.IsEnabled = false;
        CopyLink.IsEnabled = false;
        OpenViewer.IsEnabled = false;
        JoinCall.IsEnabled = false;
        OpenBrowser.IsEnabled = false;
        Guests.ItemsSource = new[] { "Start sharing to see connected guests." };
        HostKey.Text = key;
        http.DefaultRequestHeaders.Authorization = new("Bearer", key);
        tray = new() { Icon = System.Drawing.SystemIcons.Application, Text = "Tandivue", Visible = true };
        var menu = new System.Windows.Forms.ContextMenuStrip();
        menu.Items.Add("Open Tandivue", null, (_, _) => DispatcherQueue.TryEnqueue(() => { AppWindow.Show(); Activate(); }));
        menu.Items.Add("Pause / resume", null, (_, _) => DispatcherQueue.TryEnqueue(async () => { if (share.Length > 0) await SafeAction("pause"); }));
        menu.Items.Add("End sharing", null, (_, _) => DispatcherQueue.TryEnqueue(async () => await EndSharing()));
        menu.Items.Add("Exit", null, (_, _) => DispatcherQueue.TryEnqueue(async () => await ShutdownAndClose()));
        tray.ContextMenuStrip = menu;
        tray.DoubleClick += (_, _) => DispatcherQueue.TryEnqueue(() => { AppWindow.Show(); Activate(); });
        timer.Tick += async (_, _) => { if (!updating && !closing) await Refresh(); };
        AppWindow.Closing += async (_, args) =>
        {
            if (closing) return;
            args.Cancel = true;
            await ShutdownAndClose();
        };
        UpdateDashboardPairingUi();
    }

    bool UsesCloudGateway(string? endpoint = null)
    {
        try
        {
            var value = endpoint ?? PublicEndpoint.Text;
            return !HostStartup.IsLoopback(new Uri(HostStartup.Origin(value, "Public gateway URL")).Host);
        }
        catch (InvalidOperationException) { return false; }
    }

    void UpdateDashboardPairingUi(string? code = null)
    {
        var hasPairingCode = !string.IsNullOrWhiteSpace(code) || !string.IsNullOrWhiteSpace(dashboardPairing);
        CopyPairing.IsEnabled = hasPairingCode;
        OpenDashboard.IsEnabled = hasPairingCode;
        if (!UsesCloudGateway())
        {
            PairingCard.Visibility = Microsoft.UI.Xaml.Visibility.Collapsed;
            PairingLocalHint.Visibility = Microsoft.UI.Xaml.Visibility.Visible;
            return;
        }
        PairingLocalHint.Visibility = Microsoft.UI.Xaml.Visibility.Collapsed;
        PairingCard.Visibility = Microsoft.UI.Xaml.Visibility.Visible;
        PairingHint.Text = dashboardPairing.Length > 0 || code != null
            ? "Code is active while sharing. Reconnect on the web dashboard with Connect with code."
            : "The code appears as soon as you click Start sharing (before the engine finishes setup).";
        PairingCode.Text = code ?? (dashboardPairing.Length > 0 ? dashboardPairing : "");
    }

    void ContentLayout_SizeChanged(object sender, SizeChangedEventArgs e)
    {
        var wide = e.NewSize.Width >= 840;
        ContentLayout.ColumnDefinitions[1].Width = new GridLength(wide ? 320 : 0);
        ContentLayout.ColumnSpacing = wide ? 24 : 0;
        Grid.SetColumn(SecondaryColumn, wide ? 1 : 0);
        Grid.SetRow(SecondaryColumn, wide ? 0 : 1);
    }

    void PopulateCaptureTargets(string? preferredDevice = null)
    {
        var current = CaptureDisplay.SelectedItem as CaptureTarget;
        var targets = WindowCaptureLogic.EnumerateCapturableTargets(Environment.ProcessId);
        if (preferredDevice != null && targets.All(t => t.IsWindow || t.DeviceName != preferredDevice))
            targets.Insert(1, new("display", preferredDevice, 0, $"Unavailable display ({preferredDevice})"));
        CaptureDisplay.ItemsSource = targets;
        if (current != null)
        {
            var match = targets.FirstOrDefault(t =>
                t.Kind == current.Kind &&
                (t.IsWindow ? t.WindowHandle == current.WindowHandle : t.DeviceName == current.DeviceName));
            if (match != null) { CaptureDisplay.SelectedItem = match; return; }
        }
        CaptureDisplay.SelectedItem = targets.FirstOrDefault(t => !t.IsWindow && t.DeviceName == preferredDevice) ?? targets[0];
    }

    void RefreshTargets_Click(object sender, RoutedEventArgs e) => PopulateCaptureTargets();

    void UpdateStartButton()
    {
        Start.Content = startingUp ? "Starting..." : share.Length > 0 ? "Sharing active" : "Start sharing";
        Start.IsEnabled = !closing && !startingUp && share.Length == 0;
        CaptureDisplay.IsEnabled = !closing && !startingUp && share.Length == 0;
        RefreshTargets.IsEnabled = !closing && !startingUp && share.Length == 0;
    }

    void TrySetMicaBackdrop()
    {
        if (MicaController.IsSupported())
            SystemBackdrop = new MicaBackdrop();
    }

    async Task ShutdownAndClose()
    {
        if (closing) return;
        closing = true;
        startup?.Cancel();
        if (starting != null) await starting;
        try { await Stop(); }
        finally { CloseViewer(); tray.Dispose(); http.Dispose(); Close(); }
    }

    string NodePath => System.IO.File.Exists(System.IO.Path.Combine(AppContext.BaseDirectory, "node.exe")) ? System.IO.Path.Combine(AppContext.BaseDirectory, "node.exe") : "node";
    async Task<RelayResult> RunRelay(CancellationToken cancellation, params string[] args)
    {
        var info = new ProcessStartInfo(NodePath) { WorkingDirectory = ProjectPath.Text };
        info.ArgumentList.Add(System.IO.Path.Combine(ProjectPath.Text, "node_modules", "screen-relay", "dist", "cli", "relay.mjs"));
        foreach (var arg in args) info.ArgumentList.Add(arg);
        info.ArgumentList.Add("--json");
        info.Environment.Remove("SCREEN_RELAY_URL");
        var result = await HostStartup.Run(info, cancellation, args[0] == "up" ? TimeSpan.FromMinutes(10) : TimeSpan.FromSeconds(30));
        if (result.ExitCode != 0)
            throw new InvalidOperationException(HostStartup.Failure(result.StandardOutput, result.StandardError, "The desktop engine command failed."));
        return result;
    }

    async Task<Exception> GatewayFailure()
    {
        var output = bridgeOutput == null ? "" : await bridgeOutput;
        var error = bridgeError == null ? "" : await bridgeError;
        return new InvalidOperationException(HostStartup.Failure(output, error, "The session gateway exited unexpectedly. Start sharing again to create a new session."));
    }

    string GatewayHttp => activeEndpoint.TrimEnd('/');
    bool RemoteGateway => !HostStartup.IsLoopback(new Uri(activeEndpoint).Host);

    async Task WaitForGateway(CancellationToken cancellation)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(TimeSpan.FromSeconds(RemoteGateway ? 45 : 15));
        try
        {
            while (true)
            {
                deadline.Token.ThrowIfCancellationRequested();
                if (bridge == null || bridge.HasExited) throw await GatewayFailure();
                try
                {
                    using var response = await http.GetAsync($"{GatewayHttp}/host", deadline.Token);
                    var text = await response.Content.ReadAsStringAsync(deadline.Token);
                    if (!response.IsSuccessStatusCode)
                    {
                        if (RemoteGateway && (response.StatusCode is System.Net.HttpStatusCode.Forbidden or System.Net.HttpStatusCode.ServiceUnavailable))
                        {
                            await Task.Delay(400, deadline.Token);
                            continue;
                        }
                        throw new InvalidOperationException(HostStartup.Failure(text, "", "The session gateway rejected this host. Check for another running Tandivue instance."));
                    }
                    return;
                }
                catch (HttpRequestException) { await Task.Delay(200, deadline.Token); }
            }
        }
        catch (OperationCanceledException) when (!cancellation.IsCancellationRequested)
        {
            var waited = RemoteGateway ? 45 : 15;
            var hint = RemoteGateway
                ? "The cloud gateway did not accept this host. Check the registration settings and that this PC can reach the public gateway."
                : "Check Node.js and gateway port 8090.";
            throw new TimeoutException($"The session gateway did not become ready within {waited} seconds. {hint}");
        }
    }

    async void Start_Click(object sender, RoutedEventArgs e)
    {
        if (starting is { IsCompleted: false } || closing) return;
        starting = StartSharing();
        await starting;
    }

    async Task StartSharing()
    {
        startingUp = true;
        UpdateStartButton();
        startup = new CancellationTokenSource();
        try
        {
            await Stop();
            if (ownsEngine) throw new InvalidOperationException("The previous desktop engine could not be stopped. End that session before starting again.");
            ProjectPath.Text = System.IO.Path.GetFullPath(ProjectPath.Text.Trim());
            if (!System.IO.File.Exists(System.IO.Path.Combine(ProjectPath.Text, "bridge", "server.mjs")))
                throw new Exception("Choose the Tandivue project folder in Connection settings, or run the prepared portable build.");
            if (!System.IO.File.Exists(System.IO.Path.Combine(ProjectPath.Text, "node_modules", "screen-relay", "dist", "cli", "relay.mjs")))
                throw new InvalidOperationException("The desktop engine dependency is missing. Run npm ci in the Tandivue project folder or use a prepared portable build.");
            var selectedTarget = CaptureDisplay.SelectedItem as CaptureTarget
                ?? throw new InvalidOperationException("Choose a display or window before starting the share.");
            if (!selectedTarget.IsWindow && selectedTarget.DeviceName is string outputDevice &&
                HostStartup.CaptureDisplays().All(display => display.DeviceName != outputDevice))
                throw new InvalidOperationException("The selected display is no longer available. Choose a connected display and try again.");
            var settings = new ConnectionSettings(HostStartup.Origin(WebOrigin.Text, "Web application origin"), HostStartup.Origin(PublicEndpoint.Text, "Public gateway URL"), ProjectPath.Text, selectedTarget.IsWindow ? null : selectedTarget.DeviceName);
            HostStartup.RequireSeparateGateway(settings.WebOrigin, settings.PublicEndpoint);
            var remoteGateway = !HostStartup.IsLoopback(new Uri(settings.PublicEndpoint).Host);
            HostStartup.RequireFreePort(8080);
            if (!remoteGateway) HostStartup.RequireFreePort(8090);
            HostStartup.SaveSettings(settingsPath, settings);
            WebOrigin.Text = settings.WebOrigin;
            PublicEndpoint.Text = settings.PublicEndpoint;
            activeEndpoint = settings.PublicEndpoint;
            if (remoteGateway)
            {
                dashboardPairing = HostStartup.CreatePairingCode();
                UpdateDashboardPairingUi(dashboardPairing);
            }
            else
            {
                UpdateDashboardPairingUi();
            }
            Status.Severity = InfoBarSeverity.Informational;
            EngineConnection engine;
            if (selectedTarget.IsWindow)
            {
                Status.Title = "Starting window capture...";
                Status.Message = $"Sharing only \"{selectedTarget.Label.Replace("Window: ", "")}\".";
                windowEngine = new WindowCaptureEngine((nint)selectedTarget.WindowHandle, 8080);
                windowEngine.TargetWindowClosed += () => DispatcherQueue.TryEnqueue(async () =>
                {
                    await EndSharing();
                    Status.Severity = InfoBarSeverity.Warning;
                    Status.Title = "Shared window closed";
                    Status.Message = "Sharing stopped because the selected window was closed.";
                });
                windowEngine.Start();
                engine = new EngineConnection(windowEngine.LocalUrl, windowEngine.Token);
            }
            else
            {
                Status.Title = "Starting desktop engine...";
                Status.Message = "First-time setup may take several minutes.";
                ownsEngine = true;
                await RunRelay(startup.Token, HostStartup.RelayUpArguments(relayName, settings.OutputDevice));
                var state = await RunRelay(startup.Token, "status", "--name", relayName, "--show-token");
                engine = HostStartup.Engine(state, relayName);
            }
            startup.Token.ThrowIfCancellationRequested();
            Status.Title = remoteGateway ? "Connecting to cloud gateway..." : "Connecting session gateway...";
            var info = new ProcessStartInfo(NodePath) { WorkingDirectory = ProjectPath.Text, UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
            info.ArgumentList.Add(System.IO.Path.Combine(ProjectPath.Text, "bridge", remoteGateway ? "host-agent.mjs" : "server.mjs"));
            info.Environment["HOST_TOKEN"] = key;
            info.Environment["WEB_ORIGIN"] = settings.WebOrigin;
            info.Environment["PUBLIC_BRIDGE_URL"] = settings.PublicEndpoint;
            info.Environment["GATEWAY_URL"] = settings.PublicEndpoint;
            info.Environment["ENGINE_URL"] = engine.Url;
            info.Environment["ENGINE_TOKEN"] = engine.Token;
            if (remoteGateway)
                info.Environment["PAIRING_CODE"] = dashboardPairing;
            var agentSecret = Environment.GetEnvironmentVariable("TANDIVUE_AGENT_REGISTRATION_SECRET");
            if (!string.IsNullOrWhiteSpace(agentSecret))
                info.Environment["AGENT_REGISTRATION_SECRET"] = agentSecret.Trim();
            var tenantId = Environment.GetEnvironmentVariable("TANDIVUE_GATEWAY_TENANT_ID");
            if (!string.IsNullOrWhiteSpace(tenantId))
                info.Environment["GATEWAY_TENANT_ID"] = tenantId.Trim();
            bridge = Process.Start(info) ?? throw new Exception("Cannot start the session gateway.");
            bridgeOutput = HostStartup.ReadTail(bridge.StandardOutput);
            bridgeError = HostStartup.ReadTail(bridge.StandardError);
            await WaitForGateway(startup.Token);
            await Act("start", cancellation: startup.Token);
            timer.Start();
        }
        catch (Exception ex)
        {
            await Stop();
            if (ex is not OperationCanceledException) ShowError(ex);
        }
        finally { startup.Dispose(); startup = null; startingUp = false; UpdateStartButton(); }
    }

    async Task Act(string action, bool? control = null, bool? enabled = null, string? guestId = null, CancellationToken cancellation = default)
    {
        await commands.WaitAsync(cancellation);
        updating = true;
        try
        {
            object payload = action switch
            {
                "waitingRoom" => new { action, enabled },
                "admit" or "deny" or "kick" => new { action, guestId },
                _ => new { action, control }
            };
            using var response = await http.PostAsJsonAsync($"{GatewayHttp}/host", payload, cancellation);
            var text = await response.Content.ReadAsStringAsync(cancellation);
            if (!response.IsSuccessStatusCode) throw new InvalidOperationException(HostStartup.Failure(text, "", "The gateway could not complete this command."));
            using var document = JsonDocument.Parse(text);
            await Apply(document.RootElement);
        }
        finally { updating = false; commands.Release(); }
    }

    async Task Refresh()
    {
        if (!await commands.WaitAsync(0)) return;
        updating = true;
        Exception? failure = null;
        var monitored = bridge;
        try
        {
            if (bridge == null || bridge.HasExited) throw await GatewayFailure();
            await Apply(await http.GetFromJsonAsync<JsonElement>($"{GatewayHttp}/host"));
        }
        catch (Exception ex) { failure = ex; }
        finally { updating = false; commands.Release(); }
        if (failure != null && ReferenceEquals(monitored, bridge) && cleanup.CurrentCount != 0 && !closing && starting is not { IsCompleted: false })
        {
            await Stop();
            ShowError(failure);
        }
    }

    async Task Apply(JsonElement session)
    {
        if (session.GetProperty("id").ValueKind == JsonValueKind.Null)
        {
            CloseViewer();
            share = ""; hostAdmissionToken = ""; Link.Text = ""; Qr.Source = null; Qr.Visibility = Microsoft.UI.Xaml.Visibility.Collapsed; QrPlaceholder.Visibility = Microsoft.UI.Xaml.Visibility.Visible; guestCount = 0; lobbyCount = 0;
            UpdateStartButton();
            CopyLink.IsEnabled = false; OpenViewer.IsEnabled = false; JoinCall.IsEnabled = false; OpenBrowser.IsEnabled = false; EndSession.IsEnabled = false;
            Guests.ItemsSource = new[] { "Start sharing to see connected guests." };
            LobbyGuests.ItemsSource = Array.Empty<LobbyGuestItem>();
            LobbyCard.Visibility = Microsoft.UI.Xaml.Visibility.Collapsed;
            Control.IsOn = false; Control.IsEnabled = false; WaitingRoom.IsOn = false; WaitingRoom.IsEnabled = false; Pause.IsEnabled = false; Pause.Content = "Pause sharing";
            Status.Severity = InfoBarSeverity.Informational;
            Status.Title = "Not sharing"; Status.Message = "Start sharing to invite a guest.";
            return;
        }
        var newShare = session.GetProperty("link").GetString()!;
        var newHostAdmissionToken = session.TryGetProperty("hostAdmissionToken", out var hostAdmissionProperty)
            && hostAdmissionProperty.ValueKind == JsonValueKind.String
            ? hostAdmissionProperty.GetString() ?? ""
            : "";
        if (UsesCloudGateway() && dashboardPairing.Length > 0)
            UpdateDashboardPairingUi(dashboardPairing);
        if (newShare != share || newHostAdmissionToken != hostAdmissionToken)
        {
            share = newShare; hostAdmissionToken = newHostAdmissionToken; Link.Text = share;
            viewer?.Navigate(HostStartup.HostViewerLink(share, hostAdmissionToken), share);
            using var generator = new QRCodeGenerator();
            using var data = generator.CreateQrCode(share, QRCodeGenerator.ECCLevel.Q);
            using var code = new PngByteQRCode(data);
            using var stream = new InMemoryRandomAccessStream();
            using (var writer = new DataWriter(stream)) { writer.WriteBytes(code.GetGraphic(8)); await writer.StoreAsync(); writer.DetachStream(); }
            stream.Seek(0);
            var image = new BitmapImage(); await image.SetSourceAsync(stream); Qr.Source = image;
            Qr.Visibility = Microsoft.UI.Xaml.Visibility.Visible;
            QrPlaceholder.Visibility = Microsoft.UI.Xaml.Visibility.Collapsed;
        }
        UpdateStartButton();
        Control.IsEnabled = true; WaitingRoom.IsEnabled = true; Pause.IsEnabled = true; EndSession.IsEnabled = true;
        CopyLink.IsEnabled = true; OpenViewer.IsEnabled = hostAdmissionToken.Length > 0; JoinCall.IsEnabled = hostAdmissionToken.Length > 0; OpenBrowser.IsEnabled = true;
        Control.IsOn = session.GetProperty("control").GetBoolean();
        WaitingRoom.IsOn = session.TryGetProperty("waitingRoom", out var waitingProp) && waitingProp.ValueKind == JsonValueKind.True;
        bool paused = session.GetProperty("paused").GetBoolean();
        Pause.Content = paused ? "Resume sharing" : "Pause sharing";
        Status.Severity = InfoBarSeverity.Success;
        Status.Title = paused ? "Sharing paused" : "Sharing your desktop";
        var localOnly = HostStartup.IsLoopback(new Uri(activeEndpoint).Host);
        Status.Message = paused ? "Guests cannot see your screen." : localOnly ? "This link works only on this computer. Set an HTTPS public gateway URL for guests on other devices." : "Only people with your private link can join.";
        var lobby = session.TryGetProperty("lobby", out var lobbyProp) && lobbyProp.ValueKind == JsonValueKind.Array
            ? lobbyProp.EnumerateArray().Select(g => new LobbyGuestItem(g.GetProperty("id").GetString()!, g.GetProperty("name").GetString()!)).ToArray()
            : Array.Empty<LobbyGuestItem>();
        LobbyGuests.ItemsSource = lobby;
        LobbyCard.Visibility = lobby.Length > 0 ? Microsoft.UI.Xaml.Visibility.Visible : Microsoft.UI.Xaml.Visibility.Collapsed;
        if (lobby.Length > lobbyCount) tray.ShowBalloonTip(3000, "Tandivue", $"{lobby[^1].Name} is waiting for approval.", System.Windows.Forms.ToolTipIcon.Info);
        lobbyCount = lobby.Length;
        var viewers = session.GetProperty("viewers").EnumerateArray().Select(v => v.GetProperty("name").GetString() + (v.GetProperty("controlling").GetBoolean() ? " - Controlling" : " - Watching")).ToArray();
        Guests.ItemsSource = viewers.Length > 0 ? viewers : new[] { "Waiting for your first guest" };
        if (viewers.Length > guestCount) tray.ShowBalloonTip(3000, "Tandivue", "A guest joined your session.", System.Windows.Forms.ToolTipIcon.Info);
        guestCount = viewers.Length;
    }

    async Task Stop()
    {
        await cleanup.WaitAsync();
        try { await StopCore(); }
        finally { cleanup.Release(); }
    }

    async Task StopCore()
    {
        timer.Stop();
        Exception? failure = null;
        using var ending = new CancellationTokenSource(TimeSpan.FromSeconds(3));
        try { if (bridge is { HasExited: false }) await Act("end", cancellation: ending.Token); } catch { }
        if (bridge != null)
        {
            try
            {
                if (!bridge.HasExited) bridge.Kill(true);
                await bridge.WaitForExitAsync();
                if (bridgeOutput != null) await bridgeOutput;
                if (bridgeError != null) await bridgeError;
            }
            catch (InvalidOperationException) { }
            catch (Exception ex) { failure = ex; }
            finally { bridge.Dispose(); bridge = null; bridgeOutput = null; bridgeError = null; }
        }
        if (windowEngine != null)
        {
            try { await windowEngine.DisposeAsync(); }
            catch (Exception ex) { failure = ex; }
            finally { windowEngine = null; }
        }
        if (ownsEngine)
        {
            try { await RunRelay(CancellationToken.None, "down", "--name", relayName); ownsEngine = false; }
            catch (Exception ex) { failure = ex; }
        }
        CloseViewer();
        share = ""; hostAdmissionToken = ""; Link.Text = ""; Qr.Source = null; Qr.Visibility = Microsoft.UI.Xaml.Visibility.Collapsed; QrPlaceholder.Visibility = Microsoft.UI.Xaml.Visibility.Visible; guestCount = 0; lobbyCount = 0;
        UpdateStartButton();
        var wasUpdating = updating;
        updating = true;
        Control.IsOn = false; Control.IsEnabled = false; WaitingRoom.IsOn = false; WaitingRoom.IsEnabled = false; Pause.IsEnabled = false; EndSession.IsEnabled = false;
        CopyLink.IsEnabled = false; OpenViewer.IsEnabled = false; JoinCall.IsEnabled = false; OpenBrowser.IsEnabled = false; Pause.Content = "Pause sharing";
        updating = wasUpdating;
        LobbyGuests.ItemsSource = Array.Empty<LobbyGuestItem>();
        LobbyCard.Visibility = Microsoft.UI.Xaml.Visibility.Collapsed;
        Guests.ItemsSource = new[] { "Start sharing to see connected guests." };
        dashboardPairing = "";
        UpdateDashboardPairingUi();
        Status.Severity = InfoBarSeverity.Informational;
        Status.Title = "Not sharing"; Status.Message = "Your session has ended.";
        if (failure != null) ShowError(failure);
    }

    async Task<bool> SafeAction(string action, bool? control = null, bool? enabled = null, string? guestId = null)
    {
        if (bridge == null || starting is { IsCompleted: false } || closing) return false;
        try { await Act(action, control, enabled, guestId); return true; }
        catch (Exception ex) { ShowError(ex); return false; }
    }
    async Task EndSharing() { startup?.Cancel(); if (starting != null) await starting; await Stop(); }
    void ShowError(Exception ex) { Status.Severity = InfoBarSeverity.Error; Status.Title = "Connection needs attention"; Status.Message = ex.Message; }
    void Copy_Click(object sender, RoutedEventArgs e) { if (share.Length == 0) return; var data = new DataPackage(); data.SetText(share); Windows.ApplicationModel.DataTransfer.Clipboard.SetContent(data); }
    void CopyPairing_Click(object sender, RoutedEventArgs e)
    {
        if (dashboardPairing.Length == 0) return;
        var data = new DataPackage();
        data.SetText(dashboardPairing);
        Windows.ApplicationModel.DataTransfer.Clipboard.SetContent(data);
    }
    void OpenDashboard_Click(object sender, RoutedEventArgs e)
    {
        if (dashboardPairing.Length == 0) return;
        var url = $"{WebOrigin.Text.TrimEnd('/')}/?pair={Uri.EscapeDataString(dashboardPairing)}";
        Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
    }
    void OpenHostViewer(bool joinCall)
    {
        if (share.Length == 0 || hostAdmissionToken.Length == 0) return;
        if (viewer == null)
        {
            viewer = new ViewerWindow();
            viewer.Closed += Viewer_Closed;
        }
        viewer.Navigate(HostStartup.HostViewerLink(share, hostAdmissionToken, joinCall), share);
        viewer.Activate();
    }
    void Open_Click(object sender, RoutedEventArgs e) => OpenHostViewer(false);
    void JoinCall_Click(object sender, RoutedEventArgs e) => OpenHostViewer(true);
    void Viewer_Closed(object sender, WindowEventArgs args)
    {
        if (ReferenceEquals(sender, viewer)) viewer = null;
    }
    void CloseViewer()
    {
        var open = viewer;
        viewer = null;
        open?.Close();
    }
    void OpenBrowser_Click(object sender, RoutedEventArgs e) { if (share.Length > 0) Process.Start(new ProcessStartInfo(share) { UseShellExecute = true }); }
    async void Control_Toggled(object sender, RoutedEventArgs e)
    {
        if (updating) return;
        var desired = Control.IsOn;
        if (!await SafeAction("permission", desired))
        {
            var wasUpdating = updating;
            updating = true;
            Control.IsOn = !desired;
            updating = wasUpdating;
        }
    }
    async void WaitingRoom_Toggled(object sender, RoutedEventArgs e)
    {
        if (updating) return;
        var desired = WaitingRoom.IsOn;
        if (!await SafeAction("waitingRoom", enabled: desired))
        {
            var wasUpdating = updating;
            updating = true;
            WaitingRoom.IsOn = !desired;
            updating = wasUpdating;
        }
    }
    async void AdmitGuest_Click(object sender, RoutedEventArgs e)
    {
        if (sender is FrameworkElement { Tag: string id } && !string.IsNullOrEmpty(id))
            await SafeAction("admit", guestId: id);
    }
    async void DenyGuest_Click(object sender, RoutedEventArgs e)
    {
        if (sender is FrameworkElement { Tag: string id } && !string.IsNullOrEmpty(id))
            await SafeAction("deny", guestId: id);
    }
    async void Pause_Click(object sender, RoutedEventArgs e) => await SafeAction("pause");
    async void End_Click(object sender, RoutedEventArgs e) => await EndSharing();
}
