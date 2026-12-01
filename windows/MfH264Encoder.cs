using System.Runtime.InteropServices;
using System.Runtime.Versioning;

namespace ScreenShare.Host;

/// <summary>
/// Thin, zero-dependency Windows Media Foundation Annex B H.264 encoder
/// backed by the inbox CLSID_CMSH264EncoderMFT (present on Windows 10/11).
/// Converts 32bpp BGRA frames to NV12 and outputs WebCodecs-compatible Annex B H.264.
/// </summary>
[SupportedOSPlatform("windows")]
internal sealed class MfH264Encoder : IDisposable
{
    const uint MfVersion = 0x00020070;
    const uint ClsctxInprocServer = 1;
    const uint MftMessageNotifyBeginStreaming = 0x10000000;
    const uint MftMessageNotifyEndStreaming = 0x10000001;
    const uint MftMessageCommandFlush = 0x00000000;
    const int MfETransformNeedMoreInput = unchecked((int)0xC00D6D72);
    const int MfETransformStreamChange = unchecked((int)0xC00D6D61);

    static readonly Guid ClsidH264Encoder = new("6CA50344-051A-4DED-9779-A43305165E35");
    static readonly Guid IidImfTransform = new("BF94C121-5B05-4E6F-8000-BA598961414D");

    static readonly Guid MfMtMajorType = new("48EBA18E-F8C9-4687-BF11-0A74C9F96A8F");
    static readonly Guid MfMtSubtype = new("F7E34C9A-42E8-4714-B74B-CB29D72C35E5");
    static readonly Guid MfMtAvgBitrate = new("20332624-FB0D-4D9E-BD0D-CBF6786C102E");
    static readonly Guid MfMtInterlaceMode = new("E2724BB8-E676-4806-B4B2-A8D6EFB44CCD");
    static readonly Guid MfMtFrameSize = new("1652C33D-D6B2-4012-B834-72030849A37D");
    static readonly Guid MfMtFrameRate = new("C459A2E8-3D2C-4E44-B132-FEE5156C7BB0");
    static readonly Guid MfMtMpeg2Profile = new("AD76A80B-2D5C-4E0B-B375-64E520137036");
    static readonly Guid MfMtAllSamplesIndependent = new("C9173739-5E56-461C-B713-46FB995CB95F");

    static readonly Guid MfMediaTypeVideo = new("73646976-0000-0010-8000-00AA00389B71");
    static readonly Guid MfVideoFormatH264 = new("34363248-0000-0010-8000-00AA00389B71");
    static readonly Guid MfVideoFormatNV12 = new("3231564E-0000-0010-8000-00AA00389B71");

    static readonly Guid CodecApiAvEncVideoForceKeyFrame = new("398C1B98-8353-475A-9EF2-8F265D260345");
    static readonly Guid CodecApiAvLowLatencyMode = new("9C27891A-ED7A-40E1-88E8-B22727A024EE");
    static readonly Guid MfSampleExtensionCleanPoint = new("9CDF01D8-A0F0-43BA-B077-EAA06CBD728A");

    readonly IMFTransform transform;
    readonly ICodecAPI? codecApi;
    readonly int width, height, fps;
    readonly byte[] nv12Buffer;
    readonly long frameDuration100Ns;
    readonly int outputBufferSize;
    long sampleTime100Ns;
    bool disposed;

    public int Width => width;
    public int Height => height;

    public MfH264Encoder(int width, int height, int fps = 24, int bitrate = 4_000_000)
    {
        var aligned = WindowCaptureLogic.AlignEvenDimensions(width, height);
        this.width = aligned.Width;
        this.height = aligned.Height;
        this.fps = Math.Clamp(fps, 5, 60);
        frameDuration100Ns = 10_000_000L / this.fps;
        nv12Buffer = new byte[this.width * this.height * 3 / 2];

        CheckHr(MFStartup(MfVersion, 0), "MFStartup");
        try
        {
            var hr = CoCreateInstance(ClsidH264Encoder, 0, ClsctxInprocServer, IidImfTransform, out var obj);
            CheckHr(hr, "Create H.264 MFT");
            transform = (IMFTransform)obj;
            codecApi = obj as ICodecAPI;

            if (codecApi != null)
            {
                object lowLatency = true;
                _ = codecApi.SetValue(CodecApiAvLowLatencyMode, ref lowLatency);
            }

            // Configure H.264 output type (Baseline profile -> zero B-frame latency, WebCodecs friendly)
            CheckHr(MFCreateMediaType(out var outType), "MFCreateMediaType(out)");
            try
            {
                CheckHr(outType.SetGUID(MfMtMajorType, MfMediaTypeVideo), "out MajorType");
                CheckHr(outType.SetGUID(MfMtSubtype, MfVideoFormatH264), "out Subtype");
                CheckHr(outType.SetUINT32(MfMtAvgBitrate, (uint)bitrate), "out Bitrate");
                CheckHr(outType.SetUINT32(MfMtInterlaceMode, 2), "out Progressive");
                CheckHr(outType.SetUINT64(MfMtFrameSize, PackSize((uint)this.width, (uint)this.height)), "out FrameSize");
                CheckHr(outType.SetUINT64(MfMtFrameRate, PackSize((uint)this.fps, 1)), "out FrameRate");
                CheckHr(outType.SetUINT32(MfMtMpeg2Profile, 66), "out BaselineProfile"); // eAVEncH264VProfile_Base = 66
                CheckHr(transform.SetOutputType(0, outType, 0), "SetOutputType");
            }
            finally { Marshal.ReleaseComObject(outType); }

            // Configure NV12 input type
            CheckHr(MFCreateMediaType(out var inType), "MFCreateMediaType(in)");
            try
            {
                CheckHr(inType.SetGUID(MfMtMajorType, MfMediaTypeVideo), "in MajorType");
                CheckHr(inType.SetGUID(MfMtSubtype, MfVideoFormatNV12), "in Subtype");
                CheckHr(inType.SetUINT32(MfMtInterlaceMode, 2), "in Progressive");
                CheckHr(inType.SetUINT64(MfMtFrameSize, PackSize((uint)this.width, (uint)this.height)), "in FrameSize");
                CheckHr(inType.SetUINT64(MfMtFrameRate, PackSize((uint)this.fps, 1)), "in FrameRate");
                CheckHr(inType.SetUINT32(MfMtAllSamplesIndependent, 1), "in Independent");
                CheckHr(transform.SetInputType(0, inType, 0), "SetInputType");
            }
            finally { Marshal.ReleaseComObject(inType); }

            CheckHr(transform.GetOutputStreamInfo(0, out var outInfo), "GetOutputStreamInfo");
            outputBufferSize = Math.Max(outInfo.cbSize, this.width * this.height);
            CheckHr(transform.ProcessMessage(MftMessageNotifyBeginStreaming, 0), "BeginStreaming");
        }
        catch
        {
            Dispose();
            throw;
        }
    }

    public (byte[] Data, bool Keyframe)? EncodeBgra(ReadOnlySpan<byte> bgra, int stride, bool forceKeyframe)
    {
        if (disposed) return null;
        ConvertBgraToNv12(bgra, stride, width, height, nv12Buffer);

        if (forceKeyframe && codecApi != null)
        {
            object one = 1u;
            _ = codecApi.SetValue(CodecApiAvEncVideoForceKeyFrame, ref one);
        }

        CheckHr(MFCreateSample(out var inSample), "MFCreateSample(in)");
        CheckHr(MFCreateMemoryBuffer(nv12Buffer.Length, out var inBuf), "MFCreateMemoryBuffer(in)");
        try
        {
            CheckHr(inBuf.Lock(out var ptr, out _, out _), "Lock(in)");
            try { Marshal.Copy(nv12Buffer, 0, ptr, nv12Buffer.Length); }
            finally { _ = inBuf.Unlock(); }
            CheckHr(inBuf.SetCurrentLength(nv12Buffer.Length), "SetCurrentLength(in)");
            CheckHr(inSample.AddBuffer(inBuf), "AddBuffer(in)");
            CheckHr(inSample.SetSampleTime(sampleTime100Ns), "SetSampleTime");
            CheckHr(inSample.SetSampleDuration(frameDuration100Ns), "SetSampleDuration");
            sampleTime100Ns += frameDuration100Ns;
            CheckHr(transform.ProcessInput(0, inSample, 0), "ProcessInput");
        }
        finally
        {
            Marshal.ReleaseComObject(inBuf);
            Marshal.ReleaseComObject(inSample);
        }

        return DrainOutput();
    }

    (byte[] Data, bool Keyframe)? DrainOutput()
    {
        CheckHr(MFCreateSample(out var outSample), "MFCreateSample(out)");
        CheckHr(MFCreateMemoryBuffer(outputBufferSize, out var outBuf), "MFCreateMemoryBuffer(out)");
        try
        {
            CheckHr(outSample.AddBuffer(outBuf), "AddBuffer(out)");
            var outputBuffer = new MftOutputDataBuffer
            {
                dwStreamID = 0,
                pSample = Marshal.GetIUnknownForObject(outSample),
                dwStatus = 0,
                pEvents = 0
            };
            try
            {
                var hr = transform.ProcessOutput(0, 1, ref outputBuffer, out _);
                if (hr == MfETransformNeedMoreInput) return null;
                if (hr == MfETransformStreamChange) return null;
                CheckHr(hr, "ProcessOutput");

                CheckHr(outSample.ConvertToContiguousBuffer(out var contiguous), "ConvertToContiguousBuffer");
                try
                {
                    CheckHr(contiguous.Lock(out var ptr, out _, out var length), "Lock(out)");
                    try
                    {
                        if (length <= 0) return null;
                        var bytes = new byte[length];
                        Marshal.Copy(ptr, bytes, 0, length);
                        var isCleanPoint = outSample.GetUINT32(MfSampleExtensionCleanPoint, out var cleanVal) == 0 && cleanVal != 0;
                        var keyframe = isCleanPoint || NslProtocol.ContainsSpsNal(bytes);
                        return (bytes, keyframe);
                    }
                    finally { _ = contiguous.Unlock(); }
                }
                finally { Marshal.ReleaseComObject(contiguous); }
            }
            finally
            {
                if (outputBuffer.pSample != 0) Marshal.Release(outputBuffer.pSample);
                if (outputBuffer.pEvents != 0) Marshal.Release(outputBuffer.pEvents);
            }
        }
        finally
        {
            Marshal.ReleaseComObject(outBuf);
            Marshal.ReleaseComObject(outSample);
        }
    }

    public static void ConvertBgraToNv12(ReadOnlySpan<byte> bgra, int stride, int width, int height, Span<byte> nv12)
    {
        var uvOffset = width * height;
        for (int y = 0; y < height; y++)
        {
            var rowStart = y * stride;
            var yRow = y * width;
            var uvRow = uvOffset + (y >> 1) * width;
            for (int x = 0; x < width; x++)
            {
                var px = rowStart + x * 4;
                int b = bgra[px];
                int g = bgra[px + 1];
                int r = bgra[px + 2];
                int yVal = ((66 * r + 129 * g + 25 * b + 128) >> 8) + 16;
                nv12[yRow + x] = (byte)Math.Clamp(yVal, 16, 235);
                if ((y & 1) == 0 && (x & 1) == 0)
                {
                    int uVal = ((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128;
                    int vVal = ((112 * r - 94 * g - 18 * b + 128) >> 8) + 128;
                    nv12[uvRow + x] = (byte)Math.Clamp(uVal, 16, 240);
                    nv12[uvRow + x + 1] = (byte)Math.Clamp(vVal, 16, 240);
                }
            }
        }
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        if (transform != null)
        {
            _ = transform.ProcessMessage(MftMessageCommandFlush, 0);
            _ = transform.ProcessMessage(MftMessageNotifyEndStreaming, 0);
            Marshal.ReleaseComObject(transform);
        }
        _ = MFShutdown();
    }

    static ulong PackSize(uint high, uint low) => ((ulong)high << 32) | low;
    static void CheckHr(int hr, string op)
    {
        if (hr < 0) throw new InvalidOperationException($"Media Foundation {op} failed (0x{hr:X8}).");
    }

    [DllImport("mfplat.dll", ExactSpelling = true)]
    static extern int MFStartup(uint version, uint flags);
    [DllImport("mfplat.dll", ExactSpelling = true)]
    static extern int MFShutdown();
    [DllImport("mfplat.dll", ExactSpelling = true)]
    static extern int MFCreateMediaType(out IMFMediaType mediaType);
    [DllImport("mfplat.dll", ExactSpelling = true)]
    static extern int MFCreateSample(out IMFSample sample);
    [DllImport("mfplat.dll", ExactSpelling = true)]
    static extern int MFCreateMemoryBuffer(int maxLength, out IMFMediaBuffer buffer);
    [DllImport("ole32.dll", ExactSpelling = true)]
    static extern int CoCreateInstance(in Guid rclsid, nint outer, uint clsContext, in Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object obj);

    [StructLayout(LayoutKind.Sequential)]
    struct MftOutputStreamInfo { public uint dwFlags; public int cbSize; public int cbAlignment; }

    [StructLayout(LayoutKind.Sequential)]
    struct MftOutputDataBuffer { public uint dwStreamID; public nint pSample; public uint dwStatus; public nint pEvents; }

    [ComImport, Guid("045FA593-8799-42B8-BC8D-8968C6453507"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMFMediaBuffer
    {
        [PreserveSig] int Lock(out nint ppbBuffer, out int pcbMaxLength, out int pcbCurrentLength);
        [PreserveSig] int Unlock();
        [PreserveSig] int GetCurrentLength(out int pcbCurrentLength);
        [PreserveSig] int SetCurrentLength(int cbCurrentLength);
        [PreserveSig] int GetMaxLength(out int pcbMaxLength);
    }

    [ComImport, Guid("2CD2D921-C447-44A7-A13C-4ADABFC247E3"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMFAttributes
    {
        [PreserveSig] int GetItem(in Guid guidKey, nint pValue);
        [PreserveSig] int GetItemType(in Guid guidKey, out int pType);
        [PreserveSig] int CompareItem(in Guid guidKey, nint value, [MarshalAs(UnmanagedType.Bool)] out bool pbResult);
        [PreserveSig] int Compare(IMFAttributes pTheirs, int matchType, [MarshalAs(UnmanagedType.Bool)] out bool pbResult);
        [PreserveSig] int GetUINT32(in Guid guidKey, out uint punValue);
        [PreserveSig] int GetUINT64(in Guid guidKey, out ulong punValue);
        [PreserveSig] int GetDouble(in Guid guidKey, out double pfValue);
        [PreserveSig] int GetGUID(in Guid guidKey, out Guid pguidValue);
        [PreserveSig] int GetStringLength(in Guid guidKey, out uint pcchLength);
        [PreserveSig] int GetString(in Guid guidKey, nint pwszValue, uint cchBufSize, out uint pcchLength);
        [PreserveSig] int GetAllocatedString(in Guid guidKey, out nint ppwszValue, out uint pcchLength);
        [PreserveSig] int GetBlobSize(in Guid guidKey, out uint pcbBlobSize);
        [PreserveSig] int GetBlob(in Guid guidKey, nint pBuf, uint cbBufSize, out uint pcbBlobSize);
        [PreserveSig] int GetAllocatedBlob(in Guid guidKey, out nint ppBuf, out uint pcbSize);
        [PreserveSig] int GetUnknown(in Guid guidKey, in Guid riid, out nint ppv);
        [PreserveSig] int SetItem(in Guid guidKey, nint value);
        [PreserveSig] int DeleteItem(in Guid guidKey);
        [PreserveSig] int DeleteAllItems();
        [PreserveSig] int SetUINT32(in Guid guidKey, uint unValue);
        [PreserveSig] int SetUINT64(in Guid guidKey, ulong unValue);
        [PreserveSig] int SetDouble(in Guid guidKey, double fValue);
        [PreserveSig] int SetGUID(in Guid guidKey, in Guid guidValue);
        [PreserveSig] int SetString(in Guid guidKey, [MarshalAs(UnmanagedType.LPWStr)] string wszValue);
        [PreserveSig] int SetBlob(in Guid guidKey, nint pBuf, uint cbBufSize);
        [PreserveSig] int SetUnknown(in Guid guidKey, [MarshalAs(UnmanagedType.IUnknown)] object pUnknown);
        [PreserveSig] int LockStore();
        [PreserveSig] int UnlockStore();
        [PreserveSig] int GetCount(out uint pcItems);
        [PreserveSig] int GetItemByIndex(uint unIndex, out Guid pguidKey, nint pValue);
        [PreserveSig] int CopyAllItems(IMFAttributes pDest);
    }

    [ComImport, Guid("44AE0FA8-EA31-4109-8D2E-4CAE4997C555"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMFMediaType : IMFAttributes
    {
        [PreserveSig] new int GetItem(in Guid guidKey, nint pValue);
        [PreserveSig] new int GetItemType(in Guid guidKey, out int pType);
        [PreserveSig] new int CompareItem(in Guid guidKey, nint value, [MarshalAs(UnmanagedType.Bool)] out bool pbResult);
        [PreserveSig] new int Compare(IMFAttributes pTheirs, int matchType, [MarshalAs(UnmanagedType.Bool)] out bool pbResult);
        [PreserveSig] new int GetUINT32(in Guid guidKey, out uint punValue);
        [PreserveSig] new int GetUINT64(in Guid guidKey, out ulong punValue);
        [PreserveSig] new int GetDouble(in Guid guidKey, out double pfValue);
        [PreserveSig] new int GetGUID(in Guid guidKey, out Guid pguidValue);
        [PreserveSig] new int GetStringLength(in Guid guidKey, out uint pcchLength);
        [PreserveSig] new int GetString(in Guid guidKey, nint pwszValue, uint cchBufSize, out uint pcchLength);
        [PreserveSig] new int GetAllocatedString(in Guid guidKey, out nint ppwszValue, out uint pcchLength);
        [PreserveSig] new int GetBlobSize(in Guid guidKey, out uint pcbBlobSize);
        [PreserveSig] new int GetBlob(in Guid guidKey, nint pBuf, uint cbBufSize, out uint pcbBlobSize);
        [PreserveSig] new int GetAllocatedBlob(in Guid guidKey, out nint ppBuf, out uint pcbSize);
        [PreserveSig] new int GetUnknown(in Guid guidKey, in Guid riid, out nint ppv);
        [PreserveSig] new int SetItem(in Guid guidKey, nint value);
        [PreserveSig] new int DeleteItem(in Guid guidKey);
        [PreserveSig] new int DeleteAllItems();
        [PreserveSig] new int SetUINT32(in Guid guidKey, uint unValue);
        [PreserveSig] new int SetUINT64(in Guid guidKey, ulong unValue);
        [PreserveSig] new int SetDouble(in Guid guidKey, double fValue);
        [PreserveSig] new int SetGUID(in Guid guidKey, in Guid guidValue);
        [PreserveSig] new int SetString(in Guid guidKey, [MarshalAs(UnmanagedType.LPWStr)] string wszValue);
        [PreserveSig] new int SetBlob(in Guid guidKey, nint pBuf, uint cbBufSize);
        [PreserveSig] new int SetUnknown(in Guid guidKey, [MarshalAs(UnmanagedType.IUnknown)] object pUnknown);
        [PreserveSig] new int LockStore();
        [PreserveSig] new int UnlockStore();
        [PreserveSig] new int GetCount(out uint pcItems);
        [PreserveSig] new int GetItemByIndex(uint unIndex, out Guid pguidKey, nint pValue);
        [PreserveSig] new int CopyAllItems(IMFAttributes pDest);
        [PreserveSig] int GetMajorType(out Guid pguidMajorType);
        [PreserveSig] int IsCompressedFormat([MarshalAs(UnmanagedType.Bool)] out bool pfCompressed);
        [PreserveSig] int IsEqual(IMFMediaType pIMediaType, out uint pdwFlags);
        [PreserveSig] int GetRepresentation(Guid guidRepresentation, out nint ppvRepresentation);
        [PreserveSig] int FreeRepresentation(Guid guidRepresentation, nint pvRepresentation);
    }

    [ComImport, Guid("C40A00F2-B93A-4D80-AE8C-5A1C634F58E4"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMFSample : IMFAttributes
    {
        [PreserveSig] new int GetItem(in Guid guidKey, nint pValue);
        [PreserveSig] new int GetItemType(in Guid guidKey, out int pType);
        [PreserveSig] new int CompareItem(in Guid guidKey, nint value, [MarshalAs(UnmanagedType.Bool)] out bool pbResult);
        [PreserveSig] new int Compare(IMFAttributes pTheirs, int matchType, [MarshalAs(UnmanagedType.Bool)] out bool pbResult);
        [PreserveSig] new int GetUINT32(in Guid guidKey, out uint punValue);
        [PreserveSig] new int GetUINT64(in Guid guidKey, out ulong punValue);
        [PreserveSig] new int GetDouble(in Guid guidKey, out double pfValue);
        [PreserveSig] new int GetGUID(in Guid guidKey, out Guid pguidValue);
        [PreserveSig] new int GetStringLength(in Guid guidKey, out uint pcchLength);
        [PreserveSig] new int GetString(in Guid guidKey, nint pwszValue, uint cchBufSize, out uint pcchLength);
        [PreserveSig] new int GetAllocatedString(in Guid guidKey, out nint ppwszValue, out uint pcchLength);
        [PreserveSig] new int GetBlobSize(in Guid guidKey, out uint pcbBlobSize);
        [PreserveSig] new int GetBlob(in Guid guidKey, nint pBuf, uint cbBufSize, out uint pcbBlobSize);
        [PreserveSig] new int GetAllocatedBlob(in Guid guidKey, out nint ppBuf, out uint pcbSize);
        [PreserveSig] new int GetUnknown(in Guid guidKey, in Guid riid, out nint ppv);
        [PreserveSig] new int SetItem(in Guid guidKey, nint value);
        [PreserveSig] new int DeleteItem(in Guid guidKey);
        [PreserveSig] new int DeleteAllItems();
        [PreserveSig] new int SetUINT32(in Guid guidKey, uint unValue);
        [PreserveSig] new int SetUINT64(in Guid guidKey, ulong unValue);
        [PreserveSig] new int SetDouble(in Guid guidKey, double fValue);
        [PreserveSig] new int SetGUID(in Guid guidKey, in Guid guidValue);
        [PreserveSig] new int SetString(in Guid guidKey, [MarshalAs(UnmanagedType.LPWStr)] string wszValue);
        [PreserveSig] new int SetBlob(in Guid guidKey, nint pBuf, uint cbBufSize);
        [PreserveSig] new int SetUnknown(in Guid guidKey, [MarshalAs(UnmanagedType.IUnknown)] object pUnknown);
        [PreserveSig] new int LockStore();
        [PreserveSig] new int UnlockStore();
        [PreserveSig] new int GetCount(out uint pcItems);
        [PreserveSig] new int GetItemByIndex(uint unIndex, out Guid pguidKey, nint pValue);
        [PreserveSig] new int CopyAllItems(IMFAttributes pDest);
        [PreserveSig] int GetSampleFlags(out uint pdwSampleFlags);
        [PreserveSig] int SetSampleFlags(uint dwSampleFlags);
        [PreserveSig] int GetSampleTime(out long phnsSampleTime);
        [PreserveSig] int SetSampleTime(long hnsSampleTime);
        [PreserveSig] int GetSampleDuration(out long phnsSampleDuration);
        [PreserveSig] int SetSampleDuration(long hnsSampleDuration);
        [PreserveSig] int GetBufferCount(out uint pdwBufferCount);
        [PreserveSig] int GetBufferByIndex(uint dwIndex, out IMFMediaBuffer ppBuffer);
        [PreserveSig] int ConvertToContiguousBuffer(out IMFMediaBuffer ppBuffer);
        [PreserveSig] int AddBuffer(IMFMediaBuffer pBuffer);
        [PreserveSig] int RemoveBufferByIndex(uint dwIndex);
        [PreserveSig] int RemoveAllBuffers();
        [PreserveSig] int GetTotalLength(out uint pcbTotalLength);
        [PreserveSig] int CopyToBuffer(IMFMediaBuffer pBuffer);
    }

    [ComImport, Guid("BF94C121-5B05-4E6F-8000-BA598961414D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMFTransform
    {
        [PreserveSig] int GetStreamLimits(out uint pdwInputMinimum, out uint pdwInputMaximum, out uint pdwOutputMinimum, out uint pdwOutputMaximum);
        [PreserveSig] int GetStreamCount(out uint pcInputStreams, out uint pcOutputStreams);
        [PreserveSig] int GetStreamIDs(uint dwInputIDArraySize, nint pdwInputIDs, uint dwOutputIDArraySize, nint pdwOutputIDs);
        [PreserveSig] int GetInputStreamInfo(uint dwInputStreamID, nint pStreamInfo);
        [PreserveSig] int GetOutputStreamInfo(uint dwOutputStreamID, out MftOutputStreamInfo pStreamInfo);
        [PreserveSig] int GetAttributes(out IMFAttributes pAttributes);
        [PreserveSig] int GetInputStreamAttributes(uint dwInputStreamID, out IMFAttributes pAttributes);
        [PreserveSig] int GetOutputStreamAttributes(uint dwOutputStreamID, out IMFAttributes pAttributes);
        [PreserveSig] int DeleteInputStream(uint dwStreamID);
        [PreserveSig] int AddInputStreams(uint cStreams, nint adwStreamIDs);
        [PreserveSig] int GetInputAvailableType(uint dwInputStreamID, uint dwTypeIndex, out IMFMediaType ppType);
        [PreserveSig] int GetOutputAvailableType(uint dwOutputStreamID, uint dwTypeIndex, out IMFMediaType ppType);
        [PreserveSig] int SetInputType(uint dwInputStreamID, IMFMediaType pType, uint dwFlags);
        [PreserveSig] int SetOutputType(uint dwOutputStreamID, IMFMediaType pType, uint dwFlags);
        [PreserveSig] int GetInputCurrentType(uint dwInputStreamID, out IMFMediaType ppType);
        [PreserveSig] int GetOutputCurrentType(uint dwOutputStreamID, out IMFMediaType ppType);
        [PreserveSig] int GetInputStatus(uint dwInputStreamID, out uint pdwFlags);
        [PreserveSig] int GetOutputStatus(out uint pdwFlags);
        [PreserveSig] int SetOutputBounds(long hnsLowerBound, long hnsUpperBound);
        [PreserveSig] int ProcessEvent(uint dwInputStreamID, nint pEvent);
        [PreserveSig] int ProcessMessage(uint eMessage, nint ulParam);
        [PreserveSig] int ProcessInput(uint dwInputStreamID, IMFSample pSample, uint dwFlags);
        [PreserveSig] int ProcessOutput(uint dwFlags, uint cOutputBufferCount, ref MftOutputDataBuffer pOutputSamples, out uint pdwStatus);
    }

    [ComImport, Guid("901DB4C7-31CE-41A2-85DC-8FA0BF41B8DA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICodecAPI
    {
        [PreserveSig] int IsSupported(in Guid api);
        [PreserveSig] int IsModifiable(in Guid api);
        [PreserveSig] int GetParameterRange(in Guid api, out object valueMin, out object valueMax, out object steppingDelta);
        [PreserveSig] int GetParameterValues(in Guid api, out nint values, out uint valuesCount);
        [PreserveSig] int GetDefaultValue(in Guid api, out object value);
        [PreserveSig] int GetValue(in Guid api, out object value);
        [PreserveSig] int SetValue(in Guid api, [In] ref object value);
    }
}
