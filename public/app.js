'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const KEY = 'beatdrop-v1';
  const KEYS = ['D', 'F', 'J', 'K', 'L', ';', 'A'];
  const DIFF = { easy: { step: 2, density: 0.62, threshold: 0.65, minGap: 0.62 }, normal: { step: 1, density: 0.76, threshold: 0.40, minGap: 0.38 }, hard: { step: 0.75, density: 0.76, threshold: 0.31, minGap: 0.31 }, expert: { step: 0.5, density: 0.72, threshold: 0.24, minGap: 0.24 }, master: { step: 0.5, density: 0.60, threshold: 0.27, minGap: 0.27 } };
  const state = {
    source: 'file', mediaType: '', file: null, objectUrl: '', title: '', trackId: '', youtubeId: '', yt: null, mediaDuration: 0,
    chart: [], laneCount: 5, difficulty: 'normal', bpm: 120, offset: 0, syncOffset: 0, ready: false,
    running: false, paused: false, startTime: 0, score: 0, combo: 0, maxCombo: 0, perfect: 0, great: 0, good: 0, miss: 0,
    judged: 0, noteQueue: [], activeHolds: [], heldKeys: new Set(), raf: 0, lastGhostAt: 0, lastFrame: 0,
    theme: 'cyan', name: 'Player', ghosts: new Map(), loop: false, sectionStart: 0, sectionEnd: 30, audioCtx: null, pointerLanes: new Map(), ytClock: { time: 0, at: 0, playing: false, ready: false, rate: 1 }
  };
  let socket = null;
  let toastTimer = 0;
  const canvas = $('gameCanvas');
  const ctx = canvas.getContext('2d');
  const editorCanvas = $('editorCanvas');
  const ectx = editorCanvas.getContext('2d');

  function toast(message) {
    const el = $('toast'); el.textContent = message; el.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 2300);
  }
  function safeText(value) { return String(value || '').replace(/[<>\u0000-\u001f]/g, '').slice(0, 80); }
  function getRecords() { try { return JSON.parse(localStorage.getItem(KEY + '-records') || '[]'); } catch { return []; } }
  function setRecords(rows) { localStorage.setItem(KEY + '-records', JSON.stringify(rows.slice(0, 50))); }
  function savePrefs() { localStorage.setItem(KEY + '-prefs', JSON.stringify({ name: state.name, theme: state.theme, syncOffset: state.syncOffset })); }
  function setName(name) { state.name = safeText(name).trim().slice(0, 20) || 'Player'; $('playerName').value = state.name; savePrefs(); if (socket && socket.connected) socket.emit('register', { name: state.name }); }
  function view(name) {
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === name));
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === `view-${name}`));
    if (name === 'editor') drawEditor(); if (name === 'records') renderRecords(); if (name === 'online') syncOnline();
  }
  function setSource(name) {
    state.source = name;
    document.querySelectorAll('.source-tab').forEach(b => b.classList.toggle('active', b.dataset.source === name));
    $('fileSource').hidden = name !== 'file'; $('youtubeSource').hidden = name !== 'youtube';
  }
  function readPrefs() {
    try { const p = JSON.parse(localStorage.getItem(KEY + '-prefs') || '{}'); if (p.name) setName(p.name); if (p.theme) setTheme(p.theme); else setTheme('cyan'); if (Number.isFinite(Number(p.syncOffset))) { state.syncOffset = Math.max(-0.25, Math.min(0.25, Number(p.syncOffset))); if ($('syncOffset')) $('syncOffset').value = String(Math.round(state.syncOffset * 1000)); } } catch { /* ignore */ }
  }
  function setTheme(theme) {
    state.theme = ['cyan', 'pink', 'sunset', 'mint'].includes(theme) ? theme : 'cyan';
    document.body.dataset.theme = state.theme;
    if ($('themeSelect')) $('themeSelect').value = state.theme;
    savePrefs();
  }
  function duration() {
    if (state.mediaType === 'youtube' && state.yt && state.yt.getDuration) return state.yt.getDuration() || 0;
    const el = state.mediaType === 'video' ? $('videoPlayer') : $('audioPlayer');
    return Number(el && el.duration) || state.mediaDuration || 0;
  }
  function currentTime() {
    if (state.mediaType === 'youtube' && state.yt && state.yt.getCurrentTime) {
      const reported = Number(state.yt.getCurrentTime()) || 0, now = performance.now(), clock = state.ytClock;
      if (!clock.ready) { clock.time = reported; clock.at = now; clock.ready = true; return reported; }
      const predicted = clock.time + (clock.playing ? (now - clock.at) / 1000 * clock.rate : 0);
      if (Math.abs(reported - predicted) > 0.38 || reported + 0.08 < clock.time) clock.time = reported;
      else clock.time = predicted + Math.max(-0.04, Math.min(0.04, reported - predicted)) * 0.12;
      clock.at = now;
      return clock.time;
    }
    const el = state.mediaType === 'video' ? $('videoPlayer') : $('audioPlayer');
    return Number(el && el.currentTime) || 0;
  }
  function activeMedia() { return state.mediaType === 'video' ? $('videoPlayer') : $('audioPlayer'); }
  function pauseMedia() {
    if (state.mediaType === 'youtube' && state.yt && state.yt.pauseVideo) { state.ytClock.time = currentTime(); state.ytClock.at = performance.now(); state.ytClock.playing = false; state.yt.pauseVideo(); }
    else { const m = activeMedia(); if (m) m.pause(); }
  }
  async function playMedia() {
    if (state.mediaType === 'youtube' && state.yt && state.yt.playVideo) { state.ytClock.time = currentTime(); state.ytClock.at = performance.now(); state.ytClock.rate = Number($('playbackSpeed').value) || 1; state.ytClock.playing = true; state.yt.playVideo(); return; }
    const m = activeMedia(); if (!m) return;
    m.playbackRate = Number($('playbackSpeed').value) || 1;
    try { await m.play(); } catch (e) { toast('再生できません。画面をタップして再度スタートしてください。'); }
  }
  function setMediaTime(time) {
    const t = Math.max(0, Number(time) || 0);
    if (state.mediaType === 'youtube' && state.yt && state.yt.seekTo) { state.ytClock.time = t; state.ytClock.at = performance.now(); state.ytClock.ready = true; state.yt.seekTo(t, true); }
    else { const m = activeMedia(); if (m && Number.isFinite(m.duration)) m.currentTime = Math.min(t, Math.max(0, m.duration - 0.05)); }
  }
  function songLabel() { return state.title || 'Untitled'; }
  function trackKey() {
    const signature = stableSeed(state.chart.map(n => `${n.time.toFixed(3)}:${n.lane}:${n.type}:${Number(n.duration || 0).toFixed(2)}`).join('|')).toString(36);
    const base = `${state.trackId || songLabel().toLowerCase().replace(/[^a-z0-9ぁ-んァ-ヶ一-龠_-]/g, '').slice(0, 32)}-${state.difficulty}-${state.laneCount}-${state.bpm}-${signature}`;
    return base.replace(/[^a-zA-Z0-9:_-]/g, '-').slice(0, 110) || 'unknown-track';
  }
  function updateTrackInfo() {
    $('trackTitle').textContent = songLabel();
    $('trackMeta').textContent = state.mediaType === 'youtube' ? `YouTube · BPM ${state.bpm}` : (state.file ? `${state.file.name} · ${Math.max(1, Math.round((state.file.size || 0) / 1024))} KB` : 'MP3 / MP4 または YouTube を追加');
    $('chartBadge').textContent = state.ready ? `${state.chart.length} NOTES` : 'NO CHART';
    $('chartBadge').classList.toggle('ready', state.ready);
    $('editorSongTitle').textContent = songLabel();
    $('rankingTrack').textContent = state.ready ? `${songLabel()} · ${state.difficulty.toUpperCase()} · ${state.laneCount} LANES · BPM ${state.bpm}` : '曲を選ぶとランキングに参加できます。';
    if (socket && socket.connected && state.ready) socket.emit('join-track', trackKey());
    updateLaneControls();
  }
  function updateLaneControls() {
    const n = state.laneCount;
    $('keyHint').textContent = '判定ラインの好きなレーンをタップ';
    $('editLane').innerHTML = Array.from({ length: n }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('');
    drawEditor();
  }
  function stableSeed(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function seeded(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
  function makeBeatChart(durationSec, seedText) {
    const conf = DIFF[state.difficulty]; const period = 60 / Math.max(40, Math.min(260, state.bpm)) * conf.step;
    const rand = seeded(stableSeed(seedText)); const notes = []; const maxTime = Math.max(20, durationSec || 180);
    let i = 0, lastTime = -10, lastLane = -1;
    for (let t = Math.max(0, state.offset); t < maxTime - 0.2 && notes.length < 12000; t += period, i++) {
      if (t - lastTime < conf.minGap || rand() > conf.density) continue;
      let lane = Math.floor(rand() * state.laneCount);
      if (state.laneCount > 1 && lane === lastLane && rand() < 0.72) lane = (lane + 1 + Math.floor(rand() * (state.laneCount - 1))) % state.laneCount;
      let type = 'tap';
      const specialChance = state.difficulty === 'master' ? 0.055 : state.difficulty === 'expert' ? 0.06 : 0.02;
      if (rand() < specialChance) type = rand() > 0.55 ? 'hold' : 'flick';
      notes.push({ id: `n${i}-${Math.round(t * 1000)}`, time: Number(t.toFixed(3)), lane, type, duration: type === 'hold' ? Number((0.55 + rand() * 0.55).toFixed(2)) : 0.0 });
      lastTime = t; lastLane = lane;
    }
    return notes;
  }
  async function analyzeFile(file) {
    if (!file || !window.AudioContext) return null;
    try {
      const audioCtx = state.audioCtx || (state.audioCtx = new AudioContext());
      const buffer = await file.arrayBuffer();
      const audio = await audioCtx.decodeAudioData(buffer.slice(0));
      const samples = audio.getChannelData(0), sampleRate = audio.sampleRate;
      const win = Math.max(256, Math.floor(sampleRate * 0.02));
      const energies = [];
      for (let p = 0; p < samples.length; p += win) {
        let sum = 0; const end = Math.min(samples.length, p + win);
        for (let j = p; j < end; j++) sum += samples[j] * samples[j];
        energies.push(Math.sqrt(sum / Math.max(1, end - p)));
      }
      const flux = energies.map((v, i) => Math.max(0, v - (energies[i - 1] || 0) * 0.82));
      const sorted = flux.slice().sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length * 0.55)] || 0;
      const floor = Math.max(median * 1.12, 0.00035);
      const blockSize = Math.max(1, Math.round(sampleRate / win));
      const blockPeaks = [];
      for (let i = 0; i < flux.length; i += blockSize) {
        let peak = 0;
        for (let j = i; j < Math.min(flux.length, i + blockSize); j++) if (flux[j] > peak) peak = flux[j];
        blockPeaks.push(peak);
      }
      const minGap = Math.max(2, Math.round(0.12 / (win / sampleRate)));
      const hits = [];
      let last = -minGap;
      for (let i = 2; i < flux.length - 2; i++) {
        const block = Math.floor(i / blockSize);
        const localPeak = Math.max(blockPeaks[block - 1] || 0, blockPeaks[block] || 0, blockPeaks[block + 1] || 0);
        const threshold = Math.max(floor, localPeak * 0.10);
        const v = flux[i];
        if (v > threshold && v >= flux[i - 1] && v >= flux[i + 1] && i - last >= minGap) {
          hits.push((i + 0.5) * win / sampleRate);
          last = i;
        }
      }
      state.mediaDuration = audio.duration;
      return { hits, duration: audio.duration };
    } catch (err) {
      console.warn('Audio analysis fallback:', err && err.message);
      return null;
    }
  }
  function chartFromHits(hits, seedText) {
    const conf = DIFF[state.difficulty]; const rand = seeded(stableSeed(seedText)); const notes = [];
    let lastTime = -10, lastLane = -1;
    hits.forEach((raw, idx) => {
      if (rand() > conf.density) return;
      const time = Number((raw + state.offset).toFixed(3));
      if (time < 0.08 || time - lastTime < conf.minGap) return;
      let lane = Math.floor(rand() * state.laneCount);
      if (state.laneCount > 1 && lane === lastLane && rand() < 0.7) lane = (lane + 1) % state.laneCount;
      let type = 'tap';
      const specialChance = state.difficulty === 'master' ? 0.055 : state.difficulty === 'expert' ? 0.06 : 0.02;
      if (rand() < specialChance) type = rand() > 0.55 ? 'flick' : 'hold';
      notes.push({ id: `a${idx}-${Math.round(time * 1000)}`, time, lane, type, duration: type === 'hold' ? Number((0.55 + rand() * 0.55).toFixed(2)) : 0 });
      lastTime = time; lastLane = lane;
    });
    return notes;
  }
  async function generateChart() {
    const file = state.file;
    state.bpm = Math.max(40, Math.min(260, Number($('bpm').value) || 120));
    state.offset = Number($('offset').value) || 0;
    state.laneCount = Number($('laneCount').value) || 5;
    state.difficulty = $('difficulty').value;
    $('generationMessage').textContent = '譜面を生成しています…';
    const exactDuration = Math.max(Number(duration()) || 0, Number(state.mediaDuration) || 0);
    let notes = null;
    if (state.source === 'file' && file && $('autoAnalyze').checked) {
      const analysis = await analyzeFile(file);
      if (analysis && analysis.hits.length > 3) {
        notes = chartFromHits(analysis.hits, `${file.name}:${file.size}:${state.difficulty}:${state.laneCount}`);
        $('generationMessage').textContent = `音源解析完了 · ${analysis.hits.length}個のリズム候補から生成しました。`;
      }
    }
    if (!notes || notes.length < 8) {
      const chartDuration = exactDuration > 0 ? exactDuration : 180;
      notes = makeBeatChart(chartDuration, `${state.trackId}:${state.difficulty}:${state.laneCount}:${state.bpm}`);
      $('generationMessage').textContent = state.source === 'youtube' ? 'YouTube用のBPMベース譜面を生成しました。' : '音源解析が不十分なため、曲全体の長さに合わせたBPMベース譜面を生成しました。';
    }
    state.chart = notes.sort((a, b) => a.time - b.time);
    state.ready = state.chart.length > 0;
    const chartEnd = state.chart.length ? state.chart[state.chart.length - 1].time : 0;
    state.sectionEnd = exactDuration > 0 ? exactDuration : Math.max(30, Math.ceil(chartEnd + 5));
    $('practiceEnd').value = state.sectionEnd.toFixed(1);
    $('generationMessage').textContent += ` · ${state.chart.length}ノーツ／譜面終端 ${Math.floor(chartEnd / 60)}:${String(Math.floor(chartEnd % 60)).padStart(2,'0')}`;
    updateTrackInfo(); renderNoteList(); drawEditor();
    toast(`${state.chart.length}個のノーツを生成しました`);
  }
  async function loadFile(file) {
    if (!file) return;
    const isVideo = file.type.startsWith('video/') || /\.mp4$/i.test(file.name);
    if (!file.type.startsWith('audio/') && !isVideo && !/\.(mp3|mp4|m4a|wav|ogg|aac)$/i.test(file.name)) { toast('対応していないファイル形式です'); return; }
    state.file = file; state.mediaType = isVideo ? 'video' : 'audio'; state.source = 'file'; state.youtubeId = ''; state.title = file.name.replace(/\.[^.]+$/, ''); state.mediaDuration = 0; state.trackId = `local-${stableSeed(`${file.name}:${file.size}`).toString(36)}`;
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = URL.createObjectURL(file);
    const audio = $('audioPlayer'), video = $('videoPlayer');
    audio.pause(); video.pause(); $('youtubeHost').classList.remove('active'); audio.removeAttribute('src'); video.removeAttribute('src'); audio.hidden = isVideo; video.hidden = !isVideo;
    const target = isVideo ? video : audio;
    target.src = state.objectUrl;
    const metadataPromise = waitForMediaMetadata(target);
    target.load();
    $('fileStatus').textContent = `${file.name} を読み込みました。譜面を生成しています…`;
    $('youtubeHost').classList.remove('active'); setSource('file');
    updateTrackInfo();
    const exactDuration = await metadataPromise;
    if (state.file !== file) return;
    if (exactDuration > 0) {
      state.mediaDuration = exactDuration;
      state.sectionEnd = exactDuration;
      $('practiceEnd').value = exactDuration.toFixed(1);
    }
    await generateChart();
  }
  function parseYoutubeId(url) {
    try {
      const u = new URL(url);
      if (u.hostname.endsWith('youtu.be')) return u.pathname.slice(1).split('/')[0];
      if (u.hostname.includes('youtube.com') || u.hostname.includes('youtube-nocookie.com')) {
        if (u.searchParams.get('v')) return u.searchParams.get('v');
        const m = u.pathname.match(/\/(?:embed|shorts|live)\/([^/?]+)/); return m ? m[1] : '';
      }
    } catch { /* invalid URL */ }
    return '';
  }
  function loadYoutube() {
    const id = parseYoutubeId($('youtubeUrl').value.trim());
    if (!id || !/^[a-zA-Z0-9_-]{11}$/.test(id)) { toast('YouTube URLを確認してください'); return; }
    state.file = null; state.mediaType = 'youtube'; state.youtubeId = id; state.trackId = `yt-${id}`; state.title = `YouTube · ${id}`; state.mediaDuration = 0; state.ready = false; state.chart = []; state.yt = null; state.ytClock.ready = false; state.ytClock.playing = false;
    $('audioPlayer').pause(); $('videoPlayer').pause(); $('youtubeHost').classList.add('active'); setSource('youtube'); updateTrackInfo();
    if (window.YT && window.YT.Player) createYoutubePlayer(id);
    else if (!document.querySelector('script[data-youtube-api]')) {
      const script = document.createElement('script'); script.src = 'https://www.youtube.com/iframe_api'; script.dataset.youtubeApi = '1'; document.head.appendChild(script);
      window.onYouTubeIframeAPIReady = () => createYoutubePlayer(id);
    }
    state.bpm = Number($('bpm').value) || 120; state.offset = Number($('offset').value) || 0;
  }
  function createYoutubePlayer(id) {
    if (!window.YT || !window.YT.Player) return;
    const host = $('youtubeHost'); host.innerHTML = '<div id="youtubeFrame"></div>'; host.classList.add('active');
    state.yt = new YT.Player('youtubeFrame', { width: '100%', height: '100%', videoId: id, playerVars: { playsinline: 1, rel: 0, modestbranding: 1, controls: 0, disablekb: 1, fs: 0 }, events: {
      onReady: () => {
        if (state.mediaType !== 'youtube' || state.youtubeId !== id) return;
        const total = Number(state.yt.getDuration()) || 0;
        if (total > 0) { state.mediaDuration = total; state.sectionEnd = total; $('practiceEnd').value = total.toFixed(1); }
        updateTrackInfo();
        generateChart();
      },
      onStateChange: e => { if (e.data === YT.PlayerState.PLAYING) { state.ytClock.time = state.yt.getCurrentTime() || 0; state.ytClock.at = performance.now(); state.ytClock.rate = Number($('playbackSpeed').value) || 1; state.ytClock.playing = true; state.ytClock.ready = true; } else if (e.data === YT.PlayerState.PAUSED || e.data === YT.PlayerState.ENDED) { state.ytClock.time = state.yt.getCurrentTime() || state.ytClock.time; state.ytClock.at = performance.now(); state.ytClock.playing = false; } if (e.data === YT.PlayerState.ENDED && state.running && !state.loop) finishGame(); },
      onError: () => toast('この動画は埋め込み再生できません')
    } });
  }
  function hitY() { return canvas.height * 0.82; }
  function fitCanvas() {
    const rect = canvas.getBoundingClientRect(); const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.floor(rect.width * dpr)); canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    drawGame();
  }
  function laneBounds(lane) {
    const total = canvas.width * 0.72; const left = (canvas.width - total) / 2; const w = total / state.laneCount;
    return { x: left + lane * w, w, left, total };
  }
  function colorForLane(lane) {
    const colors = ['#69e9ff', '#8b9dff', '#bf8cff', '#ff81c6', '#ffc77a', '#82edc6', '#81b9ff'];
    return colors[lane % colors.length];
  }
  function roundedRect(c, x, y, w, h, r) { c.beginPath(); c.roundRect(x, y, w, h, r); }
  function drawNote(c, note, y, scale, pxPerSec, now, judgeY) {
    const b = laneBounds(note.lane), pad = b.w * 0.11, x = b.x + pad, w = b.w - pad * 2;
    const h = Math.max(8, 11 * scale), color = colorForLane(note.lane);
    if (note.type === 'hold') {
      const endY = judgeY - ((note.time + (note.duration || 0.7)) - now) * pxPerSec;
      const headY = note.hit ? judgeY : y;
      const top = Math.min(headY, endY), body = Math.max(7, Math.abs(headY - endY));
      const grd = c.createLinearGradient(x, top, x, top + body);
      grd.addColorStop(0, color + '44'); grd.addColorStop(1, color + 'cc');
      c.shadowBlur = 10 * scale; c.shadowColor = color;
      roundedRect(c, x + w * 0.28, top, w * 0.44, body, Math.min(10, w * 0.15));
      c.fillStyle = grd; c.fill();
      c.strokeStyle = color; c.lineWidth = Math.max(2, 3 * scale); c.stroke();
      c.shadowBlur = 0;
    }
    if (note.hit && note.type === 'hold') {
      c.fillStyle = color; c.shadowBlur = 12 * scale; c.shadowColor = color;
      roundedRect(c, x, judgeY - h, w, h * 2, 7 * scale); c.fill(); c.shadowBlur = 0;
      return;
    }
    const grd = c.createLinearGradient(x, y - h, x + w, y + h);
    grd.addColorStop(0, color); grd.addColorStop(1, '#fff');
    c.shadowBlur = 13 * scale; c.shadowColor = color; c.fillStyle = grd;
    if (note.type === 'flick') {
      c.beginPath(); c.moveTo(x, y); c.lineTo(x + w * .72, y - h); c.lineTo(x + w, y); c.lineTo(x + w * .72, y + h); c.lineTo(x, y); c.closePath(); c.fill();
    } else {
      roundedRect(c, x, y - h, w, h * 2, 7 * scale); c.fill();
    }
    c.shadowBlur = 0;
  }
  function drawGame() {
    if (!ctx || !canvas.width) return;
    const w = canvas.width, h = canvas.height, hy = hitY();
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(7, 13, 29, 0.24)'; ctx.fillRect(0, 0, w, h);
    const total = w * .72, left = (w - total) / 2, lw = total / state.laneCount;
    for (let i = 0; i < state.laneCount; i++) {
      const x = left + lw * i; ctx.fillStyle = i % 2 ? 'rgba(24,42,70,0.38)' : 'rgba(30,51,82,0.42)'; ctx.fillRect(x + 1, 0, lw - 2, h);
      ctx.strokeStyle = 'rgba(139,234,255,0.28)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
      ctx.fillStyle = colorForLane(i) + '88'; ctx.fillRect(x + 4, hy - 2, lw - 8, 4);
      ctx.fillStyle = '#b6c8e5'; ctx.font = `${Math.max(9, lw * .22)}px system-ui`; ctx.textAlign = 'center'; ctx.fillText(KEYS[i], x + lw / 2, h - 10);
    }
    ctx.strokeStyle = '#b3f7ff'; ctx.shadowBlur = 15; ctx.shadowColor = '#69e9ff'; ctx.lineWidth = Math.max(3, h * .008); ctx.beginPath(); ctx.moveTo(left, hy); ctx.lineTo(left + total, hy); ctx.stroke(); ctx.shadowBlur = 0;
    const t = state.running || state.paused ? currentTime() : 0;
    const speed = Number($('noteSpeed').value) || 2; const pxPerSec = h * (.42 + speed * .17);
    const notes = state.noteQueue.filter(n => !n.done);
    notes.forEach(note => {
      const y = note.hit && note.type === 'hold' ? hy : hy - (note.time - t) * pxPerSec;
      if ((note.hit && note.type === 'hold') || (y > -50 && y < h + 50)) drawNote(ctx, note, y, Math.max(.65, h / 420), pxPerSec, t, hy);
    });
    state.activeHolds.forEach(hold => { const b = laneBounds(hold.lane); const pulse = Math.sin(Date.now() / 90) * 2; ctx.fillStyle = colorForLane(hold.lane); ctx.globalAlpha = .8; roundedRect(ctx, b.x + b.w * .22, hy - 8, b.w * .56, 7 + pulse, 7); ctx.fill(); ctx.globalAlpha = 1; });
  }
  function initGame() {
    state.score = 0; state.combo = 0; state.maxCombo = 0; state.perfect = 0; state.great = 0; state.good = 0; state.miss = 0; state.judged = 0;
    state.noteQueue = state.chart.map(n => ({ ...n, done: false, hit: false, holding: false })); state.activeHolds = []; state.heldKeys.clear();
    const requestedStart = Math.max(0, Number($('practiceStart').value) || 0), requestedEnd = Number($('practiceEnd').value);
    state.sectionStart = state.loop ? requestedStart : 0;
    state.sectionEnd = state.loop ? Math.max(state.sectionStart + 1, requestedEnd > state.sectionStart ? requestedEnd : (duration() || (state.chart[state.chart.length - 1]?.time || 30) + 3)) : (duration() || (state.chart[state.chart.length - 1]?.time || 30) + 3);
    state.noteQueue = state.noteQueue.filter(n => n.time >= state.sectionStart - .5 && n.time <= state.sectionEnd + .5);
    updateScore();
  }
  function updateScore() {
    $('scoreValue').textContent = String(state.score).padStart(7, '0'); $('comboValue').textContent = state.combo.toLocaleString();
    const acc = state.judged ? ((state.perfect + state.great * .8 + state.good * .5) / state.judged * 100) : 100;
    $('accuracyValue').textContent = `${acc.toFixed(2)}%`;
  }
  function showJudge(text, color) {
    const el = $('judgement'); el.textContent = text; el.style.color = color; el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  }
  function sound(frequency, durationMs = 65, volume = .04) {
    try {
      if (!state.audioCtx) state.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const c = state.audioCtx; if (c.state === 'suspended') c.resume(); const osc = c.createOscillator(); const gain = c.createGain();
      osc.type = 'sine'; osc.frequency.setValueAtTime(frequency, c.currentTime); gain.gain.setValueAtTime(volume, c.currentTime); gain.gain.exponentialRampToValueAtTime(.001, c.currentTime + durationMs / 1000);
      osc.connect(gain); gain.connect(c.destination); osc.start(); osc.stop(c.currentTime + durationMs / 1000);
    } catch { /* sound is optional */ }
  }
  async function unlockAudio() {
    try {
      if (!state.audioCtx) state.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (state.audioCtx.state !== 'running') await state.audioCtx.resume();
    } catch (err) {
      console.warn('Audio output could not be unlocked:', err && err.message);
    }
  }
  function playHitSound(lane, grade) {
    try {
      if (!state.audioCtx) state.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const c = state.audioCtx;
      if (c.state !== 'running') c.resume().catch(() => {});
      const start = c.currentTime, osc = c.createOscillator(), overtone = c.createOscillator(), gain = c.createGain();
      osc.type = 'triangle'; osc.frequency.setValueAtTime(680 + lane * 62, start);
      osc.frequency.exponentialRampToValueAtTime(grade === 'PERFECT' ? 1180 : 900, start + 0.055);
      overtone.type = 'sine'; overtone.frequency.setValueAtTime(1500 + lane * 40, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.16, start + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.15);
      osc.connect(gain); overtone.connect(gain); gain.connect(c.destination);
      osc.start(start); overtone.start(start); osc.stop(start + 0.155); overtone.stop(start + 0.12);
    } catch (err) {
      console.warn('Hit sound failed:', err && err.message);
    }
  }
  function judgeNote(note, delta) {
    const abs = Math.abs(delta); let label, points, color;
    if (abs <= .055) { label = 'PERFECT'; points = 1000; color = '#ffe17c'; state.perfect++; }
    else if (abs <= .105) { label = 'GREAT'; points = 700; color = '#80eaff'; state.great++; }
    else if (abs <= .18) { label = 'GOOD'; points = 400; color = '#9eeab8'; state.good++; }
    else { return false; }
    state.judged++; state.combo++; state.maxCombo = Math.max(state.maxCombo, state.combo); state.score += points + Math.min(state.combo, 1000);
    showJudge(label, color); playHitSound(note.lane, label);
    if (note.type === 'hold') state.activeHolds.push({ note, lane: note.lane, end: note.time + (note.duration || .7), start: note.time, name: KEYS[note.lane], broken: false });
    updateScore(); return true;
  }
  function missNote(note) {
    note.done = true; state.miss++; state.judged++; state.combo = 0; showJudge('MISS', '#ff86b6'); updateScore();
  }
  function judgeClock() { return currentTime() + state.syncOffset; }
  function hitLane(lane) {
    if (!state.running) return false;
    const t = judgeClock(); let best = null, distance = Infinity;
    for (const note of state.noteQueue) {
      if (note.done || note.lane !== lane) continue;
      const d = note.time - t, abs = Math.abs(d);
      if (abs < distance) { distance = abs; best = note; }
    }
    if (!best || distance > 0.18) { sound(190, 35, .012); return false; }
    if (best.type === 'hold') best.hit = true;
    else best.done = true;
    const accepted = judgeNote(best, t - best.time);
    if (!accepted) { best.done = false; best.hit = false; }
    return accepted;
  }
  function stagePointerDown(event) {
    if (!state.running || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const rect = canvas.getBoundingClientRect(); if (!rect.width || !rect.height) return;
    const x = (event.clientX - rect.left) * (canvas.width / rect.width);
    const y = (event.clientY - rect.top) * (canvas.height / rect.height);
    const lineY = hitY(), tolerance = Math.max(30 * (canvas.height / rect.height), canvas.height * 0.055);
    if (Math.abs(y - lineY) > tolerance) return;
    const total = canvas.width * 0.72, left = (canvas.width - total) / 2;
    if (x < left || x >= left + total) return;
    const lane = Math.min(state.laneCount - 1, Math.floor((x - left) / (total / state.laneCount)));
    if ([...state.pointerLanes.values()].includes(lane)) return;
    event.preventDefault(); state.pointerLanes.set(event.pointerId, lane);
    try { canvas.setPointerCapture(event.pointerId); } catch { /* unsupported */ }
    state.heldKeys.add(lane); hitLane(lane);
  }
  function stagePointerUp(event) {
    const lane = state.pointerLanes.get(event.pointerId); if (lane === undefined) return;
    state.pointerLanes.delete(event.pointerId); keyUp(KEYS[lane]);
  }
  function keyDown(key) {
    const normalized = key.toUpperCase(); const lane = KEYS.findIndex(k => k.toUpperCase() === normalized);
    if (lane < 0 || lane >= state.laneCount || state.heldKeys.has(lane)) return;
    state.heldKeys.add(lane); hitLane(lane);
    const button = document.querySelector(`.touch-key[data-lane="${lane}"]`); if (button) button.classList.add('pressed');
  }
  function keyUp(key) {
    const normalized = key.toUpperCase(), lane = KEYS.findIndex(k => k.toUpperCase() === normalized);
    if (lane < 0) return;
    state.heldKeys.delete(lane);
    const t = judgeClock();
    for (const hold of state.activeHolds.filter(h => h.lane === lane && !h.broken)) {
      hold.broken = true;
      hold.note.done = true;
      if (t >= hold.end - 0.14) {
        state.score += 500;
        showJudge('HOLD +', '#c7a0ff');
        sound(1040, 70, .045);
      } else {
        state.combo = 0;
        showJudge('HOLD BREAK', '#ff91bd');
      }
    }
    state.activeHolds = state.activeHolds.filter(h => !h.broken);
    updateScore();
  }
  function finishGame() {
    if (!state.running && !state.paused) return;
    state.running = false; state.paused = false; cancelAnimationFrame(state.raf); pauseMedia(); state.pointerLanes.clear(); state.heldKeys.clear();
    const accuracy = state.judged ? (state.perfect + state.great * .8 + state.good * .5) / state.judged * 100 : 0;
    const result = { title: songLabel(), score: state.score, accuracy, combo: state.maxCombo, difficulty: state.difficulty, lanes: state.laneCount, date: new Date().toISOString() };
    const rows = getRecords(); rows.unshift(result); setRecords(rows);
    const rank = state.score >= 950000 ? 'S+' : state.score >= 900000 ? 'S' : state.score >= 800000 ? 'A' : state.score >= 650000 ? 'B' : 'C';
    $('overlayTitle').textContent = `RESULT · ${rank}`; $('overlayText').textContent = `${state.score.toLocaleString()} SCORE · ${accuracy.toFixed(2)}% · MAX ${state.maxCombo} COMBO`;
    $('startGame').textContent = '↻ PLAY AGAIN'; $('stageOverlay').classList.remove('hidden');
    if (socket && socket.connected && state.ready) socket.emit('submit-score', { trackKey: trackKey(), name: state.name, score: state.score, accuracy, combo: state.maxCombo });
    renderRecords(); syncOnline(); updateScore(); toast('プレイ記録を保存しました');
  }
  function gameFrame(ts) {
    if (!state.running) return;
    const t = currentTime();
    if (state.loop && t >= state.sectionEnd - .08) {
      setMediaTime(state.sectionStart);
      state.noteQueue = state.chart.filter(n => n.time >= state.sectionStart - .5 && n.time <= state.sectionEnd + .5).map(n => ({ ...n, done: false, hit: false, holding: false }));
      state.activeHolds = []; state.heldKeys.clear(); state.pointerLanes.clear();
      state.raf = requestAnimationFrame(gameFrame); return;
    }
    for (const note of state.noteQueue) {
      if (!note.done && !note.hit && t - note.time > .19) missNote(note);
    }
    for (const hold of state.activeHolds) {
      if (hold.broken || t < hold.end) continue;
      hold.broken = true;
      hold.note.done = true;
      if (state.heldKeys.has(hold.lane)) {
        state.score += 500;
        showJudge('HOLD +', '#c7a0ff');
        sound(1040, 70, .045);
      } else {
        state.combo = 0;
        showJudge('HOLD BREAK', '#ff91bd');
      }
    }
    state.activeHolds = state.activeHolds.filter(h => !h.broken);
    updateScore();
    drawGame();
    if (socket && socket.connected && ts - state.lastGhostAt > 850) {
      state.lastGhostAt = ts;
      socket.emit('ghost-update', { trackKey: trackKey(), name: state.name, score: state.score, combo: state.combo, time: t, state: 'playing' });
    }
    const mediaDuration = duration();
    if (!state.loop && mediaDuration > 0 && t >= mediaDuration - 0.06) { finishGame(); return; }
    if (!mediaDuration && state.mediaType !== 'youtube' && t > (state.chart[state.chart.length - 1]?.time || 0) + 3) { finishGame(); return; }
    state.raf = requestAnimationFrame(gameFrame);
  }
  async function startGame() {
    if (!state.ready || !state.chart.length) { toast('先に曲を追加して譜面を生成してください'); return; }
    if (!state.running && !document.fullscreenElement && $('gamePanel').requestFullscreen) { try { const request = $('gamePanel').requestFullscreen(); if (request && request.catch) request.catch(() => {}); } catch { /* fullscreen is optional */ } }
    if (state.running) return;
    await unlockAudio();
    if (state.paused) { state.paused = false; state.running = true; await playMedia(); state.raf = requestAnimationFrame(gameFrame); $('stageOverlay').classList.add('hidden'); return; }
    state.loop = $('loopPractice').checked; initGame();
    const start = state.sectionStart;
    setMediaTime(start); await playMedia();
    state.running = true; state.paused = false; $('stageOverlay').classList.add('hidden'); state.lastGhostAt = 0;
    state.raf = requestAnimationFrame(gameFrame); drawGame();
  }
  function pauseGame() {
    if (!state.running) return;
    state.running = false; state.paused = true; cancelAnimationFrame(state.raf); pauseMedia(); state.pointerLanes.clear(); state.heldKeys.clear();
    $('overlayTitle').textContent = 'PAUSED'; $('overlayText').textContent = '続きから再開できます。'; $('startGame').textContent = '▶ RESUME'; $('stageOverlay').classList.remove('hidden');
  }
  function restartGame() { if (!state.ready) return; state.running = false; state.paused = false; cancelAnimationFrame(state.raf); pauseMedia(); state.loop = $('loopPractice').checked; initGame(); setMediaTime(state.sectionStart); $('overlayTitle').textContent = 'READY TO PLAY?'; $('overlayText').textContent = '準備ができたらスタート！'; $('startGame').textContent = '▶ START'; $('stageOverlay').classList.remove('hidden'); drawGame(); }
  function renderNoteList() {
    $('editorCount').textContent = `${state.chart.length} NOTES`;
    if (!state.chart.length) { $('noteList').innerHTML = '<div class="empty-list">譜面を生成するとノーツが表示されます。</div>'; return; }
    $('noteList').innerHTML = state.chart.slice(0, 800).map((n, i) => `<div class="note-row"><span class="note-time">${n.time.toFixed(2)}s</span><span>LANE ${n.lane + 1}</span><span class="note-chip ${n.type}">${n.type.toUpperCase()}</span><span>${n.type === 'hold' ? `${n.duration.toFixed(1)}s` : '—'}</span><button class="delete-note" data-delete="${i}" aria-label="delete">×</button></div>`).join('');
  }
  function drawEditor() {
    if (!ectx || !editorCanvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2); const width = Math.max(300, editorCanvas.clientWidth || 600);
    editorCanvas.width = Math.floor(width * dpr); editorCanvas.height = Math.floor(150 * dpr); editorCanvas.style.height = '150px';
    const c = ectx, w = editorCanvas.width, h = editorCanvas.height; c.clearRect(0, 0, w, h); c.fillStyle = '#091425'; c.fillRect(0, 0, w, h);
    const left = 26 * dpr, usable = w - left - 12 * dpr, lanes = state.laneCount, laneW = usable / lanes;
    for (let i = 0; i < lanes; i++) { c.fillStyle = i % 2 ? '#172a45' : '#1d3452'; c.fillRect(left + i * laneW, 0, laneW - 1, h); c.strokeStyle = '#ffffff13'; c.beginPath(); c.moveTo(left + i * laneW, 0); c.lineTo(left + i * laneW, h); c.stroke(); }
    const maxT = Math.max(15, Math.min(duration() || 60, state.chart[state.chart.length - 1]?.time + 5 || 60));
    for (let i = 0; i <= 6; i++) { const x = left + usable * i / 6; c.fillStyle = '#8194b5'; c.font = `${9 * dpr}px system-ui`; c.fillText(`${Math.round(maxT * i / 6)}s`, x + 2, h - 5); }
    state.chart.slice(0, 2000).forEach(n => { const x = left + usable * Math.min(1, n.time / maxT), y = 16 * dpr + n.lane * ((h - 35 * dpr) / lanes); c.fillStyle = n.type === 'hold' ? '#c39bff' : n.type === 'flick' ? '#ffc77a' : colorForLane(n.lane); c.shadowBlur = 5 * dpr; c.shadowColor = c.fillStyle; c.fillRect(x - 2 * dpr, y, 5 * dpr, 17 * dpr); c.shadowBlur = 0; });
  }
  function addNote(time = Number($('editTime').value), lane = Number($('editLane').value) - 1, type = $('editType').value) {
    if (!Number.isFinite(time) || time < 0 || lane < 0 || lane >= state.laneCount) { toast('時間とレーンを確認してください'); return; }
    state.chart.push({ id: `m${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, time: Number(time.toFixed(3)), lane, type, duration: type === 'hold' ? Math.max(.2, Math.min(5, Number($('editDuration').value) || .8)) : 0 });
    state.chart.sort((a, b) => a.time - b.time); state.ready = true; updateTrackInfo(); renderNoteList(); drawEditor(); toast('ノーツを追加しました');
  }
  function exportChart() {
    if (!state.chart.length) { toast('書き出す譜面がありません'); return; }
    const blob = new Blob([JSON.stringify({ app: 'BEAT DROP', version: 1, title: songLabel(), bpm: state.bpm, laneCount: state.laneCount, difficulty: state.difficulty, notes: state.chart }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${songLabel().replace(/[^a-zA-Z0-9ぁ-んァ-ヶ一-龠_-]/g, '_')}-chart.json`; a.click(); URL.revokeObjectURL(a.href);
  }
  async function importChart(file) {
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data.notes) || data.notes.length > 5000) throw new Error('譜面データが正しくありません');
      state.laneCount = Math.max(4, Math.min(7, Number(data.laneCount) || 5)); state.bpm = Math.max(40, Math.min(260, Number(data.bpm) || 120));
      state.difficulty = ['easy', 'normal', 'hard', 'expert', 'master'].includes(data.difficulty) ? data.difficulty : 'normal';
      state.chart = data.notes.map((n, i) => ({ id: `imp${i}`, time: Math.max(0, Number(n.time) || 0), lane: Math.max(0, Math.min(state.laneCount - 1, Math.floor(Number(n.lane) || 0))), type: ['tap', 'hold', 'flick'].includes(n.type) ? n.type : 'tap', duration: Math.max(0, Math.min(5, Number(n.duration) || 0)) })).sort((a, b) => a.time - b.time);
      $('laneCount').value = String(state.laneCount); $('difficulty').value = state.difficulty; $('bpm').value = state.bpm; state.ready = true; updateTrackInfo(); renderNoteList(); drawEditor(); toast('譜面JSONを読み込みました');
    } catch (e) { toast(e.message || 'JSONを読み込めません'); }
  }
  function renderRecords() {
    const rows = getRecords(); $('playCount').textContent = rows.length;
    $('bestScore').textContent = rows.length ? Math.max(...rows.map(r => r.score)).toLocaleString() : '0';
    $('avgAccuracy').textContent = rows.length ? `${(rows.reduce((s, r) => s + Number(r.accuracy || 0), 0) / rows.length).toFixed(2)}%` : '—';
    $('recordList').innerHTML = rows.length ? rows.slice(0, 25).map((r, i) => `<div class="record-row"><div class="record-rank">${i + 1}</div><div class="record-song"><b>${safeText(r.title)}</b><small>${String(r.difficulty).toUpperCase()} · ${r.lanes} LANES · ${new Date(r.date).toLocaleDateString()}</small></div><div class="record-score">${Number(r.score).toLocaleString()}</div><div class="record-meta">${Number(r.accuracy).toFixed(2)}% · ${r.combo} COMBO</div></div>`).join('') : '<div class="empty-list">まだプレイ記録がありません。</div>';
  }
  function connectOnline() {
    if (!window.io) { $('connectionLabel').textContent = 'オフライン'; $('onlineStatus').textContent = '● 未接続'; return; }
    socket = io({ transports: ['websocket', 'polling'] });
    socket.on('connect', () => { $('connectionLabel').textContent = 'オンライン'; $('onlineStatus').textContent = '● 接続済み'; socket.emit('register', { name: state.name }); if (state.ready) socket.emit('join-track', trackKey()); });
    socket.on('disconnect', () => { $('connectionLabel').textContent = '再接続中'; $('onlineStatus').textContent = '● 接続が切れました'; });
    socket.on('ranking-update', renderRanking);
    socket.on('ghost-update', p => { if (!p || !p.id) return; state.ghosts.set(p.id, p); renderGhosts(); });
    socket.on('racer-left', p => { if (p && p.id) state.ghosts.delete(p.id); renderGhosts(); });
    socket.on('registered', p => { if (p && p.name) $('playerName').value = p.name; });
  }
  function renderRanking(rows) {
    const list = $('rankingList');
    list.innerHTML = rows && rows.length ? rows.map((r, i) => `<div class="rank-row"><span class="rank-no">${String(i + 1).padStart(2, '0')}</span><span class="rank-name">${safeText(r.name)}</span><span class="rank-score">${Number(r.score).toLocaleString()}</span></div>`).join('') : '<div class="empty-list">この譜面のランキングはまだありません。</div>';
  }
  function renderGhosts() {
    const rows = [...state.ghosts.values()].sort((a, b) => b.score - a.score);
    $('ghostList').innerHTML = rows.length ? rows.map(r => `<div class="ghost-row"><span>${safeText(r.name)} <small>${r.state === 'playing' ? 'PLAYING' : '—'}</small></span><b>${Number(r.score).toLocaleString()} <small>· ${Number(r.combo)} COMBO</small></b></div>`).join('') : '<div class="empty-list">同じ譜面でプレイしている人はいません。</div>';
  }
  function syncOnline() {
    $('rankingTrack').textContent = state.ready ? `${songLabel()} · ${state.difficulty.toUpperCase()} · ${state.laneCount} LANES · BPM ${state.bpm}` : '曲を選ぶとランキングに参加できます。';
    if (socket && socket.connected && state.ready) socket.emit('join-track', trackKey());
    renderGhosts();
  }
  function bindEvents() {
    document.querySelectorAll('.nav-btn').forEach(b => b.addEventListener('click', () => view(b.dataset.view)));
    document.querySelectorAll('.source-tab').forEach(b => b.addEventListener('click', () => setSource(b.dataset.source)));
    $('musicFile').addEventListener('change', e => loadFile(e.target.files && e.target.files[0]));
    $('loadYoutube').addEventListener('click', loadYoutube);
    $('youtubeUrl').addEventListener('keydown', e => { if (e.key === 'Enter') loadYoutube(); });
    $('generateChart').addEventListener('click', generateChart);
    $('openEditor').addEventListener('click', () => view('editor'));
    $('startGame').addEventListener('click', startGame); $('pauseGame').addEventListener('click', pauseGame); $('restartGame').addEventListener('click', restartGame);
    $('difficulty').addEventListener('change', () => { state.difficulty = $('difficulty').value; });
    $('laneCount').addEventListener('change', () => { state.laneCount = Number($('laneCount').value); state.chart.forEach(n => n.lane = n.lane % state.laneCount); updateLaneControls(); updateTrackInfo(); renderNoteList(); });
    $('bpm').addEventListener('change', () => state.bpm = Number($('bpm').value) || 120);
    $('offset').addEventListener('change', () => { state.offset = Number($('offset').value) || 0; });
    $('syncOffset').addEventListener('change', () => { state.syncOffset = Math.max(-0.25, Math.min(0.25, (Number($('syncOffset').value) || 0) / 1000)); $('syncOffset').value = String(Math.round(state.syncOffset * 1000)); savePrefs(); });
    $('noteSpeed').addEventListener('input', () => { $('speedValue').textContent = `${Number($('noteSpeed').value).toFixed(1)}x`; });
    $('playbackSpeed').addEventListener('change', () => { const m = activeMedia(); if (m) m.playbackRate = Number($('playbackSpeed').value); if (state.mediaType === 'youtube' && state.yt && state.yt.setPlaybackRate) { state.ytClock.rate = Number($('playbackSpeed').value); state.yt.setPlaybackRate(Number($('playbackSpeed').value)); } });
    $('addNote').addEventListener('click', () => addNote()); $('addAtPlayhead').addEventListener('click', () => { $('editTime').value = currentTime().toFixed(2); addNote(); });
    $('noteList').addEventListener('click', e => { const b = e.target.closest('[data-delete]'); if (!b) return; state.chart.splice(Number(b.dataset.delete), 1); state.ready = state.chart.length > 0; updateTrackInfo(); renderNoteList(); drawEditor(); });
    $('exportChart').addEventListener('click', exportChart); $('importChartBtn').addEventListener('click', () => $('importChartFile').click());
    $('importChartFile').addEventListener('change', e => { if (e.target.files && e.target.files[0]) importChart(e.target.files[0]); e.target.value = ''; });
    $('clearChart').addEventListener('click', () => { state.chart = []; state.ready = false; updateTrackInfo(); renderNoteList(); drawEditor(); });
    $('clearRecords').addEventListener('click', () => { if (confirm('この端末のプレイ記録をすべて消去しますか？')) { setRecords([]); renderRecords(); } });
    $('saveName').addEventListener('click', () => { setName($('playerName').value); toast('プレイヤー名を保存しました'); });
    $('themeSelect').addEventListener('change', () => setTheme($('themeSelect').value));
    $('refreshRanking').addEventListener('click', syncOnline);
    canvas.addEventListener('pointerdown', stagePointerDown, { passive: false });
    canvas.addEventListener('pointerup', stagePointerUp);
    canvas.addEventListener('pointercancel', stagePointerUp);
    canvas.addEventListener('lostpointercapture', stagePointerUp);
    $('fullscreenGame').addEventListener('click', async () => {
      try { if (document.fullscreenElement) await document.exitFullscreen(); else await $('gamePanel').requestFullscreen(); }
      catch { toast('全画面表示に対応していないブラウザです'); }
    });
    document.addEventListener('fullscreenchange', () => { $('fullscreenGame').textContent = document.fullscreenElement ? '⤢ 全画面解除' : '⛶ 全画面'; requestAnimationFrame(fitCanvas); });
    document.addEventListener('keydown', e => { if (e.target.matches('input,select,textarea')) return; if (e.key === 'Escape') { pauseGame(); return; } if (e.key.toLowerCase() === 'p') { state.running ? pauseGame() : (state.paused ? startGame() : null); return; } keyDown(e.key); });
    document.addEventListener('keyup', e => keyUp(e.key));
    $('helpBtn').addEventListener('click', () => $('helpDialog').showModal()); $('footerHelp').addEventListener('click', () => $('helpDialog').showModal());
    $('closeHelp').addEventListener('click', () => $('helpDialog').close()); $('gotIt').addEventListener('click', () => $('helpDialog').close());
    window.addEventListener('resize', fitCanvas);
    const audioEnd = () => { if (state.running && !state.loop) finishGame(); };
    $('audioPlayer').addEventListener('ended', audioEnd); $('videoPlayer').addEventListener('ended', audioEnd);
    ['loadedmetadata','durationchange'].forEach(ev => $('videoPlayer').addEventListener(ev, () => { if (Number.isFinite($('videoPlayer').duration) && $('videoPlayer').duration > 0) { $('practiceEnd').value = $('videoPlayer').duration.toFixed(1); state.sectionEnd = $('videoPlayer').duration; } }));
    ['loadedmetadata','durationchange'].forEach(ev => $('audioPlayer').addEventListener(ev, () => { if (Number.isFinite($('audioPlayer').duration) && $('audioPlayer').duration > 0) { $('practiceEnd').value = $('audioPlayer').duration.toFixed(1); state.sectionEnd = $('audioPlayer').duration; } }));
  }
  function init() {
    readPrefs(); if (!$('playerName').value) $('playerName').value = state.name; bindEvents(); connectOnline(); updateLaneControls(); fitCanvas(); renderRecords();
    $('overlayTitle').textContent = 'READY TO PLAY?'; $('overlayText').textContent = '曲と譜面を準備してスタート！';
    if (!localStorage.getItem(KEY + '-helped')) { $('helpDialog').showModal(); localStorage.setItem(KEY + '-helped', '1'); }
    window.addEventListener('beforeunload', () => { pauseMedia(); if (state.objectUrl) URL.revokeObjectURL(state.objectUrl); });
  }
  init();
})();