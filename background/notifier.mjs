import { spawn } from 'node:child_process';

const POWERSHELL_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$payload = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -AssemblyName System.Windows.Forms
$icon = New-Object System.Windows.Forms.NotifyIcon
$icon.Icon = [System.Drawing.SystemIcons]::Information
$icon.BalloonTipTitle = [string]$payload.title
$icon.BalloonTipText = [string]$payload.message
$icon.Visible = $true
$icon.ShowBalloonTip([Math]::Max(1000, [int]$payload.timeoutMs))
Start-Sleep -Milliseconds ([Math]::Max(1000, [int]$payload.timeoutMs) + 500)
$icon.Visible = $false
$icon.Dispose()
`;

export function createNotifier({ enabled = true, platform = process.platform, spawnProcess = spawn } = {}) {
  return {
    supported: platform === 'win32',
    async notify(title, message, { timeoutMs = 5000 } = {}) {
      if (!enabled || platform !== 'win32') return { ok: false, skipped: true, reason: '当前平台未启用桌面通知' };
      return new Promise((resolve) => {
        const child = spawnProcess('powershell', ['-NoProfile', '-NonInteractive', '-Command', POWERSHELL_SCRIPT], {
          windowsHide: true,
          stdio: ['pipe', 'ignore', 'pipe'],
        });
        let stderr = '';
        child.stderr?.on('data', (chunk) => { stderr += String(chunk); });
        child.on('error', (error) => resolve({ ok: false, error: error.message }));
        child.on('exit', (code) => resolve(code === 0 ? { ok: true } : { ok: false, error: stderr.trim() || `PowerShell exited ${code}` }));
        child.stdin.end(JSON.stringify({ title, message, timeoutMs }));
      });
    },
  };
}
