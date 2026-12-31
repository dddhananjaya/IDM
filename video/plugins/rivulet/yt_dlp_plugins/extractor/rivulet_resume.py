"""Makes videos that come in pieces safe to stop at any moment.

yt-dlp notes how many pieces it has joined, but with several connections that count
can run ahead of the file, and a stop between joining a piece and noting it repeats
the piece. Either leaves a silent fault in the video. Here the note is written per
piece, together with the length of the file, and the file is cut back to that length
before it continues. Rivulet starts over when it finds a note without the length.
"""
import json
import os

from yt_dlp.downloader.fragment import FragmentFD
from yt_dlp.utils import DownloadError


def _append_fragment(self, ctx, content):
    stream = ctx['dest_stream']
    if stream.closed:
        raise DownloadError('An earlier piece of the video failed')
    piece = ctx.pop('fragment_filename_sanitized')
    stream.write(content)
    stream.flush()
    if self._FragmentFD__do_ytdl_file(ctx):
        self._write_ytdl_file({**ctx, 'fragment_index': int(piece.rsplit('-Frag', 1)[1])})
    self.try_remove(piece)


def _write_ytdl_file(self, ctx):
    stream = ctx.get('dest_stream')
    state = {'current_fragment': {'index': ctx['fragment_index']}}
    for key in ('extra_state', 'fragment_count'):
        if ctx.get(key) is not None:
            state[key] = ctx[key]
    path = self.ytdl_filename(ctx['filename'])
    with open(f'{path}.new', 'w', encoding='utf-8') as file:
        json.dump({'downloader': state, 'size': stream.tell() if stream else 0}, file)
    os.replace(f'{path}.new', path)


def _read_ytdl_file(self, ctx):
    size = 0
    try:
        with open(self.ytdl_filename(ctx['filename']), encoding='utf-8') as file:
            data = json.load(file)
        state = data['downloader']
        if os.path.getsize(ctx['tmpfilename']) >= data['size']:
            size = data['size']
            ctx['fragment_index'] = state['current_fragment']['index']
            if 'extra_state' in state:
                ctx['extra_state'] = state['extra_state']
    except (OSError, ValueError, KeyError, TypeError):
        pass
    if os.path.exists(ctx['tmpfilename']):
        os.truncate(ctx['tmpfilename'], size)


if all(hasattr(FragmentFD, name) for name in (
        '_append_fragment', '_write_ytdl_file', '_read_ytdl_file', '_FragmentFD__do_ytdl_file')):
    FragmentFD._append_fragment = _append_fragment
    FragmentFD._write_ytdl_file = _write_ytdl_file
    FragmentFD._read_ytdl_file = _read_ytdl_file
