"""nocheh-finder: finds secrets in text on this machine, so no outside model has to read them (ADR-0517).

Two parts find a secret: fixed rules (services/finder/patterns.py) and a small model (services/finder/model.py). The
service has no network, no key, no token and no state, and its root file system is read-only. Hermes asks it over a
Unix socket in a volume only the two share.

Request: one JSON line {texts: [text, ...]}, at most LIMIT characters in all. Answer: one JSON line {spans: [[[start,
end], ...], ...], ms}, the spans of each text in the order given, joined where they overlap; or {error: reason}:
`invalid_request` for a request it cannot take, `model_unavailable` when the model could not load, `failed` when
reading broke. Started as ``python -m services.finder.server`` in the finder image (deploy/finder.Dockerfile)."""
import json
import os
import socket
import socketserver
import sys
import threading
import time
from pathlib import Path

from services.finder import patterns

SOCKET = os.environ.get('NOCHEH_FINDER_SOCKET', '/run/finder/finder.sock')
LIMIT = 200_000
# A request line: LIMIT characters, each at most 6 bytes once written as JSON, and the list around them.
HEAD = LIMIT * 6 + 64 * 1024


def joined(spans):
    """Overlapping or touching (start, end) pairs as one, in order."""
    out = []
    for start, end in sorted(spans):
        if out and start <= out[-1][1]:
            out[-1][1] = max(out[-1][1], end)
        else:
            out.append([start, end])
    return out


class Finder:
    """Both parts, one text at a time: the model runs on a few threads, and two texts at once would only share them."""

    def __init__(self, load=None):
        self.lock = threading.Lock()
        self.model, self.failed = None, False
        self.load = load or self._load
        # With NOCHEH_FINDER=off nothing asks it to read, so the model stays unloaded and the service holds a few MB; an
        # empty request, the health check's, still answers. A text sent anyway loads it then.
        self.idle = False

    @staticmethod
    def _load():
        from services.finder.model import Model
        return Model()

    def ready(self):
        with self.lock:
            if self.model is None and not self.failed:
                try:
                    self.model = self.load()
                except Exception:
                    self.failed = True
            return self.model is not None

    def find(self, texts):
        if self.idle and not texts and self.model is None:
            return {'spans': [], 'ms': 0}
        if not self.ready():
            return {'error': 'model_unavailable'}
        started = time.monotonic()
        with self.lock:
            try:
                found = [joined([*patterns.spans(text), *(span for span in self.model.spans(text) if not patterns.ours(text[slice(*span)]))])
                         for text in texts]
            except Exception:
                return {'error': 'failed'}
        return {'spans': found, 'ms': round((time.monotonic() - started) * 1000)}


def valid(request):
    texts = request.get('texts') if isinstance(request, dict) else None
    return (isinstance(texts, list) and all(isinstance(text, str) for text in texts)
            and sum(len(text) for text in texts) <= LIMIT)


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        try:
            line = self.rfile.readline(HEAD + 1)
            try:
                request = json.loads(line) if line.endswith(b'\n') else None
            except ValueError:
                request = None
            answer = self.server.finder.find(request['texts']) if valid(request) else {'error': 'invalid_request'}
            self.wfile.write(json.dumps(answer).encode() + b'\n')
        except OSError:
            pass


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True

    def __init__(self, path, finder):
        Path(path).unlink(missing_ok=True)
        super().__init__(path, Handler)
        # Hermes runs as another user: it may connect; only root may replace the socket, in a folder that is root's.
        os.chmod(path, 0o666)
        self.finder = finder


def health(path=SOCKET):
    """Whether the socket answers and the model is loaded: an empty request gets an empty answer."""
    with socket.socket(socket.AF_UNIX) as connection:
        connection.settimeout(4)
        connection.connect(path)
        connection.sendall(b'{"texts": []}\n')
        return json.loads(connection.makefile('rb').readline(HEAD)).get('spans') == []


def main():
    finder = Finder()
    finder.idle = os.environ.get('NOCHEH_FINDER') == 'off'
    # Loaded before the socket opens, so the health check passes only once findings can come back.
    if not finder.idle and not finder.ready():
        print('nocheh-finder: the model could not load.', file=sys.stderr, flush=True)
    Server(SOCKET, finder).serve_forever()


if __name__ == '__main__':
    if sys.argv[1:] == ['health']:
        sys.exit(0 if health() else 1)
    main()
