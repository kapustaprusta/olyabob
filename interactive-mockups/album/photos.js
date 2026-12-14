// Sharing requests matters for the local server: it serves one file per photo with no-store.
const albumPhotos = (() => {
  const cache = new Map();
  const queue = new Map();
  const saveData = navigator.connection?.saveData;
  let active = 0;

  function pump() {
    for (const start of queue.values()) {
      if (active >= 2) break;
      start();
    }
  }

  async function load(source, url, reuseFile) {
    let objectUrl;
    try {
      // Local stories use one file for the list, card and viewer. The browser
      // releases its blob URL on page unload. Demo images already have data URLs.
      if (reuseFile && location.protocol !== 'file:' && !url.startsWith('data:')) {
        const response = await fetch(url, {priority: source.fetchPriority});
        if (!response.ok) throw new Error('Photo unavailable');
        objectUrl = URL.createObjectURL(await response.blob());
      }
      source.src = objectUrl || url;
      await source.decode();
      return source;
    } catch {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      cache.delete(url);
    }
  }

  function request(photo, {preview = false, background = false} = {}) {
    const url = (preview && photo.thumbnailUrl) || photo.url;
    let task = cache.get(url);
    if (!task) {
      const source = new Image();
      source.draggable = false;
      source.fetchPriority = background ? 'low' : 'high';
      task = {source};
      cache.set(url, task);
      task.ready = new Promise(resolve => {
        queue.set(url, async () => {
          queue.delete(url);
          const original = url === photo.url;
          if (original) active++;
          task.image = await load(source, url, !photo.thumbnailUrl);
          resolve(task.image);
          if (original) {
            active--;
            pump();
          }
        });
      });
    }
    if (!background && !task.image) {
      task.source.fetchPriority = 'high';
      queue.get(url)?.();
    }
    return task;
  }

  function preload(stories, rows) {
    // Queue every cover before any extra photos from the same list.
    stories.forEach((story, i) => {
      const frame = rows[i].querySelector('.print');
      const image = frame.querySelector('img');
      if (image.hasAttribute('src') || frame.hasAttribute('aria-busy')) return;
      frame.setAttribute('aria-busy', 'true');
      function finish() {
        image.hidden = !image.naturalWidth;
        frame.removeAttribute('aria-busy');
      }
      image.onload = image.onerror = finish;
      const cover = story.photos?.[0] || story.photo;
      if (cover.thumbnailUrl) {
        image.src = cover.thumbnailUrl;
      } else {
        request(cover, {background: true}).ready.then(loaded => {
          if (loaded) image.src = loaded.src;
          else finish();
        });
      }
    });
    if (!saveData) {
      for (const story of stories) {
        const photos = story.photos?.length ? story.photos : [story.photo];
        for (const photo of photos) request(photo, {background: true});
      }
    }
    if (queue.size) requestAnimationFrame(pump);
  }

  return {
    preload,
    original: photo => request(photo),
    thumbnail: photo => request(photo, {preview: true}),
    cachedThumbnail: photo => cache.get(photo.thumbnailUrl || photo.url)?.image,
  };
})();
