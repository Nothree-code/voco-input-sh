/**
 * dsh-voco host half: VocoType voice-input bridge routes.
 * Routes (same-origin, called by lib/client.js with fetch):
 *   GET /dsh-voco-ensure   -> detect / launch / auto-deploy VocoType, report status
 *   GET /dsh-voco-baseline -> { baseCount } current log entry count
 *   GET /dsh-voco-poll?after=N -> { rotated, fresh, texts, newCount } entries after N
 *                                (mtime-optimized; rotated=true asks the client to re-baseline)
 *
 * VocoType writes every transcription to
 * %LOCALAPPDATA%\VocoType\logs\VocoType.log as:
 *   ... text=<内容>, 替换次数=0
 * We read that file directly with node:fs (no sandbox involvement).
 */
import { readFile, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const SETUP_URL = 'https://github.com/233stone/vocotype-cli/releases/download/v1.5.7/VocoType_1.5.7_x64-setup.exe';
// SHA-256 of the pinned v1.5.7 installer, verified at download time (supply-chain hardening).
const SETUP_SHA256 = '5629de8aec4d6d7a477855900597a374c6001c076f40e931fdaf15741d7025c2';
const LOCAL = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
const LOG_PATH = join(LOCAL, 'VocoType', 'logs', 'VocoType.log');
const GUARD_ORIGIN = 'http://127.0.0.1:3080';
const MAX_BODY = 64 * 1024;
// Same-origin / local-only guard; mutating routes additionally require the
// per-process anti-CSRF token (/dsh-voco-token). Origin can be spoofed by
// non-browser clients, so the token is the authoritative gate for ensure.
const allowRequest = (req) => {
  const sfs = req.headers['sec-fetch-site'];
  if (sfs && sfs === 'cross-site') return false;
  const origin = req.headers['origin'];
  if (origin && origin !== GUARD_ORIGIN) return false;
  return true;
};

export default {
  inject: ['webServer'],
  apply(ctx) {
    const webServer = ctx.get('webServer');
    if (webServer === undefined) return;

    const token = 'vo' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    let lastMtime = null;
    // Entry count of the previous read, used to detect log truncation/rotation.
    let lastCount = -1;
    const logPath = () => LOG_PATH;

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
      // VocoType log may be GBK-encoded on Chinese Windows; fall back when the
      // UTF-8 decode yields too many replacement chars.
      const buf = await readFile(logPath());
      const st = await stat(logPath());
      let content;
      try {
        content = new TextDecoder('utf-8').decode(buf);
        const repl = (content.match(/\uFFFD/g) || []).length;
        if (buf.length > 0 && repl / buf.length > 0.02) {
          try { content = new TextDecoder('gbk').decode(buf); } catch { /* keep utf-8 */ }
        }
      } catch { content = ''; }
      return { entries: parseEntries(content), mtimeMs: st.mtimeMs };
    };

    const runPs = async (script) => {
      const res = await execFileAsync(PS, ['-NoProfile', '-NonInteractive', '-Command', script], {
        cwd: 'C:\\',
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        timeout: 180000, // never hang the route on a stuck installer
      });
      return res.stdout || '';
    };

    const sendJson = (res, obj) => {
      try {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(obj));
      } catch { /* ignore */ }
    };

    const readBody = (req) => new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        chunks.push(c);
        size += c.length;
        if (size > MAX_BODY) { req.destroy(); reject(new Error('body too large')); }
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });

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
      "  & curl.exe -L --fail --silent --show-error -o $setup '" + SETUP_URL + "'",
      "  if ($LASTEXITCODE -ne 0) { Write-Output 'download-failed'; exit 1 }",
      "}",
      "$actual = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash.ToLower()",
      "if ($actual -ne '" + SETUP_SHA256 + "') { Remove-Item -LiteralPath $setup -Force -ErrorAction SilentlyContinue; Write-Output 'hash-mismatch'; exit 1 }",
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

    // GET /dsh-voco-token → { token } per-process anti-CSRF token (needed for /ensure)
    disposers.push(webServer.register({
      kind: 'exact',
      path: '/dsh-voco-token',
      handler: async (req, res) => {
        if (!allowRequest(req)) { sendJson(res, { ok: false, error: 'forbidden' }); return }
        sendJson(res, { ok: true, token })
      },
    }));

    // POST /dsh-voco-ensure  body: { token } → detect / launch / auto-deploy VocoType
    disposers.push(webServer.register({
      kind: 'exact',
      path: '/dsh-voco-ensure',
      handler: async (req, res) => {
        try {
          if (!allowRequest(req)) return sendJson(res, { ok: false, error: 'forbidden' });
          if (req.method !== 'POST') return sendJson(res, { ok: false, error: 'method not allowed' });
          let parsed = {};
          try { parsed = JSON.parse(await readBody(req) || '{}'); } catch { return sendJson(res, { ok: false, error: 'invalid body' }); }
          if (!parsed.token || parsed.token !== token) return sendJson(res, { ok: false, error: 'forbidden' });
          const out = await runPs(ensureScript);
          const lines = out.trim().split(/\r?\n/).filter(Boolean);
          const status = lines.length ? lines[lines.length - 1] : '';
          if (status === 'running') return sendJson(res, { ok: true, status: 'running' });
          if (status === 'started') return sendJson(res, { ok: true, status: 'started' });
          if (status === 'deployed') return sendJson(res, { ok: true, status: 'deployed' });
          if (status === 'downloading' || status === 'installing') return sendJson(res, { ok: false, error: '部署中断（' + status + '）' });
          if (status === 'download-failed') return sendJson(res, { ok: false, error: '语音引擎下载失败，请检查网络后重试' });
          if (status === 'hash-mismatch') return sendJson(res, { ok: false, error: '安装包校验失败（SHA-256 不匹配），已中止安装' });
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
          if (!allowRequest(req)) return sendJson(res, { ok: false, error: 'forbidden' });
          const { entries, mtimeMs } = await readLog();
          lastMtime = mtimeMs;
          lastCount = entries.length;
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
          if (!allowRequest(req)) return sendJson(res, { ok: false, error: 'forbidden' });
          const q = String(req.url || '').split('?')[1] || '';
          const params = new URLSearchParams(q);
          const after = Number(params.get('after'));
          const afterNum = Number.isFinite(after) ? after : -1;
          const { entries, mtimeMs } = await readLog();
          // A VocoType restart (or log rotation) resets the entry count. The
          // client's `after` index then points past the end, which previously
          // looked like "no new speech ever again" until the button was
          // re-clicked. Detect the count regression and ask the client to
          // re-baseline instead of silently returning an empty result.
          const rotated = lastCount >= 0 && entries.length < lastCount;
          lastCount = entries.length;
          if (!rotated && lastMtime !== null && mtimeMs === lastMtime) {
            return sendJson(res, { ok: true, fresh: false, texts: [], newCount: -1 });
          }
          lastMtime = mtimeMs;
          const fresh = (rotated || afterNum < 0) ? [] : entries.slice(afterNum);
          sendJson(res, {
            ok: true,
            rotated,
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
