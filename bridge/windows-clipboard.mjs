import {spawn} from 'node:child_process';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function isValidPng(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length > 8 && buffer.subarray(0, 8).equals(PNG_MAGIC);
}

function runPowerShell(script, stdinText = '', timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', script],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
    );
    const out = [];
    const err = [];
    let outBytes = 0;
    const maxOut = 4 * 1024 * 1024;
    const timer = setTimeout(() => {
      child.kill();
      reject(Object.assign(new Error('Windows clipboard helper timed out.'), { status: 504 }));
    }, timeoutMs);

    child.stdout.on('data', chunk => {
      outBytes += chunk.length;
      if (outBytes > maxOut) {
        child.kill();
        return;
      }
      out.push(chunk);
    });
    child.stderr.on('data', chunk => err.push(chunk));
    child.on('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', code => {
      clearTimeout(timer);
      const stdout = Buffer.concat(out).toString('utf8').trim();
      const stderr = Buffer.concat(err).toString('utf8').trim();
      if (code !== 0) {
        reject(Object.assign(new Error(stderr || 'Windows clipboard operation failed.'), { status: 503 }));
      } else {
        resolve(stdout);
      }
    });
    if (stdinText) child.stdin.write(stdinText);
    child.stdin.end();
  });
}

export function createWindowsRichClipboard() {
  const supported = process.platform === 'win32';
  return {
    supported,
    async readImage() {
      if (!supported) return null;
      const script = [
        'Add-Type -AssemblyName System.Windows.Forms, System.Drawing',
        'if (-not [System.Windows.Forms.Clipboard]::ContainsImage()) { exit 0 }',
        '$img = [System.Windows.Forms.Clipboard]::GetImage()',
        'if ($null -eq $img) { exit 0 }',
        '$ms = New-Object System.IO.MemoryStream',
        'try {',
        '  $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)',
        '  [Console]::Out.Write([Convert]::ToBase64String($ms.ToArray()))',
        '} finally { $ms.Dispose(); $img.Dispose() }'
      ].join('; ');
      const b64 = await runPowerShell(script);
      if (!b64) return null;
      const buf = Buffer.from(b64, 'base64');
      if (!isValidPng(buf)) return null;
      return b64;
    },
    async writeImage(dataBase64) {
      if (!supported) {
        throw Object.assign(new Error('Image clipboard is supported on Windows hosts only.'), { status: 501 });
      }
      const buf = Buffer.from(dataBase64, 'base64');
      if (!isValidPng(buf)) {
        throw Object.assign(new Error('Clipboard image must be a valid PNG.'), { status: 400 });
      }
      const script = [
        'Add-Type -AssemblyName System.Windows.Forms, System.Drawing',
        '$b64 = [Console]::In.ReadToEnd().Trim()',
        '$bytes = [Convert]::FromBase64String($b64)',
        '$ms = New-Object System.IO.MemoryStream(,$bytes)',
        '$img = [System.Drawing.Image]::FromStream($ms)',
        '$bmp = New-Object System.Drawing.Bitmap($img)',
        'try { [System.Windows.Forms.Clipboard]::SetImage($bmp) } finally { $bmp.Dispose(); $img.Dispose(); $ms.Dispose() }'
      ].join('; ');
      await runPowerShell(script, dataBase64);
    }
  };
}
