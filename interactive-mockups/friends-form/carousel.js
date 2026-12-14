// The standalone form and album both render one story card at a time.
function photoCarousel() {
  const media = document.querySelector('.cover-media');
  const photoTemplate = document.getElementById('cover-photo');
  const unavailable = media.querySelector('.photo-unavailable');
  const controls = document.getElementById('photo-controls');
  const position = document.getElementById('photo-position');
  const opener = document.getElementById('photo-open');
  const viewer = document.getElementById('photo-viewer');
  const frame = document.getElementById('viewer-frame');
  let pendingPhoto;
  let photos = [];
  let index = 0;
  let visibleIndex = 0;
  let swipe;
  let swiped = false;

  function cancelPhoto() {
    // The form owns its temporary image. Album requests are shared with the list.
    if (!viewer) pendingPhoto?.removeAttribute('src');
    pendingPhoto = undefined;
    position.removeAttribute('aria-busy');
    frame?.removeAttribute('aria-busy');
  }

  function displayPhoto(image) {
    const current = document.getElementById('cover-photo');
    if (viewer?.open && image && (visibleIndex !== index || current.hidden)) sizeViewer(image);
    visibleIndex = index;
    const next = image || photoTemplate;
    next.id = 'cover-photo';
    next.hidden = !image;
    next.alt = controls.hidden ? 'Фото из истории' : 'Фото ' + (index + 1) + ' из ' + photos.length;
    next.classList.toggle('is-portrait', next.naturalHeight > next.naturalWidth);
    if (current !== next) current.replaceWith(next);
    if (opener) opener.disabled = false;
    unavailable.hidden = !next.hidden;
    position.textContent = (index + 1) + '/' + photos.length;
  }

  async function showPhoto(target) {
    cancelPhoto();
    index = (target + photos.length) % photos.length;
    const photo = photos[index];
    if (!viewer) {
      const next = photoTemplate.cloneNode();
      pendingPhoto = next;
      next.src = photo;
      const image = await next.decode().then(() => next, () => null);
      if (pendingPhoto !== next) return;
      pendingPhoto = undefined;
      displayPhoto(image);
      return;
    }

    const task = viewer.open ? albumPhotos.original(photo) : albumPhotos.thumbnail(photo);
    if (task.image) return displayPhoto(task.image);
    const busy = viewer.open ? frame : position;
    busy.setAttribute('aria-busy', 'true');
    const request = {};
    pendingPhoto = request;
    let keep = viewer.open && visibleIndex === index && !document.getElementById('cover-photo').hidden;
    const preview = viewer.open && !keep && photo.thumbnailUrl
      ? albumPhotos.thumbnail(photo).ready.then(image => {
          if (image && pendingPhoto === request) {
            displayPhoto(image);
            keep = true;
          }
        })
      : undefined;
    const image = await task.ready;
    if (!image) await preview;
    if (pendingPhoto !== request) return;
    pendingPhoto = undefined;
    busy.removeAttribute('aria-busy');
    if (image || !keep) displayPhoto(image);
  }

  function restorePhoto() {
    cancelPhoto();
    index = visibleIndex;
    const thumbnail = albumPhotos.cachedThumbnail(photos[index]);
    if (thumbnail) displayPhoto(thumbnail);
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
    openPhotoViewer(photos[visibleIndex]);
    showPhoto(visibleIndex);
  };

  function showPhotos(items) {
    cancelPhoto();
    photos = items;
    swipe = null;
    if (opener) opener.disabled = true;
    photoTemplate.hidden = unavailable.hidden = true;
    document.getElementById('cover-photo').replaceWith(photoTemplate);
    controls.hidden = photos.length < 2;
    position.textContent = '1/' + photos.length;
    if (photos.length) showPhoto(0);
  }
  return {showPhotos, restorePhoto};
}
const {showPhotos, restorePhoto} = photoCarousel();
