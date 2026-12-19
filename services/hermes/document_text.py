"""Text of a document for Nocheh's preparation step, read by Hermes's own reader.

Nocheh keeps the original file and checks this text for secrets; this only reads it.
Word and Excel use Hermes's built-in readers; PowerPoint, old Office, OpenDocument,
RTF, EPUB and PDF use the converter Hermes bundles. No hosted text recognition runs,
so scanned pages say their text is missing. Any other file is read here (ADR-0420): a text
file in any common encoding as it is, web pages with their markup, and a ZIP file as the list
of the files it holds, which are not read. The file is parsed by nocheh-reader, away from
Hermes's keys and network, in a process and login of its own (ADR-0285); only its text comes
back. A read that fails because a write found no room or was refused is counted for the
owner's problem notice.
"""
import base64
import codecs
import io
import re
import zipfile
from pathlib import PurePosixPath

from . import reader_client, usage

LIMIT = 50 * 1024 * 1024
TEXT_LIMIT = 1_000_000
SCANNED = '[Some pages are scanned images; their text is not included here. The original file is kept.]\n'
# Hermes writes these notes for its own agent; Nocheh's readers get a plain one instead.
AGENT_NOTES = re.compile(r'\A\[(?:EXTRACTION COVERAGE WARNING|NEEDS OCR):.*?\]\n', re.S)
MIME = {'application/pdf': '.pdf', 'application/msword': '.doc', 'application/rtf': '.rtf', 'text/rtf': '.rtf',
        'application/vnd.ms-excel': '.xls', 'application/vnd.ms-powerpoint': '.ppt', 'application/epub+zip': '.epub',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
        'application/vnd.oasis.opendocument.text': '.odt', 'application/vnd.oasis.opendocument.spreadsheet': '.ods',
        'application/vnd.oasis.opendocument.presentation': '.odp'}
# A text file in an encoding other than UTF-8 is read only when its name or MIME type says it is text.
TEXT_NAMES = {'.txt', '.text', '.html', '.htm', '.xhtml', '.md', '.markdown', '.csv', '.tsv', '.json', '.jsonl', '.ndjson', '.xml', '.yaml', '.yml',
              '.toml', '.ini', '.cfg', '.conf', '.log', '.srt', '.vtt', '.sub', '.eml', '.ics', '.vcf', '.tex', '.rst', '.org',
              '.sql', '.sh', '.py', '.js', '.ts', '.java', '.c', '.h', '.cpp', '.cs', '.go', '.rb', '.php', '.css'}
TEXT_MIME = {'application/json', 'application/xml', 'application/javascript', 'application/x-yaml', 'application/yaml',
             'application/x-sh', 'application/sql', 'application/x-subrip', 'application/ld+json', 'application/x-ndjson',
             'message/rfc822', 'application/xhtml+xml'}
BOMS = ((codecs.BOM_UTF32_LE, 'utf-32'), (codecs.BOM_UTF32_BE, 'utf-32'), (codecs.BOM_UTF8, 'utf-8-sig'),
        (codecs.BOM_UTF16_LE, 'utf-16'), (codecs.BOM_UTF16_BE, 'utf-16'))
ZIP = (b'PK\x03\x04', b'PK\x05\x06')
LISTED = 500


def extract(body):
    data = base64.b64decode(body['bytes_base64'], validate=True)
    if len(data) > LIMIT:
        return {'state': 'too_large'}
    hint = {'name': body.get('name') if isinstance(body.get('name'), str) else '',
            'mime_type': body.get('mime_type') if isinstance(body.get('mime_type'), str) else ''}
    result, _ = reader_client.read('document', data, hint)
    if result.get('state') not in ('done', 'scanned', 'unreadable', 'unsupported', 'too_large'):
        result = {'state': 'unreadable'}
    if result.get('write_failure') in usage.WRITE_FAILURES:
        usage.reader_failed('document', result['write_failure'])
    elif result['state'] in ('done', 'scanned'):
        usage.reader_done('document')
    return {key: value for key, value in result.items() if key in ('state', 'text')}


def suffix(name, mime_type, data, reader):
    """The document type from its name, its MIME type, or its first bytes."""
    for candidate in (PurePosixPath(name.replace('\\', '/')).suffix.lower(), MIME.get(mime_type.split(';')[0].strip().lower(), '')):
        if candidate and reader.is_extractable_document('document' + candidate):
            return candidate
    try:
        import anydoc
        found = anydoc.format_from_bytes(data)
        candidate = '.' + str(getattr(found, 'value', found)).lower()
    except Exception:
        return ''
    return candidate if reader.is_extractable_document('document' + candidate) else ''


def read(data, hint):
    from tools import read_extract as reader
    kind = suffix(hint.get('name', ''), hint.get('mime_type', ''), data, reader)
    if not kind:
        return other(data, hint)
    try:
        text = reader.extract_document_bytes(data, 'document' + kind)
    except reader.ExtractionError as error:
        failure = usage.write_failure(error)
        if failure:
            return {'state': 'unreadable', 'write_failure': failure}
        return {'state': 'scanned' if 'NeedsOcrError' in str(error) else 'unreadable'}
    if AGENT_NOTES.match(text):
        text = SCANNED + AGENT_NOTES.sub('', text, count=1)
    return finished(text)


def finished(text):
    if not text.strip():
        return {'state': 'unreadable'}
    if len(text) > TEXT_LIMIT:
        text = text[:TEXT_LIMIT] + '\n\n[The rest of this document is not included.]'
    return {'state': 'done', 'text': text}


def kind_of(hint):
    name = PurePosixPath(hint.get('name', '').replace('\\', '/')).suffix.lower()
    return name, hint.get('mime_type', '').split(';')[0].strip().lower()


def other(data, hint):
    """A file Hermes's document reader does not know: a ZIP file's list of files, or a text file's text as it is, a web
    page's with its markup; anything else keeps its original only."""
    if data.startswith(ZIP):
        return listing(data)
    text = decoded(data, hint)
    if text is None:
        return {'state': 'unsupported'}
    return finished(text)


def decoded(data, hint):
    """The text of a text file: by its byte order mark, as UTF-8, or, when its name or MIME type says it is text, in the
    encoding that fits it best (such as an older Windows encoding for Persian); None for any other file."""
    for mark, codec in BOMS:
        if data.startswith(mark):
            try:
                return data.decode(codec)
            except UnicodeDecodeError:
                return None
    if b'\0' in data:
        return None
    try:
        return data.decode('utf-8')
    except UnicodeDecodeError:
        pass
    name, mime = kind_of(hint)
    if not (name in TEXT_NAMES or mime.startswith('text/') or mime in TEXT_MIME):
        return None
    from charset_normalizer import from_bytes
    best = from_bytes(data).best()
    return None if best is None else str(best)


def size(count):
    for unit in ('bytes', 'KB', 'MB', 'GB'):
        if count < 1024 or unit == 'GB':
            return f'{count} {unit}' if unit == 'bytes' else f'{count:.1f} {unit}'
        count /= 1024


def listing(data):
    """A ZIP file's list of the files it holds, read from its table of contents only; the files inside are not read."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            files = [entry for entry in archive.infolist() if not entry.is_dir()]
    except (zipfile.BadZipFile, zipfile.LargeZipFile, OSError, ValueError, EOFError):
        return {'state': 'unreadable'}
    if not files:
        return {'state': 'done', 'text': 'This ZIP file holds no files.\n'}
    lines = [f'This ZIP file holds {len(files)} file{"" if len(files) == 1 else "s"}; the files inside are not read:']
    lines += [f'- {entry.filename} ({size(entry.file_size)})' for entry in files[:LISTED]]
    if len(files) > LISTED:
        lines.append(f'- and {len(files) - LISTED} more')
    return finished('\n'.join(lines) + '\n')


def answer(data, hint):
    """The child's answer: a write that found no room or was refused says so; any other error fails the read."""
    try:
        return read(data, hint)
    except Exception as error:
        failure = usage.write_failure(error)
        if failure is None:
            raise
        return {'state': 'unreadable', 'write_failure': failure}

