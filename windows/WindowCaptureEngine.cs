using System.Collections.Concurrent;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Net;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace ScreenShare.Host;

/// <summary>
/// Loopback nsl1 engine server for single-window sharing on Windows 11.
/// Captures a single HWND via PrintWindow(PW_RENDERFULLCONTENT), encodes Annex B H.264
/// via Media Foundation, serves /capabilities, /clipboard, and /stream?view=1|take=1
/// with bearer token auth, and guards remote input to unoccluded window bounds.
/// </summary>
internal sealed class WindowCaptureEngine : IAsyncDisposable
{
    const uint PwRenderFullContent = 0x00000002;
    const uint GaRootOwner = 3;
    const uint InputMouse = 0;
    const uint InputKeyboard = 1;
    const uint MouseEventMove = 0x0001;
    const uint MouseEventLeftDown = 0x0002;
    const uint MouseEventLeftUp = 0x0004;
    const uint MouseEventRightDown = 0x0008;
    const uint MouseEventRightUp = 0x0010;
    const uint MouseEventMiddleDown = 0x0020;
    const uint MouseEventMiddleUp = 0x0040;
    const uint MouseEventWheel = 0x0800;
    const uint MouseEventHWheel = 0x01000;
    const uint MouseEventAbsolute = 0x8000;
    const uint MouseEventVirtualDesk = 0x4000;
    const uint KeyEventKeyUp = 0x0002;
    const uint SrcCopy = 0x00CC0020;
    const int MaxWsMessageBytes = 64 * 1024;

    readonly nint targetHwnd;
    readonly HttpListener listener = new();
    readonly CancellationTokenSource cts = new();
    readonly ConcurrentDictionary<Guid, StreamClient> clients = new();
    readonly SemaphoreSlim inputGate = new(1, 1);
    readonly object controllerLock = new();
    readonly object clipboardLock = new();
    readonly BlockingCollection<Action> clipboardWork = new();
    readonly string token;
    readonly int port;

    Task? acceptLoop;
    Task? captureLoop;
    Thread? clipboardThread;
    Guid? controllerId;
    uint generation = 1;
    uint sequence;
    int forceKeyframe = 1;
    int currentWidth, currentHeight;

    public event Action? TargetWindowClosed;
    public string LocalUrl => $"http://127.0.0.1:{port}";
    public string Token => token;

    Guid? GetControllerId() { lock (controllerLock) return controllerId; }
    void SetControllerId(Guid? id) { lock (controllerLock) controllerId = id; }
    bool IsController(Guid id) { lock (controllerLock) return controllerId == id; }

    sealed class StreamClient(Guid id, WebSocket socket, bool takeControl)
    {
        public Guid Id { get; } = id;
        public WebSocket Socket { get; } = socket;
        public bool TakeControl { get; } = takeControl;
        public SemaphoreSlim SendLock { get; } = new(1, 1);
        public async Task SendBinaryAsync(byte[] payload, CancellationToken ct)
        {
            if (Socket.State != WebSocketState.Open) return;
            await SendLock.WaitAsync(ct);
            try
            {
                if (Socket.State == WebSocketState.Open)
                    await Socket.SendAsync(payload, WebSocketMessageType.Binary, true, ct);
            }
            catch { }
            finally { SendLock.Release(); }
        }
    }

    public WindowCaptureEngine(nint targetHwnd, int port = 8080)
    {
        if (targetHwnd == 0 || !IsWindow(targetHwnd))
            throw new InvalidOperationException("The selected window is no longer available. Refresh the list and try again.");
        this.targetHwnd = targetHwnd;
        this.port = port;
        token = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
    }

    public void Start()
    {
        listener.Prefixes.Add($"http://127.0.0.1:{port}/");
        listener.Start();
        acceptLoop = Task.Run(() => AcceptLoopAsync(cts.Token));
        captureLoop = Task.Run(() => CaptureLoopAsync(cts.Token));
    }

    bool AuthorizedHttp(HttpListenerRequest req)
    {
        var auth = req.Headers["Authorization"] ?? "";
        if (!auth.StartsWith("Bearer ", StringComparison.Ordinal)) return false;
        return FixedEqual(auth[7..], token);
    }

    bool AuthorizedWs(HttpListenerRequest req)
    {
        var raw = req.Headers["Sec-WebSocket-Protocol"] ?? "";
        var parts = raw.Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        if (!parts.Contains("nsl1", StringComparer.Ordinal)) return false;
        var bearer = parts.FirstOrDefault(p => p.StartsWith("bearer.", StringComparison.Ordinal));
        return bearer != null && FixedEqual(bearer[7..], token);
    }

    static bool FixedEqual(string a, string b)
    {
        var ba = Encoding.UTF8.GetBytes(a);
        var bb = Encoding.UTF8.GetBytes(b);
        return ba.Length == bb.Length && CryptographicOperations.FixedTimeEquals(ba, bb);
    }

    async Task AcceptLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            HttpListenerContext ctx;
            try { ctx = await listener.GetContextAsync().WaitAsync(ct); }
            catch { break; }
            _ = Task.Run(() => HandleContextAsync(ctx, ct), ct);
        }
    }

    async Task HandleContextAsync(HttpListenerContext ctx, CancellationToken ct)
    {
        var req = ctx.Request;
        var res = ctx.Response;
        res.Headers["Cache-Control"] = "no-store";
        var path = req.Url?.AbsolutePath ?? "/";

        try
        {
            if (req.IsWebSocketRequest && path == "/stream")
            {
                if (!AuthorizedWs(req))
                {
                    res.StatusCode = 403;
                    res.Close();
                    return;
                }
                var take = req.QueryString["take"] == "1";
                var wsCtx = await ctx.AcceptWebSocketAsync("nsl1");
                await HandleStreamClientAsync(wsCtx.WebSocket, take, ct);
                return;
            }

            if (!AuthorizedHttp(req))
            {
                await WriteJsonAsync(res, 401, new { error = "unauthorized" });
                return;
            }

            if (path == "/capabilities" && req.HttpMethod == "GET")
            {
                await WriteJsonAsync(res, 200, new { backend = "windows-window", mode = "window", max_input_batch = 256 });
                return;
            }

            if (path == "/clipboard")
            {
                if (req.HttpMethod == "GET")
                {
                    var text = await ReadClipboardTextStaAsync();
                    await WriteJsonAsync(res, 200, new { text });
                    return;
                }
                if (req.HttpMethod == "POST")
                {
                    using var ms = new MemoryStream();
                    await req.InputStream.CopyToAsync(ms, ct);
                    var bytes = ms.ToArray();
                    if (bytes.Length > 262144)
                    {
                        await WriteJsonAsync(res, 413, new { error = "too_large" });
                        return;
                    }
                    var text = Encoding.UTF8.GetString(bytes);
                    if (text.Contains('\0'))
                    {
                        await WriteJsonAsync(res, 400, new { error = "invalid_text" });
                        return;
                    }
                    await WriteClipboardTextStaAsync(text);
                    await WriteJsonAsync(res, 200, new { length = bytes.Length });
                    return;
                }
            }

            await WriteJsonAsync(res, 404, new { error = "not_found" });
        }
        catch
        {
            try { res.StatusCode = 500; res.Close(); } catch { }
        }
    }

    async Task HandleStreamClientAsync(WebSocket ws, bool take, CancellationToken ct)
    {
        var id = Guid.NewGuid();
        var client = new StreamClient(id, ws, take);

        if (take)
        {
            var prev = GetControllerId();
            SetControllerId(id);
            if (prev is Guid oldId && clients.TryRemove(oldId, out var oldClient))
            {
                try { await oldClient.Socket.CloseAsync((WebSocketCloseStatus)4001, "Control taken", CancellationToken.None); } catch { }
            }
        }

        clients[id] = client;
        Interlocked.Exchange(ref forceKeyframe, 1);

        if (take && currentWidth > 0 && currentHeight > 0)
        {
            await client.SendBinaryAsync(NslProtocol.EncodeControlReady(generation, (ushort)currentWidth, (ushort)currentHeight), ct);
        }

        var buffer = new byte[4096];
        using var message = new MemoryStream();
        var discardMessage = false;
        try
        {
            while (ws.State == WebSocketState.Open && !ct.IsCancellationRequested)
            {
                var result = await ws.ReceiveAsync(buffer, ct);
                if (result.MessageType == WebSocketMessageType.Close) break;
                if (result.MessageType != WebSocketMessageType.Binary)
                {
                    message.SetLength(0);
                    discardMessage = false;
                    continue;
                }
                if (discardMessage)
                {
                    if (result.EndOfMessage) discardMessage = false;
                    continue;
                }
                message.Write(buffer, 0, result.Count);
                if (message.Length > MaxWsMessageBytes)
                {
                    message.SetLength(0);
                    discardMessage = true;
                    continue;
                }
                if (!result.EndOfMessage) continue;
                var payload = message.GetBuffer();
                var payloadLength = (int)message.Length;
                message.SetLength(0);
                if (!take || !IsController(id)) continue;
                const int inputSize = NslProtocol.HeaderSize + NslProtocol.InputSize;
                for (var offset = 0; offset + inputSize <= payloadLength; offset += inputSize)
                {
                    if (TryParseInputAt(payload, offset, out var inputGen, out var input) && inputGen == generation)
                    {
                        await ApplyWindowInputAsync(input);
                    }
                }
            }
        }
        catch { }
        finally
        {
            clients.TryRemove(id, out _);
            if (IsController(id)) SetControllerId(null);
            if (ws.State == WebSocketState.Open)
            {
                try { await ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "Closed", CancellationToken.None); } catch { }
            }
            ws.Dispose();
        }
    }

    async Task CaptureLoopAsync(CancellationToken ct)
    {
        const int targetFps = 24;
        var frameIntervalMs = 1000 / targetFps;
        var sw = Stopwatch.StartNew();
        MfH264Encoder? encoder = null;
        Bitmap? bitmap = null;
        byte[] bgraScratch = Array.Empty<byte>();
        int framesSinceKey = 0;

        try
        {
            while (!ct.IsCancellationRequested)
            {
                var tickStart = sw.ElapsedMilliseconds;
                if (!IsWindow(targetHwnd))
                {
                    TargetWindowClosed?.Invoke();
                    break;
                }
                if (IsIconic(targetHwnd) || !GetWindowRect(targetHwnd, out var nativeRect))
                {
                    await Task.Delay(120, ct);
                    continue;
                }

                var rect = new WindowRect(nativeRect.Left, nativeRect.Top, nativeRect.Right, nativeRect.Bottom);
                if (rect.IsEmpty)
                {
                    await Task.Delay(120, ct);
                    continue;
                }

                var (w, h) = WindowCaptureLogic.AlignEvenDimensions(rect.Width, rect.Height);
                if (encoder == null || encoder.Width != w || encoder.Height != h)
                {
                    encoder?.Dispose();
                    bitmap?.Dispose();
                    encoder = new MfH264Encoder(w, h, targetFps);
                    bitmap = new Bitmap(w, h, PixelFormat.Format32bppArgb);
                    currentWidth = w;
                    currentHeight = h;
                    generation++;
                    sequence = 0;
                    framesSinceKey = 0;
                    Interlocked.Exchange(ref forceKeyframe, 1);

                    if (GetControllerId() is Guid cid && clients.TryGetValue(cid, out var ctrl))
                    {
                        await ctrl.SendBinaryAsync(NslProtocol.EncodeControlReady(generation, (ushort)w, (ushort)h), ct);
                    }
                }

                if (clients.IsEmpty)
                {
                    await Task.Delay(80, ct);
                    continue;
                }

                var captured = false;
                using (var g = Graphics.FromImage(bitmap!))
                {
                    var hdc = g.GetHdc();
                    try
                    {
                        captured = PrintWindow(targetHwnd, hdc, PwRenderFullContent);
                        if (!captured)
                        {
                            var windowDc = GetWindowDC(targetHwnd);
                            if (windowDc != 0)
                            {
                                try { captured = BitBlt(hdc, 0, 0, w, h, windowDc, 0, 0, SrcCopy); }
                                finally { _ = ReleaseDC(targetHwnd, windowDc); }
                            }
                        }
                    }
                    finally { g.ReleaseHdc(hdc); }
                }
                if (!captured)
                {
                    var remaining = frameIntervalMs - (int)(sw.ElapsedMilliseconds - tickStart);
                    if (remaining > 0) await Task.Delay(remaining, ct);
                    continue;
                }

                var needKey = Interlocked.Exchange(ref forceKeyframe, 0) != 0 || framesSinceKey >= targetFps * 2;
                (byte[] Data, bool Keyframe)? encoded = null;
                var bmpData = bitmap!.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                try
                {
                    var byteCount = Math.Abs(bmpData.Stride) * h;
                    if (bgraScratch.Length < byteCount) bgraScratch = new byte[byteCount];
                    Marshal.Copy(bmpData.Scan0, bgraScratch, 0, byteCount);
                    encoded = encoder.EncodeBgra(bgraScratch.AsSpan(0, byteCount), Math.Abs(bmpData.Stride), needKey);
                }
                finally { bitmap.UnlockBits(bmpData); }

                if (encoded is var (h264, isKey) && h264.Length > 0)
                {
                    if (isKey) framesSinceKey = 0; else framesSinceKey++;
                    sequence++;
                    var tsUs = (ulong)(sw.Elapsed.TotalMilliseconds * 1000.0);
                    var packet = NslProtocol.EncodeFrame(generation, sequence, isKey, (ushort)w, (ushort)h, tsUs, h264);
                    foreach (var client in clients.Values)
                    {
                        _ = client.SendBinaryAsync(packet, ct);
                    }
                }

                var elapsed = (int)(sw.ElapsedMilliseconds - tickStart);
                if (elapsed < frameIntervalMs) await Task.Delay(frameIntervalMs - elapsed, ct);
            }
        }
        catch (OperationCanceledException) { }
        finally
        {
            bitmap?.Dispose();
            encoder?.Dispose();
        }
    }

    async Task ApplyWindowInputAsync(ParsedInputEvent input)
    {
        if (!IsWindow(targetHwnd) || IsIconic(targetHwnd)) return;
        if (!GetWindowRect(targetHwnd, out var nr)) return;
        var rect = new WindowRect(nr.Left, nr.Top, nr.Right, nr.Bottom);
        var targetRoot = GetAncestor(targetHwnd, GaRootOwner);

        await inputGate.WaitAsync();
        try
        {
            if (input.InputType is NslProtocol.InputPointerMove or NslProtocol.InputButtonDown or NslProtocol.InputButtonUp or NslProtocol.InputWheel)
            {
                if (!WindowCaptureLogic.TryMapNormalizedToWindowScreen(rect, input.NormX, input.NormY, out var sx, out var sy)) return;
                var atPoint = WindowFromPoint(new NativePoint { X = sx, Y = sy });
                var pointRoot = atPoint != 0 ? GetAncestor(atPoint, GaRootOwner) : 0;
                if (!WindowCaptureLogic.IsPointOwnedByTarget(targetRoot, pointRoot)) return;

                if (input.InputType == NslProtocol.InputButtonDown) _ = SetForegroundWindow(targetHwnd);
                SendMouseInput(sx, sy, input);
                return;
            }

            if (input.InputType is NslProtocol.InputKeyDown or NslProtocol.InputKeyUp)
            {
                var fg = GetForegroundWindow();
                var fgRoot = fg != 0 ? GetAncestor(fg, GaRootOwner) : 0;
                if (!WindowCaptureLogic.IsPointOwnedByTarget(targetRoot, fgRoot)) return;
                var vk = WindowCaptureLogic.HidUsageToVirtualKey(input.KeyOrButton);
                if (vk == 0) return;
                SendKeyInput(vk, input.InputType == NslProtocol.InputKeyUp);
            }
        }
        finally { inputGate.Release(); }
    }

    static bool TryParseInputAt(byte[] payload, int offset, out uint generation, out ParsedInputEvent input) =>
        NslProtocol.TryParseInput(payload.AsSpan(offset, NslProtocol.HeaderSize + NslProtocol.InputSize), out generation, out input);

    static void SendMouseInput(int screenX, int screenY, ParsedInputEvent input)
    {
        var vLeft = GetSystemMetrics(76);
        var vTop = GetSystemMetrics(77);
        var vWidth = Math.Max(1, GetSystemMetrics(78));
        var vHeight = Math.Max(1, GetSystemMetrics(79));
        var absX = (int)Math.Round(((screenX - vLeft) * 65535.0) / Math.Max(1, vWidth - 1));
        var absY = (int)Math.Round(((screenY - vTop) * 65535.0) / Math.Max(1, vHeight - 1));

        uint flags = MouseEventAbsolute | MouseEventVirtualDesk | MouseEventMove;
        uint mouseData = 0;
        if (input.InputType == NslProtocol.InputButtonDown)
            flags |= input.KeyOrButton == 2 ? MouseEventMiddleDown : input.KeyOrButton == 3 ? MouseEventRightDown : MouseEventLeftDown;
        else if (input.InputType == NslProtocol.InputButtonUp)
            flags |= input.KeyOrButton == 2 ? MouseEventMiddleUp : input.KeyOrButton == 3 ? MouseEventRightUp : MouseEventLeftUp;
        else if (input.InputType == NslProtocol.InputWheel)
        {
            flags |= input.KeyOrButton == 1 ? MouseEventHWheel : MouseEventWheel;
            mouseData = unchecked((uint)input.DeltaOrCodepoint);
        }

        var item = new NativeInput
        {
            type = InputMouse,
            u = new InputUnion { mi = new MouseInput { dx = absX, dy = absY, mouseData = mouseData, dwFlags = flags } }
        };
        _ = SendInput(1, new[] { item }, Marshal.SizeOf<NativeInput>());
    }

    static void SendKeyInput(ushort vk, bool keyUp)
    {
        var item = new NativeInput
        {
            type = InputKeyboard,
            u = new InputUnion { ki = new KeybdInput { wVk = vk, dwFlags = keyUp ? KeyEventKeyUp : 0 } }
        };
        _ = SendInput(1, new[] { item }, Marshal.SizeOf<NativeInput>());
    }

    void EnsureClipboardThread()
    {
        lock (clipboardLock)
        {
            if (clipboardThread != null) return;
            var thread = new Thread(() =>
            {
                foreach (var work in clipboardWork.GetConsumingEnumerable())
                {
                    try { work(); } catch { }
                }
            }) { IsBackground = true };
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
            clipboardThread = thread;
        }
    }

    Task<T> RunOnClipboardThreadAsync<T>(Func<T> action)
    {
        var tcs = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        try
        {
            EnsureClipboardThread();
            clipboardWork.Add(() =>
            {
                try { tcs.TrySetResult(action()); }
                catch (Exception ex) { tcs.TrySetException(ex); }
            });
        }
        catch (Exception ex) { tcs.TrySetException(ex); }
        return tcs.Task;
    }

    Task<string> ReadClipboardTextStaAsync() =>
        RunOnClipboardThreadAsync(() =>
            System.Windows.Forms.Clipboard.ContainsText() ? System.Windows.Forms.Clipboard.GetText() : "");

    async Task WriteClipboardTextStaAsync(string text) =>
        await RunOnClipboardThreadAsync(() =>
        {
            if (string.IsNullOrEmpty(text)) System.Windows.Forms.Clipboard.Clear();
            else System.Windows.Forms.Clipboard.SetText(text);
            return true;
        });

    static async Task WriteJsonAsync(HttpListenerResponse res, int status, object payload)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(payload);
        res.StatusCode = status;
        res.ContentType = "application/json";
        res.ContentLength64 = bytes.Length;
        await res.OutputStream.WriteAsync(bytes);
        res.Close();
    }

    public async ValueTask DisposeAsync()
    {
        cts.Cancel();
        try { listener.Stop(); } catch { }
        try { listener.Close(); } catch { }
        foreach (var client in clients.Values)
        {
            try { await client.Socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "Engine stopped", CancellationToken.None); } catch { }
            client.Socket.Dispose();
        }
        clients.Clear();
        if (captureLoop != null) { try { await captureLoop; } catch { } }
        if (acceptLoop != null) { try { await acceptLoop; } catch { } }
        clipboardWork.CompleteAdding();
        clipboardThread?.Join(1000);
        cts.Dispose();
    }

    [StructLayout(LayoutKind.Sequential)] struct NativeRect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct NativePoint { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct NativeInput { public uint type; public InputUnion u; }
    [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MouseInput mi; [FieldOffset(0)] public KeybdInput ki; }
    [StructLayout(LayoutKind.Sequential)] struct MouseInput { public int dx, dy; public uint mouseData, dwFlags, time; public nint dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] struct KeybdInput { public ushort wVk, wScan; public uint dwFlags, time; public nint dwExtraInfo; }

    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] static extern bool IsWindow(nint hwnd);
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] static extern bool IsIconic(nint hwnd);
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] static extern bool GetWindowRect(nint hwnd, out NativeRect rect);
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] static extern bool PrintWindow(nint hwnd, nint hdcBlt, uint flags);
    [DllImport("user32.dll")] static extern nint GetWindowDC(nint hwnd);
    [DllImport("user32.dll")] static extern int ReleaseDC(nint hwnd, nint hdc);
    [DllImport("gdi32.dll")] [return: MarshalAs(UnmanagedType.Bool)] static extern bool BitBlt(nint hdcDest, int x, int y, int width, int height, nint hdcSrc, int srcX, int srcY, uint rop);
    [DllImport("user32.dll")] static extern nint WindowFromPoint(NativePoint point);
    [DllImport("user32.dll")] static extern nint GetAncestor(nint hwnd, uint flags);
    [DllImport("user32.dll")] static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] static extern bool SetForegroundWindow(nint hwnd);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern uint SendInput(uint nInputs, NativeInput[] pInputs, int cbSize);
}
