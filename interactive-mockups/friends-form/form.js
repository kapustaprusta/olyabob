const byId = id => document.getElementById(id);
const story = byId('story');
const preview = byId('preview');
const confirmation = byId('confirmation');
const addStory = byId('add-story');
const backToStory = byId('back-story');
const submitStatus = byId('submit-status');
const submitLabel = byId('add-story-label');
const formOrigin = location.protocol === 'file:' ? 'http://127.0.0.1:48765' : location.origin;
const sender = byId('sender');
const recipient = byId('recipient');
const title = byId('title');
const message = byId('message');
const requiredTextFields = [sender, recipient, title, message];
const song = byId('song');
const photoFile = byId('photo-file');
const photoButton = byId('photo-button');
const photoList = byId('photo-list');
const photoStatus = byId('photo-status');
const maxPhotos = 10;
const fillExample = byId('fill-example');
const fillPlaylist = byId('fill-playlist');
const previewButton = byId('preview-button');
const recorderButton = byId('record');
const recordStatus = byId('record-status');
const voiceField = byId('voice-field');
const rerecordButton = byId('rerecord');
const recordWave = byId('record-wave');
const wavePath = recordWave.querySelector('path');
const editorWaveStops = recordWave.querySelectorAll('stop');
const waveBarCount = 40;
const coverBarCount = 16;
const emptyWave = makeWavePath(new Float32Array(waveBarCount));
let savedWave = emptyWave;
let savedCoverWave = makeWavePath(new Float32Array(coverBarCount));
let editorAnimation = 0;
const voiceTime = byId('voice-time');
const replay = byId('voice-replay');
const songBadge = byId('song-badge');
const demoSong = {title: 'Heavy Wave', artist: 'Motorama'};
const demoPlaylist = 'https://music.apple.com/us/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb';
const songMetadata = new Map([
  ['https://open.spotify.com/track/7gsOiVgS9JO6V2wU7KqY79', demoSong],
  ['https://open.spotify.com/track/6nk1JuxsAZzxuQdqvyBkZI', demoSong],
  ['https://open.spotify.com/album/6OyOqMxm2E9OTschfVmYaG', {title: 'DIVA', artist: 'CREAM SODA'}],
  ['https://music.apple.com/us/song/1497071831', demoSong],
  [songReference(new URL(demoPlaylist)).key, {title: 'Today’s Hits'}],
]);
let metadataRequest;
let pendingMetadata;
const coverVoice = byId('cover-voice');
const recordingSupported = typeof navigator.mediaDevices?.getUserMedia === 'function' && typeof window.MediaRecorder === 'function';
let audioKind = 'song';
let photoUrls = [];
let voiceUrl = '';
let capture = null;
let recordedSeconds = 0;
let submission;

if (!recordingSupported) {
  recordStatus.textContent = 'Запись недоступна в этом браузере. Можно добавить ссылку на музыку.';
}

for (const field of [...requiredTextFields, song]) {
  field.addEventListener('focus', () => field.classList.toggle('just-focused', field.value === ''));
  field.addEventListener('input', () => field.classList.remove('just-focused'));
  field.addEventListener('input', updateButtons);
  field.addEventListener('blur', () => field.classList.remove('just-focused'));
}

function show(screen) {
  if (screen !== story) screen.querySelector('.submit-story').before(byId('card'));
  for (const step of [story, preview, confirmation]) step.hidden = step !== screen;
  byId('prototype-tools').hidden = screen !== story;
  const focusTarget = screen.querySelector('h1') || screen;
  focusTarget.focus({preventScroll: true});
  window.scrollTo(0, 0);
}

function songUrl(value = song.value) {
  try {
    const url = new URL(value.trim());
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url;
  } catch { /* The field can be empty or partially typed. */ }
  return null;
}

function lookupAppleSong(track, signal) {
  const endpoint = new URL('https://itunes.apple.com/lookup');
  const entity = track.album ? 'album' : 'song';
  endpoint.search = new URLSearchParams({country: track.country, id: track.id, entity, callback: 'receiveTrack'});
  // Apple supports JSONP for cross-origin lookups. Keep the provider script outside the document.
  const code = 'self.receiveTrack = data => self.postMessage(data); importScripts(' + JSON.stringify(endpoint.href) + ');';
  const workerUrl = URL.createObjectURL(new Blob([code], {type: 'text/javascript'}));
  return new Promise(resolve => {
    let worker;
    function finish(data) {
      signal.removeEventListener('abort', cancel);
      worker?.terminate();
      URL.revokeObjectURL(workerUrl);
      resolve(data);
    }
    const cancel = () => finish(null);
    try {
      worker = new Worker(workerUrl);
      worker.onmessage = event => finish(event.data);
      worker.onerror = cancel;
      signal.addEventListener('abort', cancel, {once: true});
    } catch { cancel(); }
  });
}

async function loadSongMetadata(track, signal) {
  if (track.playlist && track.service !== 'Spotify') {
    const provider = track.service === 'Apple Music' ? 'apple' : 'yandex';
    const endpoint = new URL('/api/playlists/' + provider + '/' + track.id, formOrigin);
    const response = await fetch(endpoint, {signal, credentials: 'omit', referrerPolicy: 'no-referrer'});
    if (!response.ok) return null;
    const data = await response.json();
    return data?.id === track.id ? {title: data.title} : null;
  }
  if (track.service === 'Apple Music') {
    const result = await lookupAppleSong(track, signal);
    if (track.album) {
      const album = result?.results?.find(entry => entry.wrapperType === 'collection' &&
        entry.collectionType === 'Album' && String(entry.collectionId) === track.id);
      return album && {title: album.collectionName, artist: album.artistName};
    }
    const item = result?.results?.find(entry => {
      const url = songUrl(entry.trackViewUrl || '');
      return entry.kind === 'song' && String(entry.trackId) === track.id && url && songReference(url).key === track.key;
    });
    if (item) return {title: item.trackName, artist: item.artistName};
  } else if (track.service === 'Яндекс Музыка') {
    const path = track.album ? 'albums/' : 'tracks/';
    const endpoint = new URL('/api/yandex-music/' + path + track.id, formOrigin);
    const response = await fetch(endpoint, {signal, credentials: 'omit', referrerPolicy: 'no-referrer'});
    if (!response.ok) return null;
    const data = await response.json();
    return data?.id === track.id ? {title: data.title, artist: data.artist} : null;
  } else if (track.service === 'Spotify') {
    const endpoint = new URL('https://open.spotify.com/oembed');
    endpoint.searchParams.set('url', track.key);
    const response = await fetch(endpoint, {signal, credentials: 'omit'});
    if (!response.ok) return null;
    const data = await response.json();
    const source = songUrl(data.iframe_url || '');
    const ref = source?.origin === 'https://open.spotify.com' && songReference(source);
    const resolved = ref && ref.key;
    const short = track.key.startsWith('https://spotify.link/');
    if (short ? !resolved : source && resolved !== track.key) return null;
    const metadata = {title: data.title};
    if (!track.playlist && !ref?.playlist) metadata.artist = songMetadata.get(resolved)?.artist || data.author_name;
    if (short && (ref.album || ref.playlist)) metadata.url = resolved;
    return metadata;
  }
  return null;
}

function labelSong(reference, metadata) {
  if (metadata?.url) reference = songReference(new URL(metadata.url));
  const {service} = reference;
  const name = metadata?.title || musicLabel(reference);
  const subtitle = musicSubtitle(reference, metadata);
  byId('song-title').textContent = name;
  byId('song-artist').textContent = subtitle;
  let label = name + ' · ' + subtitle;
  if (subtitle !== service) label += ' · ' + service;
  songBadge.title = label;
  songBadge.setAttribute('aria-label', label + '. Открыть в новой вкладке');
}

async function showSong(url) {
  if (!url) return;
  const track = songReference(url);
  const cached = songMetadata.get(track.key);
  labelSong(track, cached);
  songBadge.setAttribute('href', song.value.trim());
  songBadge.hidden = false;
  if (!track.key || cached) return;
  const request = new AbortController();
  metadataRequest = request;
  const timeout = setTimeout(() => request.abort(), 7000);
  try {
    const result = await loadSongMetadata(track, request.signal);
    if (request.signal.aborted || typeof result?.title !== 'string' || !result.title.trim()) return;
    const metadata = {title: result.title.trim(), artist: typeof result.artist === 'string' ? result.artist.trim() : ''};
    if (result.url) metadata.url = result.url;
    songMetadata.set(track.key, metadata);
    labelSong(track, metadata);
  } catch { /* The original link stays usable when a service cannot supply its title. */ }
  finally {
    clearTimeout(timeout);
    if (metadataRequest === request) metadataRequest = null;
  }
}

function updateButtons() {
  const busy = photoFile.disabled || Boolean(capture);
  const customSong = song.value.trim() !== '' && song.value !== song.placeholder && song.value !== demoPlaylist;
  fillExample.disabled = busy;
  fillPlaylist.disabled = busy || customSong;
  fillPlaylist.title = customSong ? 'Чтобы подставить плейлист, очисти поле «Музыка».' : '';
  const missingText = requiredTextFields.some(field => !field.value.trim());
  const invalidSong = audioKind === 'song' && song.value.trim() !== '' && !songUrl();
  previewButton.disabled = missingText || !photoUrls.length || busy || invalidSong;
}

function updateAudio() {
  const music = audioKind === 'song';
  const active = capture?.recorder;
  const saved = Boolean(voiceUrl) && !capture;
  const state = active ? 'recording' : capture ? 'waiting' : saved ? 'saved' : 'empty';
  byId('choose-song').setAttribute('aria-pressed', String(music));
  byId('choose-voice').setAttribute('aria-pressed', String(!music));
  byId('choose-song').disabled = Boolean(active);
  voiceField.dataset.state = state;
  voiceField.hidden = !recordingSupported && !saved;
  recorderButton.setAttribute('aria-disabled', String(state === 'waiting' || active?.state === 'inactive'));
  rerecordButton.hidden = !saved || !recordingSupported;
  if (!active || !capture.analyser) wavePath.setAttribute('d', saved ? savedWave : emptyWave);
  voiceTime.hidden = !saved && !active;
  if (saved) {
    updatePlayback();
  } else {
    const label = active ? 'Остановить и сохранить запись' : capture ? 'Ожидание доступа к микрофону' : 'Начать запись';
    recorderButton.setAttribute('aria-label', label);
    recorderButton.classList.remove('is-playing');
  }
  byId('song-panel').hidden = !music;
  byId('voice-panel').hidden = music;
  updateButtons();
}

backToStory.onclick = () => {
  clearPreviewAudio();
  showPhotos([]);
  show(story);
};
byId('choose-song').onclick = () => {
  abandonCapture();
  replay.pause();
  audioKind = 'song';
  updateAudio();
};
byId('choose-voice').onclick = () => {
  clearPreviewAudio();
  audioKind = 'voice';
  updateAudio();
};
photoButton.onclick = () => photoFile.click();
photoFile.onchange = async () => {
  const files = Array.from(photoFile.files);
  photoFile.value = '';
  if (!files.length) return;
  if (photoUrls.length + files.length > maxPhotos) {
    photoStatus.textContent = 'К истории можно добавить до 10 фото.';
    return;
  }
  if (files.some(file => !photoFile.accept.split(',').includes(file.type))) {
    photoStatus.textContent = 'Выбери фото в формате JPEG, PNG, GIF или WebP.';
    return;
  }
  if (files.some(file => file.size > 20 * 1024 * 1024)) {
    photoStatus.textContent = 'Каждое фото должно быть не больше 20 МБ.';
    return;
  }
  photoStatus.textContent = '';
  photoButton.disabled = photoFile.disabled = true;
  updateButtons();
  const urls = files.map(file => URL.createObjectURL(file));
  try {
    for (const url of urls) {
      const image = new Image();
      image.src = url;
      await image.decode();
    }
    setPhotos([...photoUrls, ...urls]);
  } catch {
    urls.forEach(url => URL.revokeObjectURL(url));
    photoStatus.textContent = 'Не удалось открыть выбранные фото. Проверь файлы и попробуй ещё раз.';
  } finally {
    photoButton.disabled = photoFile.disabled = false;
    updateButtons();
  }
};

function movePhoto(from, to) {
  if (from === to || to < 0 || to >= photoUrls.length) return;
  const urls = photoUrls.slice();
  const [photo] = urls.splice(from, 1);
  urls.splice(to, 0, photo);
  setPhotos(urls);
  photoList.children[to].querySelector('img').focus({ preventScroll: true });
}

function enablePhotoOrder(image, index) {
  let start;
  let target;

  function targetAt(event) {
    return document.elementFromPoint(event.clientX, event.clientY)?.closest('#photo-list li') ?? undefined;
  }

  function reset() {
    start = undefined;
    image.classList.remove('dragging');
    image.style.translate = '';
    target?.classList.remove('drop-target');
    target = undefined;
  }

  image.draggable = false;
  image.tabIndex = 0;
  image.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight');
  image.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    start = event;
    image.focus({ preventScroll: true });
    image.setPointerCapture(event.pointerId);
  };
  image.onpointermove = event => {
    if (event.pointerId !== start?.pointerId) return;
    const dx = event.clientX - start.clientX;
    const dy = event.clientY - start.clientY;
    if (!image.classList.contains('dragging') && Math.hypot(dx, dy) < 6) return;
    image.classList.add('dragging');
    image.style.translate = `${dx}px ${dy}px`;
    target?.classList.remove('drop-target');
    target = targetAt(event);
    target?.classList.add('drop-target');
  };
  image.onpointerup = event => {
    if (event.pointerId !== start?.pointerId) return;
    const drop = image.classList.contains('dragging') && targetAt(event);
    reset();
    if (drop) movePhoto(index, Array.from(photoList.children).indexOf(drop));
  };
  image.onpointercancel = image.onlostpointercapture = reset;
  image.onkeydown = event => {
    if (event.key === 'Escape') reset();
    if (start || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    movePhoto(index, index + (event.key === 'ArrowLeft' ? -1 : 1));
  };
}

function setPhotos(urls) {
  photoUrls = urls;
  photoStatus.textContent = '';
  photoButton.hidden = urls.length === maxPhotos;
  photoButton.textContent = urls.length ? 'Добавить ещё' : 'Добавить фото';
  photoList.replaceChildren(...urls.map((url, index) => {
    const item = document.createElement('li');
    const thumbnail = new Image();
    thumbnail.alt = 'Фото ' + (index + 1);
    thumbnail.src = url;
    if (urls.length > 1) enablePhotoOrder(thumbnail, index);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.setAttribute('aria-label', 'Удалить фото ' + (index + 1));
    remove.onclick = () => {
      if (url.startsWith('blob:')) URL.revokeObjectURL(url);
      setPhotos(urls.filter((_, i) => i !== index));
      (photoList.children[index]?.querySelector('button') || photoButton).focus();
    };
    item.append(thumbnail, remove);
    return item;
  }));
  updateButtons();
}

function formatTime(seconds) {
  const whole = Math.max(0, Math.floor(seconds));
  return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0');
}

function mediaDuration(player) {
  return Number.isFinite(player.duration) && player.duration > 0 ? player.duration : recordedSeconds;
}

function audioLength(player) {
  const seconds = mediaDuration(player);
  return seconds > 0 ? Math.max(1, Math.round(seconds)) : 0;
}

function paintPlayedFraction(player, stops) {
  const duration = mediaDuration(player);
  const fraction = duration > 0 && Number.isFinite(player.currentTime) ? player.currentTime / duration : 0;
  const offset = player.ended ? '1' : Math.min(1, Math.max(0, fraction)).toFixed(5);
  for (const stop of stops) stop.setAttribute('offset', offset);
}

function drawEditorProgress() {
  paintPlayedFraction(replay, editorWaveStops);
  if (!replay.paused && !replay.ended && !replay.error && !capture && audioKind === 'voice' && !story.hidden) {
    editorAnimation = requestAnimationFrame(drawEditorProgress);
  }
}

function updatePlayback() {
  cancelAnimationFrame(editorAnimation);
  if (capture || !voiceUrl) return;
  const playing = !replay.paused;
  recorderButton.classList.toggle('is-playing', playing);
  recorderButton.setAttribute('aria-label', playing ? 'Приостановить запись' : 'Прослушать запись');
  voiceTime.textContent = formatTime(audioLength(replay));
  drawEditorProgress();
}
for (const event of ['play', 'pause', 'ended', 'error', 'seeked', 'durationchange', 'loadedmetadata']) {
  replay.addEventListener(event, updatePlayback);
}

function makeWavePath(levels) {
  const bars = [];
  for (let i = 0; i < levels.length; i++) {
    const height = Math.max(.15, Math.min(14, levels[i] * 55));
    bars.push('M' + (i * 4 + 2) + ' ' + (16 - height).toFixed(2) + 'v' + (2 * height).toFixed(2));
  }
  return bars.join('');
}

function rmsLevels(channels, length, count = waveBarCount) {
  const levels = new Float32Array(count);
  if (!length) return levels;
  for (let i = 0; i < count; i++) {
    const start = i * length / count;
    const end = (i + 1) * length / count;
    let energy = 0;
    for (const channel of channels) {
      for (let j = Math.floor(start); j < end; j++) {
        const amplitude = channel[j] || 0;
        const weight = Math.min(end, j + 1) - Math.max(start, j);
        energy += amplitude * amplitude * weight;
      }
    }
    levels[i] = Math.sqrt(energy / ((end - start) * channels.length));
  }
  return levels;
}

function setSavedEnvelope(levels) {
  savedWave = makeWavePath(levels);
  savedCoverWave = makeWavePath(rmsLevels([levels], levels.length, coverBarCount));
}

async function refineSavedWave(blob, url) {
  const Context = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!Context) return;
  try {
    const bytes = await blob.arrayBuffer();
    if (voiceUrl !== url) return;
    const context = new Context(1, 1, 16000);
    const audio = await context.decodeAudioData(bytes);
    if (voiceUrl !== url) return;
    const channels = Array.from({length: audio.numberOfChannels}, (_, i) => audio.getChannelData(i));
    setSavedEnvelope(rmsLevels(channels, audio.length));
    if (!capture) wavePath.setAttribute('d', savedWave);
  } catch { /* The full-duration microphone envelope remains available for unsupported codecs. */ }
}

function setRecording(url, levels, seconds = 0) {
  replay.pause();
  if (voiceUrl.startsWith('blob:')) URL.revokeObjectURL(voiceUrl);
  voiceUrl = url;
  setSavedEnvelope(levels);
  recordedSeconds = seconds;
  replay.src = voiceUrl;
  updatePlayback();
}

fillExample.onclick = fillPlaylist.onclick = event => {
  for (const field of requiredTextFields) {
    if (!field.value.trim()) field.value = field.dataset.example ?? field.placeholder;
  }
  if (!photoUrls.length) setPhotos([fillExample.dataset.photo, fillExample.dataset.extraPhoto]);
  if (event.currentTarget === fillPlaylist) {
    replay.pause();
    audioKind = 'song';
    song.value = demoPlaylist;
  } else if (audioKind === 'song' && (!song.value.trim() || song.value === demoPlaylist)) {
    song.value = song.placeholder;
  }
  if (audioKind === 'voice' && !voiceUrl) {
    const levels = fillExample.dataset.voiceRms.split(' ').map(Number);
    setRecording(fillExample.dataset.voice, levels, Number(fillExample.dataset.voiceSeconds));
    if (recordingSupported) recordStatus.textContent = '';
  }
  updateAudio();
};

function releaseCapture(session) {
  cancelAnimationFrame(session.frame);
  session.source?.disconnect();
  session.analyser?.disconnect();
  if (session.context && session.context.state !== 'closed') session.context.close().catch(() => {});
  session.context = null;
  session.stream?.getTracks().forEach(track => track.stop());
}

function abandonCapture() {
  if (!capture) return;
  const session = capture;
  capture = null;
  if (session.recorder?.state === 'recording') session.recorder.stop();
  releaseCapture(session);
}
window.addEventListener('pagehide', () => {
  abandonCapture();
  replay.pause();
  coverVoice.pause();
  if (!preview.hidden && audioKind === 'song') clearPreviewAudio();
  cancelAnimationFrame(editorAnimation);
  cancelAnimationFrame(coverAnimation);
  updateAudio();
});
window.addEventListener('pageshow', event => {
  if (event.persisted && !preview.hidden && audioKind === 'song') pendingMetadata = showSong(songUrl());
});

function monitorRecording(session) {
  let samples;
  const levels = new Float32Array(waveBarCount);
  session.levelHistory = [];
  if (session.context) {
    try {
      session.analyser = session.context.createAnalyser();
      session.analyser.fftSize = 1024;
      session.source = session.context.createMediaStreamSource(session.stream);
      session.source.connect(session.analyser);
      samples = new Float32Array(session.analyser.fftSize);
    } catch {
      session.analyser = null;
    }
  }
  let lastSample = -Infinity;
  function draw(now) {
    if (capture !== session || session.recorder.state !== 'recording') return;
    if (now - lastSample >= 40) {
      lastSample = now;
      voiceTime.textContent = formatTime((now - session.started) / 1000);
      if (session.analyser) {
        session.analyser.getFloatTimeDomainData(samples);
        let energy = 0;
        for (const amplitude of samples) energy += amplitude * amplitude;
        const rms = Math.sqrt(energy / samples.length);
        levels.copyWithin(0, 1);
        levels[levels.length - 1] = rms;
        wavePath.setAttribute('d', makeWavePath(levels));
        // Keep time-aligned measurements for the whole clip if its codec cannot be decoded locally.
        const slot = Math.floor((now - session.started) / 50);
        session.levelHistory[slot] = Math.max(session.levelHistory[slot] || 0, rms);
      }
    }
    session.frame = requestAnimationFrame(draw);
  }
  draw(performance.now());
}

async function startRecording() {
  if (!recordingSupported || capture) return;
  replay.pause();
  recordStatus.textContent = '';
  if (document.activeElement === rerecordButton) recorderButton.focus({preventScroll: true});
  const session = {};
  capture = session;
  updateAudio();
  const Context = window.AudioContext || window.webkitAudioContext;
  if (Context) {
    try {
      session.context = new Context();
      session.context.resume().catch(() => {});
    } catch { /* Recording can still work without a level meter. */ }
  }
  try {
    session.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (capture !== session) {
      releaseCapture(session);
      return;
    }
    const active = new MediaRecorder(session.stream);
    const parts = [];
    let failed = false;
    active.onerror = () => { failed = true; };
    active.ondataavailable = event => { if (event.data.size) parts.push(event.data); };
    active.onstop = () => {
      if (capture !== session) return;
      const seconds = ((session.stopped ?? performance.now()) - session.started) / 1000;
      releaseCapture(session);
      capture = null;
      if (!failed && parts.length) {
        const blob = new Blob(parts, { type: active.mimeType });
        const url = URL.createObjectURL(blob);
        const length = Math.max(session.levelHistory.length, Math.ceil(seconds * 20));
        setRecording(url, rmsLevels([session.levelHistory], length), seconds);
        refineSavedWave(blob, url);
      } else {
        recordStatus.textContent = 'Запись не сохранилась. Попробуй ещё раз.';
      }
      updateAudio();
    };
    active.start();
    session.recorder = active;
    session.started = performance.now();
    voiceTime.textContent = '0:00';
    monitorRecording(session);
  } catch (error) {
    releaseCapture(session);
    if (capture !== session) return;
    capture = null;
    recordStatus.textContent = error.name === 'NotAllowedError'
      ? 'Разреши доступ к микрофону в настройках браузера или добавь ссылку на музыку.'
      : 'Не удалось включить микрофон. Попробуй ещё раз или добавь ссылку на музыку.';
  }
  updateAudio();
}

rerecordButton.onclick = startRecording;
recorderButton.onclick = async () => {
  if (capture) {
    if (capture.recorder?.state === 'recording') {
      capture.stopped = performance.now();
      capture.recorder.stop();
      cancelAnimationFrame(capture.frame);
      updateAudio();
    }
    return;
  }
  if (!voiceUrl) { await startRecording(); return; }
  if (!replay.paused) { replay.pause(); return; }
  if (replay.ended) replay.currentTime = 0;
  try { await replay.play(); }
  catch (error) {
    if (error.name !== 'AbortError') recordStatus.textContent = 'Не удалось воспроизвести запись.';
  }
};

function displayText(id, value) {
  const element = byId(id);
  element.textContent = value;
  element.hidden = !value;
}

const coverFigure = preview.querySelector('figure');
const coverMedia = preview.querySelector('.cover-media');
const audioBadge = byId('audio-badge');
const coverWave = byId('cover-wave');
const coverWavePath = coverWave.querySelector('path');
const defaultCoverWave = coverWavePath.getAttribute('d');
const coverWaveStops = coverWave.querySelectorAll('stop');
const coverTime = byId('voice-duration');
let coverHasPlayed = false;
let coverAnimation = 0;

function fitCaption() {
  if (!coverMedia.clientHeight) return;
  coverFigure.classList.remove('long-caption');
  const caption = byId('caption');
  if (caption.getBoundingClientRect().height > coverMedia.clientHeight * 0.87) {
    coverFigure.classList.add('long-caption');
  }
}
new ResizeObserver(fitCaption).observe(coverMedia);
document.fonts.addEventListener('loadingdone', fitCaption);

function drawCoverPosition() {
  if (!coverVoice.hasAttribute('src') || audioKind !== 'voice' || !story.hidden) return;
  const duration = mediaDuration(coverVoice);
  const position = Math.min(duration, coverVoice.currentTime);
  const time = formatTime(coverHasPlayed ? position : audioLength(coverVoice));
  if (coverTime.textContent !== time) coverTime.textContent = time;
  paintPlayedFraction(coverVoice, coverWaveStops);
}

function animateCoverWave() {
  drawCoverPosition();
  coverAnimation = requestAnimationFrame(animateCoverWave);
}

function syncCoverPlayer(event) {
  cancelAnimationFrame(coverAnimation);
  if (!coverVoice.hasAttribute('src') || audioKind !== 'voice' || !story.hidden) return;
  if (event?.type === 'playing') coverHasPlayed = true;
  if (coverVoice.ended || coverVoice.error) coverHasPlayed = false;
  const playing = coverHasPlayed && !coverVoice.paused;
  audioBadge.classList.toggle('is-playing', playing);
  audioBadge.setAttribute('aria-label', playing ? 'Приостановить голосовушку' : 'Воспроизвести голосовушку');
  drawCoverPosition();
  if (playing) coverAnimation = requestAnimationFrame(animateCoverWave);
}
for (const event of ['playing', 'pause', 'ended', 'error']) coverVoice.addEventListener(event, syncCoverPlayer);
for (const event of ['loadedmetadata', 'durationchange', 'seeked', 'timeupdate']) coverVoice.addEventListener(event, drawCoverPosition);

function clearPreviewAudio() {
  metadataRequest?.abort();
  metadataRequest = null;
  songBadge.hidden = audioBadge.hidden = true;
  songBadge.removeAttribute('href');
  cancelAnimationFrame(coverAnimation);
  coverHasPlayed = false;
  audioBadge.classList.remove('is-playing');
  displayText('voice-duration', '');
  coverVoice.pause();
  if (coverVoice.hasAttribute('src')) {
    coverVoice.removeAttribute('src');
    coverVoice.load();
  }
}

audioBadge.onclick = async () => {
  if (!coverVoice.paused && !coverVoice.ended && !coverVoice.error) {
    coverVoice.pause();
    return;
  }
  if (coverVoice.error) coverVoice.load();
  else if (coverVoice.ended) coverVoice.currentTime = 0;
  try { await coverVoice.play(); }
  catch { syncCoverPlayer(); }
};

function senderSignature(value) {
  const name = value.trim().replace(/^от(?:\s+|$)/i, '');
  return name ? 'от ' + name : '';
}

previewButton.onclick = () => {
  byId('voice-replay').pause();
  clearPreviewAudio();
  submitStatus.textContent = '';
  const to = recipient.value.trim();
  const signature = senderSignature(sender.value);
  displayText('caption', [to, signature].filter(Boolean).join(' '));
  displayText('card-title', title.value.trim());
  displayText('card-message', message.value.trim());
  showPhotos(photoUrls);
  show(preview);
  fitCaption();
  if (audioKind === 'song') {
    pendingMetadata = showSong(songUrl());
  } else if (voiceUrl) {
    audioBadge.hidden = false;
    coverVoice.src = voiceUrl;
    coverWavePath.setAttribute('d', savedCoverWave);
    coverTime.hidden = false;
    syncCoverPlayer();
  }
};

async function encodeMedia(source) {
  if (location.protocol === 'file:' && source === '../album/assets/train.jpg') return {example: 'train'};
  if (location.protocol === 'file:' && ['example-photo.jpg', 'example-voice.m4a'].includes(source)) {
    return {example: true};
  }
  let encoded = source;
  if (!source.startsWith('data:')) {
    const response = await fetch(source);
    if (!response.ok) throw new Error('Media unavailable');
    const blob = await response.blob();
    encoded = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }
  const marker = encoded.indexOf(';base64,');
  if (marker < 5) throw new Error('Invalid media');
  return {type: encoded.slice(5, marker), data: encoded.slice(marker + 8)};
}

function submissionForCurrentStory() {
  const audio = audioKind === 'song' ? song.value.trim() : voiceUrl;
  const draft = {
    sender: sender.value.trim(), recipient: recipient.value.trim(), title: title.value.trim(),
    message: message.value.trim(), photos: photoUrls, audioKind: audio ? audioKind : null, audio,
    duration: audioKind === 'voice' ? recordedSeconds : 0,
  };
  if (!submission || Object.keys(draft).some(key => draft[key] !== submission.draft[key])) {
    submission = {id: crypto.randomUUID(), draft};
  }
  return submission;
}

async function encodeStory({id, draft}) {
  const {sender, recipient, title, message} = draft;
  let audio = null;
  if (draft.audioKind === 'song') {
    await pendingMetadata;
    const track = songReference(new URL(draft.audio));
    audio = {kind: 'song', url: draft.audio, ...songMetadata.get(track.key)};
  } else if (draft.audioKind === 'voice') {
    audio = {kind: 'voice', duration: draft.duration, ...await encodeMedia(draft.audio)};
  }
  const photos = await Promise.all(draft.photos.map(encodeMedia));
  const attachments = photos.length === 1 ? {photo: photos[0]} : {photos};
  return JSON.stringify({id, sender, recipient, title, message, ...attachments, audio});
}

addStory.onclick = async () => {
  if (preview.hidden || addStory.disabled) return;
  addStory.disabled = true;
  backToStory.disabled = true;
  byId('photo-open').inert = true;
  submitLabel.textContent = 'Добавляем…';
  submitStatus.textContent = '';
  const request = new AbortController();
  const timeout = setTimeout(() => request.abort(), 60000);
  try {
    const current = submissionForCurrentStory();
    // Keep the exact request across retries.
    current.body ??= await encodeStory(current);
    const response = await fetch(new URL('/api/stories', formOrigin), {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: current.body,
      signal: request.signal, credentials: 'omit', referrerPolicy: 'no-referrer',
    });
    if (response.status === 413) {
      submitStatus.textContent = 'Файлы слишком большие. Выбери фото поменьше или сократи запись.';
      return;
    }
    const receipt = await response.json();
    if (!response.ok || receipt.id !== current.id) throw new Error('Story not confirmed');
    confirmation.dataset.tone = ['pink', 'yellow', 'blue'][(receipt.index ?? 0) % 3];
    show(confirmation);
    showPhotos(current.draft.photos);
    fitCaption();
    if (current.draft.audioKind === 'voice') {
      coverHasPlayed = false;
      coverWavePath.setAttribute('d', defaultCoverWave);
      coverVoice.load();
      syncCoverPlayer();
    }
    submission = null;
  } catch {
    submitStatus.textContent = 'Не удалось добавить историю. Попробуй ещё раз.';
  } finally {
    clearTimeout(timeout);
    submitLabel.textContent = 'Добавить историю';
    addStory.disabled = false;
    backToStory.disabled = false;
    byId('photo-open').inert = false;
  }
};

byId('another-story').onclick = () => {
  clearPreviewAudio();
  showPhotos([]);
  for (const url of [...photoUrls, voiceUrl]) {
    if (url.startsWith('blob:')) URL.revokeObjectURL(url);
  }
  setPhotos([]);
  for (const field of [...requiredTextFields, song]) field.value = '';
  voiceUrl = '';
  recordedSeconds = 0;
  replay.removeAttribute('src');
  replay.load();
  if (recordingSupported) recordStatus.textContent = '';
  audioKind = 'song';
  updateAudio();
  show(story);
};
updateAudio();
