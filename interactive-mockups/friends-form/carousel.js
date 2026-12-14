// The standalone form and album both render one story card at a time.
function photoCarousel() {
  const media = document.querySelector('.cover-media');
  const photoTemplate = document.getElementById('cover-photo');
  const unavailable = media.querySelector('.photo-unavailable');
  const controls = document.getElementById('photo-controls');
  const position = document.getElementById('photo-position');
  const opener = document.getElementById('photo-open');
  const viewer = document.getElementById('photo-viewer');
  let pendingPhoto;
  let photos = [];
  let index = 0;
  let visibleIndex = 0;
  let swipe;
  let swiped = false;

  async function showPhoto(target) {
    index = (target + photos.length) % photos.length;
    // Keep the displayed frame intact until the latest selection is ready to paint.
    pendingPhoto?.removeAttribute('src');
    const next = photoTemplate.cloneNode();
    pendingPhoto = next;
    next.src = photos[index];
    try {
      await next.decode();
      next.hidden = false;
    } catch {
      next.hidden = true;
    }
    if (pendingPhoto !== next) return;
    pendingPhoto = undefined;
    visibleIndex = index;
    next.alt = controls.hidden ? 'Фото из истории' : 'Фото ' + (index + 1) + ' из ' + photos.length;
    next.classList.toggle('is-portrait', next.naturalHeight > next.naturalWidth);
    document.getElementById('cover-photo').replaceWith(next);
    unavailable.hidden = !next.hidden;
    position.textContent = (index + 1) + '/' + photos.length;
  }

  document.getElementById('photo-prev').onclick = () => showPhoto(index - 1);
  document.getElementById('photo-next').onclick = () => showPhoto(index + 1);
  document.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (controls.hidden || !media.clientHeight || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    showPhoto(index + (event.key === 'ArrowLeft' ? -1 : 1));
  });
  for (const area of [media, viewer].filter(Boolean)) {
    area.onpointerdown = event => {
      swiped = false;
      if (controls.hidden || !event.isPrimary || event.button !== 0 || event.target.closest('button:not(#photo-open), a')) return;
      swipe = event;
      const capture = opener?.contains(event.target) ? opener : area;
      capture.setPointerCapture(event.pointerId);
    };
    area.onpointercancel = () => { swipe = null; };
    area.onpointerup = event => {
      if (event.pointerId !== swipe?.pointerId) return;
      const dx = event.clientX - swipe.clientX;
      const dy = event.clientY - swipe.clientY;
      swipe = null;
      swiped = Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy);
      if (swiped) showPhoto(index + (dx > 0 ? -1 : 1));
    };
  }
  if (opener) opener.onclick = event => {
    if (event.detail && swiped) return;
    pendingPhoto?.removeAttribute('src');
    pendingPhoto = undefined;
    index = visibleIndex;
    openPhotoViewer();
  };

  return urls => {
    photos = urls;
    swipe = null;
    pendingPhoto?.removeAttribute('src');
    pendingPhoto = undefined;
    photoTemplate.hidden = unavailable.hidden = true;
    document.getElementById('cover-photo').replaceWith(photoTemplate);
    controls.hidden = photos.length < 2;
    position.textContent = '1/' + photos.length;
    if (photos.length) showPhoto(0);
  };
}
const showPhotos = photoCarousel();
