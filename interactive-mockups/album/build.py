"""Build a standalone album.html from the local album and form assets."""

import base64
import re
from pathlib import Path


SOURCE = Path(__file__).resolve().parent
MIME = {'.woff': 'font/woff', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg',
        '.png': 'image/png', '.webp': 'image/webp', '.m4a': 'audio/mp4'}


def data_url(path):
    encoded = base64.b64encode(path.read_bytes()).decode('ascii')
    return f'data:{MIME[path.suffix]};base64,{encoded}'


def inline_style(match):
    path = SOURCE / match[1]
    css = re.sub(r"""url\(["']?((?:assets/|fonts/)[\w./-]+)["']?\)""",
                 lambda url: f'url("{data_url(path.parent / url[1])}")',
                 path.read_text(encoding='utf-8'))
    return f'<style>\n{css}</style>'


def build():
    html = (SOURCE / 'index.html').read_text(encoding='utf-8')
    html = re.sub(r'<link rel="stylesheet" href="([^"]+)">', inline_style, html)
    license_text = (SOURCE.parent / 'friends-form/fonts/OFL.txt').read_text(encoding='utf-8')
    license_text = re.sub(r'[ \t]+\n', '\n', license_text)
    license_tag = f'<script type="text/plain" id="font-licenses">\n{license_text}</script>'
    html = html.replace('</head>', f'  {license_tag}\n</head>')

    # Inline scripts run immediately, so move them after the markup in their original order.
    scripts = []
    for tag, filename in re.findall(r'([ \t]*<script defer src="([^"]+)"></script>\n?)', html):
        js = (SOURCE / filename).read_text(encoding='utf-8')
        js = re.sub(r"""(['"])((?:assets/|\.\./friends-form/)[\w./-]+)\1""",
                    lambda asset: f"'{data_url(SOURCE / asset[2])}'", js)
        scripts.append(f'<script>\n{js}</script>')
        html = html.replace(tag, '')
    html = re.sub(r'src="([^"]+)"', lambda img: f'src="{data_url(SOURCE / img[1])}"', html)
    html = html.replace('</body>', '\n'.join(scripts) + '\n</body>')
    (SOURCE.parent / 'album.html').write_text(html, encoding='utf-8')


if __name__ == '__main__':
    build()
