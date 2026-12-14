// The list, card and form use the same link even when metadata is unavailable.
function songReference(url) {
  if (!url) return {service: ''};
  if (url.host === 'open.spotify.com') {
    const item = url.pathname.match(/^\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?(?:embed\/)?(track|album)\/([a-z0-9]{22})\/?$/i);
    if (!item) return {service: 'Spotify'};
    const kind = item[1].toLowerCase();
    return {service: 'Spotify', album: kind === 'album', key: 'https://open.spotify.com/' + kind + '/' + item[2]};
  }
  if (url.host === 'spotify.link') {
    const short = /^\/[\w-]+\/?$/.test(url.pathname);
    return {service: 'Spotify', key: short && 'https://spotify.link' + url.pathname};
  }
  if (url.host === 'music.apple.com' || url.host === 'embed.music.apple.com') {
    const item = url.pathname.match(/^\/([a-z]{2})\/(song|album)\/(?:[^/]+\/)?(\d{1,18})\/?$/);
    if (item) {
      const country = item[1];
      const album = item[2] === 'album' && !url.searchParams.has('i');
      const id = item[2] === 'song' || album ? item[3] : url.searchParams.get('i');
      if (id && /^\d{1,18}$/.test(id)) {
        const key = 'https://music.apple.com/' + country + (album ? '/album/' : '/song/') + id;
        return {service: 'Apple Music', key, country, id, album};
      }
    }
    return {service: 'Apple Music'};
  }
  if (url.host === 'music.yandex.ru') {
    const track = url.pathname.match(/^\/(?:album\/\d+\/)?track\/(\d{1,18})\/?$/);
    if (track) return {service: 'Яндекс Музыка', id: track[1], key: 'https://music.yandex.ru/track/' + track[1]};
    const album = url.pathname.match(/^\/album\/(\d{1,18})\/?$/);
    if (album) return {service: 'Яндекс Музыка', album: true, id: album[1], key: 'https://music.yandex.ru/album/' + album[1]};
    return {service: 'Яндекс Музыка'};
  }
  return {service: url.hostname};
}

function musicLabel(reference) {
  return reference.album ? 'Альбом' : 'Песня';
}
