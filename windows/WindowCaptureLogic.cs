using System.Buffers.Binary;
using System.Runtime.InteropServices;
using System.Text;

namespace ScreenShare.Host;

internal sealed record CaptureTarget(string Kind, string? DeviceName, long WindowHandle, string Label)
{
    public bool IsWindow => Kind == "window" && WindowHandle != 0;
}

internal readonly record struct WindowRect(int Left, int Top, int Right, int Bottom)
{
    public int Width => Math.Max(0, Right - Left);
    public int Height => Math.Max(0, Bottom - Top);
    public bool IsEmpty => Width <= 0 || Height <= 0;
}

internal readonly record struct ParsedInputEvent(
    byte InputType,
    ushort KeyOrButton,
    int DeltaOrCodepoint,
    ushort NormX,
    ushort NormY,
    ushort Buttons,
    ushort Modifiers);

internal static class NslProtocol
{
    public const uint Magic = 1314081841; // "NSL1"
    public const byte Version = 1;
    public const int HeaderSize = 20;
    public const int InputSize = 16;

    public const byte MsgFrame = 1;
    public const byte MsgAck = 2;
    public const byte MsgInput = 3;
    public const byte MsgControlReady = 4;

    public const byte InputKeyDown = 1;
    public const byte InputKeyUp = 2;
    public const byte InputPointerMove = 3;
    public const byte InputButtonDown = 4;
    public const byte InputButtonUp = 5;
    public const byte InputWheel = 6;
    public const byte InputReleaseAll = 7;
    public const byte InputText = 8;

    public static byte[] EncodeControlReady(uint generation, ushort width, ushort height)
    {
        var buffer = new byte[HeaderSize + 4];
        WriteHeader(buffer, MsgControlReady, 0, generation, 0, 4);
        BinaryPrimitives.WriteUInt16BigEndian(buffer.AsSpan(20, 2), width);
        BinaryPrimitives.WriteUInt16BigEndian(buffer.AsSpan(22, 2), height);
        return buffer;
    }

    public static byte[] EncodeFrame(uint generation, uint sequence, bool keyframe, ushort width, ushort height, ulong timestampUs, ReadOnlySpan<byte> h264Data)
    {
        var payloadSize = (uint)(12 + h264Data.Length);
        var buffer = new byte[HeaderSize + payloadSize];
        WriteHeader(buffer, MsgFrame, (ushort)(keyframe ? 1 : 0), generation, sequence, payloadSize);
        BinaryPrimitives.WriteUInt16BigEndian(buffer.AsSpan(20, 2), width);
        BinaryPrimitives.WriteUInt16BigEndian(buffer.AsSpan(22, 2), height);
        BinaryPrimitives.WriteUInt64BigEndian(buffer.AsSpan(24, 8), timestampUs);
        h264Data.CopyTo(buffer.AsSpan(32));
        return buffer;
    }

    public static bool TryParseInput(ReadOnlySpan<byte> data, out uint generation, out ParsedInputEvent input)
    {
        generation = 0;
        input = default;
        if (data.Length != HeaderSize + InputSize) return false;
        if (BinaryPrimitives.ReadUInt32BigEndian(data.Slice(0, 4)) != Magic) return false;
        if (data[4] != Version || data[5] != MsgInput) return false;
        if (BinaryPrimitives.ReadUInt32BigEndian(data.Slice(16, 4)) != InputSize) return false;
        generation = BinaryPrimitives.ReadUInt32BigEndian(data.Slice(8, 4));
        if (generation == 0) return false;

        var payload = data.Slice(HeaderSize, InputSize);
        var inputType = payload[0];
        if (inputType < InputKeyDown || inputType > InputText) return false;
        input = new ParsedInputEvent(
            inputType,
            BinaryPrimitives.ReadUInt16BigEndian(payload.Slice(2, 2)),
            BinaryPrimitives.ReadInt32BigEndian(payload.Slice(4, 4)),
            BinaryPrimitives.ReadUInt16BigEndian(payload.Slice(8, 2)),
            BinaryPrimitives.ReadUInt16BigEndian(payload.Slice(10, 2)),
            BinaryPrimitives.ReadUInt16BigEndian(payload.Slice(12, 2)),
            BinaryPrimitives.ReadUInt16BigEndian(payload.Slice(14, 2)));
        return true;
    }

    public static bool ContainsSpsNal(ReadOnlySpan<byte> annexB)
    {
        for (int i = 0; i + 4 < annexB.Length; i++)
        {
            int start = 0;
            if (annexB[i] == 0 && annexB[i + 1] == 0 && annexB[i + 2] == 1) start = i + 3;
            else if (annexB[i] == 0 && annexB[i + 1] == 0 && annexB[i + 2] == 0 && annexB[i + 3] == 1) start = i + 4;
            if (start > 0 && start < annexB.Length && (annexB[start] & 0x1F) == 7) return true;
        }
        return false;
    }

    static void WriteHeader(Span<byte> buffer, byte type, ushort flags, uint generation, uint sequence, uint payloadSize)
    {
        BinaryPrimitives.WriteUInt32BigEndian(buffer.Slice(0, 4), Magic);
        buffer[4] = Version;
        buffer[5] = type;
        BinaryPrimitives.WriteUInt16BigEndian(buffer.Slice(6, 2), flags);
        BinaryPrimitives.WriteUInt32BigEndian(buffer.Slice(8, 4), generation);
        BinaryPrimitives.WriteUInt32BigEndian(buffer.Slice(12, 4), sequence);
        BinaryPrimitives.WriteUInt32BigEndian(buffer.Slice(16, 4), payloadSize);
    }
}

internal static class WindowCaptureLogic
{
    public const int MinCaptureDimension = 16;
    public const int MaxCaptureDimension = 3840;

    public static (int Width, int Height) AlignEvenDimensions(int width, int height)
    {
        var w = Math.Clamp(width, MinCaptureDimension, MaxCaptureDimension);
        var h = Math.Clamp(height, MinCaptureDimension, MaxCaptureDimension);
        w &= ~1;
        h &= ~1;
        return (Math.Max(MinCaptureDimension, w), Math.Max(MinCaptureDimension, h));
    }

    public static bool TryMapNormalizedToWindowScreen(WindowRect rect, ushort normX, ushort normY, out int screenX, out int screenY)
    {
        screenX = 0;
        screenY = 0;
        if (rect.IsEmpty) return false;
        var fx = Math.Clamp(normX / 65535.0, 0.0, 1.0);
        var fy = Math.Clamp(normY / 65535.0, 0.0, 1.0);
        screenX = rect.Left + (int)Math.Round(fx * (rect.Width - 1));
        screenY = rect.Top + (int)Math.Round(fy * (rect.Height - 1));
        screenX = Math.Clamp(screenX, rect.Left, rect.Right - 1);
        screenY = Math.Clamp(screenY, rect.Top, rect.Bottom - 1);
        return true;
    }

    public static bool ShouldIncludeWindow(
        bool isVisible,
        bool isIconic,
        bool isCloaked,
        bool isToolWindow,
        int ownerProcessId,
        int currentProcessId,
        string title,
        WindowRect rect)
    {
        if (!isVisible || isIconic || isCloaked || isToolWindow) return false;
        if (ownerProcessId == currentProcessId) return false;
        if (string.IsNullOrWhiteSpace(title)) return false;
        if (rect.Width < 64 || rect.Height < 64) return false;
        return true;
    }

    public static bool IsPointOwnedByTarget(nint targetRootOwner, nint pointRootOwner) =>
        targetRootOwner != 0 && targetRootOwner == pointRootOwner;

    public static ushort HidUsageToVirtualKey(ushort hidUsage) => hidUsage switch
    {
        >= 4 and <= 29 => (ushort)(0x41 + (hidUsage - 4)),       // A-Z
        >= 30 and <= 38 => (ushort)(0x31 + (hidUsage - 30)),     // 1-9
        39 => 0x30,                                               // 0
        40 => 0x0D,                                               // Enter
        41 => 0x1B,                                               // Escape
        42 => 0x08,                                               // Backspace
        43 => 0x09,                                               // Tab
        44 => 0x20,                                               // Space
        45 => 0xBD,                                               // Minus
        46 => 0xBB,                                               // Equal
        47 => 0xDB,                                               // BracketLeft
        48 => 0xDD,                                               // BracketRight
        49 => 0xDC,                                               // Backslash
        51 => 0xBA,                                               // Semicolon
        52 => 0xDE,                                               // Quote
        53 => 0xC0,                                               // Backquote
        54 => 0xBC,                                               // Comma
        55 => 0xBE,                                               // Period
        56 => 0xBF,                                               // Slash
        57 => 0x14,                                               // CapsLock
        >= 58 and <= 69 => (ushort)(0x70 + (hidUsage - 58)),     // F1-F12
        70 => 0x2C,                                               // PrintScreen
        71 => 0x91,                                               // ScrollLock
        72 => 0x13,                                               // Pause
        73 => 0x2D,                                               // Insert
        74 => 0x24,                                               // Home
        75 => 0x21,                                               // PageUp
        76 => 0x2E,                                               // Delete
        77 => 0x23,                                               // End
        78 => 0x22,                                               // PageDown
        79 => 0x27,                                               // ArrowRight
        80 => 0x25,                                               // ArrowLeft
        81 => 0x28,                                               // ArrowDown
        82 => 0x26,                                               // ArrowUp
        83 => 0x90,                                               // NumLock
        224 => 0xA2,                                              // LControl
        225 => 0xA0,                                              // LShift
        226 => 0xA4,                                              // LAlt
        227 => 0x5B,                                              // LWin
        228 => 0xA3,                                              // RControl
        229 => 0xA1,                                              // RShift
        230 => 0xA5,                                              // RAlt
        231 => 0x5C,                                              // RWin
        _ => 0,
    };

    // Win32 enumeration helpers (Windows only)
    const int GwlExStyle = -20;
    const long WsExToolWindow = 0x00000080L;
    const int DwmwaCloaked = 14;

    delegate bool EnumWindowsProc(nint hwnd, nint lParam);

    [StructLayout(LayoutKind.Sequential)]
    struct NativeRect { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool EnumWindows(EnumWindowsProc callback, nint lParam);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool IsWindowVisible(nint hwnd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool IsIconic(nint hwnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowTextLengthW(nint hwnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowTextW(nint hwnd, StringBuilder buffer, int maxCount);

    [DllImport("user32.dll")]
    static extern nint GetWindowLongPtrW(nint hwnd, int index);

    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(nint hwnd, out uint processId);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool GetWindowRect(nint hwnd, out NativeRect rect);

    [DllImport("dwmapi.dll")]
    static extern int DwmGetWindowAttribute(nint hwnd, int attribute, out int value, int size);

    public static List<CaptureTarget> EnumerateCapturableTargets(int currentProcessId)
    {
        var targets = HostStartup.CaptureDisplays()
            .Select(d => new CaptureTarget("display", d.DeviceName, 0, d.DeviceName == null ? d.Label : $"Display: {d.Label}"))
            .ToList();

        if (!OperatingSystem.IsWindows()) return targets;

        var windows = new List<CaptureTarget>();
        EnumWindows((hwnd, _) =>
        {
            var visible = IsWindowVisible(hwnd);
            var iconic = IsIconic(hwnd);
            var exStyle = GetWindowLongPtrW(hwnd, GwlExStyle).ToInt64();
            var isTool = (exStyle & WsExToolWindow) != 0;
            var cloaked = DwmGetWindowAttribute(hwnd, DwmwaCloaked, out var cloakVal, sizeof(int)) == 0 && cloakVal != 0;
            GetWindowThreadProcessId(hwnd, out var pid);
            var len = GetWindowTextLengthW(hwnd);
            var title = "";
            if (len > 0)
            {
                var sb = new StringBuilder(len + 1);
                _ = GetWindowTextW(hwnd, sb, sb.Capacity);
                title = sb.ToString().Trim();
            }
            var rect = GetWindowRect(hwnd, out var nr)
                ? new WindowRect(nr.Left, nr.Top, nr.Right, nr.Bottom)
                : default;

            if (ShouldIncludeWindow(visible, iconic, cloaked, isTool, (int)pid, currentProcessId, title, rect))
            {
                var shortTitle = title.Length > 60 ? title[..59] + "…" : title;
                windows.Add(new CaptureTarget("window", null, hwnd.ToInt64(), $"Window: {shortTitle}"));
            }
            return true;
        }, 0);

        windows.Sort((a, b) => string.Compare(a.Label, b.Label, StringComparison.OrdinalIgnoreCase));
        targets.AddRange(windows);
        return targets;
    }
}
