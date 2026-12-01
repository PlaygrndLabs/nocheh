import tempfile
import unittest
import uuid
from pathlib import Path

from services.honcho.meter import Ledger
from tools.operations.memory.honcho_budget import update, view


class HonchoBudgetOperationTests(unittest.TestCase):
    def test_memory_that_is_on_can_change_the_search_limit_and_end_the_trial(self):
        with tempfile.TemporaryDirectory() as folder:
            state=Path(folder);request={'limit_cents':700,'expected_revision':0,'operation_id':str(uuid.uuid4())}
            (state/'honcho/ledger').mkdir(parents=True)
            with self.assertRaisesRegex(ValueError,'honcho_budget_requires_accepted_memory'):
                update(request,state,{'attached':False,'verified':True})
            self.assertEqual(view(state)['mode'],'pilot')
            # Memory attaches at startup and is never marked verified, so attached alone is enough (ADR-0338).
            changed=update(request,state,{'attached':True,'verified':False})
            self.assertEqual((changed['mode'],changed['limit_usd'],changed['revision']),('monthly',7,1))
            self.assertEqual(view(state)['revision'],1)
            # The same request again is the same change, not a second one.
            self.assertEqual(update(request,state,{'attached':True,'verified':False})['revision'],1)
            with self.assertRaisesRegex(ValueError,'invalid_budget_request'):
                update({**request,'unexpected':True},state,{'attached':True,'verified':False})

    def test_a_refused_search_limit_leaves_the_trial_on(self):
        with tempfile.TemporaryDirectory() as folder:
            state=Path(folder);(state/'honcho/ledger').mkdir(parents=True)
            for request,code in (({'limit_cents':10**6,'expected_revision':0},'invalid_budget_limit'),
                                 ({'limit_cents':700,'expected_revision':3},'budget_version_conflict')):
                with self.assertRaisesRegex(ValueError,code):
                    update({**request,'operation_id':str(uuid.uuid4())},state,{'attached':True,'verified':False})
            self.assertEqual((view(state)['mode'],view(state)['revision']),('pilot',0))


    def test_owner_turns_the_thinking_limit_on_and_off(self):
        with tempfile.TemporaryDirectory() as folder:
            state=Path(folder);(state/'honcho/ledger').mkdir(parents=True)
            accepted={'attached':True,'verified':False}
            self.assertIsNone(view(state)['thinking_limit_usd'])
            request={'thinking_limit_cents':4000,'expected_revision':0,'operation_id':str(uuid.uuid4())}
            with self.assertRaisesRegex(ValueError,'honcho_budget_requires_accepted_memory'):
                update(request,state,{'attached':False,'verified':True})
            turned_on=update(request,state,accepted)
            self.assertEqual((turned_on['thinking_limit_usd'],turned_on['thinking_limit_cents'],turned_on['revision']),(40,4000,1))
            turned_off=update({'thinking_limit_cents':None,'expected_revision':1,'operation_id':str(uuid.uuid4())},state,accepted)
            self.assertIsNone(turned_off['thinking_limit_usd'])
            with self.assertRaisesRegex(ValueError,'invalid_budget_request'):
                update({**request,'limit_cents':700},state,accepted)


if __name__=='__main__': unittest.main()
