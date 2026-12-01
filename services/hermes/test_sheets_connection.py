"""Google Sheets (ADR-0332): the Google sign-ins it uses, and the reads and changes, checked again before Google."""
import base64
import io
import json
import tempfile
import time
import unittest
import urllib.error
import urllib.parse
from pathlib import Path

from tools.operations.connections import gmail, sheets

ADDRESS = 'http://localhost:8783/?connect=gmail'
CLIENT = '123456789012-abcdef0123456789.apps.googleusercontent.com'
PROJECT = 'a1' * 32
SHEET = 'Made-up-sheet-id_0123456789abcdef'
OTHER = 'Another-made-up-sheet-0123456789ab'


def refused(code, body):
    return urllib.error.HTTPError('https://example.invalid', code, 'refused', {}, io.BytesIO(json.dumps(body).encode()))


def id_token(email):
    part = base64.urlsafe_b64encode(json.dumps({'email': email}).encode()).decode().rstrip('=')
    return 'header.' + part + '.signature'


class FakeSheet:
    """A made-up sheet with one tab: shown values, formulas and what was written."""

    def __init__(self):
        self.shown = {'B2': 'Open', 'C2': '12', 'D2': '24'}
        self.formulas = {'B2': 'Open', 'C2': '12', 'D2': '=C2*2'}
        self.calls = []

    def __call__(self, url, token, body=None):
        path = url[len(sheets.API):]; self.calls.append((path, token, body))
        if path.startswith('/' + OTHER): raise refused(403, {'error': {'status': 'PERMISSION_DENIED'}})
        if path.startswith('/' + SHEET + '?'):
            return {'properties': {'title': 'Made-up orders', 'timeZone': 'UTC'},
                    'sheets': [{'properties': {'title': 'Orders', 'gridProperties': {'rowCount': 100, 'columnCount': 6}}},
                               {'properties': {'title': 'Old', 'hidden': True, 'gridProperties': {'rowCount': 5, 'columnCount': 2}}}]}
        if path.startswith('/' + SHEET + '/values:batchGet?'):
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(path).query)
            source = self.shown if query['valueRenderOption'] == ['FORMATTED_VALUE'] else self.formulas
            cells = [item.split('!')[1] for item in query['ranges']]
            return {'valueRanges': [{'values': [[source[cell]]]} if cell in source else {} for cell in cells]}
        if path == '/' + SHEET + '/values:batchUpdate':
            for item in body['data']: self.shown[item['range'].split('!')[1]] = item['values'][0][0]
            return {'totalUpdatedCells': len(body['data'])}
        if path.startswith('/' + SHEET + '/values/') and ':append?' in path:
            return {'updates': {'updatedRows': len(body['values']), 'updatedRange': 'Orders!A3:C4'}}
        if path.startswith('/' + SHEET + '/values/'):
            return {'range': 'Orders!A1:D2', 'values': [['Item', 'State', 'Count', 'Double'], ['Pens', 'Open', 12, '24']]}
        raise refused(404, {})


class FakeDrive:
    """A made-up Google Drive that lists sheets, or answers with `error`."""

    def __init__(self, error=None):
        self.error = error; self.calls = []

    def __call__(self, url, token, body=None):
        self.calls.append((url, token))
        if self.error: raise self.error
        return {'files': [{'id': SHEET, 'name': 'Made-up orders', 'modifiedTime': '2026-11-30T10:00:00.000Z'},
                          {'id': OTHER, 'name': '  '}, {'id': '../short'}, 'not a file']}


class SheetsTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory(); self.addCleanup(self.folder.cleanup)
        self.state = Path(self.folder.name); self.posts = []; self.sheet = FakeSheet()
        gmail.save_client(self.state, CLIENT, 'secret-value-1')

    def post(self, scope):
        def answer(url, body):
            self.posts.append((url, body))
            if body.get('grant_type') == 'authorization_code':
                return {'access_token': 'access-1', 'refresh_token': 'refresh-1', 'expires_in': 3599, 'scope': scope,
                        'id_token': id_token('owner@example.com')}
            if body.get('grant_type') == 'refresh_token': return {'access_token': 'access-2', 'expires_in': 3599}
            return {}
        return answer

    def get(self, url, token): return {'emailAddress': 'owner@example.com'}

    def sign_in(self, scope, **start):
        query = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(gmail.start(self.state, ADDRESS, **start)['url']).query))
        return query, gmail.finish(self.state, 'code-1', query['state'], post=self.post(scope), get=self.get)

    def call(self, tool, project=None, **given):
        args = {'connection': 'sheets', 'tool': tool, 'input': {'sheet': SHEET, **given}, **({'project': project} if project else {})}
        return sheets.lookup(self.state, args, request=self.sheet)['response']

    def test_the_owners_sign_in_adds_sheets_only_when_asked_and_keeps_it_after(self):
        query, _ = self.sign_in(gmail.SCOPE)
        self.assertEqual(query['scope'], gmail.SCOPE)
        self.assertFalse(gmail.status(self.state)['sheets'])
        with self.assertRaises(ValueError) as caught: self.call('read_sheet')
        self.assertEqual(str(caught.exception), 'sheets_not_allowed')
        both = gmail.SCOPE + ' ' + gmail.SHEETS_SCOPE; asked = both + ' ' + gmail.LIST_SCOPE
        query, done = self.sign_in(asked, sheets=True)
        self.assertEqual((query['scope'], done['for'], done['sheets'], done['list']), (asked, 'sheets', True, True))
        # Connecting Gmail again keeps asking for Sheets, so the permission is not lost.
        query, _ = self.sign_in(asked)
        self.assertEqual(query['scope'], asked)
        with self.assertRaises(ValueError) as caught: self.sign_in(gmail.SCOPE, sheets=True)
        self.assertEqual(str(caught.exception), 'sheets_scope_missing')

    def test_a_project_signs_in_on_its_own_file_and_reads_with_it(self):
        query, done = self.sign_in('openid ' + gmail.SHEETS_SCOPE + ' https://www.googleapis.com/auth/userinfo.email', project=PROJECT)
        self.assertEqual(query['scope'], 'openid email ' + gmail.SHEETS_SCOPE + ' ' + gmail.LIST_SCOPE)
        self.assertEqual((done['for'], done['project'], done['connected'], done['email']), ('sheets', PROJECT, True, 'owner@example.com'))
        self.assertFalse(gmail.status(self.state)['connected'], 'the owner\'s own sign-in is untouched')
        self.assertTrue(gmail.path(self.state).with_name('google-sheets-project-' + PROJECT + '.json').exists())
        self.assertNotIn('access-1', json.dumps(gmail.project_status(self.state, PROJECT)))
        self.assertEqual(self.call('read_sheet', project=PROJECT)['tabs'][1], {'tab': 'Old', 'rows': 5, 'columns': 2, 'hidden': True})
        self.assertEqual(self.sheet.calls[-1][1], 'access-1')
        with self.assertRaises(ValueError) as caught: self.call('read_sheet', project='b2' * 32)
        self.assertEqual(str(caught.exception), 'sheets_not_connected')
        gmail.project_disconnect(self.state, PROJECT, post=self.post(''))
        self.assertEqual(self.posts[-1], (gmail.REVOKE, {'token': 'refresh-1'}))
        self.assertFalse(gmail.project_status(self.state, PROJECT)['connected'])
        for bad in ('own', '../x', 'A1' * 32):
            with self.assertRaises(ValueError): gmail.start(self.state, ADDRESS, project=bad)

    def test_a_projects_token_is_refreshed_with_the_owners_keys(self):
        self.sign_in(gmail.SHEETS_SCOPE, project=PROJECT)
        later = lambda: time.time() + 4000
        self.assertEqual(gmail.bearer(self.state, post=self.post(''), now=later, project=PROJECT, sheets=True), 'access-2')
        self.assertEqual(self.posts[-1][1]['client_id'], CLIENT)
        def gone(url, body): raise refused(400, {'error': 'invalid_grant'})
        with self.assertRaises(ValueError) as caught:
            gmail.bearer(self.state, post=gone, now=lambda: time.time() + 9000, project=PROJECT, sheets=True)
        self.assertEqual(str(caught.exception), 'sheets_reconnect_needed')
        self.assertTrue(gmail.project_status(self.state, PROJECT)['reconnect'])

    def test_reads_show_tabs_and_values_as_shown(self):
        self.sign_in(gmail.SCOPE + ' ' + gmail.SHEETS_SCOPE, sheets=True)
        found = self.call('read_sheet')
        self.assertEqual((found['title'], found['tabs'][0]), ('Made-up orders', {'tab': 'Orders', 'rows': 100, 'columns': 6}))
        values = self.call('read_range', range="Orders!A1:D2")
        self.assertEqual(values, {'range': 'Orders!A1:D2', 'rows': [['Item', 'State', 'Count', 'Double'], ['Pens', 'Open', '12', '24']], 'cut': False})
        self.assertIn('/values/Orders%21A1%3AD2?', self.sheet.calls[-1][0])
        self.assertIn('valueRenderOption=FORMATTED_VALUE', self.sheet.calls[-1][0])

    def test_a_change_writes_only_cells_that_still_show_the_cards_values_and_no_formula(self):
        self.sign_in(gmail.SCOPE + ' ' + gmail.SHEETS_SCOPE, sheets=True)
        done = self.call('update_cells', tab='Orders', cells=[{'cell': 'B2', 'from': 'Open', 'to': 'Done'}, {'cell': 'E2', 'from': '', 'to': '=IMPORTRANGE("x")'}])
        self.assertEqual(done['changed'], 2)
        written = self.sheet.calls[-1][2]
        self.assertEqual(written['valueInputOption'], 'USER_ENTERED')
        self.assertEqual(written['data'], [{'range': "'Orders'!B2", 'values': [['Done']]}, {'range': "'Orders'!E2", 'values': [["'=IMPORTRANGE(\"x\")"]]}])
        writes = len([call for call in self.sheet.calls if call[2] is not None])
        with self.assertRaises(ValueError) as caught: self.call('update_cells', tab='Orders', cells=[{'cell': 'B2', 'from': 'Open', 'to': 'Late'}])
        self.assertEqual(str(caught.exception), 'sheet_changed')
        with self.assertRaises(ValueError) as caught: self.call('update_cells', tab='Orders', cells=[{'cell': 'D2', 'from': '24', 'to': '1'}])
        self.assertEqual(str(caught.exception), 'sheet_cell_has_formula')
        self.assertEqual(len([call for call in self.sheet.calls if call[2] is not None]), writes, 'a refused change writes nothing')

    def test_rows_are_added_under_the_table_as_typed_but_never_as_formulas(self):
        self.sign_in(gmail.SCOPE + ' ' + gmail.SHEETS_SCOPE, sheets=True)
        done = self.call('add_rows', tab="Bob's tab", rows=[['Ink', '-5', '+A1'], ['Paper', '2026-11-30', '@x']])
        self.assertEqual((done['added'], done['range']), (2, 'Orders!A3:C4'))
        path, _, body = self.sheet.calls[-1]
        self.assertIn('/values/' + urllib.parse.quote("'Bob''s tab'!A1", safe='') + ':append?', path)
        self.assertIn('insertDataOption=INSERT_ROWS', path)
        self.assertEqual(body['values'], [['Ink', '-5', "'+A1"], ['Paper', '2026-11-30', "'@x"]])

    def test_a_bad_call_sends_nothing_and_google_errors_come_back_plain(self):
        self.sign_in(gmail.SCOPE + ' ' + gmail.SHEETS_SCOPE, sheets=True); before = len(self.sheet.calls)
        bad = (('read_sheet', {'extra': 1}), ('read_range', {'range': 'a\nb'}), ('update_cells', {'tab': 'Orders', 'cells': []}),
               ('update_cells', {'tab': 'Orders', 'cells': [{'cell': 'b2', 'from': '', 'to': 'x'}]}),
               ('update_cells', {'tab': 'Orders', 'cells': [{'cell': 'B2', 'from': '', 'to': 'x'}] * 2}),
               ('add_rows', {'tab': 'Orders', 'rows': [['x'] * (sheets.COLUMNS + 1)]}), ('add_rows', {'tab': '', 'rows': [['x']]}),
               ('delete_rows', {}))
        for tool, given in bad:
            with self.assertRaises(ValueError) as caught: self.call(tool, **given)
            self.assertEqual(str(caught.exception), 'invalid_sheets_call', (tool, given))
        self.assertEqual(len(self.sheet.calls), before)
        with self.assertRaises(ValueError) as caught:
            sheets.lookup(self.state, {'connection': 'sheets', 'tool': 'read_sheet', 'input': {'sheet': OTHER}}, request=self.sheet)
        self.assertEqual(str(caught.exception), 'sheet_not_shared')
        def off(url, token, body=None): raise refused(403, {'error': {'details': [{'reason': 'SERVICE_DISABLED'}]}})
        with self.assertRaises(ValueError) as caught:
            sheets.lookup(self.state, {'connection': 'sheets', 'tool': 'read_sheet', 'input': {'sheet': SHEET}}, request=off)
        self.assertEqual(str(caught.exception), 'sheets_api_off')

    def test_check_reads_a_linked_sheets_title_with_that_connections_sign_in(self):
        self.sign_in(gmail.SCOPE + ' ' + gmail.SHEETS_SCOPE, sheets=True)
        link = 'https://docs.google.com/spreadsheets/d/' + SHEET + '/edit?gid=0#gid=0'
        self.assertEqual(sheets.check(self.state, link, request=self.sheet), {'sheet': SHEET, 'name': 'Made-up orders'})
        self.assertEqual(sheets.sheet_of(SHEET), SHEET)
        for wrong in ('https://docs.google.com/document/d/' + SHEET, 'https://example.com/spreadsheets/d/' + SHEET, 'short'):
            with self.assertRaises(ValueError) as caught: sheets.check(self.state, wrong, request=self.sheet)
            self.assertEqual(str(caught.exception), 'invalid_sheet_link')
        with self.assertRaises(ValueError) as caught: sheets.check(self.state, link, project=PROJECT, request=self.sheet)
        self.assertEqual(str(caught.exception), 'sheets_not_connected')

    # ADR-0337: a Sheets sign-in also sees Drive's file names, so the dashboard lists sheets to pick from.
    def found(self, drive, words='', project=None):
        return sheets.find(self.state, words, project=project, request=drive)['sheets']

    def test_drive_lists_only_sheets_by_name_and_last_change(self):
        self.sign_in(gmail.SCOPE + ' ' + gmail.SHEETS_SCOPE + ' ' + gmail.LIST_SCOPE, sheets=True); drive = FakeDrive()
        self.assertEqual(self.found(drive), [{'sheet': SHEET, 'name': 'Made-up orders', 'changed_at': '2026-11-30T10:00:00.000Z'},
                                             {'sheet': OTHER, 'name': OTHER, 'changed_at': None}])
        url, token = drive.calls[-1]
        query = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))
        self.assertEqual((url.split('?')[0], token), (sheets.DRIVE, 'access-1'))
        self.assertEqual(query, {'q': "mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false",
                                 'orderBy': 'modifiedTime desc', 'pageSize': '25', 'fields': 'files(id,name,modifiedTime)'})
        self.found(drive, "  Bob's \\ list ")
        query = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(drive.calls[-1][0]).query))
        self.assertTrue(query['q'].endswith(" and name contains 'Bob\\'s \\\\ list'"), query['q'])

    def test_a_sign_in_without_drive_names_keeps_sheets_and_adds_by_link_only(self):
        _, done = self.sign_in(gmail.SCOPE + ' ' + gmail.SHEETS_SCOPE, sheets=True)
        self.assertEqual((done['sheets'], done['list']), (True, False))
        self.assertEqual(self.call('read_sheet')['title'], 'Made-up orders')
        drive = FakeDrive()
        with self.assertRaises(ValueError) as caught: self.found(drive)
        self.assertEqual(str(caught.exception), 'sheets_list_not_allowed')
        self.assertEqual(drive.calls, [])

    def test_a_project_lists_with_its_own_sign_in(self):
        _, done = self.sign_in('openid email ' + gmail.SHEETS_SCOPE + ' ' + gmail.LIST_SCOPE, project=PROJECT)
        self.assertTrue(done['list'])
        with self.assertRaises(ValueError) as caught: self.found(FakeDrive())
        self.assertEqual(str(caught.exception), 'sheets_not_connected')
        drive = FakeDrive(); self.found(drive, project=PROJECT)
        self.assertEqual(drive.calls[-1][1], 'access-1')

    def test_a_bad_search_asks_nothing_and_drive_errors_come_back_plain(self):
        self.sign_in(gmail.SCOPE + ' ' + gmail.SHEETS_SCOPE + ' ' + gmail.LIST_SCOPE, sheets=True); drive = FakeDrive()
        for bad in ('a\nb', 'x' * 101, 'tab\there', None, 7):
            with self.assertRaises(ValueError) as caught: sheets.find(self.state, bad, request=drive)
            self.assertEqual(str(caught.exception), 'invalid_sheet_search', bad)
        self.assertEqual(drive.calls, [])
        for error, code in ((refused(403, {'error': {'errors': [{'reason': 'accessNotConfigured'}]}}), 'drive_api_off'),
                            (refused(401, {}), 'sheets_reconnect_needed'),
                            (refused(403, {'error': {'errors': [{'reason': 'insufficientPermissions'}]}}), 'sheets_list_not_allowed'),
                            (refused(500, {}), 'sheets_unavailable'), (OSError('down'), 'sheets_unavailable')):
            with self.assertRaises(ValueError) as caught: self.found(FakeDrive(error))
            self.assertEqual(str(caught.exception), code)


if __name__ == '__main__':
    unittest.main()
