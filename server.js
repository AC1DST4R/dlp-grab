import express from 'express';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const TMP_ROOT = path.join(os.tmpdir(), 'dlp-grab');
const JOB_TTL_MS = 20 * 60 * 1000;

await fsp.mkdir(TMP_ROOT, { recursive: true });

function findYtDlp() {
  const candidates = [
    process.env.YTDLP_PATH,
    path.join(os.homedir(), '.local', 'bin', 'yt-dlp'),
    '/usr/local/bin/yt-dlp',
    '/usr/bin/yt-dlp',
    '/opt/yt-dlp/yt-dlp',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return 'yt-dlp';
}
const YTDLP = findYtDlp();

// YTDLP_COOKIES accepts a path to a cookie file, or the cookie text itself
// (for example when it is saved as a project secret).
function prepareCookieArgs() {
  const raw = process.env.YTDLP_COOKIES;
  if (!raw || !raw.trim()) return [];
  const trimmed = raw.trim();

  // A single-line value that points to an existing file: use it directly.
  if (!trimmed.includes('\n') && fs.existsSync(trimmed) && fs.statSync(trimmed).isFile()) {
    return ['--cookies', trimmed];
  }

  // Otherwise the value is the cookie text.
  let text = raw;
  if (!text.includes('\n') && /\\[nt]/.test(text)) {
    // Single-line secret with escaped \n and \t characters.
    text = text.replace(/\\r/g, '').replace(/\\n/g, '\n').replace(/\\t/g, '\t');
  }
  text = text.replace(/\r\n/g, '\n').trimEnd();
  if (!text) return [];
  if (!text.startsWith('# Netscape')) text = '# Netscape HTTP Cookie File\n' + text;

  const file = path.join(TMP_ROOT, 'cookies.txt');
  fs.writeFileSync(file, text + '\n', { mode: 0o600 });
  return ['--cookies', file];
}
const COOKIE_ARGS = prepareCookieArgs();

function parseYouTubeUrl(raw) {
  if (typeof raw !== 'string') return null;
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/^(www\.|m\.|music\.)/, '');
  if (!['youtube.com', 'youtu.be', 'youtube-nocookie.com'].includes(host)) return null;
  return u.href;
}

function friendlyError(text) {
  const m = text.match(/ERROR:\s*(.+)/);
  const raw = (m ? m[1] : text || '').trim();
  if (/sign in to confirm|not a bot|cookies|login required/i.test(raw)) {
    return 'YouTube asked for a sign-in check for this video. Try another video or try again later.';
  }
  if (/video unavailable|private video|removed|does not exist/i.test(raw)) {
    return 'This video is not available. Check the link or try another video.';
  }
  if (/age.?(restricted|gated)|confirm your age/i.test(raw)) {
    return 'This video is age-restricted and cannot be downloaded.';
  }
  if (/ENOENT/.test(raw)) return 'The yt-dlp tool is not installed on this server.';
  return (raw || 'Something went wrong. Please try again.').replace(/\/(?:tmp|home|workspace|root)\/\S+/g, '').slice(0, 200);
}

function runCapture(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let child;
    try {
      child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return resolve({ code: 1, stdout, stderr: String(e) });
    }
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: stderr + 'ERROR: ' + e.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

// ---------- CORS (for a static front end hosted on another origin) ----------

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(express.json({ limit: '16kb' }));

// ---------- API ----------

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, ytdlp: YTDLP, ffmpeg: true });
});

app.get('/api/info', async (req, res) => {
  const url = parseYouTubeUrl(req.query.url || '');
  if (!url) return res.status(400).json({ error: 'Please enter a valid YouTube link.' });

  const { code, stdout, stderr } = await runCapture(
    YTDLP,
    ['-J', '--no-playlist', '--no-warnings', '--no-colors', '--js-runtimes', 'node', ...COOKIE_ARGS, url],
    45000
  );
  if (code !== 0) return res.status(422).json({ error: friendlyError(stderr) });

  try {
    const info = JSON.parse(stdout);
    res.json({
      id: info.id,
      title: info.title || 'YouTube video',
      uploader: info.uploader || info.channel || '',
      duration: info.duration || 0,
      thumbnail: info.thumbnail || '',
      maxHeight: info.height || null,
    });
  } catch {
    res.status(422).json({ error: 'Could not read the video details. Try again.' });
  }
});

const jobs = new Map();

function buildArgs(url, format, quality, dir, job) {
  const args = [
    '--no-playlist',
    '--no-warnings',
    '--no-colors',
    '--newline',
    '--js-runtimes', 'node',
    '--retries', '3',
    '--fragment-retries', '5',
    '--progress-template',
    'download:%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s',
    '-o', path.join(dir, '%(title).100B [%(id)s].%(ext)s'),
    ...COOKIE_ARGS,
  ];

  if (format === 'mp3') {
    const q = {
      best: '0',
      '320': '320K',
      '256': '256K',
      '192': '192K',
      '128': '128K',
    }[String(quality)] || '0';
    args.push(
      '-f', 'bestaudio/best',
      '-x',
      '--audio-format', 'mp3',
      '--audio-quality', q,
      '--embed-metadata',
      '--embed-thumbnail'
    );
  } else {
    const h = Number(quality);
    const height = Number.isFinite(h) && h > 0 ? `[height<=?${h}]` : '';
    const selector = [
      `bv*${height}[ext=mp4][vcodec^=avc1]+ba[ext=m4a]`,
      `bv*${height}[ext=mp4]+ba[ext=m4a]`,
      `b${height}[ext=mp4]`,
      `bv*${height}+ba`,
      `b${height}`,
    ].join('/');
    args.push(
      '-f', selector,
      '--merge-output-format', 'mp4',
      '--remux-video', 'mp4'
    );
  }
  args.push(url);
  return args;
}

function runJob(job, url, format, quality, dir) {
  job.status = 'running';
  job.stage = 'Fetching video';
  const args = buildArgs(url, format, quality, dir, job);
  let child;
  try {
    child = spawn(YTDLP, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    job.status = 'error';
    job.error = 'Could not start yt-dlp.';
    return;
  }

  let stderr = '';
  let buf = '';

  child.stdout.on('data', (chunk) => {
    buf += chunk.toString();
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() || '';
    for (const line of lines) handleLine(job, line);
  });

  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
    if (job.stage === 'Fetching video') job.stage = 'Downloading';
  });

  child.on('error', (e) => {
    job.status = 'error';
    job.error = friendlyError('ERROR: ' + e.message);
  });

  child.on('close', async (code) => {
    if (job.status === 'error') return;
    if (code !== 0) {
      job.status = 'error';
      job.error = friendlyError(stderr || 'Download failed.');
      return;
    }
    try {
      const files = await fsp.readdir(dir);
      const real = [];
      for (const f of files) {
        if (f.endsWith('.part') || f.endsWith('.ytdl') || f.endsWith('.temp')) continue;
        const st = await fsp.stat(path.join(dir, f));
        if (st.isFile() && st.size > 0) real.push({ name: f, size: st.size });
      }
      if (!real.length) throw new Error('empty');
      real.sort((a, b) => b.size - a.size);
      const pick = real[0];
      job.file = path.join(dir, pick.name);
      job.filename = pick.name;
      job.size = pick.size;
      job.progress = 100;
      job.stage = 'Ready';
      job.status = 'done';
      job.finishedAt = Date.now();
    } catch {
      job.status = 'error';
      job.error = 'The download finished but no file was found.';
    }
  });
}

function handleLine(job, line) {
  if (line.startsWith('download:')) {
    const [pctRaw, speedRaw, etaRaw] = line.slice('download:'.length).split('|');
    const pct = parseFloat(pctRaw);
    if (Number.isFinite(pct)) job.progress = Math.max(0, Math.min(100, pct));
    job.speed = (speedRaw || '').trim();
    job.eta = (etaRaw || '').trim();
    if (job.stage === 'Fetching video') job.stage = 'Downloading';
    if (job.progress >= 100) job.stage = 'Processing';
    return;
  }
  if (job.stage === 'Fetching video' && /^\[(youtube|info)\]/i.test(line)) {
    job.stage = 'Downloading';
  }
  if (/^\[(Merger|ExtractAudio|VideoRemuxer|FixupM3u8|Metadata|ThumbnailsConvertor)\]/i.test(line)) {
    job.stage = 'Processing';
  }
}

app.post('/api/download', async (req, res) => {
  const body = req.body || {};
  const url = parseYouTubeUrl(body.url);
  if (!url) return res.status(400).json({ error: 'Please enter a valid YouTube link.' });
  const format = body.format === 'mp3' ? 'mp3' : 'mp4';
  const quality = String(body.quality || '');
  if (format === 'mp3' && !['best', '320', '256', '192', '128'].includes(quality)) {
    return res.status(400).json({ error: 'Unknown MP3 quality.' });
  }
  if (format === 'mp4' && !['best', '2160', '1440', '1080', '720', '480'].includes(quality)) {
    return res.status(400).json({ error: 'Unknown MP4 quality.' });
  }

  const id = randomUUID();
  const dir = path.join(TMP_ROOT, id);
  await fsp.mkdir(dir, { recursive: true });
  const job = {
    id,
    status: 'queued',
    stage: 'Starting',
    progress: 0,
    speed: '',
    eta: '',
    format,
    quality,
    title: typeof body.title === 'string' ? body.title.slice(0, 200) : '',
    file: null,
    filename: null,
    size: 0,
    error: null,
    createdAt: Date.now(),
    finishedAt: null,
  };
  jobs.set(id, job);
  runJob(job, url, format, quality, dir);
  res.json({ id });
});

app.get('/api/job/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });
  res.json({
    id: job.id,
    status: job.status,
    stage: job.stage,
    progress: job.progress,
    speed: job.speed,
    eta: job.eta,
    format: job.format,
    size: job.size,
    filename: job.filename,
    error: job.error,
  });
});

app.get('/api/file/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job || job.status !== 'done' || !job.file) {
    return res.status(404).json({ error: 'File is not ready.' });
  }
  const ext = path.extname(job.filename);
  const base = (job.title || path.basename(job.filename, ext)).replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 90) || 'video';
  res.download(job.file, `${base}${ext}`, (err) => {
    if (err && !res.headersSent) res.status(500).end();
  });
});

// Cleanup old jobs
setInterval(async () => {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (now - job.createdAt > JOB_TTL_MS) {
      jobs.delete(id);
      await fsp.rm(path.join(TMP_ROOT, id), { recursive: true, force: true }).catch(() => {});
    }
  }
}, 5 * 60 * 1000).unref();

app.use(express.static(path.join(__dirname, 'public')));

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found.' });
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`DLP Grab is running on http://${HOST}:${PORT} (yt-dlp: ${YTDLP})`);
});
