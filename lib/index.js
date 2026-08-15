/**
 * dsh-voco host half: VocoType voice-input bridge routes.
 * Routes (same-origin, called by lib/client.js with fetch):
 *   GET /dsh-voco-ensure   -> detect / launch / auto-deploy VocoType, report status
 *   GET /dsh-voco-baseline -> { baseCount } current log entry count
 *   GET /dsh-voco-poll?after=N -> { fresh, texts, newCount } new entries after N (mtime-optimized)
 *
 * VocoType writes every transcription to
 * %LOCALAPPDATA%\VocoType\logs\VocoType.log as:
 *   ... text=<内容>, 替换次数=0
 * We read that file directly with node:fs (no sandbox involvement).
 */
import { readFile, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const SETUP_URL = 'https://github.com/233stone/vocotype-cli/releases/download/v1.5.7/VocoType_1.5.7_x64-setup.exe';
const LOCAL = process.env.LOCALAPPDATA || '';
const LOG_PATH = LOCAL ? join(LOCAL, 'VocoType', 'logs', 'VocoType.log') : null;
const FALLBACK_LOG = join('C:\\Users\\SangHao\\AppData\\Local', 'VocoType', 'logs', 'VocoType.log');

export default {
  inject: ['webServer'],
  apply(ctx) {
    const webServer = ctx.get('webServer');
    if (webServer === undefined) return;

    let lastMtime = null;
    const logPath = () => LOG_PATH || FALLBACK_LOG;

    const parseEntries = (content) => {
      const entries = [];
      const re = /session_id=(\d+)[^\r\n]*?text=([^\r\n]*?)\s*替换次数=\d+/g;
      let m;
      while ((m = re.exec(content)) !== null) {
        entries.push({ seq: Number(m[1]), text: m[2].trim().replace(/,\s*$/, '') });
      }
      return entries;
    };

    const readLog = async () => {
      const p = logPath();
      const content = await readFile(p, 'utf8');
      const st = await stat(p);
      return { entries: parseEntries(content), mtimeMs: st.mtimeMs };
    };

    const runPs = async (script) => {
      const res = await execFileAsync(PS, ['-NoProfile', '-NonInteractive', '-Command', script], {
        cwd: 'C:\\',
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      });
      return res.stdout || '';
    };

    const sendJson = (res, obj) => {
      try {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(obj));
      } catch { /* ignore */ }
    };

    const ensureScript = [
      "$ErrorActionPreference = 'Stop'",
      "$targetExe = $null",
      "$candidates = @('D:\\Software\\VocoType\\VocoType.exe', \"$env:LOCALAPPDATA\\Programs\\VocoType\\VocoType.exe\", \"$env:LOCALAPPDATA\\VocoType\\VocoType.exe\", \"$env:ProgramFiles\\VocoType\\VocoType.exe\", \"${env:ProgramFiles(x86)}\\VocoType\\VocoType.exe\")",
      "foreach ($c in $candidates) { if (Test-Path $c) { $targetExe = $c; break } }",
      "$proc = Get-Process -Name VocoType -ErrorAction SilentlyContinue",
      "if ($proc) { Write-Output 'running'; exit 0 }",
      "if ($targetExe) {",
      "  Start-Process -FilePath $targetExe",
      "  Start-Sleep -Seconds 3",
      "  if (Get-Process -Name VocoType -ErrorAction SilentlyContinue) { Write-Output 'started' } else { Write-Output 'launch-failed' }",
      "  exit 0",
      "}",
      "$setup = Join-Path $env:TEMP 'vocotype-setup.exe'",
      "if (-not (Test-Path $setup)) {",
      "  Write-Output 'downloading'",
      "  & curl.exe --ssl-no-revoke -L --fail --silent --show-error -o $setup '" + SETUP_URL + "'",
      "  if ($LASTEXITCODE -ne 0) { Write-Output 'download-failed'; exit 1 }",
      "}",
      "Write-Output 'installing'",
      "$installDir = Join-Path $env:LOCALAPPDATA 'Programs\\VocoType'",
      "Start-Process -FilePath $setup -ArgumentList '/S',('/D=' + $installDir) -Wait",
      "Start-Sleep -Seconds 2",
      "$targetExe = Join-Path $installDir 'VocoType.exe'",
      "if (-not (Test-Path $targetExe)) {",
      "  $found = Get-ChildItem -Path \"$env:LOCALAPPDATA\\Programs\", 'C:\\Program Files', 'C:\\Program Files (x86)', 'D:\\Software' -Filter 'VocoType.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1",
      "  if ($found) { $targetExe = $found.FullName }",
      "}",
      "if (-not (Test-Path $targetExe)) { Write-Output 'install-failed'; exit 1 }",
      "Start-Process -FilePath $targetExe",
      "Start-Sleep -Seconds 3",
      "Write-Output 'deployed'",
    ].join('; ');

    const disposers = [];

    // GET /dsh-voco-ensure
    disposers.push(webServer.register({
      kind: 'exact',
      path: '/dsh-voco-ensure',
      handler: async (req, res) => {
        try {
          const out = await runPs(ensureScript);
          const lines = out.trim().split(/\r?\n/).filter(Boolean);
          const status = lines.length ? lines[lines.length - 1] : '';
          if (status === 'running') return sendJson(res, { ok: true, status: 'running' });
          if (status === 'started') return sendJson(res, { ok: true, status: 'started' });
          if (status === 'deployed') return sendJson(res, { ok: true, status: 'deployed' });
          if (status === 'downloading' || status === 'installing') return sendJson(res, { ok: false, error: '部署中断（' + status + '）' });
          if (status === 'download-failed') return sendJson(res, { ok: false, error: '语音引擎下载失败，请检查网络后重试' });
          if (status === 'install-failed') return sendJson(res, { ok: false, error: '语音引擎安装失败，可手动安装：' + SETUP_URL });
          if (status === 'launch-failed') return sendJson(res, { ok: false, error: 'VocoType 启动失败' });
          return sendJson(res, { ok: false, error: '准备语音引擎失败（' + (status || '未知错误') + '）' });
        } catch (e) {
          sendJson(res, { ok: false, error: (e && e.message) ? String(e.message) : String(e) });
        }
      },
    }));

    // GET /dsh-voco-baseline
    disposers.push(webServer.register({
      kind: 'exact',
      path: '/dsh-voco-baseline',
      handler: async (req, res) => {
        try {
          const { entries, mtimeMs } = await readLog();
          lastMtime = mtimeMs;
          sendJson(res, { ok: true, baseCount: entries.length });
        } catch (e) {
          sendJson(res, { ok: false, error: '未找到 VocoType 日志，请确认 VocoType 已运行' });
        }
      },
    }));

    // GET /dsh-voco-poll?after=N
    disposers.push(webServer.register({
      kind: 'exact',
      path: '/dsh-voco-poll',
      handler: async (req, res) => {
        try {
          const q = String(req.url || '').split('?')[1] || '';
          const params = new URLSearchParams(q);
          const after = Number(params.get('after'));
          const afterNum = Number.isFinite(after) ? after : -1;
          const { entries, mtimeMs } = await readLog();
          if (lastMtime !== null && mtimeMs === lastMtime) {
            return sendJson(res, { ok: true, fresh: false, texts: [], newCount: -1 });
          }
          lastMtime = mtimeMs;
          const fresh = afterNum < 0 ? [] : entries.slice(afterNum);
          sendJson(res, {
            ok: true,
            fresh: fresh.length > 0,
            texts: fresh.map((e) => e.text),
            newCount: entries.length,
          });
        } catch (e) {
          sendJson(res, { ok: false, error: '未找到 VocoType 日志，请确认 VocoType 已运行' });
        }
      },
    }));

    return () => {
      for (const d of disposers) {
        try { d(); } catch { /* ignore */ }
      }
    };
  },
};
