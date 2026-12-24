import json
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from . import prompts
from .async_runs import AsyncRuns, identity
from .privacy import filter_knowledge
from .request_boundary import Boundary, install
from .subscription import DetectorContractError, SubscriptionCredentials, detect_literals


def reply(value):
    return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(value)))],
                           usage=None)


class PromptTests(unittest.TestCase):
    def test_owner_text_replaces_only_its_own_part_and_bad_values_use_the_default(self):
        mine = {'reply.owner': '  Answer the owner in Persian.  '}
        self.assertEqual(prompts.reply(mine, True), prompts.DEFAULTS['reply.common'] + ' Answer the owner in Persian.')
        self.assertEqual(prompts.reply(mine, False), prompts.DEFAULTS['reply.common'] + ' ' + prompts.DEFAULTS['reply.group'])
        self.assertIn('[NO_REPLY]', prompts.reply({}, False))
        # A question addressed to Nocheh in a group always gets an answer, even one that says nothing was found.
        self.assertIn('Always answer a question or request addressed to you', prompts.DEFAULTS['reply.group'])
        self.assertLess(prompts.DEFAULTS['reply.group'].index('Always answer'), prompts.DEFAULTS['reply.group'].index('[NO_REPLY]'))
        # A private answer has its own rules, never the owner's or a group's (ADR-0249).
        self.assertEqual(prompts.reply(mine, False, True), prompts.DEFAULTS['reply.common'] + ' ' + prompts.DEFAULTS['reply.private'])
        self.assertEqual(prompts.reply(mine, True, True), prompts.reply(mine, True))
        self.assertEqual(prompts.reply({'reply.private': 'Only read.'}, False, True), prompts.DEFAULTS['reply.common'] + ' Only read.')
        for tool in ('archive_search', 'archive_read', 'archive_page', 'memory_search', 'tasks'):
            self.assertIn('mcp__nocheh__' + tool, prompts.DEFAULTS['reply.private'])
        for tool in ('action_request', 'background_job', 'knowledge_propose', 'owner_read', 'telegram_destinations'):
            self.assertNotIn(tool, prompts.DEFAULTS['reply.private'])
        for value in (None, '', '   ', 7, 'x' * (prompts.LIMIT + 1)):
            self.assertEqual(prompts.text({'reply.group': value}, 'reply.group'), prompts.DEFAULTS['reply.group'])
        self.assertEqual(prompts.text(None, 'memory.limited'), prompts.DEFAULTS['memory.limited'])

    def test_others_hear_the_owner_by_their_people_name_and_the_owners_chat_keeps_saying_you(self):
        # ADR-0318: outside the owner's private chat the rules add the owner's People name; labels keep "the owner".
        named = prompts.DEFAULTS['reply.owner_name'].replace('{name}', 'Robin')
        self.assertIn('"Robin said in this group', named)
        self.assertNotIn('{name}', named)
        group, member, answer = prompts.reply({}, False, owner_name='Robin'), prompts.reply({}, False, member=True, owner_name='Robin'), prompts.reply({}, False, True, owner_name='Robin')
        for rules in (group, member, answer): self.assertTrue(rules.endswith(' ' + named))
        self.assertEqual(prompts.reply({}, True, owner_name='Robin'), prompts.reply({}, True))
        self.assertEqual(prompts.reply({}, False, owner_name=None), prompts.reply({}, False))
        self.assertTrue(prompts.reply({'reply.owner_name': 'Say {name}.'}, False, owner_name='Robin').endswith(' Say Robin.'))

    def test_the_owners_other_names_read_as_the_owner_one_person(self):
        # ADR-0389: a nickname or @username others use for the owner is the owner, never a second person.
        named = prompts.reply({}, False, owner_name='Robin')
        both = prompts.reply({}, False, owner_name='Robin', owner_aliases=['Robbie', '@robin_k'])
        self.assertTrue(both.startswith(named + ' '))
        tail = both[len(named) + 1:]
        self.assertIn('call Robin "Robbie", "@robin_k"', tail)
        self.assertIn('Each of them is Robin, one person', tail)
        self.assertIn('another script or spelling', tail)
        self.assertNotIn('{', tail)
        # Without a People name the rules still tie the other names to the owner.
        self.assertIn('call the owner "Robbie"', prompts.reply({}, False, owner_aliases=['Robbie']))
        for member, answer in ((True, False), (False, True)):
            self.assertIn('"Robbie"', prompts.reply({}, False, answer, member, 'Robin', ['Robbie']))
        # The owner's own chat and a turn with no other names read as before.
        self.assertEqual(prompts.reply({}, True, owner_name='Robin', owner_aliases=['Robbie']), prompts.reply({}, True))
        self.assertEqual(prompts.reply({}, False, owner_name='Robin', owner_aliases=[]), named)
        self.assertTrue(prompts.reply({'reply.owner_aliases': '{name} = {aliases}.'}, False, owner_name='Robin', owner_aliases=['Robbie']).endswith(' Robin = "Robbie".'))

    def test_the_model_is_told_what_each_note_source_means_and_reviews_leave_labels_to_nocheh(self):
        # ADR-0257: from and label are Nocheh's; the evidence text explains them, and a review never copies the records line.
        from .prompts import DEFAULTS
        for token in ('from=owner','from=nocheh','from=turn','turn_read','unknown or unavailable'):self.assertIn(token,DEFAULTS['memory.evidence'])
        # A note from Nocheh's replies may rest on rules learned from others, so it is never the owner's own words.
        self.assertIn("rules Nocheh learned in that chat, including from other people's messages, and is not the owner's own words",DEFAULTS['memory.evidence'])
        self.assertIn('do not copy the records line into notes',DEFAULTS['memory.notes_review'])
        self.assertIn('nocheh:event:<id>',DEFAULTS['memory.notes_review'])
        self.assertIn('Write no other id',DEFAULTS['memory.notes_review'])

    def test_management_reports_the_defaults_for_the_dashboard(self):
        from .management import dispatch
        self.assertEqual(dispatch('/nonexistent', 'model', None, {'action': 'prompts'}),
                         {'defaults': prompts.DEFAULTS, 'limit': prompts.LIMIT})

    def test_provider_call_sends_no_empty_tools_list(self):
        import sys
        from .subscription import _call_subscription
        sent = {}

        class Completions:
            def create(self, **kwargs):
                sent.update(kwargs)
                return reply({'literals': []})

        class Client:
            def __init__(self, **kwargs):
                self.chat = SimpleNamespace(completions=Completions())

            def __enter__(self):
                return self

            def __exit__(self, *error):
                return False

        fakes = {'openai': SimpleNamespace(OpenAI=Client), 'httpx': SimpleNamespace(Client=lambda **kwargs: None)}
        with patch.dict(sys.modules, fakes):
            _call_subscription(SubscriptionCredentials('synthetic-token'), 'model',
                               [{'role': 'user', 'content': 'hello'}])
        self.assertNotIn('tools', sent)
        self.assertNotIn('response_format', sent, 'a call without a format asks for none, as the group filter does')
        self.assertEqual(sent['messages'], [{'role': 'user', 'content': 'hello'}])
        from .subscription import LITERALS_FORMAT
        with patch.dict(sys.modules, fakes):
            _call_subscription(SubscriptionCredentials('synthetic-token'), 'model', [{'role': 'user', 'content': 'hello'}], LITERALS_FORMAT)
        self.assertEqual(sent['response_format'], LITERALS_FORMAT)

    def test_every_provider_is_offered_the_literals_schema(self):
        from .subscription import LITERALS_FORMAT
        # Anthropic's OpenAI-compatible endpoint takes only a strict json_schema; it holds the answer to the contract.
        self.assertEqual(LITERALS_FORMAT['type'], 'json_schema')
        self.assertIs(LITERALS_FORMAT['json_schema']['strict'], True)
        self.assertEqual(LITERALS_FORMAT['json_schema']['schema']['required'], ['literals'])
        self.assertIs(LITERALS_FORMAT['json_schema']['schema']['additionalProperties'], False)
        credentials = SubscriptionCredentials('synthetic-token')
        class Refused(Exception):
            def __init__(self, status):
                self.status_code = status
        def check(*answers):
            with patch('services.hermes.subscription._call_subscription', side_effect=answers) as call, patch('services.hermes.usage.record') as record:
                try:
                    found = detect_literals('Password: kite', credentials, 'model')
                except Refused as error:
                    found = error.status_code
            return found, [one.args[3] for one in call.call_args_list], [one.args[3] for one in record.call_args_list]
        self.assertEqual(check(reply({'literals': ['kite']})), (['kite'], [LITERALS_FORMAT], [False]))
        for status in (400, 422):
            self.assertEqual(check(Refused(status), reply({'literals': ['kite']})), (['kite'], [LITERALS_FORMAT, None], [False]),
                             'a provider that takes no schema is asked without it, and that is one check')
            self.assertEqual(check(Refused(status), Refused(status)), (status, [LITERALS_FORMAT, None], [True]), 'refused for another reason')
        self.assertEqual(check(Refused(401)), (401, [LITERALS_FORMAT], [True]))

    def test_secret_check_uses_the_owner_text_and_keeps_its_contract(self):
        credentials, mine = SubscriptionCredentials('synthetic-token'), {'guard.secret_check': 'Find only passwords. Return {"literals":[]}.'}
        with patch('services.hermes.subscription._call_subscription', return_value=reply({'literals': []})) as call:
            self.assertEqual(detect_literals('Password: kite', credentials, 'model', mine), [])
        self.assertEqual(call.call_args.args[2][0]['content'], mine['guard.secret_check'])
        with patch('services.hermes.subscription._call_subscription', return_value=reply({'literals': ['absent']})):
            with self.assertRaises(DetectorContractError):
                detect_literals('Password: kite', credentials, 'model', mine)

    def test_secret_check_retries_once_when_a_waking_provider_refuses(self):
        credentials = SubscriptionCredentials('synthetic-token')
        class Waking(Exception):
            status_code = 503
        class Refused(Exception):
            status_code = 401
        with patch('services.hermes.subscription.RETRY_SECONDS', 0), \
                patch('services.hermes.usage.record') as record:
            with patch('services.hermes.subscription._call_subscription', side_effect=[Waking(), reply({'literals': ['kite']})]) as call:
                self.assertEqual(detect_literals('Password: kite', credentials, 'model'), ['kite'])
            self.assertEqual(call.call_count, 2)
            self.assertEqual([entry.args[3] for entry in record.call_args_list], [True, False], 'each attempt is counted')
            with patch('services.hermes.subscription._call_subscription', side_effect=[Waking(), Waking(), reply({'literals': []})]) as call:
                with self.assertRaises(Waking):
                    detect_literals('Password: kite', credentials, 'model')
            self.assertEqual(call.call_count, 2, 'a provider still failing goes back to the workflow')
            with patch('services.hermes.subscription._call_subscription', side_effect=[Refused(), reply({'literals': []})]) as call:
                with self.assertRaises(Refused):
                    detect_literals('Password: kite', credentials, 'model')
            self.assertEqual(call.call_count, 1, 'a refused key is not retried')
            with patch('services.hermes.subscription._call_subscription', side_effect=[reply({'literals': ['absent']}), reply({'literals': ['kite']})]) as call:
                self.assertEqual(detect_literals('Password: kite', credentials, 'model'), ['kite'])
            self.assertEqual(call.call_count, 2, 'an answer of no use is asked for once more')
            with patch('services.hermes.subscription._call_subscription', side_effect=[reply({'literals': ['absent']})] * 2 + [reply({'literals': []})]) as call:
                with self.assertRaises(DetectorContractError):
                    detect_literals('Password: kite', credentials, 'model')
            self.assertEqual(call.call_count, 2, 'and then goes back to the workflow')

    def test_group_filter_uses_the_owner_text_and_still_adds_privacy_rules(self):
        restore = install(Boundary('on', transform=lambda url, payload: payload))
        try:
            def call(credentials, model, messages):
                self.assertEqual(messages[0]['content'], 'Share only recipes. Additional owner privacy rules: No names.')
                return reply({'items': []})
            with patch('services.hermes.privacy._call_subscription', side_effect=call):
                filter_knowledge(SimpleNamespace(provider='openai', api_mode='chat_completions'), 'model',
                                 {'candidates': [], 'instructions': 'No names.', 'prompts': {'sharing.group_filter': 'Share only recipes.'}})
        finally:
            restore()

    def test_a_retried_run_keeps_its_first_texts(self):
        with tempfile.TemporaryDirectory() as folder:
            runs = AsyncRuns(folder, lambda body: {'state': 'done'}, lambda run: None)
            body = {'channel': 'browser', 'event_id': 'a' * 64, 'attempt': 1, 'prompts': {'reply.owner': 'First'}}
            with patch.object(AsyncRuns, '_launch'):
                runs.start(body)
                runs.start({**body, 'prompts': {'reply.owner': 'Changed later'}})
                with self.assertRaisesRegex(ValueError, 'run_identity_conflict'):
                    runs.start({**body, 'text': 'different'})
            saved = json.loads(runs._path(identity(body), '.request').read_text())
            self.assertEqual(saved['prompts'], {'reply.owner': 'First'})

if __name__ == '__main__':
    unittest.main()
