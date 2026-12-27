using System.Diagnostics;
using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using ScreenShare.Host;

int passed = 0;
void Check(bool condition, string name)
{
    if (!condition) throw new Exception("FAILED: " + name);
    passed++;
    Console.WriteLine("PASS " + name);
}
void Reject(Action action, string name)
{
    try { action(); }
    catch (InvalidOperationException) { Check(true, name); return; }
    throw new Exception("FAILED: " + name);
}
foreach (var origin in new[] { "http://localhost:8090", "http://127.0.0.1:8090", "http://[::1]:8090", "http://relay.localhost", "https://tandivue.vercel.app" })
    Check(HostStartup.Origin(origin + "/", "Test") == origin, "valid origin " + origin);
foreach (var origin in new[] { "invalid", "http://remote.example", "https://user:password@example.com", "https://example.com/path", "https://example.com?query=1", "https://example.com/#secret", "file:///tmp" })
    Reject(() => HostStartup.Origin(origin, "Test"), "reject origin " + origin);
Reject(() => HostStartup.RequireSeparateGateway("https://tandivue.vercel.app", "https://tandivue.vercel.app"), "reject gateway matching the website");
HostStartup.RequireSeparateGateway("https://tandivue.vercel.app", "https://tunnel.example");
Check(true, "accept distinct gateway");
var publicShare = "https://tandivue.example/s/session-1#endpoint=https%3A%2F%2Fstreaming.example&token=share-token";
var hostViewer = HostStartup.HostViewerLink(publicShare, "host-admission", true);
Check(hostViewer.StartsWith(publicShare + "&hostAdmission=", StringComparison.Ordinal), "append host admission without changing the share fragment");
Check(hostViewer.EndsWith("&call=1", StringComparison.Ordinal), "request call auto-join in host viewer");
Check(!publicShare.Contains("hostAdmission", StringComparison.Ordinal), "keep host admission out of the public share link");
Reject(() => HostStartup.HostViewerLink("https://tandivue.example/s/session-1", "host-admission"), "reject incomplete host viewer link");
var token = new string('a', 64);
string Session(object session) => JsonSerializer.Serialize(new { session });
var valid = new { name = "test", running = true, state = "ready", localUrl = "http://127.0.0.1:8080", token, capabilities = new { backend = "windows" } };
var connection = HostStartup.Engine(new(0, Session(valid), ""), "test");
Check(connection.Token == token && connection.Url == valid.localUrl, "forward engine authentication");
Check(HostStartup.CaptureDisplays().First().DeviceName == null, "include automatic primary display choice");
var automaticArguments = HostStartup.RelayUpArguments("tandivue-test", null);
Check(!automaticArguments.Contains("--output"), "keep automatic display selection");
var selectedArguments = HostStartup.RelayUpArguments("tandivue-test", @"\\.\DISPLAY2");
Check(selectedArguments[^2] == "--output" && selectedArguments[^1] == @"\\.\DISPLAY2", "pass selected display to screen relay");
Reject(() => HostStartup.Engine(new(0, Session(valid with { name = "other" }), ""), "test"), "reject wrong engine session");
Reject(() => HostStartup.Engine(new(0, Session(valid with { running = false }), ""), "test"), "reject stopped engine");
Reject(() => HostStartup.Engine(new(0, Session(valid with { token = "" }), ""), "test"), "reject missing token");
Reject(() => HostStartup.Engine(new(0, Session(valid with { localUrl = "https://remote.example" }), ""), "test"), "reject remote engine");
var unhealthy = new { valid.name, valid.running, valid.state, valid.localUrl, valid.token, valid.capabilities, health = new { message = "Engine offline" } };
Reject(() => HostStartup.Engine(new(0, Session(unhealthy), ""), "test"), "reject unhealthy engine");
Check(HostStartup.Failure("", "{\"message\":\"Desktop Duplication is unavailable\"}", "failed").Contains("signed-in desktop"), "actionable capture failure");
Check(HostStartup.Failure("", "listen EADDRINUSE 8090", "failed").Contains("8090"), "actionable port failure");
Check(!HostStartup.Failure("", "Error " + token, "failed").Contains(token), "redact tokens");
Check(HostStartup.Failure("{\"message\":\"stdout error\"}", "", "failed") == "stdout error", "parse stdout failure");
Check(HostStartup.Failure("", "{\"error\":\"stderr error\"}", "failed") == "stderr error", "parse stderr failure");
Check(HostStartup.Failure("", "Bearer private-value", "failed") == "Bearer [redacted]", "redact bearer credentials");
var listener = new TcpListener(IPAddress.Loopback, 0);
listener.Start();
var occupied = ((IPEndPoint)listener.LocalEndpoint).Port;
Reject(() => HostStartup.RequireFreePort(occupied), "reject occupied port");
listener.Stop();
Check(true, "accept free port after closing listener");
var folder = Path.Combine(Path.GetTempPath(), "tandivue-native-checks-" + Guid.NewGuid().ToString("N"));
var settingsPath = Path.Combine(folder, "connection.json");
var settings = new ConnectionSettings("https://tandivue.vercel.app", "https://gateway.example", "C:\\Tandivue");
Check(HostStartup.LoadSettings(settingsPath, settings) == settings, "missing settings use defaults");
HostStartup.SaveSettings(settingsPath, settings);
Check(HostStartup.LoadSettings(settingsPath, settings with { ProjectPath = "other" }) == settings, "persist connection settings");
var selectedSettings = settings with { OutputDevice = @"\\.\DISPLAY2" };
HostStartup.SaveSettings(settingsPath, selectedSettings);
Check(HostStartup.LoadSettings(settingsPath, settings) == selectedSettings, "persist selected display");
Check(!File.ReadAllText(settingsPath).Contains(token), "settings exclude credentials");
File.WriteAllText(settingsPath, "not json");
Check(HostStartup.LoadSettings(settingsPath, settings) == settings, "corrupt settings recover");
File.Delete(settingsPath);
Directory.Delete(folder);
if (args.Length != 1)
{
    Console.Error.WriteLine(
        $"Error: expected exactly 1 argument (the Node.js executable path) but received {args.Length}." +
        Environment.NewLine +
        "Invoke the native test runner as:" +
        Environment.NewLine +
        "  $nodeExe = (Get-Command node -CommandType Application).Source" +
        Environment.NewLine +
        "  dotnet run --project tests/native/NativeChecks.csproj -c Release -- \"$nodeExe\"" +
        Environment.NewLine +
        "Note: $nodeExe must be resolved and forwarded in the same step as the dotnet run invocation.");
    Environment.Exit(1);
}
ProcessStartInfo Child(string script)
{
    var info = new ProcessStartInfo(args[0]);
    info.ArgumentList.Add("-e");
    info.ArgumentList.Add(script);
    return info;
}
var output = await HostStartup.Run(Child("console.log('output');console.error('diagnostic');process.exitCode=7"), CancellationToken.None, TimeSpan.FromSeconds(5));
Check(output.ExitCode == 7 && output.StandardOutput.Trim() == "output" && output.StandardError.Trim() == "diagnostic", "capture both process streams and exit code");
var large = await HostStartup.Run(Child("process.stdout.write('x'.repeat(100000)+'END')"), CancellationToken.None, TimeSpan.FromSeconds(5));
Check(large.StandardOutput.Length == 32768 && large.StandardOutput.EndsWith("END"), "bound process output without deadlock");
try
{
    await HostStartup.Run(Child("setInterval(()=>{},1000)"), CancellationToken.None, TimeSpan.FromSeconds(2));
    throw new Exception("FAILED: process deadline");
}
catch (TimeoutException) { Check(true, "process deadline terminates child"); }
using var canceled = new CancellationTokenSource(TimeSpan.FromSeconds(2));
try
{
    await HostStartup.Run(Child("setInterval(()=>{},1000)"), canceled.Token, TimeSpan.FromSeconds(10));
    throw new Exception("FAILED: process cancellation");
}
catch (OperationCanceledException) { Check(true, "process cancellation terminates child"); }

// Phase 6: Single-window capture logic, nsl1 protocol framing, and Media Foundation H.264 check
var aligned = WindowCaptureLogic.AlignEvenDimensions(1281, 723);
Check(aligned == (1280, 722), "align window capture dimensions to even numbers");
Check(WindowCaptureLogic.TryMapNormalizedToWindowScreen(new WindowRect(100, 200, 500, 400), 0, 0, out var mx0, out var my0) && mx0 == 100 && my0 == 200, "map normalized origin to window top-left");
Check(WindowCaptureLogic.TryMapNormalizedToWindowScreen(new WindowRect(100, 200, 500, 400), 65535, 65535, out var mx1, out var my1) && mx1 == 499 && my1 == 399, "clamp normalized max strictly inside window bounds");
Check(!WindowCaptureLogic.TryMapNormalizedToWindowScreen(new WindowRect(100, 200, 100, 400), 32768, 32768, out _, out _), "reject empty window rect for input mapping");
Check(WindowCaptureLogic.IsPointOwnedByTarget(0x1234, 0x1234) && !WindowCaptureLogic.IsPointOwnedByTarget(0x1234, 0x5678) && !WindowCaptureLogic.IsPointOwnedByTarget(0, 0), "enforce target window ownership to prevent occluded click-jacking");
Check(WindowCaptureLogic.ShouldIncludeWindow(true, false, false, false, 100, 200, "Editor", new WindowRect(0, 0, 800, 600)), "include visible normal window");
Check(!WindowCaptureLogic.ShouldIncludeWindow(true, true, false, false, 100, 200, "Minimized", new WindowRect(0, 0, 800, 600)), "exclude minimized window");
Check(!WindowCaptureLogic.ShouldIncludeWindow(true, false, true, false, 100, 200, "Cloaked", new WindowRect(0, 0, 800, 600)), "exclude DWM cloaked window");
Check(!WindowCaptureLogic.ShouldIncludeWindow(true, false, false, true, 100, 200, "Overlay", new WindowRect(0, 0, 800, 600)), "exclude tool window");
Check(!WindowCaptureLogic.ShouldIncludeWindow(true, false, false, false, 200, 200, "Tandivue", new WindowRect(0, 0, 800, 600)), "exclude own process window");
Check(WindowCaptureLogic.HidUsageToVirtualKey(4) == 0x41 && WindowCaptureLogic.HidUsageToVirtualKey(40) == 0x0D && WindowCaptureLogic.HidUsageToVirtualKey(224) == 0xA2, "map HID key usages to Windows virtual keys");

var readyMsg = NslProtocol.EncodeControlReady(2, 1280, 720);
Check(readyMsg.Length == 24 && BinaryPrimitives.ReadUInt32BigEndian(readyMsg) == NslProtocol.Magic && readyMsg[5] == NslProtocol.MsgControlReady && BinaryPrimitives.ReadUInt16BigEndian(readyMsg.AsSpan(20, 2)) == 1280, "encode nsl1 controlReady message");
var fakeSps = new byte[] { 0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0xE0, 0x1E };
Check(NslProtocol.ContainsSpsNal(fakeSps), "detect Annex B H.264 SPS NAL unit");
var frameMsg = NslProtocol.EncodeFrame(2, 1, true, 1280, 720, 123456UL, fakeSps);
Check(frameMsg.Length == 32 + fakeSps.Length && frameMsg[5] == NslProtocol.MsgFrame && BinaryPrimitives.ReadUInt16BigEndian(frameMsg.AsSpan(6, 2)) == 1, "encode nsl1 H.264 keyframe message");

var inputPacket = new byte[NslProtocol.HeaderSize + NslProtocol.InputSize];
BinaryPrimitives.WriteUInt32BigEndian(inputPacket.AsSpan(0, 4), NslProtocol.Magic);
inputPacket[4] = NslProtocol.Version;
inputPacket[5] = NslProtocol.MsgInput;
BinaryPrimitives.WriteUInt32BigEndian(inputPacket.AsSpan(8, 4), 3);
BinaryPrimitives.WriteUInt32BigEndian(inputPacket.AsSpan(16, 4), NslProtocol.InputSize);
inputPacket[20] = NslProtocol.InputButtonDown;
BinaryPrimitives.WriteUInt16BigEndian(inputPacket.AsSpan(22, 2), 1);
BinaryPrimitives.WriteUInt16BigEndian(inputPacket.AsSpan(28, 2), 32768);
BinaryPrimitives.WriteUInt16BigEndian(inputPacket.AsSpan(30, 2), 16384);
Check(NslProtocol.TryParseInput(inputPacket, out var parsedGen, out var parsedInput) && parsedGen == 3 && parsedInput.InputType == NslProtocol.InputButtonDown && parsedInput.KeyOrButton == 1 && parsedInput.NormX == 32768, "parse nsl1 binary input event");

if (OperatingSystem.IsWindows())
{
    var targets = WindowCaptureLogic.EnumerateCapturableTargets(Environment.ProcessId);
    Check(targets.Count >= 1 && targets[0].Kind == "display", "enumerate display and window capture targets");
    using var encoder = new MfH264Encoder(128, 96, 24, 500_000);
    var bgra = new byte[128 * 96 * 4];
    for (int i = 0; i < bgra.Length; i += 4) { bgra[i] = 40; bgra[i + 1] = 180; bgra[i + 2] = 90; bgra[i + 3] = 255; }
    (byte[] Data, bool Keyframe)? encoded = null;
    for (int frame = 0; frame < 10 && encoded == null; frame++)
    {
        encoded = encoder.EncodeBgra(bgra, 128 * 4, frame == 0);
    }
    Check(encoded != null && encoded.Value.Data.Length > 16 && NslProtocol.ContainsSpsNal(encoded.Value.Data), "encode real Annex B H.264 keyframe via Windows Media Foundation");
}

Console.WriteLine($"Native checks: {passed} passed.");
