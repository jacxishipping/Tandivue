using System.Diagnostics;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.Web.WebView2.Core;

namespace ScreenShare.Host;

public sealed partial class ViewerWindow : Window
{
    readonly string profileFolder = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "Tandivue",
        "viewer-profile");
    string? pendingUrl;
    string trustedOrigin = "";
    bool initialized;

    public ViewerWindow()
    {
        InitializeComponent();
        Title = "Tandivue viewer";
        AppWindow.Resize(new Windows.Graphics.SizeInt32(1280, 900));
        Viewer.Loaded += Viewer_Loaded;
        Viewer.NavigationStarting += Viewer_NavigationStarting;
        Viewer.NavigationCompleted += Viewer_NavigationCompleted;
        Closed += ViewerWindow_Closed;
    }

    public string CurrentUrl { get; private set; } = "";
    public string BrowserUrl { get; private set; } = "";

    public void Navigate(string url, string? browserUrl = null)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri)) return;
        CurrentUrl = url;
        BrowserUrl = browserUrl ?? url;
        trustedOrigin = uri.GetLeftPart(UriPartial.Authority);
        ViewerHost.Text = trustedOrigin;
        OpenInBrowser.IsEnabled = true;
        ReloadViewer.IsEnabled = true;
        ViewerStatus.IsOpen = false;
        if (!initialized)
        {
            pendingUrl = url;
            return;
        }
        Loading.IsActive = true;
        Viewer.Source = uri;
    }

    public void Clear()
    {
        pendingUrl = null;
        CurrentUrl = "";
        BrowserUrl = "";
        trustedOrigin = "";
        ViewerHost.Text = "";
        OpenInBrowser.IsEnabled = false;
        ReloadViewer.IsEnabled = false;
        Loading.IsActive = false;
        ViewerStatus.IsOpen = false;
        if (initialized) Viewer.Source = new Uri("about:blank");
    }

    async void Viewer_Loaded(object sender, RoutedEventArgs e)
    {
        Viewer.Loaded -= Viewer_Loaded;
        await InitializeViewer();
    }

    async Task InitializeViewer()
    {
        Exception? failure = null;
        try
        {
            Directory.CreateDirectory(profileFolder);
            var environment = await CoreWebView2Environment.CreateWithOptionsAsync(
                null,
                profileFolder,
                new CoreWebView2EnvironmentOptions());
            var options = environment.CreateCoreWebView2ControllerOptions();
            options.IsInPrivateModeEnabled = true;
            await Viewer.EnsureCoreWebView2Async(environment, options);
        }
        catch (Exception ex) { failure = ex; }
        if (Viewer.CoreWebView2 == null)
        {
            try
            {
                await Viewer.EnsureCoreWebView2Async();
                failure = null;
            }
            catch (Exception ex) { failure ??= ex; }
        }
        if (Viewer.CoreWebView2 == null)
        {
            ShowError(failure ?? new InvalidOperationException("The embedded viewer could not start."));
            return;
        }
        ConfigureCore();
    }

    void ConfigureCore()
    {
        var core = Viewer.CoreWebView2;
        if (core == null) return;
        initialized = true;
        core.Settings.IsPasswordAutosaveEnabled = false;
        core.Settings.IsGeneralAutofillEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.AreDevToolsEnabled = false;
        core.PermissionRequested += Core_PermissionRequested;
        core.ScreenCaptureStarting += Core_ScreenCaptureStarting;
        core.NewWindowRequested += Core_NewWindowRequested;
        core.ProcessFailed += Core_ProcessFailed;
        if (pendingUrl is { Length: > 0 } url)
        {
            pendingUrl = null;
            Loading.IsActive = true;
            Viewer.Source = new Uri(url);
        }
    }

    void Core_PermissionRequested(object? sender, CoreWebView2PermissionRequestedEventArgs e)
    {
        var allowed = IsTrustedOrigin(e.Uri) && e.PermissionKind is
            CoreWebView2PermissionKind.Camera or
            CoreWebView2PermissionKind.Microphone or
            CoreWebView2PermissionKind.ClipboardRead or
            CoreWebView2PermissionKind.Autoplay or
            CoreWebView2PermissionKind.FileReadWrite or
            CoreWebView2PermissionKind.MultipleAutomaticDownloads;
        e.State = allowed ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
        e.SavesInProfile = false;
        e.Handled = true;
    }

    void Core_ScreenCaptureStarting(object? sender, CoreWebView2ScreenCaptureStartingEventArgs e)
    {
        // getDisplayMedia() (screen/window/tab sharing, including system audio) is only
        // offered to the share page itself. The default WebView2 picker stays in place
        // for trusted content; anything else is cancelled without showing any UI.
        if (!IsTrustedOrigin(e.OriginalSourceFrameInfo?.Source)) e.Cancel = true;
    }

    void Core_NewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        e.Handled = true;
        if (Uri.TryCreate(e.Uri, UriKind.Absolute, out var uri) && uri.Scheme is "http" or "https")
            Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
    }

    void Core_ProcessFailed(object? sender, CoreWebView2ProcessFailedEventArgs e)
    {
        if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited)
            ShowError(new InvalidOperationException("The embedded viewer stopped. Close and reopen the viewer."));
    }

    bool IsTrustedOrigin(string? url) =>
        trustedOrigin.Length > 0 &&
        Uri.TryCreate(url, UriKind.Absolute, out var uri) &&
        string.Equals(uri.GetLeftPart(UriPartial.Authority), trustedOrigin, StringComparison.OrdinalIgnoreCase);

    void Viewer_NavigationStarting(WebView2 sender, CoreWebView2NavigationStartingEventArgs args)
    {
        Loading.IsActive = true;
        ViewerStatus.IsOpen = false;
    }

    void Viewer_NavigationCompleted(WebView2 sender, CoreWebView2NavigationCompletedEventArgs args)
    {
        Loading.IsActive = false;
        if (args.IsSuccess) return;
        ViewerStatus.Severity = InfoBarSeverity.Warning;
        ViewerStatus.Title = "The viewer could not load";
        ViewerStatus.Message = args.WebErrorStatus.ToString();
        ViewerStatus.IsOpen = true;
    }

    void ViewerWindow_Closed(object sender, WindowEventArgs args)
    {
        try { Viewer.Close(); } catch { }
    }

    void Reload_Click(object sender, RoutedEventArgs e)
    {
        if (initialized) Viewer.Reload();
    }

    void OpenInBrowser_Click(object sender, RoutedEventArgs e)
    {
        if (BrowserUrl.Length == 0) return;
        Process.Start(new ProcessStartInfo(BrowserUrl) { UseShellExecute = true });
    }

    void ShowError(Exception ex)
    {
        Loading.IsActive = false;
        ViewerStatus.Severity = InfoBarSeverity.Error;
        ViewerStatus.Title = "Viewer unavailable";
        ViewerStatus.Message = ex.Message;
        ViewerStatus.IsOpen = true;
    }
}
