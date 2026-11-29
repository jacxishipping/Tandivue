using System.Diagnostics;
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
Console.WriteLine($"Native checks: {passed} passed.");
