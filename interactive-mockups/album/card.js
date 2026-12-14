function senderSignature(value) {
  const name = (value || '').trim().replace(/^от(?:\s+|$)/i, '');
  return name ? 'от ' + name : '';
}

function formatDuration(seconds) {
  const whole = Number.isFinite(seconds) && seconds > 0 ? Math.max(1, Math.round(seconds)) : 0;
  return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0');
}

function songUrl(audio) {
  try {
    const url = new URL(audio.url);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url;
  } catch { /* Older stories can lack a usable song link. */ }
  return null;
}

function musicService(url) {
  switch (url?.hostname) {
    case 'open.spotify.com':
    case 'spotify.link': return 'Spotify';
    case 'music.apple.com':
    case 'embed.music.apple.com': return 'Apple Music';
    case 'music.yandex.ru': return 'Яндекс Музыка';
    default: return url?.hostname || '';
  }
}

function songTitle(audio) {
  return audio.title?.trim() || audio.artist?.trim() || musicService(songUrl(audio));
}

const card = document.getElementById('preview');
const cardFigure = card.querySelector('figure');
const cardMedia = card.querySelector('.cover-media');
const cardCaption = document.getElementById('caption');
const songBadge = document.getElementById('song-badge');
const audioBadge = document.getElementById('audio-badge');
const audioStatus = document.getElementById('audio-status');
const voiceError = 'Не удалось воспроизвести запись. Попробуй ещё раз.';
const coverVoice = document.getElementById('cover-voice');
const coverTime = document.getElementById('voice-duration');
const waveStops = card.querySelectorAll('#cover-wave-progress stop');
const photoOpen = document.getElementById('photo-open');
const photoViewer = document.getElementById('photo-viewer');
const photoControls = document.getElementById('photo-controls');
const missingPhoto = cardMedia.querySelector('.photo-unavailable');
let recordedSeconds = 0;
let voiceStarted = false;

function sizeViewer(image) {
  photoViewer.style.setProperty('--photo-ratio', String(image.naturalWidth / image.naturalHeight));
}

function openPhotoViewer(source) {
  const photo = document.getElementById('cover-photo');
  photoOpen.focus({preventScroll: true});
  if (!photo.hidden) sizeViewer(photo);
  if (!photo.hidden && (location.protocol === 'file:' || photo.getAttribute('src') !== source.url || source.url.startsWith('data:'))) {
    const snapshot = photo.cloneNode();
    snapshot.removeAttribute('id');
    snapshot.alt = '';
    photoOpen.replaceChildren(snapshot);
  }
  missingPhoto.textContent = 'Фото недоступно';
  document.getElementById('viewer-frame').append(photo, missingPhoto, photoControls);
  photoViewer.showModal();
}

function closePhotoViewer() {
  if (!photoViewer.open) return;
  restorePhoto();
  missingPhoto.textContent = 'Открыть фото';
  photoOpen.replaceChildren(document.getElementById('cover-photo'), missingPhoto);
  songBadge.before(photoControls);
  photoViewer.close();
}

let backdropPress;
photoViewer.addEventListener('pointerdown', event => {
  backdropPress = event.isPrimary && event.target === photoViewer ? event : undefined;
});
photoViewer.onclick = event => {
  if (!backdropPress || event.target !== photoViewer) return;
  const {clientX, clientY} = event;
  if (Math.hypot(clientX - backdropPress.clientX, clientY - backdropPress.clientY) > 10) return;
  if (document.elementFromPoint(clientX, clientY) === photoViewer) closePhotoViewer();
};
photoViewer.oncancel = event => {
  event.preventDefault();
  closePhotoViewer();
};

function fitCaption() {
  if (!cardMedia.clientHeight) return;
  cardFigure.classList.remove('long-caption');
  if (cardCaption.getBoundingClientRect().height > cardMedia.clientHeight * 0.87) {
    cardFigure.classList.add('long-caption');
  }
}
new ResizeObserver(fitCaption).observe(cardMedia);
document.fonts.addEventListener('loadingdone', fitCaption);

function showSong(audio) {
  const url = songUrl(audio);
  if (!url) {
    audioStatus.textContent = 'Ссылка на песню недоступна.';
    return;
  }
  const name = audio.title?.trim() || 'Песня';
  const artist = audio.artist?.trim() || musicService(url);
  document.getElementById('song-title').textContent = name;
  document.getElementById('song-artist').textContent = artist;
  songBadge.title = name + ' · ' + artist;
  songBadge.setAttribute('aria-label', songBadge.title + '. Открыть в новой вкладке');
  songBadge.href = url.href;
  songBadge.hidden = false;
}

function syncVoice(event) {
  if (audioBadge.hidden) return;
  if (event?.type === 'playing') voiceStarted = true;
  if (coverVoice.error || coverVoice.ended) voiceStarted = false;
  if (coverVoice.error) audioStatus.textContent = voiceError;
  const playing = !coverVoice.paused && !coverVoice.error && !coverVoice.ended;
  audioBadge.classList.toggle('is-playing', playing);
  audioBadge.setAttribute('aria-label', playing ? 'Приостановить голосовушку' : 'Воспроизвести голосовушку');
  const duration = Number.isFinite(coverVoice.duration) && coverVoice.duration > 0 ? coverVoice.duration : recordedSeconds;
  const fraction = duration > 0 ? Math.min(1, coverVoice.currentTime / duration) : 0;
  for (const stop of waveStops) stop.setAttribute('offset', coverVoice.ended ? 1 : fraction);
  coverTime.textContent = formatDuration(voiceStarted ? Math.floor(coverVoice.currentTime) : duration);
}
for (const event of ['play', 'playing', 'pause', 'timeupdate', 'durationchange', 'ended', 'error']) {
  coverVoice.addEventListener(event, syncVoice);
}
window.addEventListener('pagehide', () => coverVoice.pause());

audioBadge.onclick = async () => {
  if (!coverVoice.paused && !coverVoice.error && !coverVoice.ended) {
    coverVoice.pause();
    return;
  }
  audioStatus.textContent = '';
  if (coverVoice.error) coverVoice.load();
  try {
    await coverVoice.play();
  } catch (error) {
    if (error.name !== 'AbortError' && !audioBadge.hidden) {
      audioStatus.textContent = voiceError;
      syncVoice();
    }
  }
};

function stopCard() {
  closePhotoViewer();
  songBadge.hidden = audioBadge.hidden = true;
  songBadge.removeAttribute('href');
  audioStatus.textContent = '';
  voiceStarted = false;
  if (coverVoice.hasAttribute('src')) {
    coverVoice.pause();
    coverVoice.removeAttribute('src');
    coverVoice.load();
  }
}

function renderCard(story, index) {
  stopCard();
  card.dataset.tone = ['pink', 'yellow', 'blue'][index % 3];
  const signature = senderSignature(story.sender);
  const caption = [story.recipient?.trim(), signature].filter(Boolean).join(' ');
  const photos = story.photos?.length ? story.photos : [story.photo];
  if (!navigator.connection?.saveData) {
    for (const photo of photos) {
      if (photo.thumbnailUrl) albumPhotos.thumbnail(photo);
    }
  }
  showPhotos(photos);
  for (const [id, text] of [['caption', caption], ['card-title', story.title], ['card-message', story.message]]) {
    const element = document.getElementById(id);
    element.textContent = text?.trim() || '';
    element.hidden = !element.textContent;
  }
  fitCaption();
  const audio = story.audio;
  if (audio?.kind === 'song') {
    showSong(audio);
  } else if (audio?.kind === 'voice' && audio.url) {
    recordedSeconds = audio.duration;
    audioBadge.hidden = false;
    coverVoice.src = audio.url;
    syncVoice();
  }
}
