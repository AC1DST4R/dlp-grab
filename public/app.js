const $ = (id) => document.getElementById(id);

// Set window.DLP_API_BASE in config.js when the page and the API live on
// different hosts. Leave it empty when both are served by the Node server.
const API_BASE = String(window.DLP_API_BASE || '').replace(/\/+$/, '');
const api = (p) => `${API_BASE}${p}`;
const PAGES_HOST = /\.github\.io$/i.test(location.hostname);

const urlForm = $('url-form');
const urlInput = $('url-input');
const pasteBtn = $('paste-btn');
const fetchBtn = $('fetch-btn');
const statusEl = $('status');
const errorBox = $('error');
const videoBlock = $('video-block');
const thumb = $('thumb');
const videoTitle = $('video-title');
const videoSub = $('video-sub');
const options = $('options');
const qualitySelect = $('quality');
const qualityLabel = $('quality-label');
const downloadBtn = $('download-btn');
const progressBox = $('progress-box');
const stageLabel = $('stage-label');
const percentLabel = $('percent-label');
const barFill = $('bar-fill');
const speedLabel = $('speed-label');
const etaLabel = $('eta-label');
const readyBox = $('ready-box');
const readyName = $('ready-name');
const readyLink = $('ready-link');
const readyHint = $('ready-hint');
const segBtns = [...document.querySelectorAll('.seg-btn')];

const QUALITIES = {
  mp4: [
    { value: 'best', label: 'Best available (up to 4K)' },
    { value: '2160', label: '2160p · 4K' },
    { value: '1440', label: '1440p · 2K' },
    { value: '1080', label: '1080p · Full HD' },
    { value: '720', label: '720p · HD' },
    { value: '480', label: '480p · SD' },
  ],
  mp3: [
    { value: 'best', label: 'Best available (~320 kbps)' },
    { value: '320', label: '320 kbps' },
    { value: '256', label: '256 kbps' },
    { value: '192', label: '192 kbps' },
    { value: '128', label: '128 kbps' },
  ],
};

const state = { info: null, format: 'mp4', jobId: null, poll: null, busy: false };

function setStatus(text, kind) {
  statusEl.textContent = text;
  statusEl.dataset.state = kind;
}

function showError(msg) {
  errorBox.textContent = msg;
  errorBox.hidden = !msg;
  if (msg) setStatus('Error', 'error');
}

function formatDuration(sec) {
  if (!sec) return '';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

function downloadLabel() {
  return state.format === 'mp4' ? 'Download MP4' : 'Download MP3';
}

function fillQualities() {
  qualitySelect.textContent = '';
  for (const q of QUALITIES[state.format]) {
    const opt = document.createElement('option');
    opt.value = q.value;
    opt.textContent = q.label;
    qualitySelect.appendChild(opt);
  }
  qualityLabel.textContent = state.format === 'mp4' ? 'Video quality' : 'Audio quality';
  downloadBtn.textContent = downloadLabel();
}

function setFormat(fmt) {
  if (state.format === fmt) return;
  state.format = fmt;
  for (const btn of segBtns) {
    const on = btn.dataset.format === fmt;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-checked', String(on));
  }
  fillQualities();
}

function setBusy(busy) {
  state.busy = busy;
  fetchBtn.disabled = busy;
  downloadBtn.disabled = busy;
}

function resetResult() {
  if (state.poll) {
    clearInterval(state.poll);
    state.poll = null;
  }
  state.jobId = null;
  progressBox.hidden = true;
  readyBox.hidden = true;
  readyLink.removeAttribute('href');
  barFill.classList.remove('indeterminate');
  barFill.style.width = '0%';
  percentLabel.textContent = '0%';
  stageLabel.textContent = 'Starting';
  speedLabel.textContent = '';
  etaLabel.textContent = '';
}

function setFetchIsPrimary(primary) {
  fetchBtn.classList.toggle('btn-primary', primary);
  fetchBtn.classList.toggle('btn-secondary', !primary);
}

function clearVideo() {
  state.info = null;
  videoBlock.hidden = true;
  options.hidden = true;
  thumb.removeAttribute('src');
  videoTitle.textContent = '';
  videoSub.textContent = '';
  setFetchIsPrimary(true);
}

async function fetchInfo(e) {
  if (e) e.preventDefault();
  const url = urlInput.value.trim();
  if (!url) {
    clearVideo();
    resetResult();
    showError('Paste a YouTube link first.');
    urlInput.focus();
    return;
  }

  showError('');
  resetResult();
  if (!API_BASE && PAGES_HOST) {
    clearVideo();
    showError('The API server URL is not set. Add a repository variable named DLP_API_BASE with the Node server URL, then rerun the Pages workflow.');
    return;
  }
  if (!state.info || state.info.url !== url) clearVideo();

  setBusy(true);
  setStatus('Checking link', 'busy');
  fetchBtn.textContent = 'Checking link…';
  try {
    const r = await fetch(api(`/api/info?url=${encodeURIComponent(url)}`));
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Could not fetch this video.');

    state.info = { ...data, url };
    thumb.src = data.thumbnail || '';
    thumb.alt = data.title || 'Video thumbnail';
    videoTitle.textContent = data.title || 'YouTube video';

    const subParts = [];
    if (data.uploader) subParts.push(data.uploader);
    if (data.duration) subParts.push(formatDuration(data.duration));
    if (data.maxHeight) subParts.push(`highest ${data.maxHeight}p`);
    videoSub.textContent = subParts.join(' · ');

    videoBlock.hidden = false;
    options.hidden = false;
    setFetchIsPrimary(false);
    setStatus('Ready', 'ok');
  } catch (err) {
    clearVideo();
    showError(err.message || 'Could not fetch this video.');
  } finally {
    setBusy(false);
    fetchBtn.textContent = 'Fetch video';
  }
}

async function startDownload() {
  if (!state.info || state.busy) return;
  showError('');
  resetResult();
  setBusy(true);
  setStatus('Starting', 'busy');
  downloadBtn.textContent = 'Starting…';

  try {
    const r = await fetch(api('/api/download'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: state.info.url,
        format: state.format,
        quality: qualitySelect.value,
        title: state.info.title,
      }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Could not start the download.');

    state.jobId = data.id;
    progressBox.hidden = false;
    progressBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    state.poll = setInterval(pollJob, 700);
    pollJob();
  } catch (err) {
    showError(err.message || 'Could not start the download.');
    setBusy(false);
    downloadBtn.textContent = downloadLabel();
  }
}

function finishJob() {
  if (state.poll) {
    clearInterval(state.poll);
    state.poll = null;
  }
  setBusy(false);
  downloadBtn.textContent = downloadLabel();
}

async function pollJob() {
  if (!state.jobId) return;
  try {
    const r = await fetch(api(`/api/job/${state.jobId}`));
    const job = await r.json();
    if (!r.ok) throw new Error(job.error || 'Lost track of this download.');

    if (job.status === 'error') {
      finishJob();
      progressBox.hidden = true;
      showError(job.error || 'Download failed.');
      return;
    }

    if (job.status === 'done') {
      finishJob();
      barFill.classList.remove('indeterminate');
      barFill.style.width = '100%';
      percentLabel.textContent = '100%';
      stageLabel.textContent = 'Ready to save';
      speedLabel.textContent = formatBytes(job.size);
      etaLabel.textContent = '';
      setStatus('Done', 'ok');

      const href = api(`/api/file/${job.id}`);
      readyLink.href = href;
      readyLink.download = '';
      readyName.textContent = job.filename || 'Your file';
      readyBox.hidden = false;
      readyHint.hidden = false;

      // Start the save right away; the button stays as a fallback.
      const a = document.createElement('a');
      a.href = href;
      a.download = '';
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }

    const pct = typeof job.progress === 'number' ? job.progress : 0;
    if (pct > 0) {
      barFill.classList.remove('indeterminate');
      barFill.style.width = `${pct}%`;
      percentLabel.textContent = `${pct.toFixed(0)}%`;
    } else {
      barFill.classList.add('indeterminate');
      percentLabel.textContent = '0%';
    }

    stageLabel.textContent = job.stage === 'Downloading' ? 'Downloading' : job.stage || 'Working';
    setStatus(pct > 0 ? `Downloading ${pct.toFixed(0)}%` : 'Working', 'busy');

    const speed = (job.speed || '').trim();
    const eta = (job.eta || '').trim();
    speedLabel.textContent = speed;
    etaLabel.textContent = eta ? `ETA ${eta}` : '';
  } catch (err) {
    finishJob();
    progressBox.hidden = true;
    showError(err.message || 'Download failed.');
  }
}

urlForm.addEventListener('submit', fetchInfo);
downloadBtn.addEventListener('click', startDownload);
for (const btn of segBtns) btn.addEventListener('click', () => setFormat(btn.dataset.format));

pasteBtn.addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text && text.trim()) {
      urlInput.value = text.trim();
      urlInput.focus();
    }
  } catch {
    // Clipboard permission was denied; let the user paste by hand.
    urlInput.focus();
  }
});

fillQualities();
setStatus('Idle', 'idle');
