'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const KEY = 'beatdrop-v1';
  const KEYS = ['D', 'F', 'J', 'K', 'L', ';', 'A'];
  const DIFF = { easy: { step: 1, density: 0.48, threshold: 0.16 }, normal: { step: 0.5, density: 0.68, threshold: 0.10 }, hard: { step: 0.5, density: 0.9, threshold: 0.075 }, expert: { step: 0.25, density: 1, threshold: 0.055 }, master: { step: 0.25, density: 1, threshold: 0.045 } };
  const state = {
    source: 'file', mediaType: '', file: null, objectUrl: '', title: '', trackId: '', youtubeId: '', yt: null, mediaDuration: 0,
    chart: [], laneCount: 5, difficulty: 'normal', bpm: 120, offset: 0.35, ready: false,
    running: false, paused: false, startTime: 0, score: 0, combo: 0, maxCombo: 0, perfect: 0, great: 0, good: 0, miss: 0,
    judged: 0, noteQueue: [], activeHolds: [], heldKeys: new Set(), raf: 0, lastGhostAt: 0, lastFrame: 0,
    theme: 'cyan', name: 'Player', ghosts: new Map(), loop: false, sectionStart: 0, sectionEnd: 30, audioCtx: null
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
  function savePrefs() { localStorage.setItem(KEY + '-prefs', JSON.stringify({ name: state.name, theme: state.theme })); }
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
    try { const p = JSON.parse(localStorage.getItem(KEY + '-prefs') || '{}'); if (p.name) setName(p.name); if (p.theme) setTheme(p.theme); else setTheme('cyan'); } catch { /* ignore */ }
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
    if (state.mediaType === 'youtube' && state.yt && state.yt.getCurrentTime) return state.yt.getCurrentTime() || 0;
    const el = state.mediaType === 'video' ? $('videoPlayer') : $('audioPlayer');
    return Number(el && el.currentTime) || 0;
  }
  function activeMedia() { return state.mediaType === 'video' ? $('videoPlayer') : $('audioPlayer'); }
  function pauseMedia() {
    if (state.mediaType === 'youtube' && state.yt && state.yt.pauseVideo) state.yt.pauseVideo();
    else { const m = activeMedia(); if (m) m.pause(); }
  }
  async function playMedia() {
    if (state.mediaType === 'youtube' && state.yt && state.yt.playVideo) { state.yt.playVideo(); return; }
    const m = activeMedia(); if (!m) return;
    m.playbackRate = Number($('playbackSpeed').value) || 1;
    try { await m.play(); } catch (e) { toast('再生できません。画面をタップして再度スタートしてください。'); }
  }
  function setMediaTime(time) {
    const t = Math.max(0, Number(time) || 0);
    if (state.mediaType === 'youtube' && state.yt && state.yt.seekTo) state.yt.seekTo(t, true);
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
    $('touchControls').style.setProperty('--lanes', n);
    $('touchControls').innerHTML = Array.from({ length: n }, (_, i) => `<button class="touch-key" data-lane="${i}" type="button">${KEYS[i]}</button>`).join('');
    $('hitGuide').style.marginLeft = `${Math.max(0, (100 - n * 13) / 2)}%`;
    $('hitGuide').style.marginRight = `${Math.max(0, (100 - n * 13) / 2)}%`;
    $('keyHint').textContent = KEYS.slice(0, n).join(' · ');
    $('editLane').innerHTML = Array.from({ length: n }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('');
    drawEditor();
  }
  function stableSeed(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function seeded(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
  function makeBeatChart(durationSec, seedText) {
    const conf = DIFF[state.difficulty]; const period = 60 / Math.max(40, Math.min(260, state.bpm)) * conf.step;
    const rand = seeded(stableSeed(seedText)); const notes = []; const maxTime = Math.max(20, durationSec || 180);
    let i = 0;
    for (let t = Math.max(0.08, state.offset); t < maxTime - 0.2 && notes.length < 1800; t += period, i++) {
      if (rand() > conf.density) continue;
      let type = 'tap';
      if (['expert', 'master'].includes(state.difficulty) && rand() > 0.82) type = rand() > 0.5 ? 'hold' : 'flick';
      notes.push({ id: `n${i}-${Math.round(t * 1000)}`, time: Number(t.toFixed(3)), lane: Math.floor(rand() * state.laneCount), type, duration: type === 'hold' ? Number((0.45 + rand() * 0.8).toFixed(2)) : 0.0 });
    }
    return notes;
  }
  async function analyzeFile(file) {
    if (!file || !window.AudioContext) return null;
    let audioCtx;
    try {
      audioCtx = state.audioCtx || (state.audioCtx = new AudioContext());
      const buffer = await file.arrayBuffer();
      const audio = await audioCtx.decodeAudioData(buffer.slice(0));
      const samples = audio.getChannelData(0);
      const sampleRate = audio.sampleRate;
      const win = Math.max(256, Math.floor(sampleRate * 0.045));
      const energies = [];
      for (let p = 0; p < samples.length; p += win) {
        let sum = 0; const end = Math.min(samples.length, p + win);
        for (let j = p; j < end; j++) sum += samples[j] * samples[j];
        energies.push(Math.sqrt(sum / Math.max(1, end - p)));
      }
      const flux = energies.map((v, i) => Math.max(0, v - (energies[i - 1] || 0) * 0.82));
      const sorted = flux.slice().sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length * 0.55)] || 0;
      const peak = Math.max(...flux.slice(0, 20000), 0);
      const threshold = Math.max(median * 1.22, peak * 0.085, 0.003);
      const minGap = Math.round(0.14 / 0.045);
      const hits = [];
      let last = -minGap;
      for (let i = 2; i < flux.length - 2; i++) {
        const v = flux[i];
        if (v > threshold && v >= flux[i - 1] && v >= flux[i + 1] && i - last >= minGap) { hits.push(i * win / sampleRate); last = i; }
      }
      state.mediaDuration = audio.duration; return { hits, duration: audio.duration };
    } catch (err) { console.warn('Audio analysis fallback:', err && err.message); return null; }
  }
  function chartFromHits(hits, seedText) {
    const conf = DIFF[state.difficulty]; const rand = seeded(stableSeed(seedText)); const notes = [];
    const stride = state.difficulty === 'easy' ? 2 : state.difficulty === 'normal' ? 1.35 : 1;
    let lastTime = -1;
    hits.forEach((raw, idx) => {
      if (rand() > conf.density) return;
      const time = Number((raw + state.offset + 0.08).toFixed(3));
      if (time < 0.12 || time - lastTime < conf.threshold) return;
      let type = 'tap';
      if (['expert', 'master'].includes(state.difficulty) && rand() > 0.85) type = rand() > 0.5 ? 'flick' : 'hold';
      notes.push({ id: `a${idx}-${Math.round(time * 1000)}`, time, lane: Math.floor(rand() * state.laneCount), type, duration: type === 'hold' ? Number((0.45 + rand() * 0.7).toFixed(2)) : 0 });
      lastTime = time;
    });
    if (state.difficulty === 'easy') return notes.filter((_, i) => i % 2 === 0);
    if (state.difficulty === 'normal') return notes.filter((_, i) => i % 3 !== 1);
    return notes;
  }
  async function generateChart() {
    const file = state.file;
    state.bpm = Math.max(40, Math.min(260, Number($('bpm').value) || 120));
    state.offset = Number($('offset').value) || 0;
    state.laneCount = Number($('laneCount').value) || 5;
    state.difficulty = $('difficulty').value;
    $('generationMessage').textContent = '譜面を生成しています…';
    let notes = null;
    if (state.source === 'file' && file && $('autoAnalyze').checked) {
      const analysis = await analyzeFile(file);
      if (analysis && analysis.hits.length > 3) {
        notes = chartFromHits(analysis.hits, `${file.name}:${file.size}:${state.difficulty}:${state.laneCount}`);
        $('generationMessage').textContent = `音源解析完了 · ${analysis.hits.length}個のリズム候補から生成しました。`;
      }
    }
    if (!notes || notes.length < 8) {
      notes = makeBeatChart(duration() || 150, `${state.trackId}:${state.difficulty}:${state.laneCount}:${state.bpm}`);
      $('generationMessage').textContent = state.source === 'youtube' ? 'YouTube用のBPMベース譜面を生成しました。' : '解析できないため、BPMベースの譜面を生成しました。';
    }
    state.chart = notes.sort((a, b) => a.time - b.time);
    state.ready = state.chart.length > 0;
    state.sectionEnd = Math.max(30, Math.ceil(duration() || state.chart[state.chart.length - 1].time + 5));
    $('practiceEnd').value = state.sectionEnd.toFixed(1);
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
    const audio = $('audioPlayer'); const video = $('videoPlayer');
    audio.pause(); video.pause(); audio.removeAttribute('src'); video.removeAttribute('src'); audio.hidden = isVideo; video.hidden = !isVideo;
    const target = isVideo ? video : audio; target.src = state.objectUrl; target.load();
    target.addEventListener('loadedmetadata', () => { if (state.file === file && Number.isFinite(target.duration)) { state.mediaDuration = target.duration; state.sectionEnd = target.duration; $('practiceEnd').value = target.duration.toFixed(1); } }, { once: true });
    $('fileStatus').textContent = `${file.name} を読み込みました。譜面を生成してください。`;
    $('youtubeHost').classList.remove('active'); setSource('file');
    updateTrackInfo();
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
    state.file = null; state.mediaType = 'youtube'; state.youtubeId = id; state.trackId = `yt-${id}`; state.title = `YouTube · ${id}`; state.ready = false; state.chart = [];
    $('audioPlayer').pause(); $('videoPlayer').pause(); $('youtubeHost').classList.add('active'); setSource('youtube'); updateTrackInfo();
    if (window.YT && window.YT.Player) createYoutubePlayer(id);
    else if (!document.querySelector('script[data-youtube-api]')) {
      const script = document.createElement('script'); script.src = 'https://www.youtube.com/iframe_api'; script.dataset.youtubeApi = '1'; document.head.appendChild(script);
      window.onYouTubeIframeAPIReady = () => createYoutubePlayer(id);
    }
    state.bpm = Number($('bpm').value) || 120; state.offset = Number($('offset').value) || 0.35;
    generateChart();
  }
  function createYoutubePlayer(id) {
    if (!window.YT || !window.YT.Player) return;
    const host = $('youtubeHost'); host.innerHTML = '<div id="youtubeFrame"></div>';
    state.yt = new YT.Player('youtubeFrame', { width: '100%', height: '100%', videoId: id, playerVars: { playsinline: 1, rel: 0, modestbranding: 1 }, events: { onReady: () => { if (state.mediaType === 'youtube') updateTrackInfo(); }, onError: () => toast('この動画は埋め込み再生できません') } });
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
  function drawNote(c, note, y, scale) {
    const b = laneBounds(note.lane); const pad = b.w * 0.11; const x = b.x + pad; const w = b.w - pad * 2; const h = Math.max(8, 11 * scale); const color = colorForLane(note.lane);
    if (note.type === 'hold') {
      const body = Math.max(22, (note.duration || 0.7) * 220 * scale);
      const grd = c.createLinearGradient(x, y - body, x, y); grd.addColorStop(0, color + '33'); grd.addColorStop(1, color + 'aa');
      roundedRect(c, x + w * 0.28, y - body, w * 0.44, body + 7, Math.min(10, w * 0.15)); c.fillStyle = grd; c.fill();
      c.strokeStyle = color; c.lineWidth = Math.max(2, 3 * scale); c.stroke();
    }
    const grd = c.createLinearGradient(x, y - h, x + w, y + h); grd.addColorStop(0, color); grd.addColorStop(1, '#fff');
    c.shadowBlur = 13 * scale; c.shadowColor = color; c.fillStyle = grd;
    if (note.type === 'flick') { c.beginPath(); c.moveTo(x, y); c.lineTo(x + w * .72, y - h); c.lineTo(x + w, y); c.lineTo(x + w * .72, y + h); c.lineTo(x, y); c.closePath(); c.fill(); }
    else { roundedRect(c, x, y - h, w, h * 2, 7 * scale); c.fill(); }
    c.shadowBlur = 0;
  }
  function drawGame() {
    if (!ctx || !canvas.width) return;
    const w = canvas.width, h = canvas.height, hy = hitY();
    ctx.clearRect(0, 0, w, h);
    const bg = ctx.createLinearGradient(0, 0, 0, h); bg.addColorStop(0, '#121e38'); bg.addColorStop(1, '#080f20'); ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
    const total = w * .72, left = (w - total) / 2, lw = total / state.laneCount;
    for (let i = 0; i < state.laneCount; i++) {
      const x = left + lw * i; ctx.fillStyle = i % 2 ? '#182a46aa' : '#1e3352aa'; ctx.fillRect(x + 1, 0, lw - 2, h);
      ctx.strokeStyle = '#8beaff20'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
      ctx.fillStyle = colorForLane(i) + '55'; ctx.fillRect(x + 4, hy - 2, lw - 8, 4);
      ctx.fillStyle = '#b6c8e5'; ctx.font = `${Math.max(9, lw * .22)}px system-ui`; ctx.textAlign = 'center'; ctx.fillText(KEYS[i], x + lw / 2, h - 10);
    }
    ctx.strokeStyle = '#b3f7ff'; ctx.shadowBlur = 15; ctx.shadowColor = '#69e9ff'; ctx.lineWidth = Math.max(3, h * .008); ctx.beginPath(); ctx.moveTo(left, hy); ctx.lineTo(left + total, hy); ctx.stroke(); ctx.shadowBlur = 0;
    const t = state.running || state.paused ? currentTime() : 0;
    const speed = Number($('noteSpeed').value) || 2; const pxPerSec = h * (.42 + speed * .17);
    const notes = state.noteQueue.filter(n => !n.done);
    notes.forEach(note => { const y = hy - (note.time - t) * pxPerSec; if (y > -50 && y < h + 50) drawNote(ctx, note, y, Math.max(.65, h / 420)); });
    state.activeHolds.forEach(hold => { const b = laneBounds(hold.lane); const pulse = Math.sin(Date.now() / 90) * 2; ctx.fillStyle = colorForLane(hold.lane); ctx.globalAlpha = .8; roundedRect(ctx, b.x + b.w * .22, hy - 8, b.w * .56, 7 + pulse, 7); ctx.fill(); ctx.globalAlpha = 1; });
  }
  function initGame() {
    state.score = 0; state.combo = 0; state.maxCombo = 0; state.perfect = 0; state.great = 0; state.good = 0; state.miss = 0; state.judged = 0;
    state.noteQueue = state.chart.map(n => ({ ...n, done: false, holding: false })); state.activeHolds = []; state.heldKeys.clear();
    const start = Math.max(0, Number($('practiceStart').value) || 0); state.sectionStart = start; const requestedEnd = Number($('practiceEnd').value); state.sectionEnd = Math.max(start + 1, requestedEnd > start ? requestedEnd : (duration() || (state.chart[state.chart.length - 1]?.time || 30) + 3));
    state.noteQueue = state.noteQueue.filter(n => n.time >= start - .5 && n.time <= state.sectionEnd + .5);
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
  function judgeNote(note, delta) {
    const abs = Math.abs(delta); let label, points, color;
    if (abs <= .055) { label = 'PERFECT'; points = 1000; color = '#ffe17c'; state.perfect++; }
    else if (abs <= .105) { label = 'GREAT'; points = 700; color = '#80eaff'; state.great++; }
    else if (abs <= .18) { label = 'GOOD'; points = 400; color = '#9eeab8'; state.good++; }
    else { return false; }
    state.judged++; state.combo++; state.maxCombo = Math.max(state.maxCombo, state.combo); state.score += points + Math.min(state.combo, 1000);
    showJudge(label, color); sound(label === 'PERFECT' ? 900 : label === 'GREAT' ? 650 : 430, 55, .025);
    if (note.type === 'hold') state.activeHolds.push({ lane: note.lane, end: note.time + (note.duration || .7), start: note.time, name: KEYS[note.lane], broken: false });
    updateScore(); return true;
  }
  function missNote(note) {
    note.done = true; state.miss++; state.judged++; state.combo = 0; showJudge('MISS', '#ff86b6'); updateScore();
  }
  function hitLane(lane) {
    if (!state.running) return;
    const t = currentTime(); let best = null, distance = Infinity;
    for (const note of state.noteQueue) {
      if (note.done || note.lane !== lane) continue;
      const d = note.time - t; if (Math.abs(d) < distance) { distance = Math.abs(d); best = note; }
    }
    if (!best || distance > .18) { sound(190, 35, .012); return; }
    best.done = true; judgeNote(best, t - best.time);
  }
  function keyDown(key) {
    const normalized = key.toUpperCase(); const lane = KEYS.findIndex(k => k.toUpperCase() === normalized);
    if (lane < 0 || lane >= state.laneCount || state.heldKeys.has(lane)) return;
    state.heldKeys.add(lane); hitLane(lane);
    const button = document.querySelector(`.touch-key[data-lane="${lane}"]`); if (button) button.classList.add('pressed');
  }
  function keyUp(key) {
    const normalized = key.toUpperCase(); const lane = KEYS.findIndex(k => k.toUpperCase() === normalized); if (lane < 0) return;
    state.heldKeys.delete(lane); const button = document.querySelector(`.touch-key[data-lane="${lane}"]`); if (button) button.classList.remove('pressed');
    const t = currentTime();
    for (const hold of state.activeHolds.filter(h => h.lane === lane && !h.broken)) {
      hold.broken = true;
      if (t >= hold.end - .14) { state.score += 500; showJudge('HOLD +', '#c7a0ff'); sound(1040, 70, .025); }
      else { state.combo = 0; showJudge('HOLD BREAK', '#ff91bd'); }
    }
    state.activeHolds = state.activeHolds.filter(h => !h.broken); updateScore();
  }
  function finishGame() {
    if (!state.running && !state.paused) return;
    state.running = false; state.paused = false; cancelAnimationFrame(state.raf); pauseMedia();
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
      setMediaTime(state.sectionStart); state.noteQueue = state.chart.filter(n => n.time >= state.sectionStart - .5 && n.time <= state.sectionEnd + .5).map(n => ({ ...n, done: false })); state.activeHolds = [];
    }
    for (const note of state.noteQueue) { if (!note.done && t - note.time > .19) missNote(note); }
    state.activeHolds = state.activeHolds.filter(h => t <= h.end + .2 && !h.broken);
    if (state.activeHolds.some(h => t > h.end - .14 && state.heldKeys.has(h.lane))) { state.activeHolds = state.activeHolds.filter(h => { if (h.lane >= 0 && h.end <= t + .03 && !h.broken) { h.broken = true; state.score += 500; } return !h.broken; }); updateScore(); }
    drawGame();
    if (socket && socket.connected && ts - state.lastGhostAt > 850) {
      state.lastGhostAt = ts; socket.emit('ghost-update', { trackKey: trackKey(), name: state.name, score: state.score, combo: state.combo, time: t, state: 'playing' });
    }
    const remaining = state.noteQueue.some(n => !n.done);
    const end = state.sectionEnd || duration() || (state.chart[state.chart.length - 1]?.time || 0) + 2;
    if (!remaining && t > end - .1) { finishGame(); return; }
    if (state.mediaType !== 'youtube' && activeMedia() && activeMedia().ended) { finishGame(); return; }
    state.raf = requestAnimationFrame(gameFrame);
  }
  async function startGame() {
    if (!state.ready || !state.chart.length) { toast('先に曲を追加して譜面を生成してください'); return; }
    if (state.running) return;
    if (state.paused) { state.paused = false; state.running = true; await playMedia(); state.raf = requestAnimationFrame(gameFrame); $('stageOverlay').classList.add('hidden'); return; }
    initGame(); state.loop = $('loopPractice').checked;
    const start = state.sectionStart;
    setMediaTime(start); await playMedia();
    state.running = true; state.paused = false; $('stageOverlay').classList.add('hidden'); state.lastGhostAt = 0;
    state.raf = requestAnimationFrame(gameFrame); drawGame();
  }
  function pauseGame() {
    if (!state.running) return;
    state.running = false; state.paused = true; cancelAnimationFrame(state.raf); pauseMedia();
    $('overlayTitle').textContent = 'PAUSED'; $('overlayText').textContent = '続きから再開できます。'; $('startGame').textContent = '▶ RESUME'; $('stageOverlay').classList.remove('hidden');
  }
  function restartGame() { if (!state.ready) return; state.running = false; state.paused = false; cancelAnimationFrame(state.raf); pauseMedia(); initGame(); setMediaTime(state.sectionStart); $('overlayTitle').textContent = 'READY TO PLAY?'; $('overlayText').textContent = '準備ができたらスタート！'; $('startGame').textContent = '▶ START'; $('stageOverlay').classList.remove('hidden'); drawGame(); }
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
    $('offset').addEventListener('change', () => state.offset = Number($('offset').value) || 0);
    $('noteSpeed').addEventListener('input', () => { $('speedValue').textContent = `${Number($('noteSpeed').value).toFixed(1)}x`; });
    $('playbackSpeed').addEventListener('change', () => { const m = activeMedia(); if (m) m.playbackRate = Number($('playbackSpeed').value); if (state.mediaType === 'youtube' && state.yt && state.yt.setPlaybackRate) state.yt.setPlaybackRate(Number($('playbackSpeed').value)); });
    $('addNote').addEventListener('click', () => addNote()); $('addAtPlayhead').addEventListener('click', () => { $('editTime').value = currentTime().toFixed(2); addNote(); });
    $('noteList').addEventListener('click', e => { const b = e.target.closest('[data-delete]'); if (!b) return; state.chart.splice(Number(b.dataset.delete), 1); state.ready = state.chart.length > 0; updateTrackInfo(); renderNoteList(); drawEditor(); });
    $('exportChart').addEventListener('click', exportChart); $('importChartBtn').addEventListener('click', () => $('importChartFile').click());
    $('importChartFile').addEventListener('change', e => { if (e.target.files && e.target.files[0]) importChart(e.target.files[0]); e.target.value = ''; });
    $('clearChart').addEventListener('click', () => { state.chart = []; state.ready = false; updateTrackInfo(); renderNoteList(); drawEditor(); });
    $('clearRecords').addEventListener('click', () => { if (confirm('この端末のプレイ記録をすべて消去しますか？')) { setRecords([]); renderRecords(); } });
    $('saveName').addEventListener('click', () => { setName($('playerName').value); toast('プレイヤー名を保存しました'); });
    $('themeSelect').addEventListener('change', () => setTheme($('themeSelect').value));
    $('refreshRanking').addEventListener('click', syncOnline);
    $('touchControls').addEventListener('pointerdown', e => { const b = e.target.closest('[data-lane]'); if (!b) return; e.preventDefault(); const lane = Number(b.dataset.lane); keyDown(KEYS[lane]); });
    $('touchControls').addEventListener('pointerup', e => { const b = e.target.closest('[data-lane]'); if (!b) return; keyUp(KEYS[Number(b.dataset.lane)]); });
    $('touchControls').addEventListener('pointercancel', e => { const b = e.target.closest('[data-lane]'); if (b) keyUp(KEYS[Number(b.dataset.lane)]); });
    document.addEventListener('keydown', e => { if (e.target.matches('input,select,textarea')) return; if (e.key === 'Escape') { pauseGame(); return; } if (e.key.toLowerCase() === 'p') { state.running ? pauseGame() : (state.paused ? startGame() : null); return; } keyDown(e.key); });
    document.addEventListener('keyup', e => keyUp(e.key));
    $('helpBtn').addEventListener('click', () => $('helpDialog').showModal()); $('footerHelp').addEventListener('click', () => $('helpDialog').showModal());
    $('closeHelp').addEventListener('click', () => $('helpDialog').close()); $('gotIt').addEventListener('click', () => $('helpDialog').close());
    window.addEventListener('resize', fitCanvas);
    const audioEnd = () => { if (state.running && !state.loop) finishGame(); };
    $('audioPlayer').addEventListener('ended', audioEnd); $('videoPlayer').addEventListener('ended', audioEnd);
  }
  function init() {
    readPrefs(); if (!$('playerName').value) $('playerName').value = state.name; bindEvents(); connectOnline(); updateLaneControls(); fitCanvas(); renderRecords();
    $('overlayTitle').textContent = 'READY TO PLAY?'; $('overlayText').textContent = '曲と譜面を準備してスタート！';
    if (!localStorage.getItem(KEY + '-helped')) { $('helpDialog').showModal(); localStorage.setItem(KEY + '-helped', '1'); }
    window.addEventListener('beforeunload', () => { pauseMedia(); if (state.objectUrl) URL.revokeObjectURL(state.objectUrl); });
  }
  init();
})();