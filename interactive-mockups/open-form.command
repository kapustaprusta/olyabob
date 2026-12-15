#!/usr/bin/env python3
import argparse
import base64
import errno
import hashlib
import html
import json
import math
import os
import re
import sqlite3
import threading
import webbrowser
from contextlib import closing
from http.client import HTTPConnection, HTTPException, HTTPSConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID


HOST, PORT = '127.0.0.1', 48765
ADDRESS = f'http://{HOST}:{PORT}/'
FORM = Path(__file__).resolve().with_name('friends-form.html')
FORM_ASSETS = FORM.parent / 'friends-form'
ALBUM = FORM.with_name('album.html')
PAGES = {'/': FORM, '/album': ALBUM, '/album.html': ALBUM}
MUSIC_PATH = re.compile(r'/api/yandex-music/(tracks|albums)/([0-9]{1,18})')
PLAYLIST_PATH = re.compile(r'/api/playlists/(apple|yandex)/([a-zA-Z0-9._-]{1,132}(?:/[a-zA-Z0-9._-]{1,132})?)')
STORIES_PATH = '/api/stories'
MEDIA_PATH = re.compile(r'/api/stories/([0-9a-f-]{36})/(photo(?:-([2-9]|10))?|voice)')
STORY_DB = Path.home() / 'Library' / 'Application Support' / 'olyabob' / 'stories.sqlite3'
MAX_PHOTOS = 10
MAX_FILE_SIZE = 20 * 1024 * 1024
# JSON encodes the photos and optional recording as base64.
MAX_ENCODED_SIZE = ((MAX_FILE_SIZE + 2) // 3) * 4
MAX_STORY_BODY = (MAX_PHOTOS + 1) * MAX_ENCODED_SIZE + 1024 * 1024
FORM_HEADER = 'X-Olyabob-Form'


def apple_playlist(item_id):
    match = re.fullmatch(r'([a-z]{2})/(pl\.[a-zA-Z0-9_-]{1,128})', item_id)
    if not match:
        return 404, {}
    prefix = '/' + match[1] + '/playlist/'
    path = prefix + match[2]
    for attempt in range(2):
        connection = HTTPSConnection('music.apple.com', timeout=3)
        try:
            connection.request('GET', path, headers={'Accept': 'text/html'})
            with connection.getresponse() as response:
                if attempt == 0 and response.status in (301, 302, 307, 308):
                    target = urlsplit(response.getheader('Location', ''))
                    if (target.netloc not in ('', 'music.apple.com') or target.scheme not in ('', 'https')
                            or not re.fullmatch(prefix + r'[^/]+/' + re.escape(match[2]) + '/?', target.path)):
                        return 502, {}
                    path = target.path
                    continue
                if response.status != 200:
                    return 404, {}
                head = response.read(64 * 1024).decode('utf-8', 'replace')
                title = re.search(r'<meta\s+name="apple:title"\s+content="([^"]+)"', head)
                if not title:
                    return 404, {}
                return 200, {'id': item_id, 'title': html.unescape(title[1])}
        except (OSError, HTTPException, ValueError):
            return 502, {}
        finally:
            connection.close()


def fetch_music(kind, item_id):
    if kind == 'apple':
        return apple_playlist(item_id)
    if kind == 'yandex':
        owner, _, playlist_id = item_id.rpartition('/')
        if re.fullmatch(r'[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,127}', owner) and re.fullmatch(r'[0-9]{1,18}', playlist_id):
            path = f'/users/{owner}/playlists/{playlist_id}?richTracks=false'
        elif re.fullmatch(r'(?:(?:lk|pl|ch)\.)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}', item_id):
            path = '/playlist/' + item_id + '?richTracks=false'
        else:
            return 404, {}
    else:
        canonical_id = item_id.lstrip('0') or '0'
        path = ('/albums/' if kind == 'albums' else '/tracks/v2/tracks/') + canonical_id
    connection = HTTPSConnection('api.music.yandex.ru', timeout=4)
    try:
        connection.request('GET', path, headers={'Accept': 'application/json'})
        with connection.getresponse() as response:
            if response.status in (400, 404, 410):
                return 404, {}
            if response.status != 200:
                return 502, {}
            limit = 2 * 1024 * 1024 if kind == 'yandex' else 256 * 1024
            raw = response.read(limit + 1)
            if len(raw) > limit:
                return 502, {}
            item = json.loads(raw)
    except (OSError, HTTPException, ValueError):
        return 502, {}
    finally:
        connection.close()

    if kind in ('albums', 'yandex') and isinstance(item, dict):
        item = item.get('result')
    if not isinstance(item, dict):
        return 502, {}
    title = item.get('title')
    if not isinstance(title, str) or not title.strip():
        return 502, {}
    title = title.strip()
    if kind == 'yandex':
        if item.get('visibility') != 'public':
            return 404, {}
        if owner:
            user = item.get('owner')
            name = user.get('login') if isinstance(user, dict) else None
            if str(item.get('kind')) != playlist_id.lstrip('0') or owner not in (str(item.get('uid')), name):
                return 404, {}
        elif item.get('playlistUuid') != item_id:
            return 404, {}
        return 200, {'id': item_id, 'title': title}
    if str(item.get('id')) != canonical_id:
        return 502, {}
    version = item.get('version')
    if isinstance(version, str) and version.strip() and version.strip().casefold() not in title.casefold():
        title += ' (' + version.strip() + ')'
    artists = item.get('artists')
    names = []
    if isinstance(artists, list):
        for artist in artists:
            name = artist.get('name') if isinstance(artist, dict) else None
            if isinstance(name, str) and name.strip():
                names.append(name.strip())
    return 200, {'id': item_id, 'title': title, 'artist': ', '.join(names)}


class AttachmentTooLarge(ValueError):
    pass


def attachment(value, media):
    if not isinstance(value, dict):
        raise ValueError('Missing attachment')
    if value.get('example') is True or (media == 'image' and value.get('example') == 'train'):
        if 'data' in value or 'type' in value:
            raise ValueError('Conflicting attachment sources')
        if value['example'] == 'train':
            return 'image/jpeg', (ALBUM.parent / 'album/assets/train.jpg').read_bytes()
        filename, mime = ('example-photo.jpg', 'image/jpeg') if media == 'image' else ('example-voice.m4a', 'audio/mp4')
        return mime, (FORM_ASSETS / filename).read_bytes()

    mime = value.get('type')
    if not isinstance(mime, str) or len(mime) > 255 or not mime.isascii() or not mime.isprintable():
        raise ValueError('Invalid media type')
    kind = mime.partition(';')[0].strip().lower()
    if not re.fullmatch(media + r'/[a-z0-9.+-]+', kind):
        if media != 'audio' or kind not in ('video/mp4', 'video/webm', 'application/ogg'):
            raise ValueError('Unexpected media type')
    encoded = value.get('data')
    if not isinstance(encoded, str) or not encoded:
        raise ValueError('Empty attachment')
    if len(encoded) > MAX_ENCODED_SIZE:
        raise AttachmentTooLarge()
    content = base64.b64decode(encoded, validate=True)
    if len(content) > MAX_FILE_SIZE:
        raise AttachmentTooLarge()
    return mime, content


def parse_story(data):
    if not isinstance(data, dict) or not isinstance(data.get('id'), str):
        raise ValueError('Missing identifier')
    story_id = str(UUID(data['id']))
    fields = {key: data.get(key) for key in ('sender', 'recipient', 'title', 'message')}
    audio = data.get('audio')
    if not all(isinstance(value, str) and value.strip() for value in fields.values()):
        raise ValueError('Invalid story')
    if 'photo' in data and 'photos' in data:
        raise ValueError('Conflicting photo fields')
    images = data.get('photos', [data.get('photo')])
    if not isinstance(images, list) or not 1 <= len(images) <= MAX_PHOTOS:
        raise ValueError('Invalid photo count')
    photos = [attachment(image, 'image') for image in images]
    # Keep the original card and signature for single-photo retries.
    fields['photo'] = {'type': photos[0][0]}
    if len(photos) > 1:
        fields['photos'] = [{'type': mime} for mime, _ in photos]
    voice = None
    if audio is None:
        fields['audio'] = None
    elif not isinstance(audio, dict):
        raise ValueError('Invalid audio')
    elif audio.get('kind') == 'song':
        if any(key in audio for key in ('data', 'type', 'duration', 'example')):
            raise ValueError('Expected only one audio attachment')
        url = audio.get('url')
        if not isinstance(url, str) or not url or not url.isprintable():
            raise ValueError('Invalid song URL')
        link = urlsplit(url)
        if (link.scheme not in ('http', 'https') or not link.hostname
                or any(char.isspace() for char in link.hostname)
                or link.username is not None or link.password is not None):
            raise ValueError('Invalid song URL')
        song = {'kind': 'song', 'url': url}
        for key in ('title', 'artist'):
            if key in audio:
                if not isinstance(audio[key], str):
                    raise ValueError('Invalid song metadata')
                song[key] = audio[key]
        fields['audio'] = song
    elif audio.get('kind') == 'voice' and 'url' not in audio:
        duration = audio.get('duration')
        if type(duration) not in (int, float) or not math.isfinite(duration) or duration < 0:
            raise ValueError('Invalid voice duration')
        voice_type, voice = attachment(audio, 'audio')
        fields['audio'] = {'kind': 'voice', 'type': voice_type, 'duration': float(duration)}
    else:
        raise ValueError('Invalid audio choice')
    card = json.dumps(fields, sort_keys=True, separators=(',', ':'))
    return story_id, card, [content for _, content in photos], voice


def store_story(path, story_id, card, photos, voice):
    fingerprint = hashlib.sha256(card.encode())
    for photo in photos:
        fingerprint.update(hashlib.sha256(photo).digest())
    if voice is not None:
        fingerprint.update(hashlib.sha256(voice).digest())
    signature = fingerprint.digest()

    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.close(os.open(path, os.O_CREAT | os.O_WRONLY, 0o600))
    with closing(sqlite3.connect(path, timeout=10)) as db, db:
        db.execute('''CREATE TABLE IF NOT EXISTS stories (
            id TEXT PRIMARY KEY, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            signature BLOB NOT NULL, card TEXT NOT NULL, photo BLOB NOT NULL, voice BLOB
        )''')
        db.execute('''CREATE TABLE IF NOT EXISTS extra_photos (
            story_id TEXT NOT NULL REFERENCES stories(id), number INTEGER NOT NULL,
            photo BLOB NOT NULL, PRIMARY KEY (story_id, number)
        )''')
        result = db.execute('''INSERT INTO stories (id, signature, card, photo, voice)
                               VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING''',
                            (story_id, signature, card, photos[0], voice))
        if result.rowcount:
            db.executemany('INSERT INTO extra_photos (story_id, number, photo) VALUES (?, ?, ?)',
                           ((story_id, i, photo) for i, photo in enumerate(photos[1:], 2)))
        else:
            previous, = db.execute('SELECT signature FROM stories WHERE id = ?', (story_id,)).fetchone()
            if previous != signature:
                return 409, {}
        # Match the album's colour even when a previous submission is retried.
        index, = db.execute('''SELECT count(*) FROM stories WHERE (created_at, rowid) <
                               (SELECT created_at, rowid FROM stories WHERE id = ?)''', (story_id,)).fetchone()
        return (201 if result.rowcount else 200), {'id': story_id, 'index': index}


def read_stories(path, media):
    if not path.is_file():
        return None if media else []
    with closing(sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='stories'").fetchone():
            return None if media else []
        if media:
            story_id, kind, number = media.groups()
            if number:
                number = int(number)
                row = db.execute('SELECT card FROM stories WHERE id = ?', (story_id,)).fetchone()
                photos = json.loads(row[0]).get('photos', []) if row else []
                if number > len(photos):
                    return None
                row = db.execute('SELECT photo FROM extra_photos WHERE story_id = ? AND number = ?',
                                 (story_id, number)).fetchone()
                return (row[0], photos[number - 1]['type']) if row else None
            column = 'photo' if kind == 'photo' else 'voice'
            row = db.execute(f'SELECT card, {column} FROM stories WHERE id = ?', (story_id,)).fetchone()
            if not row or row[1] is None:
                return None
            info = json.loads(row[0])['photo' if kind == 'photo' else 'audio']
            return row[1], info['type']

        stories = []
        for story_id, card in db.execute('SELECT id, card FROM stories ORDER BY created_at, rowid'):
            story = json.loads(card)
            story['id'] = story_id
            url = f'{STORIES_PATH}/{story_id}/photo'
            story.setdefault('photos', [story['photo']])
            for i, photo in enumerate(story['photos'], 1):
                photo['url'] = url if i == 1 else f'{url}-{i}'
            story['photo'] = story['photos'][0]
            if story['audio'] and story['audio']['kind'] == 'voice':
                story['audio']['url'] = f'{STORIES_PATH}/{story_id}/voice'
            stories.append(story)
        return stories


class AlbumHandler(BaseHTTPRequestHandler):
    def local_request(self):
        host = self.headers.get('Host', '')
        local_hosts = (f'127.0.0.1:{self.server.server_port}', f'localhost:{self.server.server_port}')
        origin = self.headers.get('Origin')
        if host not in local_hosts or origin not in (None, 'null', 'http://' + host):
            self.send_error(403)
            return False
        page_navigation = (self.command == 'GET' and self.path in PAGES
                           and self.headers.get('Sec-Fetch-Mode') == 'navigate'
                           and self.headers.get('Sec-Fetch-Dest') == 'document')
        if self.headers.get('Sec-Fetch-Site') == 'cross-site' and origin is None and not page_navigation:
            self.send_error(403)
            return False
        return True

    def reply(self, status, body=b'', content_type='application/json', *, api=False, media=False):
        # Safari probes audio with a short byte range before starting playback.
        byte_range = self.headers.get('Range', '') if media and self.command == 'GET' else ''
        match = re.fullmatch(r'bytes=(\d{1,20})-(\d{0,20})', byte_range)
        if match:
            size = len(body)
            start = int(match[1])
            end = min(int(match[2]) if match[2] else size - 1, size - 1)
            if start > end:
                status, body, interval = 416, b'', '*'
            else:
                status, body, interval = 206, memoryview(body)[start:end + 1], f'{start}-{end}'
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        if media:
            self.send_header('Accept-Ranges', 'bytes')
            self.send_header('Content-Security-Policy', "sandbox; default-src 'none'")
            self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
            if match:
                self.send_header('Content-Range', f'bytes {interval}/{size}')
        if self.path == '/' and status == 200:
            self.send_header(FORM_HEADER, '1')
        if api and self.headers.get('Origin') == 'null':
            self.send_header('Access-Control-Allow-Origin', 'null')
            self.send_header('Vary', 'Origin')
            if self.command == 'OPTIONS':
                if self.path == STORIES_PATH:
                    self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')
                    self.send_header('Access-Control-Allow-Headers', 'Content-Type')
                else:
                    self.send_header('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS')
                if self.headers.get('Access-Control-Request-Private-Network') == 'true':
                    self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.end_headers()
        if body and self.command != 'HEAD':
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def do_GET(self):
        if not self.local_request():
            return
        if self.path in PAGES:
            page = PAGES[self.path]
            try:
                self.reply(200, page.read_bytes(), 'text/html; charset=utf-8')
            except FileNotFoundError:
                self.send_error(404)
            return
        media = MEDIA_PATH.fullmatch(self.path)
        if self.path == STORIES_PATH or media:
            # The standalone form may submit from file://, but reads are local to the album.
            if (self.headers.get('Origin') == 'null' or
                    self.headers.get('Sec-Fetch-Site') not in (None, 'none', 'same-origin')):
                self.send_error(403)
                return
            try:
                data = read_stories(getattr(self.server, 'story_db', STORY_DB), media)
            except (sqlite3.Error, OSError, ValueError, KeyError):
                self.reply(503, b'{}')
                return
            if not media:
                self.reply(200, json.dumps(data).encode())
            elif data is None:
                self.send_error(404)
            else:
                self.reply(200, *data, media=True)
            return
        match = MUSIC_PATH.fullmatch(self.path) or PLAYLIST_PATH.fullmatch(self.path)
        if not match:
            self.send_error(404)
            return
        status, data = fetch_music(match[1], match[2])
        self.reply(status, json.dumps(data, ensure_ascii=False).encode(), api=True)

    do_HEAD = do_GET

    def do_POST(self):
        if not self.local_request():
            return
        if self.path != STORIES_PATH:
            self.send_error(404)
            return
        if self.headers.get_content_type() != 'application/json':
            self.reply(415, b'{}', api=True)
            return
        try:
            length = int(self.headers.get('Content-Length', ''))
        except ValueError:
            self.reply(411, b'{}', api=True)
            return
        if length <= 0 or length > MAX_STORY_BODY:
            self.reply(413 if length > MAX_STORY_BODY else 400, b'{}', api=True)
            return
        try:
            self.connection.settimeout(60)
            body = self.rfile.read(length)
            if len(body) != length:
                raise ValueError('Incomplete body')
            data = json.loads(body)
            del body
            story = parse_story(data)
            del data
        except AttachmentTooLarge:
            self.reply(413, b'{}', api=True)
            return
        except (ValueError, OverflowError, RecursionError):
            self.reply(400, b'{}', api=True)
            return
        except TimeoutError:
            self.reply(408, b'{}', api=True)
            return
        except OSError:
            self.reply(503, b'{}', api=True)
            return
        try:
            status, receipt = store_story(getattr(self.server, 'story_db', STORY_DB), *story)
        except (sqlite3.Error, OSError):
            self.reply(503, b'{}', api=True)
            return
        self.reply(status, json.dumps(receipt).encode(), api=True)

    def do_OPTIONS(self):
        if self.local_request():
            if self.path == STORIES_PATH or MUSIC_PATH.fullmatch(self.path) or PLAYLIST_PATH.fullmatch(self.path):
                self.reply(204, api=True)
            else:
                self.send_error(404)

    def log_message(self, fmt, *args):
        pass


def form_is_running():
    connection = HTTPConnection(HOST, PORT, timeout=1)
    try:
        connection.request('HEAD', '/')
        with connection.getresponse() as response:
            return response.status == 200 and response.getheader(FORM_HEADER) == '1'
    except (HTTPException, OSError):
        return False
    finally:
        connection.close()


def main():
    parser = argparse.ArgumentParser(description='Форма для друзей и альбом Оли')
    parser.add_argument('--no-browser', action='store_true', help='Запустить без открытия браузера')
    args = parser.parse_args()
    if not FORM.is_file():
        parser.exit(1, f'Рядом с этим файлом нужна «{FORM.name}».\n')
    try:
        server = ThreadingHTTPServer((HOST, PORT), AlbumHandler)
    except OSError as error:
        if error.errno != errno.EADDRINUSE:
            raise
        if not form_is_running():
            parser.exit(1, f'Порт {PORT} уже занят другим приложением.\n')
        if not args.no_browser:
            webbrowser.open_new_tab(ADDRESS)
        return
    with server:
        print(f'Форма для друзей  {ADDRESS}', flush=True)
        print(f'Альбом           {ADDRESS}album', flush=True)
        if not args.no_browser:
            print('Оставь это окно открытым, пока заполняешь форму.', flush=True)
            threading.Thread(target=webbrowser.open_new_tab, args=(ADDRESS,), daemon=True).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == '__main__':
    main()
