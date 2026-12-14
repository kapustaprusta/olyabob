// The list, card and form use the same link even when metadata is unavailable.
function songReference(url) {
  if (!url) return {service: ''};
  if (url.host === 'open.spotify.com') {
    const item = url.pathname.match(/^\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?(?:embed\/)?(track|album|playlist)\/([a-z0-9]{22})\/?$/i);
    if (!item) return {service: 'Spotify'};
    const kind = item[1].toLowerCase();
    return {service: 'Spotify', album: kind === 'album', playlist: kind === 'playlist', key: 'https://open.spotify.com/' + kind + '/' + item[2]};
  }
  if (url.host === 'spotify.link') {
    const short = /^\/[\w-]+\/?$/.test(url.pathname);
    return {service: 'Spotify', key: short && 'https://spotify.link' + url.pathname};
  }
  if (url.host === 'music.apple.com' || url.host === 'embed.music.apple.com') {
    const list = url.pathname.match(/^\/([a-z]{2})\/playlist\/(?:[^/]+\/)?(pl\.[a-zA-Z0-9_-]{1,128})\/?$/);
    if (list) {
      const id = list[1] + '/' + list[2];
      return {service: 'Apple Music', playlist: true, id, key: 'https://music.apple.com/' + list[1] + '/playlist/' + list[2]};
    }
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
    const list = url.pathname.match(/^\/(?:users\/[\w-][\w.-]{0,127}\/)?playlists\/((?:(?:lk|pl|ch)\.)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\/?$/i);
    const legacy = url.pathname.match(/^\/users\/([\w-][\w.-]{0,127})\/playlists\/(\d{1,18})\/?$/);
    if (list || legacy) {
      const id = list ? list[1].toLowerCase() : legacy[1] + '/' + legacy[2];
      return {service: 'Яндекс Музыка', playlist: true, id, key: 'https://music.yandex.ru/playlists/' + id};
    }
    const track = url.pathname.match(/^\/(?:album\/\d+\/)?track\/(\d{1,18})\/?$/);
    if (track) return {service: 'Яндекс Музыка', id: track[1], key: 'https://music.yandex.ru/track/' + track[1]};
    const album = url.pathname.match(/^\/album\/(\d{1,18})\/?$/);
    if (album) return {service: 'Яндекс Музыка', album: true, id: album[1], key: 'https://music.yandex.ru/album/' + album[1]};
    return {service: 'Яндекс Музыка'};
  }
  return {service: url.hostname};
}

function musicLabel(reference) {
  if (reference.playlist) return 'Плейлист';
  return reference.album ? 'Альбом' : 'Песня';
}

function musicSubtitle(reference, metadata) {
  if (reference.playlist) return metadata?.title?.trim() ? 'Плейлист' : reference.service;
  return metadata?.artist?.trim() || reference.service;
}
