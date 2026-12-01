"""Owner-facing Honcho budget summary and revision-checked changes: the memory search
spending limit and the optional monthly memory thinking spending limit (ADR-0279)."""
from services.honcho.meter import Ledger, Rejected
from tools.operations.memory.honcho_setup import PROVIDER_STATE, state_for


def view(provider_state=PROVIDER_STATE):
    return Ledger(state_for(provider_state)/'ledger/budget.sqlite').summary()


def update(request, provider_state=PROVIDER_STATE, connection=None):
    # One change per request: the search spending limit in cents, or the thinking spending limit in cents (None turns it off).
    if not isinstance(request,dict) or set(request) not in ({'limit_cents','expected_revision','operation_id'},
                                                            {'thinking_limit_cents','expected_revision','operation_id'}):
        raise ValueError('invalid_budget_request')
    if connection is None:
        from tools.operations.archive.archive import API
        connection=API().call('/v1/memory/longterm')['connection']
    # Memory that is on counts as accepted: it attaches at startup and the live acceptance run never marks it (ADR-0338).
    if not connection.get('attached'):
        raise ValueError('honcho_budget_requires_accepted_memory')
    ledger=Ledger(state_for(provider_state)/'ledger/budget.sqlite')
    try:
        if 'thinking_limit_cents' in request:
            ledger.set_thinking_limit(request['thinking_limit_cents'],request['expected_revision'],request['operation_id'])
        # The owner's first search limit ends the $5 trial; from then on it is a monthly limit.
        else:ledger.set_monthly_limit(request['limit_cents'],request['expected_revision'],request['operation_id'],end_trial=True)
    except Rejected as error:raise ValueError(str(error)) from None
    return ledger.summary()
