using System.Diagnostics;
using System.Security.Cryptography;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Runtime.InteropServices;
namespace ScreenShare.Host;

internal sealed record RelayResult(int ExitCode, string StandardOutput, string StandardError);
internal sealed record EngineConnection(string Url, string Token);
internal sealed record ConnectionSettings(string WebOrigin, string PublicEndpoint, string ProjectPath, string? OutputDevice = null);
internal sealed record CaptureDisplay(string? DeviceName, string Label);
internal static class HostStartup
{
    public static string HostViewerLink(string shareLink, string hostAdmissionToken, bool joinCall = false)
    {
        if (string.IsNullOrWhiteSpace(shareLink)) return "";
        if (!Uri.TryCreate(shareLink, UriKind.Absolute, out var uri) || string.IsNullOrEmpty(uri.Fragment))
            throw new InvalidOperationException("The session share link is incomplete.");
        if (string.IsNullOrWhiteSpace(hostAdmissionToken))
            throw new InvalidOperationException("The host session admission is not ready.");

        var fragment = uri.Fragment.TrimStart('#');
        var parameters = new[] {
            $"hostAdmission={Uri.EscapeDataString(hostAdmissionToken)}",
            joinCall ? "call=1" : ""
        }.Where(value => value.Length > 0);
        var hostFragment = fragment.Length > 0
            ? $"{fragment}&{string.Join("&", parameters)}"
            : string.Join("&", parameters);
        return $"{uri.GetLeftPart(UriPartial.Path)}#{hostFragment}";
    }
    const int DisplayDeviceAttachedToDesktop = 0x1;
    const int DisplayDevicePrimaryDevice = 0x4;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct DisplayDevice
    {
        public int Size;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceString;
        public int StateFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceId;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceKey;

        public DisplayDevice(int size)
        {
            Size = size;
            DeviceName = string.Empty;
            DeviceString = string.Empty;
            StateFlags = 0;
            DeviceId = string.Empty;
            DeviceKey = string.Empty;
        }
    }

    [DllImport("user32.dll", EntryPoint = "EnumDisplayDevicesW", CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool EnumDisplayDevices(string? device, uint deviceNumber, ref DisplayDevice displayDevice, uint flags);

    public static List<CaptureDisplay> CaptureDisplays()
    {
        var displays = new List<CaptureDisplay> { new(null, "Primary display (automatic)") };
        for (uint index = 0; ; index++)
        {
            var display = new DisplayDevice(Marshal.SizeOf<DisplayDevice>());
            if (!EnumDisplayDevices(null, index, ref display, 0)) break;
            if ((display.StateFlags & DisplayDeviceAttachedToDesktop) == 0 || string.IsNullOrWhiteSpace(display.DeviceName)) continue;
            var label = string.IsNullOrWhiteSpace(display.DeviceString) ? display.DeviceName : $"{display.DeviceString} ({display.DeviceName})";
            if ((display.StateFlags & DisplayDevicePrimaryDevice) != 0) label += " - Primary";
            displays.Add(new(display.DeviceName, label));
        }
        return displays;
    }

    public static string[] RelayUpArguments(string relayName, string? outputDevice)
    {
        var arguments = new List<string> { "up", "-d", "--yes", "--name", relayName, "--bind", "127.0.0.1", "--port", "8080" };
        if (!string.IsNullOrWhiteSpace(outputDevice))
        {
            arguments.Add("--output");
            arguments.Add(outputDevice);
        }
        return arguments.ToArray();
    }

    public static string Origin(string value, string name)
    {
        if (!Uri.TryCreate(value.Trim(), UriKind.Absolute, out var uri) ||
            (uri.Scheme != "http" && uri.Scheme != "https") || uri.UserInfo.Length != 0 ||
            uri.AbsolutePath != "/" || uri.Query.Length != 0 || uri.Fragment.Length != 0)
            throw new InvalidOperationException($"{name} must be an HTTP(S) origin without credentials, paths, queries, or fragments.");
        if (uri.Scheme == "http" && !IsLoopback(uri.Host))
            throw new InvalidOperationException($"{name} must use HTTPS outside localhost.");
        return uri.GetLeftPart(UriPartial.Authority).TrimEnd('/');
    }

    public static void RequireSeparateGateway(string webOrigin, string gateway)
    {
        if (string.Equals(webOrigin, gateway, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Public gateway URL must be the tunnel to this PC, not the web application address. The website serves the page only.");
    }

    public static bool IsLoopback(string host)
    {
        host = host.Trim('[', ']').TrimEnd('.');
        return host.Equals("localhost", StringComparison.OrdinalIgnoreCase) ||
            host.EndsWith(".localhost", StringComparison.OrdinalIgnoreCase) ||
            (IPAddress.TryParse(host, out var address) && IPAddress.IsLoopback(address));
    }

    public static void RequireFreePort(int port)
    {
        var listener = new TcpListener(IPAddress.Loopback, port);
        listener.Server.ExclusiveAddressUse = true;
        try { listener.Start(); }
        catch (SocketException error)
        {
            throw new InvalidOperationException($"Port {port} is already in use or unavailable. End the other host session or release this port before starting Tandivue.", error);
        }
        finally { listener.Stop(); }
    }

    public static EngineConnection Engine(RelayResult result, string name)
    {
        using var document = JsonDocument.Parse(result.StandardOutput);
        if (!document.RootElement.TryGetProperty("session", out var session) ||
            !session.TryGetProperty("name", out var sessionName) || sessionName.GetString() != name ||
            !session.TryGetProperty("running", out var running) || running.ValueKind != JsonValueKind.True ||
            !session.TryGetProperty("state", out var state) || state.GetString() != "ready")
            throw new InvalidOperationException("The desktop engine stopped before it was ready. No sharing session was created.");
        if (session.TryGetProperty("health", out var health))
            throw new InvalidOperationException(Failure(health.GetRawText(), "", "The desktop engine health check failed."));
        if (!session.TryGetProperty("capabilities", out var capabilities) || capabilities.ValueKind != JsonValueKind.Object)
            throw new InvalidOperationException("The desktop engine did not pass its capabilities check.");
        if (!session.TryGetProperty("localUrl", out var localUrl) || localUrl.GetString() != "http://127.0.0.1:8080")
            throw new InvalidOperationException("The desktop engine must listen on http://127.0.0.1:8080. Check the screen-relay configuration.");
        if (!session.TryGetProperty("token", out var token) || token.ValueKind != JsonValueKind.String ||
            !Regex.IsMatch(token.GetString()!, "^[a-fA-F0-9]{64}$"))
            throw new InvalidOperationException("The desktop engine did not provide its authentication token. Restart Tandivue; do not disable engine authentication.");
        return new EngineConnection(localUrl.GetString()!, token.GetString()!);
    }

    public static string Failure(string output, string error, string fallback)
    {
        var message = JsonMessage(error) ?? JsonMessage(output);
        if (string.IsNullOrWhiteSpace(message)) message = string.IsNullOrWhiteSpace(error) ? fallback : error.Trim();
        if (message.Contains("Desktop Duplication is unavailable", StringComparison.OrdinalIgnoreCase))
            message = "Windows Desktop Duplication is unavailable in this session. Unlock Windows and launch Tandivue from your signed-in desktop. If this persists, check the display adapter and driver. No sharing session was created.";
        else if (message.Contains("EADDRINUSE", StringComparison.OrdinalIgnoreCase))
            message = "Gateway port 8090 is already in use. End the other Tandivue session or release that port, then try again.";
        message = Regex.Replace(message, @"(?i)\b[a-f0-9]{64}\b", "[redacted]");
        message = Regex.Replace(message, @"(?i)(bearer\s+)\S+", "$1[redacted]");
        return message.Length > 2000 ? message[..2000] + "…" : message;
    }

    static string? JsonMessage(string text)
    {
        try
        {
            using var document = JsonDocument.Parse(text);
            var root = document.RootElement;
            if (root.ValueKind == JsonValueKind.Object && root.TryGetProperty("message", out var message) && message.ValueKind == JsonValueKind.String)
                return message.GetString();
            if (root.ValueKind == JsonValueKind.Object && root.TryGetProperty("error", out var error) && error.ValueKind == JsonValueKind.String)
                return error.GetString();
        }
        catch (JsonException) { }
        return null;
    }

    public static ConnectionSettings LoadSettings(string path, ConnectionSettings defaults)
    {
        try
        {
            var saved = JsonSerializer.Deserialize<ConnectionSettings>(File.ReadAllText(path));
            if (saved != null && !string.IsNullOrWhiteSpace(saved.WebOrigin) &&
                !string.IsNullOrWhiteSpace(saved.PublicEndpoint) && !string.IsNullOrWhiteSpace(saved.ProjectPath)) return saved;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException) { }
        return defaults;
    }

    public static string CreatePairingCode()
    {
        const string charset = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        Span<byte> bytes = stackalloc byte[8];
        RandomNumberGenerator.Fill(bytes);
        var chars = new char[9];
        for (var i = 0; i < 4; i++) chars[i] = charset[bytes[i] % charset.Length];
        chars[4] = '-';
        for (var i = 4; i < 8; i++) chars[i + 1] = charset[bytes[i] % charset.Length];
        return new string(chars);
    }

    public static void SaveSettings(string path, ConnectionSettings settings)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);
        var temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllText(temporary, JsonSerializer.Serialize(settings));
            File.Move(temporary, path, true);
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }

    public static async Task<RelayResult> Run(ProcessStartInfo info, CancellationToken cancellation, TimeSpan timeout)
    {
        cancellation.ThrowIfCancellationRequested();
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.RedirectStandardOutput = true;
        info.RedirectStandardError = true;
        using var process = Process.Start(info) ?? throw new InvalidOperationException("Cannot start the Node.js runtime.");
        var output = ReadTail(process.StandardOutput);
        var error = ReadTail(process.StandardError);
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(timeout);
        try { await process.WaitForExitAsync(deadline.Token); }
        catch (OperationCanceledException)
        {
            try { if (!process.HasExited) process.Kill(true); } catch (InvalidOperationException) { }
            await process.WaitForExitAsync();
            await Task.WhenAll(output, error);
            cancellation.ThrowIfCancellationRequested();
            throw new TimeoutException("The desktop process timed out. Check the engine setup and try again.");
        }
        return new RelayResult(process.ExitCode, await output, await error);
    }

    public static async Task<string> ReadTail(StreamReader reader)
    {
        var text = new StringBuilder();
        var buffer = new char[4096];
        int count;
        while ((count = await reader.ReadAsync(buffer)) != 0)
        {
            text.Append(buffer, 0, count);
            if (text.Length > 32768) text.Remove(0, text.Length - 32768);
        }
        return text.ToString();
    }
}
