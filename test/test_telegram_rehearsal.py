"""The synthetic polling extension must not borrow an operating installation."""
import copy
import json
import sys
import unittest
from unittest.mock import patch
from tools.paths import ROOT
from tools.acceptance.telegram_rehearsal import validate_fixture


class TelegramRehearsalOwnershipTests(unittest.TestCase):
    def setUp(self):
        self.directory=ROOT/'data/acceptance/results/synthetic-test'
        self.project='nocheh-installation-'+'a'*12
        self.info={'project':self.project,'directory':str(self.directory),'images':{'native':'sha256:'+'b'*64}}
        bind=lambda source,target:{'type':'bind','source':str(self.directory/source),'target':target}
        self.manifest={'name':self.project,'networks':{'default':{'internal':True,'name':self.project+'_default'}},
            'services':{'hermes':{'image':self.info['images']['native'],'environment':{'TELEGRAM_ENABLED':'false'},
                'volumes':[bind('state/hermes','/workspace/data/local/hermes'),bind('state/spool','/data/spool')]},
                'nocheh-telegram':{'image':self.info['images']['native'],'environment':{'TELEGRAM_BOT_TOKEN':''},
                    'volumes':[bind('state/spool','/data/spool'),bind('state/telegram','/telegram-state')]},
                'model-fixture':{'environment':{'NOCHEH_INSTALLATION_FIXTURE':'1'}}}}

    def test_only_matching_owned_fixture_is_admitted(self):
        self.assertEqual(validate_fixture(self.directory,self.info,self.manifest),self.project)
        self.info['directory']=str(ROOT/'data/local')
        with self.assertRaisesRegex(ValueError,'invalid_fixture_project'):validate_fixture(self.directory,self.info,self.manifest)

    def test_network_escape_and_operating_network_reuse_are_rejected(self):
        for change in ({'internal':False},{'external':True},{'name':'nocheh-agent'}):
            with self.subTest(change=change):
                manifest=copy.deepcopy(self.manifest);manifest['networks']['default'].update(change)
                with self.assertRaisesRegex(ValueError,'isolated_fixture_required'):validate_fixture(self.directory,self.info,manifest)
        self.manifest['services']['hermes']['ports']=['8781:8781']
        with self.assertRaisesRegex(ValueError,'isolated_fixture_required'):validate_fixture(self.directory,self.info,self.manifest)

    def test_only_the_loopback_dashboard_preview_relay_may_leave_the_internal_networks(self):
        manifest=copy.deepcopy(self.manifest)
        manifest['networks']['preview']={'name':self.project+'-preview'}
        manifest['services']['fixture-preview']={'networks':{'default':None,'preview':None},
            'ports':[{'target':18793,'published':'18793','host_ip':'127.0.0.1','protocol':'tcp'}]}
        self.assertEqual(validate_fixture(self.directory,self.info,manifest),self.project)
        for change in (lambda m:m['services']['fixture-preview']['ports'][0].update(host_ip='0.0.0.0'),
                       lambda m:m['services']['hermes'].update(networks={'preview':None}),
                       lambda m:m['networks']['preview'].update(name='nocheh_default'),
                       lambda m:m['services']['fixture-preview'].update(volumes=[{'type':'bind','source':'/'}])):
            with self.subTest(change=change):
                bad=copy.deepcopy(manifest);change(bad)
                with self.assertRaisesRegex(ValueError,'isolated_fixture_required'):validate_fixture(self.directory,self.info,bad)

    def test_operating_native_state_or_unverified_image_is_rejected(self):
        manifest=copy.deepcopy(self.manifest)
        manifest['services']['hermes']['volumes'][0]['source']=str(ROOT/'data/local/hermes')
        with self.assertRaisesRegex(ValueError,'owned_native_state_required'):validate_fixture(self.directory,self.info,manifest)
        self.manifest['services']['hermes']['image']='nocheh-hermes:local'
        with self.assertRaisesRegex(ValueError,'synthetic_fixture_required'):validate_fixture(self.directory,self.info,self.manifest)

    def test_telegram_service_must_use_the_fixture_image_and_its_own_state(self):
        for target,source in (('/telegram-state',ROOT/'data/local/telegram'),('/data/spool',ROOT/'data/local/spool')):
            with self.subTest(target=target):
                manifest=copy.deepcopy(self.manifest)
                next(v for v in manifest['services']['nocheh-telegram']['volumes'] if v['target']==target)['source']=str(source)
                with self.assertRaisesRegex(ValueError,'owned_native_state_required'):validate_fixture(self.directory,self.info,manifest)
        # The fake Bot API's own folder is not the service's state.
        manifest=copy.deepcopy(self.manifest)
        manifest['services']['nocheh-telegram']['volumes'][1]['source']=str(self.directory/'state/telegram-mock')
        with self.assertRaisesRegex(ValueError,'owned_native_state_required'):validate_fixture(self.directory,self.info,manifest)
        self.manifest['services']['nocheh-telegram']['image']='nocheh-hermes:local'
        with self.assertRaisesRegex(ValueError,'synthetic_fixture_required'):validate_fixture(self.directory,self.info,self.manifest)

    def test_hermes_never_holds_the_bot_token(self):
        for key in ('TELEGRAM_BOT_TOKEN','TELEGRAM_BOT_TOKEN_FILE'):
            with self.subTest(key=key):
                manifest=copy.deepcopy(self.manifest);manifest['services']['hermes']['environment'][key]=''
                with self.assertRaisesRegex(ValueError,'telegram_token_outside_telegram_service'):validate_fixture(self.directory,self.info,manifest)


if __name__=='__main__':unittest.main()


class TelegramMockMarkdownTests(unittest.TestCase):
    """The Bot API mock answers MarkdownV2 like Telegram, so a valid reply is
    never rejected by the fixture and a malformed one gets Telegram's error."""
    def setUp(self):
        import os
        os.environ['NOCHEH_INSTALLATION_FIXTURE']='1'
        from tools.acceptance.telegram_mock import markdown_v2
        self.parse=markdown_v2

    def test_entities_and_escapes_become_plain_text(self):
        self.assertEqual(self.parse('سلام\\. *پررنگ* و `co\\`de`'),
            ('سلام. پررنگ و co`de',[{'type':'bold','offset':6,'length':5},{'type':'code','offset':14,'length':5}]))
        self.assertEqual(self.parse('Password: *\\*\\*\\**')[0],'Password: ***')

    def test_malformed_markup_gets_telegram_wording(self):
        with self.assertRaisesRegex(ValueError,"Can't find end of Bold entity at byte offset 10"):self.parse('Password: *\\*\\*')
        with self.assertRaisesRegex(ValueError,"Character '.' is reserved"):self.parse('a.b')


class ArchivedDeliveryTests(unittest.TestCase):
    def test_a_repeated_message_number_matches_the_reply_with_the_same_text(self):
        import json
        from tools.acceptance.telegram_rehearsal import archived_delivery
        rows=[{'id':'a'*64,'text':'an older synthetic reply'},{'id':'b'*64,'text':'the current synthetic reply'}]
        seen=[]
        def query(database,sql):
            seen.append(sql)
            return json.dumps(rows) if database=='nocheh_archive' else '1'
        message={'chat':{'id':123},'message_id':1035,'text':'the current synthetic reply'}
        self.assertTrue(archived_delivery(query,message,77))
        self.assertIn('b'*64,seen[-1])
        with self.assertRaisesRegex(AssertionError,'differs'):
            archived_delivery(query,{**message,'text':'a reply that was never archived'},77)


class MiniAppFixtureTests(unittest.TestCase):
    """The members' app in the fixture (ADR-0265): its edge without a tunnel on its own internal network, and the fake
    Telegram's launch key, private in the fake and public only in the two services that check launch data."""
    def setUp(self):
        from tools.acceptance.telegram_rehearsal import LAUNCH_CHECKERS
        self.base=TelegramRehearsalOwnershipTests('test_only_matching_owned_fixture_is_admitted');self.base.setUp()
        self.manifest=copy.deepcopy(self.base.manifest)
        self.manifest['networks']['miniapp-back']={'internal':True,'name':self.base.project+'_miniapp-back'}
        for name in LAUNCH_CHECKERS[:1]+('nocheh-dashboard',):
            self.manifest['services'][name]={'environment':{'NOCHEH_INSTALLATION_FIXTURE':'1','NOCHEH_DASHBOARD_PORT':'18793'},
                                             'networks':{'default':None,'miniapp-back':None}}

    def prepared(self):
        from tools.acceptance.telegram_rehearsal import MINI_APP_SERVICE,launch_keys,mini_app_service
        manifest=copy.deepcopy(self.manifest)
        manifest['services'][MINI_APP_SERVICE]=mini_app_service(manifest,'sha256:'+'c'*64,'')
        return manifest,launch_keys(manifest)

    def test_the_edge_runs_without_a_tunnel_and_the_key_halves_go_where_they_belong(self):
        from tools.acceptance.telegram_mock import LAUNCH_KEY_ENV,launch_public_key
        manifest,public=self.prepared()
        self.assertEqual(validate_fixture(self.base.directory,self.base.info,manifest),self.base.project)
        edge=manifest['services']['nocheh-miniapp']
        self.assertEqual((edge['networks'],edge.get('ports'),edge['environment']['NOCHEH_APP_URL'],edge['environment']['NOCHEH_DASHBOARD_PORT']),
                         ({'miniapp-back':None},None,'http://nocheh-app:8790','18793'))
        seed=manifest['services']['model-fixture']['environment'][LAUNCH_KEY_ENV]
        self.assertEqual(launch_public_key(seed),public)
        for name in ('nocheh-app','nocheh-miniapp'):
            environment=manifest['services'][name]['environment']
            self.assertEqual((environment['TELEGRAM_LAUNCH_PUBLIC_KEY'],environment['TELEGRAM_BOT_ID'],environment['NOCHEH_INSTALLATION_FIXTURE']),
                             (public,'123456','1'),name)
        holders=[name for name,service in manifest['services'].items() if seed in json.dumps(service)]
        self.assertEqual(holders,['model-fixture'])
        from tools.acceptance.telegram_rehearsal import launch_keys
        self.assertEqual(launch_keys(manifest),public,'a kept fixture keeps its key')

    def test_the_public_half_needs_no_cryptography_package_on_the_host(self):
        from tools.acceptance.telegram_mock import launch_public_key
        # RFC 8032 7.1, test 1.
        seed='9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60'
        with patch.dict(sys.modules,{'cryptography':None}):
            self.assertEqual(launch_public_key(seed),'d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a')

    def test_a_key_in_another_service_or_outside_the_fixture_is_refused(self):
        from tools.acceptance.telegram_mock import LAUNCH_KEY_ENV
        manifest,public=self.prepared()
        for change,code in ((lambda m:m['services']['hermes']['environment'].update(TELEGRAM_LAUNCH_PUBLIC_KEY=public),'launch_key_outside_its_checkers'),
                            (lambda m:m['services']['nocheh-dashboard']['environment'].update(TELEGRAM_LAUNCH_PUBLIC_KEY=public),'launch_key_outside_its_checkers'),
                            (lambda m:m['services']['nocheh-miniapp']['environment'].update(NOCHEH_INSTALLATION_FIXTURE='0'),'launch_key_outside_its_checkers'),
                            (lambda m:m['services']['nocheh-app']['environment'].update({LAUNCH_KEY_ENV:'0'*64}),'launch_key_outside_the_fake'),
                            (lambda m:m['services']['nocheh-miniapp'].update(networks={'miniapp-back':None,'default':None}),'isolated_fixture_required'),
                            (lambda m:m['services']['nocheh-miniapp'].update(ports=['8788:8788']),'isolated_fixture_required')):
            with self.subTest(code=code):
                bad=copy.deepcopy(manifest);change(bad)
                with self.assertRaisesRegex(ValueError,code):validate_fixture(self.base.directory,self.base.info,bad)

    def test_an_installation_without_the_mini_app_network_gets_no_edge(self):
        from tools.acceptance.telegram_rehearsal import mini_app_service
        del self.manifest['networks']['miniapp-back']
        with self.assertRaisesRegex(ValueError,'mini_app_network_missing'):mini_app_service(self.manifest,'sha256:'+'c'*64,'')
