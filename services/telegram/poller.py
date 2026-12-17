"""Long polling with durable capture: every update is fsynced before the offset that confirms it is sent."""
from __future__ import annotations

import asyncio
import os
import time

from .capture import clear_command_menu
from .gateway import error_name, report
from .sender import seconds

POLL_TIMEOUT = 25
# Every kind of update Nocheh reads, asked for by name (capture.py archives each under its chat): messages and channel
# posts and their edits, button presses, reactions, the bot's own membership and other people's, and join requests.
# Inline queries, business messages, payments, polls and boosts are never asked for, so Telegram never sends them. Each
# must be one of the Telegram library's own types, so a dropped one fails startup instead of silently losing updates.
ALLOWED_UPDATES = ('message', 'edited_message', 'channel_post', 'edited_channel_post', 'callback_query', 'message_reaction',
                   'message_reaction_count', 'my_chat_member', 'chat_member', 'chat_join_request', 'stopped_message_generation')
# Kinds newer than the Telegram library: asked for by name, archived like every update, and read from the raw update. A
# Stop press on a live preview (MessageGenerationStopped, ADR-0343).
RAW_UPDATES = ('stopped_message_generation',)
# What getMe says the bot may do, as BotFather set it, shown in health. Nocheh uses neither inline queries nor business
# connections and stays only in groups the owner adds it to (ADR-0253); a bot that allows more still starts.
ABILITIES = ('can_join_groups', 'can_read_all_group_messages', 'supports_inline_queries', 'can_connect_to_business')
# getMe is asked again this often, so a change the owner makes in BotFather, such as turning Group Privacy off, shows in
# the dashboard without a restart.
ABILITY_CHECK = 600
CONFLICT_RETRIES = 5
NETWORK_FAILURES = 10


def requests(capture):
    """The general and the polling request of the bot, both through the capture boundary."""
    import httpx
    from telegram.request import HTTPXRequest
    from .capture import instrument_request
    settings = {'connection_pool_size': 64, 'pool_timeout': 8.0, 'connect_timeout': 10.0, 'read_timeout': 20.0,
                'write_timeout': 20.0, 'media_write_timeout': 60.0, 'proxy': os.environ.get('TELEGRAM_PROXY') or None}
    general = HTTPXRequest(**settings)
    # A long poll never gets a pooled socket from an earlier poll, which the server may have closed meanwhile.
    updates = HTTPXRequest(**settings, httpx_kwargs={'limits': httpx.Limits(max_connections=64, max_keepalive_connections=0)})
    return instrument_request(general, capture), instrument_request(updates, capture, polling=True)


def stop_press(update):
    """A Stop press on a live preview as Telegram sent it (chat, draft_id), or None: read from the raw update, which the
    Telegram library keeps aside while it does not know the kind, or from the library's own object once it does."""
    value = getattr(update, 'stopped_message_generation', None)
    if value is not None and hasattr(value, 'to_dict'): value = value.to_dict()
    if value is None: value = (getattr(update, 'api_kwargs', None) or {}).get('stopped_message_generation')
    return value if isinstance(value, dict) else None


class Poller:
    """Fetches updates until stopped or a fatal error. Error ladder:
    a wrong token stops at once; another poller (409) is retried five times, then stops;
    network failures back off and reconnect, and ten in a row hand over to a process restart."""
    def __init__(self, service, sleep=asyncio.sleep, clock=time.monotonic):
        self.service, self.sleep, self.clock = service, sleep, clock
        self.offset, self.menu, self.checked, self.asking = None, None, None, None

    async def connect(self):
        service = self.service
        bot = service.bot
        await bot.initialize()
        me = await bot.get_me()
        # Polling is the only way updates arrive, so a webhook left by another setup would starve it.
        await bot.delete_webhook(drop_pending_updates=False)
        service.identity = {'bot_id': str(me.id), 'username': me.username, 'first_name': me.first_name}
        self.abilities(me)
        service.status = 'connected'
        if self.menu is None or self.menu.done():
            # Every Telegram id a served group has had, from the app's served list (ADR-0252).
            groups = (await asyncio.to_thread(service.policy.current)).served_externals('telegram')
            self.menu = asyncio.ensure_future(clear_command_menu(bot, groups))

    def abilities(self, me):
        self.service.abilities = {key: value for key in ABILITIES if isinstance(value := getattr(me, key, None), bool)}
        # Whether the owner gave the bot a main Mini App in BotFather: a group's status message carries its
        # "Open board" button only then (ADR-0398), since the button's link opens that app.
        if self.service.identity is not None:
            self.service.identity = {**self.service.identity, 'main_app': getattr(me, 'has_main_web_app', None) is True}
        self.checked = self.clock()

    def recheck(self):
        """Asks getMe again once ABILITY_CHECK has passed, beside polling so a slow answer never holds a poll back. A
        failed ask keeps what health showed; the next poll finds a real network problem itself."""
        if self.checked is not None and self.clock() - self.checked < ABILITY_CHECK: return
        if self.asking is not None and not self.asking.done(): return
        self.checked = self.clock()
        self.asking = asyncio.ensure_future(self.ask())

    async def ask(self):
        try:
            self.abilities(await self.service.bot.get_me())
        except asyncio.CancelledError:
            raise
        except Exception:
            pass

    async def run(self):
        from telegram import Update
        from telegram.error import Conflict, InvalidToken, RetryAfter
        if not (set(ALLOWED_UPDATES) - set(RAW_UPDATES)).issubset(Update.ALL_TYPES):
            raise RuntimeError('telegram_library_lacks_update_types')
        service = self.service
        connected, failures, conflicts = False, 0, 0
        while not service.stopping:
            step = 'poll'
            try:
                if not connected:
                    step = 'connect'
                    await self.connect()
                    connected = True
                    step = 'poll'
                updates = await service.bot.get_updates(offset=self.offset, timeout=POLL_TIMEOUT, limit=100, allowed_updates=list(ALLOWED_UPDATES))
                if failures: report('telegram_poll_recovered', after_failures=failures)
                failures = conflicts = 0
                self.recheck()
                if updates:
                    self.offset = updates[-1].update_id + 1
                    # Each update is archived already (capture.py); a Stop press also stops its live preview at once.
                    for update in updates:
                        if (press := stop_press(update)) is not None: service.stop_pressed(press)
            except asyncio.CancelledError:
                raise
            except InvalidToken:
                return service.fatal('invalid_token', retryable=False)
            except Conflict:
                conflicts += 1
                if conflicts > CONFLICT_RETRIES:
                    return service.fatal('telegram_polling_conflict', retryable=False)
                await self.sleep(min(60, 10 + 10 * conflicts))
            except RetryAfter as error:
                await self.sleep(min(300.0, seconds(error.retry_after)))
            except Exception as error:
                failures += 1
                # Why polling reconnects: the step, the error's class and its cause's class (such as httpx's ReadError), and
                # for a poll, the capture boundary's code (a refused HTTP answer, or a request or capture that failed).
                report('telegram_poll_failed', step=step, failures=failures, error=error_name(error), cause=error_name(error.__cause__),
                       code=(service.capture.polling.get('error_code') if step == 'poll' and service.capture else None))
                connected = False
                if service.status == 'connected':
                    service.status = 'recovering'
                if failures >= NETWORK_FAILURES:
                    return service.fatal('telegram_network_error', retryable=True)
                await self.sleep(min(60, 5 * 2 ** (failures - 1)))
