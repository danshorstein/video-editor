/* ============================================================
   Pythonic Accountant Video Editor — App JS
   ============================================================ */

// ── State ──────────────────────────────────────────────────────────────────
const state = {
  filepath: null,
  duration: 0,
  loudnessStats: null,
  currentLufs: null,
  startTime: 0,
  endTime: null,
  jobId: null,
  outputPath: null,
};

// ── DOM refs ───────────────────────────────────────────────────────────────
const dropZone       = document.getElementById('drop-zone');
const filePathInput  = document.getElementById('file-path-input');
const btnBrowse      = document.getElementById('btn-browse');
const btnAnalyze     = document.getElementById('btn-analyze');

const infoBar        = document.getElementById('info-bar');
const valFilename    = document.getElementById('val-filename');
const valDuration    = document.getElementById('val-duration');
const valLufs        = document.getElementById('val-lufs');
const valStatus      = document.getElementById('val-status');
const loudnessChip   = document.getElementById('loudness-chip');

const sectionTrim    = document.getElementById('section-trim');
const sectionAudio   = document.getElementById('section-audio');
const sectionExport  = document.getElementById('section-export');

const trimEnabled    = document.getElementById('trim-enabled');
const trimBody       = document.getElementById('trim-body');
const rangeStart     = document.getElementById('range-start');
const rangeEnd       = document.getElementById('range-end');
const timelineRange  = document.getElementById('timeline-range');
const tlStart        = document.getElementById('tl-start');
const tlMid          = document.getElementById('tl-mid');
const tlEnd          = document.getElementById('tl-end');
const inputStart     = document.getElementById('input-start');
const inputEnd       = document.getElementById('input-end');
const trimSummary    = document.getElementById('trim-summary');

const audioEnabled   = document.getElementById('audio-enabled');
const audioBody      = document.getElementById('audio-body');
const lufsSlider     = document.getElementById('lufs-slider');
const lufsDisplay    = document.getElementById('lufs-display');
const meterCurrent   = document.getElementById('meter-current');
const meterCurrentVal= document.getElementById('meter-current-val');
const meterTarget    = document.getElementById('meter-target');
const meterTargetVal = document.getElementById('meter-target-val');

const exportOutputName = document.getElementById('export-output-name');
const btnExport      = document.getElementById('btn-export');

const progressPanel  = document.getElementById('progress-panel');
const progressLabel  = document.getElementById('progress-label');
const progressPct    = document.getElementById('progress-pct');
const progressFill   = document.getElementById('progress-fill');
const progressSub    = document.getElementById('progress-sub');

const successPanel   = document.getElementById('success-panel');
const successPath    = document.getElementById('success-path');
const btnOpenFinder  = document.getElementById('btn-open-finder');
const btnReset       = document.getElementById('btn-reset');

const toast          = document.getElementById('toast');

// ── Utilities ──────────────────────────────────────────────────────────────

function showToast(msg, duration = 3000) {
  toast.textContent = msg;
  toast.classList.remove('hidden');
  toast.classList.add('show');
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.classList.add('hidden'), 300);
  }, duration);
}

/** Format seconds → H:MM:SS */
function fmtTime(seconds) {
  if (!isFinite(seconds)) return '0:00:00';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return `${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
}

/** Parse H:MM:SS or MM:SS or raw seconds → float seconds */
function parseTime(str) {
  str = str.trim();
  if (/^\d+(\.\d+)?$/.test(str)) return parseFloat(str);
  const parts = str.split(':').map(Number);
  if (parts.length === 3) return parts[0]*3600 + parts[1]*60 + parts[2];
  if (parts.length === 2) return parts[0]*60 + parts[1];
  return 0;
}

/** Map LUFS value (-30…-5) to a 0-100% meter fill */
function lufsToPercent(lufs) {
  const clamped = Math.max(-35, Math.min(-5, parseFloat(lufs)));
  return ((clamped + 35) / 30) * 100;
}

function showSections(...sections) {
  sections.forEach(s => s.classList.remove('hidden'));
}

function setProgress(pct, label, sub) {
  progressFill.style.width = pct + '%';
  progressPct.textContent = Math.round(pct) + '%';
  if (label) progressLabel.textContent = label;
  if (sub)   progressSub.textContent   = sub;
}

// ── Browse / File selection ────────────────────────────────────────────────

btnBrowse.addEventListener('click', async () => {
  try {
    const res = await fetch('/pick-file');
    if (res.status === 204) return; // user cancelled
    const data = await res.json();
    if (data.path) {
      filePathInput.value = data.path;
      triggerAnalyze(data.path);
    }
  } catch (err) {
    showToast('❌ Could not open file picker');
  }
});

// Drag-and-drop — browsers don't expose real FS paths, so show a note
dropZone.addEventListener('dragover', e => {
  e.preventDefault();
  dropZone.classList.add('drag-over');
});
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
dropZone.addEventListener('drop', e => {
  e.preventDefault();
  dropZone.classList.remove('drag-over');
  const file = e.dataTransfer.files[0];
  if (!file) return;
  // Try to get a path via the non-standard .path property (Electron/some browsers)
  const path = file.path;
  if (path) {
    filePathInput.value = path;
    triggerAnalyze(path);
  } else {
    showToast('ℹ️ Drag detected — please use Browse or paste the file path', 4000);
  }
});

btnAnalyze.addEventListener('click', () => {
  const path = filePathInput.value.trim();
  if (!path) { showToast('⚠️ Enter a file path first'); return; }
  triggerAnalyze(path);
});

filePathInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') btnAnalyze.click();
});

// ── Analyze ───────────────────────────────────────────────────────────────

async function triggerAnalyze(filepath) {
  state.filepath = filepath;
  valStatus.textContent = 'Analyzing…';
  showSections(infoBar);
  progressPanel.classList.remove('hidden');
  setProgress(0, 'Analyzing audio…', 'Running loudnorm first-pass (may take a moment)…');

  // Show spinner progress while waiting
  let fake = 0;
  const fakeTimer = setInterval(() => {
    fake = Math.min(85, fake + Math.random() * 6);
    setProgress(fake, 'Analyzing audio…', 'Running loudnorm first-pass…');
  }, 400);

  try {
    const res = await fetch('/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filepath }),
    });
    clearInterval(fakeTimer);
    const data = await res.json();

    if (!res.ok) { showToast('❌ ' + (data.error || 'Analysis failed')); progressPanel.classList.add('hidden'); return; }

    // Populate state
    state.duration      = data.duration;
    state.loudnessStats = data.loudness;
    state.startTime     = 0;
    state.endTime       = data.duration;
    state.currentLufs   = parseFloat(data.loudness?.input_i || '-99');

    // Info bar
    valFilename.textContent  = data.filename;
    valDuration.textContent  = fmtTime(data.duration);
    const lufsVal = state.currentLufs;
    valLufs.textContent      = `${lufsVal.toFixed(1)} LUFS`;
    valStatus.textContent    = '✅ Ready';

    // Color-code the loudness chip
    if (lufsVal >= -16) {
      loudnessChip.classList.add('loud');
    } else {
      loudnessChip.classList.remove('loud');
    }

    // Audio meter
    meterCurrent.style.width    = lufsToPercent(lufsVal) + '%';
    meterCurrentVal.textContent = `${lufsVal.toFixed(1)} LUFS`;
    updateTargetMeter();

    // Trim sliders
    rangeStart.value = 0;
    rangeEnd.value   = 100;
    inputStart.value = fmtTime(0);
    inputEnd.value   = fmtTime(data.duration);
    updateTimeline();
    updateTimeSummary();

    // Export filename
    const base = data.filename.replace(/\.[^/.]+$/, '');
    exportOutputName.textContent = base + '_edited.mp4';

    // Show sections
    progressPanel.classList.add('hidden');
    setProgress(100);
    showSections(sectionTrim, sectionAudio, sectionExport);
    successPanel.classList.add('hidden');

  } catch (err) {
    clearInterval(fakeTimer);
    progressPanel.classList.add('hidden');
    showToast('❌ Network error: ' + err.message);
  }
}

// ── Trim sliders ───────────────────────────────────────────────────────────

function updateTimeline() {
  const startPct = parseFloat(rangeStart.value);
  const endPct   = parseFloat(rangeEnd.value);
  timelineRange.style.left  = startPct + '%';
  timelineRange.style.width = (endPct - startPct) + '%';

  const dur = state.duration;
  state.startTime = (startPct / 100) * dur;
  state.endTime   = (endPct / 100) * dur;

  inputStart.value = fmtTime(state.startTime);
  inputEnd.value   = fmtTime(state.endTime);

  tlStart.textContent = fmtTime(state.startTime);
  tlMid.textContent   = fmtTime((state.startTime + state.endTime) / 2);
  tlEnd.textContent   = fmtTime(state.endTime);
  updateTimeSummary();
}

function updateTimeSummary() {
  const dur = state.endTime - state.startTime;
  if (!trimEnabled.checked) { trimSummary.textContent = 'Trim disabled'; return; }
  if (Math.abs(dur - state.duration) < 0.5) { trimSummary.textContent = 'Full video'; return; }
  trimSummary.textContent = `Keeping ${fmtTime(dur)} of ${fmtTime(state.duration)}`;
}

rangeStart.addEventListener('input', () => {
  if (parseFloat(rangeStart.value) >= parseFloat(rangeEnd.value) - 0.5) {
    rangeStart.value = parseFloat(rangeEnd.value) - 0.5;
  }
  updateTimeline();
});

rangeEnd.addEventListener('input', () => {
  if (parseFloat(rangeEnd.value) <= parseFloat(rangeStart.value) + 0.5) {
    rangeEnd.value = parseFloat(rangeStart.value) + 0.5;
  }
  updateTimeline();
});

// Manual time inputs → sync sliders
[inputStart, inputEnd].forEach((inp, i) => {
  inp.addEventListener('change', () => {
    const secs = parseTime(inp.value);
    const pct = Math.max(0, Math.min(100, (secs / state.duration) * 100));
    if (i === 0) { rangeStart.value = pct; }
    else         { rangeEnd.value   = pct; }
    updateTimeline();
  });
});

trimEnabled.addEventListener('change', () => {
  trimBody.classList.toggle('disabled', !trimEnabled.checked);
  updateTimeSummary();
});

// ── Audio section ──────────────────────────────────────────────────────────

function updateTargetMeter() {
  const targetLufs = parseFloat(lufsSlider.value);
  meterTarget.style.width    = lufsToPercent(targetLufs) + '%';
  meterTargetVal.textContent = `${targetLufs.toFixed(1)} LUFS`;
  lufsDisplay.textContent    = `${targetLufs.toFixed(1)} LUFS`;
}

lufsSlider.addEventListener('input', updateTargetMeter);

audioEnabled.addEventListener('change', () => {
  audioBody.classList.toggle('disabled', !audioEnabled.checked);
});

// ── Export ────────────────────────────────────────────────────────────────

btnExport.addEventListener('click', async () => {
  if (!state.filepath) { showToast('⚠️ No file loaded'); return; }

  const jobId = 'job_' + Date.now();
  state.jobId = jobId;

  const payload = {
    filepath:        state.filepath,
    start_time:      trimEnabled.checked ? state.startTime : 0,
    end_time:        trimEnabled.checked ? state.endTime   : null,
    normalize_audio: audioEnabled.checked,
    target_lufs:     parseFloat(lufsSlider.value),
    loudness_stats:  state.loudnessStats,
    job_id:          jobId,
  };

  // UI: show progress
  sectionExport.classList.add('hidden');
  progressPanel.classList.remove('hidden');
  successPanel.classList.add('hidden');
  setProgress(0, 'Exporting…', 'Starting FFmpeg…');
  btnExport.disabled = true;

  try {
    // Kick off processing job
    const res = await fetch('/process', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast('❌ ' + (data.error || 'Export failed'));
      resetExportUI();
      return;
    }

    state.outputPath = data.output;
    listenForProgress(jobId, data.output);
  } catch (err) {
    showToast('❌ Network error: ' + err.message);
    resetExportUI();
  }
});

function resetExportUI() {
  btnExport.disabled = false;
  progressPanel.classList.add('hidden');
  sectionExport.classList.remove('hidden');
}

function listenForProgress(jobId, outputPath) {
  const evtSource = new EventSource(`/progress/${jobId}`);

  evtSource.onmessage = (e) => {
    const msg = JSON.parse(e.data);

    if (msg.type === 'progress') {
      setProgress(msg.value, 'Exporting…', `Processing video — ${msg.value}% complete`);
    } else if (msg.type === 'done') {
      evtSource.close();
      setProgress(100, 'Done!', 'Export complete ✅');
      setTimeout(() => {
        progressPanel.classList.add('hidden');
        successPanel.classList.remove('hidden');
        successPath.textContent = outputPath;
        btnExport.disabled = false;
      }, 800);
    } else if (msg.type === 'error') {
      evtSource.close();
      showToast('❌ FFmpeg error — check terminal for details', 5000);
      console.error('FFmpeg error:', msg.message);
      resetExportUI();
    }
    // heartbeat — ignore
  };

  evtSource.onerror = () => {
    evtSource.close();
    showToast('❌ Lost connection to server');
    resetExportUI();
  };
}

// ── Success actions ────────────────────────────────────────────────────────

btnOpenFinder.addEventListener('click', async () => {
  if (!state.outputPath) return;
  try {
    await fetch('/open-finder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filepath: state.outputPath }),
    });
  } catch (err) {
    showToast('❌ Could not open Finder');
  }
});

btnReset.addEventListener('click', () => {
  // Reset state
  state.filepath    = null;
  state.duration    = 0;
  state.loudnessStats = null;
  state.startTime   = 0;
  state.endTime     = null;
  state.outputPath  = null;

  // Reset UI
  filePathInput.value = '';
  infoBar.classList.add('hidden');
  sectionTrim.classList.add('hidden');
  sectionAudio.classList.add('hidden');
  sectionExport.classList.add('hidden');
  progressPanel.classList.add('hidden');
  successPanel.classList.add('hidden');
  btnExport.disabled = false;
  meterCurrent.style.width = '0%';
});

// ── Init ──────────────────────────────────────────────────────────────────
updateTargetMeter(); // set initial meter display
