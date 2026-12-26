"""The finder's model (ADR-0516): OpenAI's Privacy Filter, its 4-bit ONNX build, run on the CPU with no network.

It tags each token with BIOES labels; only `secret` spans are findings, since names, phones and emails stay readable.
The weights are baked into the finder image at a pinned revision (deploy/finder.Dockerfile). A long text is read in
windows of WINDOW tokens that overlap by OVERLAP, so a secret on a window's edge is read whole in the next one.
Reading takes about as long per token whatever the window, so the window is the one that measured fastest."""
import os
from pathlib import Path

FOLDER = Path(os.environ.get('NOCHEH_FINDER_MODEL', '/opt/finder-model'))
WINDOW = 512
OVERLAP = 32
THREADS = int(os.environ.get('NOCHEH_FINDER_THREADS', '2'))
# The model's labels: 0 is O, then B, I, E, S for each kind in this order (its config.json id2label).
KINDS = ('account_number', 'private_address', 'private_date', 'private_email', 'private_person', 'private_phone',
         'private_url', 'secret')
TAGS = ('B', 'I', 'E', 'S')
KEPT = ('secret',)


def label(index):
    """(tag, kind) for a label number, or None for O."""
    if index == 0:
        return None
    kind, tag = divmod(index - 1, len(TAGS))
    return TAGS[tag], KINDS[kind]


def grouped(offsets, labels):
    """Character spans of the kept kinds from each token's (start, end) and label number. A span starts at B or S, or
    at I or E with no open span of its kind, and ends at E or S. Spans of one kind that only whitespace parts are one."""
    found, open_span = [], None
    for (start, end), index in zip(offsets, labels):
        tagged = label(int(index))
        if tagged is None or tagged[1] not in KEPT:
            open_span = None
            continue
        tag, kind = tagged
        if tag in ('B', 'S') or open_span is None or open_span[2] != kind:
            open_span = [start, end, kind]
            found.append(open_span)
        else:
            open_span[1] = end
        if tag in ('E', 'S'):
            open_span = None
    return found


def merged(text, spans):
    """Spans of one kind with only whitespace between them, joined."""
    out = []
    for start, end, kind in sorted(spans):
        if out and out[-1][2] == kind and not text[out[-1][1]:start].strip():
            out[-1][1] = max(out[-1][1], end)
        else:
            out.append([start, end, kind])
    return out


def trimmed(text, start, end):
    """(start, end) without the spaces a token carries before its word, or None when nothing is left."""
    while start < end and text[start].isspace():
        start += 1
    while end > start and text[end - 1].isspace():
        end -= 1
    return (start, end) if start < end else None


class Model:
    def __init__(self, folder=FOLDER, threads=THREADS):
        import onnxruntime
        from tokenizers import Tokenizer
        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = threads
        options.inter_op_num_threads = 1
        self.session = onnxruntime.InferenceSession(str(folder / 'model_q4.onnx'), options, providers=['CPUExecutionProvider'])
        self.tokenizer = Tokenizer.from_file(str(folder / 'tokenizer.json'))

    def spans(self, text):
        """(start, end) of each secret in text."""
        import numpy
        if not text.strip():
            return []
        encoded = self.tokenizer.encode(text, add_special_tokens=False)
        ids, offsets, found = encoded.ids, encoded.offsets, []
        start = 0
        while start < len(ids):
            window = numpy.array([ids[start:start + WINDOW]], dtype=numpy.int64)
            logits = self.session.run(None, {'input_ids': window, 'attention_mask': numpy.ones_like(window)})[0][0]
            found += grouped(offsets[start:start + WINDOW], logits.argmax(-1))
            if start + WINDOW >= len(ids):
                break
            start += WINDOW - OVERLAP
        return [span for begin, end, _ in merged(text, found) if (span := trimmed(text, begin, end))]
