// The standalone form and album both render one story card at a time.
function photoCarousel() {
  const media = document.querySelector('.cover-media');
  const image = document.getElementById('cover-photo');
  const unavailable = media.querySelector('.photo-unavailable');
  const controls = document.getElementById('photo-controls');
  const position = document.getElementById('photo-position');
  let photos = [];
  let index = 0;
  let swipe;

  function fitPhoto() {
    const failed = image.complete && !image.naturalWidth;
    image.hidden = failed;
    unavailable.hidden = !failed;
    image.classList.toggle('is-portrait', image.complete && image.naturalHeight > image.naturalWidth);
  }

  function showPhoto(next) {
    index = (next + photos.length) % photos.length;
    image.alt = controls.hidden ? 'Фото из истории' : 'Фото ' + (index + 1) + ' из ' + photos.length;
    image.src = photos[index];
    fitPhoto();
    position.textContent = (index + 1) + ' / ' + photos.length;
  }
  image.onload = image.onerror = fitPhoto;
  document.getElementById('photo-prev').onclick = () => showPhoto(index - 1);
  document.getElementById('photo-next').onclick = () => showPhoto(index + 1);
  document.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (controls.hidden || !media.clientHeight || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    showPhoto(index + (event.key === 'ArrowLeft' ? -1 : 1));
  });
  media.onpointerdown = event => {
    if (controls.hidden || !event.isPrimary || event.button !== 0 || event.target.closest('button, a')) return;
    swipe = event;
    media.setPointerCapture(event.pointerId);
  };
  media.onpointercancel = () => { swipe = null; };
  media.onpointerup = event => {
    if (event.pointerId !== swipe?.pointerId) return;
    const dx = event.clientX - swipe.clientX;
    const dy = event.clientY - swipe.clientY;
    swipe = null;
    if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy)) showPhoto(index + (dx > 0 ? -1 : 1));
  };

  return urls => {
    photos = urls;
    swipe = null;
    controls.hidden = photos.length < 2;
    if (photos.length) showPhoto(0);
    else image.removeAttribute('src');
  };
}
const showPhotos = photoCarousel();
