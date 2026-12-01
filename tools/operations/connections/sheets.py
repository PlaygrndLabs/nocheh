"""Google Sheets, the owner's own or a project's (ADR-0332).

A sheet is read and changed through Google's Sheets API with a Google sign-in from gmail.py: the owner's own, when it
holds the Sheets permission, or the project's own. The store decides where a call may run, which sheets a connection
may open, and whether a change needs the owner's card; this module only checks each call's shape again and talks to
Google. Reads: a sheet's tabs, or one range's values as shown. Changes: cells, each only while it still shows the value
the card showed and holds no formula, or rows added under a tab's table. A new value never becomes a formula.
For the dashboard alone, a connection also lists the sheets its account can open, by name, to pick from (ADR-0337).
"""
import json
import re
import urllib.error
import urllib.parse
import urllib.request

from tools.operations.connections import fixture as fixture_service, gmail

API = 'https://sheets.googleapis.com/v4/spreadsheets'
DRIVE = 'https://www.googleapis.com/drive/v3/files'
SPREADSHEET = 'application/vnd.google-apps.spreadsheet'
FOUND = 25
# The tester's fake Google Sheets, used only in a fixture installation and only at this exact address.
FIXTURE_SHEETS_URL = fixture_service.HOST + '/sheets'
SHEET = re.compile(r'[A-Za-z0-9_-]{20,100}')
LINK = re.compile(r'https://docs\.google\.com/spreadsheets/(?:u/\d+/)?d/([A-Za-z0-9_-]{20,100})(?:[/?#].*)?')
CELL = re.compile(r'[A-Z]{1,3}[1-9][0-9]{0,6}')
NUMBER = re.compile(r'[+-]?(?:\d+(?:[.,]\d+)*|\.\d+)(?:[eE][+-]?\d+)?%?')
READS = ('read_sheet', 'read_range')
CHANGES = ('update_cells', 'add_rows')
RANGE_CELLS = 10000
RANGE_TEXT = 60000
CELLS = 50
ROWS = 20
COLUMNS = 40
VALUE = 1000
TAB = 100


def fixture(): return fixture_service.on('NOCHEH_SHEETS_URL', FIXTURE_SHEETS_URL)


def api_url(): return FIXTURE_SHEETS_URL + urllib.parse.urlsplit(API).path if fixture() else API


def drive_url(): return FIXTURE_SHEETS_URL + urllib.parse.urlsplit(DRIVE).path if fixture() else DRIVE


def call(url, token, body=None):
    """One request to Google: a GET, or a JSON POST with `body`."""
    data = None if body is None else json.dumps(body, ensure_ascii=False).encode()
    headers = {'Authorization': 'Bearer ' + token, 'Accept': 'application/json', 'User-Agent': 'Nocheh',
               **({} if data is None else {'Content-Type': 'application/json'})}
    request = urllib.request.Request(url, data=data, headers=headers, method='GET' if data is None else 'POST')
    with fixture_service.opener(fixture()).open(request, timeout=30) as response:
        return json.loads(response.read(8 * 1024 * 1024) or b'{}')


def sheet_of(value):
    """A sheet's id from its id or its docs.google.com link, or None."""
    value = value.strip() if isinstance(value, str) else ''
    if SHEET.fullmatch(value): return value
    found = LINK.fullmatch(value)
    return found.group(1) if found else None


def text(value, limit):
    return isinstance(value, str) and len(value) <= limit and not re.search(r'[\0-\x08\x0b\x0c\x0e-\x1f\x7f]', value)


def line(value, limit):
    """Text on one line, not empty: a tab's name or a range."""
    return text(value, limit) and value.strip() != '' and not re.search(r'[\t\n\r]', value)


def tab_name(value): return line(value, TAB)


def a1(tab, cell):
    """A cell or a range of one tab, its name quoted as Google reads it."""
    return "'" + tab.replace("'", "''") + "'!" + cell


def typed(value):
    """What a value becomes as if typed in the sheet, but never a formula: text that a sheet would read as one starts
    with an apostrophe, which Google keeps out of the cell."""
    return "'" + value if value[:1] in ('=', '+', '-', '@') and not NUMBER.fullmatch(value) else value


def checked(args):
    """The call's tool and input, checked as the store checks them; ValueError('invalid_sheets_call') otherwise."""
    tool = args.get('tool'); given = args.get('input') if isinstance(args.get('input'), dict) else None
    invalid = ValueError('invalid_sheets_call')
    if tool not in READS + CHANGES or given is None or not SHEET.fullmatch(str(given.get('sheet', ''))): raise invalid
    project = args.get('project')
    if project is not None and not gmail.PROJECT.fullmatch(str(project)): raise invalid
    if tool == 'read_sheet' and set(given) != {'sheet'}: raise invalid
    if tool == 'read_range' and (set(given) != {'sheet', 'range'} or not line(given['range'], 300)): raise invalid
    if tool == 'update_cells':
        cells = given.get('cells')
        if set(given) != {'sheet', 'tab', 'cells'} or not tab_name(given['tab']) or not isinstance(cells, list) or not 0 < len(cells) <= CELLS: raise invalid
        if any(not isinstance(cell, dict) or set(cell) != {'cell', 'from', 'to'} or not CELL.fullmatch(str(cell['cell'])) or
               not text(cell['from'], VALUE) or not text(cell['to'], VALUE) for cell in cells): raise invalid
        if len({cell['cell'] for cell in cells}) != len(cells): raise invalid
    if tool == 'add_rows':
        rows = given.get('rows')
        if set(given) != {'sheet', 'tab', 'rows'} or not tab_name(given['tab']) or not isinstance(rows, list) or not 0 < len(rows) <= ROWS: raise invalid
        if any(not isinstance(row, list) or not 0 < len(row) <= COLUMNS or not all(text(value, VALUE) for value in row) for row in rows): raise invalid
    return tool, given, project


def api_error(error):
    """Google's answer in a plain code."""
    body = b''
    try: body = error.read(65536)
    except Exception: pass
    if error.code == 403 and (b'accessNotConfigured' in body or b'SERVICE_DISABLED' in body): return 'sheets_api_off'
    if error.code == 401: return 'sheets_reconnect_needed'
    if error.code == 403: return 'sheet_not_shared'
    if error.code == 404: return 'sheet_not_found'
    if error.code == 400: return 'sheet_range_invalid'
    return 'sheets_unavailable'


def requester(token, request):
    def run(path, body=None):
        try: return request(api_url() + path, token, body)
        except urllib.error.HTTPError as error: raise ValueError(api_error(error)) from None
        except OSError: raise ValueError('sheets_unavailable') from None
    return run


def check(state, link, project=None, request=call):
    """A sheet someone wants on a connection's list: its id and title, read with that connection's own sign-in, so a sheet
    its account cannot open is never listed."""
    sheet = sheet_of(link)
    if not sheet: raise ValueError('invalid_sheet_link')
    run = requester(gmail.bearer(state, project=project, sheets=True), request)
    title = run('/' + sheet + '?' + urllib.parse.urlencode({'fields': 'properties.title'})).get('properties', {}).get('title')
    return {'sheet': sheet, 'name': (title if isinstance(title, str) and title.strip() else sheet)[:200]}


def find(state, words='', project=None, request=call):
    """Up to 25 sheets a connection's Google account can open whose names hold `words`, last changed first, for the owner to
    pick from on the dashboard. Drive is asked for Google Sheets alone and only their id, name and last change."""
    words = words.strip() if isinstance(words, str) else None
    if words is None or len(words) > 100 or (words and not line(words, 100)): raise ValueError('invalid_sheet_search')
    token = gmail.bearer(state, project=project, sheets=True, listing=True)
    terms = "mimeType = '" + SPREADSHEET + "' and trashed = false"
    if words: terms += " and name contains '" + words.replace('\\', '\\\\').replace("'", "\\'") + "'"
    query = {'q': terms, 'orderBy': 'modifiedTime desc', 'pageSize': FOUND, 'fields': 'files(id,name,modifiedTime)'}
    try: found = request(drive_url() + '?' + urllib.parse.urlencode(query), token)
    except urllib.error.HTTPError as error: raise ValueError(drive_error(error)) from None
    except OSError: raise ValueError('sheets_unavailable') from None
    listed = []
    for item in (found.get('files') or [])[:FOUND]:
        if not isinstance(item, dict) or not SHEET.fullmatch(str(item.get('id', ''))): continue
        name = item.get('name') if isinstance(item.get('name'), str) and item['name'].strip() else item['id']
        changed = item.get('modifiedTime')
        listed.append({'sheet': item['id'], 'name': name[:200], 'changed_at': changed if isinstance(changed, str) else None})
    return {'sheets': listed}


def drive_error(error):
    """Drive's answer to a list in a plain code: its API off in the Google project, a lost sign-in, or a missing permission."""
    body = b''
    try: body = error.read(65536)
    except Exception: pass
    if error.code == 403 and (b'accessNotConfigured' in body or b'SERVICE_DISABLED' in body): return 'drive_api_off'
    if error.code == 401: return 'sheets_reconnect_needed'
    if error.code == 403 and b'insufficient' in body.lower(): return 'sheets_list_not_allowed'
    return 'sheets_unavailable'


def cell_values(run, sheet, tab, cells, render):
    """Each cell's value as `render` gives it, '' for an empty one, in the cells' order."""
    query = [('valueRenderOption', render), ('majorDimension', 'ROWS')] + [('ranges', a1(tab, cell)) for cell in cells]
    found = run('/' + sheet + '/values:batchGet?' + urllib.parse.urlencode(query)).get('valueRanges') or []
    if len(found) != len(cells): raise ValueError('sheets_unavailable')
    values = []
    for item in found:
        rows = item.get('values') if isinstance(item, dict) else None
        value = rows[0][0] if isinstance(rows, list) and rows and isinstance(rows[0], list) and rows[0] else ''
        values.append(value if isinstance(value, str) else json.dumps(value))
    return values


def lookup(state, args, post=gmail.post, request=call):
    """One call: {'response': its answer}. Raises ValueError with a plain code; a change that is refused writes nothing."""
    tool, given, project = checked(args)
    run = requester(gmail.bearer(state, post=post, project=project, sheets=True), request)
    sheet = given['sheet']
    if tool == 'read_sheet':
        fields = 'properties(title,locale,timeZone),sheets(properties(sheetId,title,index,hidden,gridProperties(rowCount,columnCount)))'
        found = run('/' + sheet + '?' + urllib.parse.urlencode({'fields': fields}))
        tabs = []
        for item in (found.get('sheets') or [])[:200]:
            props = item.get('properties') if isinstance(item, dict) else None
            if not isinstance(props, dict): continue
            grid = props.get('gridProperties') or {}
            tabs.append({'tab': props.get('title'), 'rows': grid.get('rowCount'), 'columns': grid.get('columnCount'),
                         **({'hidden': True} if props.get('hidden') else {})})
        info = found.get('properties') or {}
        return {'response': {'sheet': sheet, 'title': info.get('title'), 'time_zone': info.get('timeZone'), 'tabs': tabs}}
    if tool == 'read_range':
        found = run('/' + sheet + '/values/' + urllib.parse.quote(given['range'], safe='') + '?' +
                    urllib.parse.urlencode({'valueRenderOption': 'FORMATTED_VALUE', 'majorDimension': 'ROWS'}))
        rows, cells, chars, cut = [], 0, 0, False
        for row in found.get('values') or []:
            if not isinstance(row, list): continue
            values = [value if isinstance(value, str) else json.dumps(value) for value in row]
            size = sum(len(value) for value in values)
            if cells + len(values) > RANGE_CELLS or chars + size > RANGE_TEXT: cut = True; break
            rows.append(values); cells += len(values); chars += size
        # The range Google read, such as Orders!A1:F40, names where the first row and column start.
        return {'response': {'range': found.get('range'), 'rows': rows, 'cut': cut}}
    tab = given['tab']
    if tool == 'update_cells':
        cells = [cell['cell'] for cell in given['cells']]
        # Each cell must still show what the card showed, and hold no formula: a sheet built by formulas keeps them.
        shown = cell_values(run, sheet, tab, cells, 'FORMATTED_VALUE')
        formulas = cell_values(run, sheet, tab, cells, 'FORMULA')
        if any(formula.startswith('=') for formula in formulas): raise ValueError('sheet_cell_has_formula')
        if shown != [cell['from'] for cell in given['cells']]: raise ValueError('sheet_changed')
        data = [{'range': a1(tab, cell['cell']), 'values': [[typed(cell['to'])]]} for cell in given['cells']]
        done = run('/' + sheet + '/values:batchUpdate', {'valueInputOption': 'USER_ENTERED', 'data': data})
        return {'response': {'tab': tab, 'changed': done.get('totalUpdatedCells', len(cells)),
                             'cells': [{'cell': cell['cell'], 'from': cell['from'], 'to': cell['to']} for cell in given['cells']]}}
    rows = [[typed(value) for value in row] for row in given['rows']]
    done = run('/' + sheet + '/values/' + urllib.parse.quote(a1(tab, 'A1'), safe='') + ':append?' +
               urllib.parse.urlencode({'valueInputOption': 'USER_ENTERED', 'insertDataOption': 'INSERT_ROWS'}), {'values': rows})
    updates = done.get('updates') or {}
    return {'response': {'tab': tab, 'added': updates.get('updatedRows', len(rows)), 'range': updates.get('updatedRange')}}
