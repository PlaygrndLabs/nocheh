import unittest
from tools.operations.installation.services import describe


class ServiceCatalogTests(unittest.TestCase):
    def test_retired_init_and_optional_tools_are_not_failures(self):
        rows=[{'service':'inngest-db-init','state':'exited','exit_code':0},
              {'service':'honcho-deriver','state':'running','health':'unhealthy'},
              {'service':'nocheh-app','state':'running','health':'healthy'}]
        services={row['service']:row for row in describe(rows,{'NOCHEH_HONCHO_ENABLED':'true'})}
        self.assertEqual(services['inngest-db-init']['state'],'optional-stopped')
        self.assertNotIn('inngest-db-init',{row['service'] for row in describe([], {})})
        self.assertEqual(services['pgweb-archive']['state'],'optional-stopped')
        self.assertEqual(services['honcho-deriver']['state'],'unhealthy')
        self.assertEqual(services['nocheh-app']['state'],'running')
        self.assertEqual(services['nocheh-dashboard']['location'],'docker')
        self.assertEqual(services['inngest-server']['state'],'unhealthy')
        for row in services.values():self.assertTrue(row['tool'] and row['purpose'])

    def test_the_machine_service_is_expected_running_and_every_compose_service_is_listed(self):
        import yaml
        from tools.operations.installation.configuration import ROOT
        from tools.operations.installation.services import CATALOG
        # It starts with the rest even while machine control is unused: without it no machine can be added or tested.
        services={row['service']:row for row in describe([{'service':'nocheh-machines','state':'running','health':'healthy'}],{})}
        self.assertEqual((services['nocheh-machines']['expected_state'],services['nocheh-machines']['state']),('running','running'))
        self.assertEqual({row['service']:row for row in describe([],{})}['nocheh-machines']['state'],'unhealthy')
        compose=yaml.safe_load((ROOT/'docker-compose.yml').read_text())['services']
        listed={name for name,*_ in CATALOG}
        self.assertEqual({name for name,service in compose.items() if 'reset' not in (service.get('profiles') or [])}-listed,set())

    def test_the_file_reader_has_no_network_no_key_and_only_the_rights_to_switch_and_end_logins(self):
        import yaml
        from tools.operations.installation.configuration import ROOT
        compose=yaml.safe_load((ROOT/'docker-compose.yml').read_text())['services']
        reader,hermes=compose['nocheh-reader'],compose['hermes']
        self.assertEqual((reader['network_mode'],reader['read_only'],reader['cap_drop'],sorted(reader['cap_add']),reader['security_opt']),
                         ('none',True,['ALL'],['KILL','SETGID','SETUID'],['no-new-privileges:true']))
        self.assertEqual(reader['volumes'],['reader_socket:/run/reader'])
        self.assertEqual(set(reader['environment']),{'NOCHEH_READER_SOCKET','NOCHEH_READER_UIDS'})
        self.assertIn('reader_socket:/run/reader',hermes['volumes'])
        self.assertEqual(hermes['environment']['NOCHEH_READER_SOCKET'],reader['environment']['NOCHEH_READER_SOCKET'])
        # The logins its children use are not Hermes's own.
        self.assertNotIn(str(hermes['user']).split(':')[0].strip('${}'),reader['environment']['NOCHEH_READER_UIDS'].split(','))

    def test_the_secret_finder_has_no_network_no_key_no_capability_and_no_state(self):
        import yaml
        from tools.operations.installation.configuration import ROOT
        compose=yaml.safe_load((ROOT/'docker-compose.yml').read_text())['services']
        finder,hermes=compose['nocheh-finder'],compose['hermes']
        self.assertEqual((finder['network_mode'],finder['read_only'],finder['cap_drop'],finder.get('cap_add'),finder['security_opt']),
                         ('none',True,['ALL'],None,['no-new-privileges:true']))
        self.assertEqual(finder['volumes'],['finder_socket:/run/finder'])
        # The mode too: with NOCHEH_FINDER=off it loads no model. Its limit is over the 1.1 GB measured after a long text.
        self.assertEqual(set(finder['environment']),{'NOCHEH_FINDER_SOCKET','NOCHEH_FINDER_THREADS','NOCHEH_FINDER'})
        self.assertEqual(finder['environment']['NOCHEH_FINDER'],hermes['environment']['NOCHEH_FINDER'])
        self.assertEqual(finder['mem_limit'],'1280m')
        self.assertEqual(hermes['environment']['NOCHEH_FINDER_SOCKET'],finder['environment']['NOCHEH_FINDER_SOCKET'])
        # While it only runs beside the secret check, Hermes starts without it.
        self.assertNotIn('nocheh-finder',hermes['depends_on'])

    def test_hermes_runs_locked_down_and_mounts_only_the_state_it_uses(self):
        import yaml
        from tools.operations.installation.configuration import ROOT
        compose=yaml.safe_load((ROOT/'docker-compose.yml').read_text())['services']
        hermes=compose['hermes']
        self.assertEqual((hermes['read_only'],hermes['tmpfs'],hermes['cap_drop'],hermes['security_opt']),
                         (True,['/tmp:size=1g,mode=1777'],['ALL'],['no-new-privileges:true']))
        # On-first-use installs stay on: they go to Hermes's own mounted folder, not the read-only image.
        self.assertEqual(hermes['environment']['HOME'],'/tmp/home')
        self.assertNotIn('HERMES_DISABLE_LAZY_INSTALLS',hermes['environment'])
        state='${NOCHEH_STATE_DIR:-./data/local}'
        self.assertEqual(hermes['volumes'],[state+'/admin/dashboard/home:/dashboard-state/home',
                                            state+'/hermes:/workspace/data/local/hermes',state+'/reports:/reports',
                                            state+'/spool/agent-turns:/data/spool/agent-turns','reader_socket:/run/reader',
                                            'finder_socket:/run/finder'])
        # Not the dashboard's token beside its home, nor the rest of the spool, such as incoming Telegram updates, nor
        # the stored files: a turn reads only its own pictures, through nocheh-security with its pass.
        sources={volume.split(':')[0].removeprefix(state+'/') for volume in hermes['volumes']}
        self.assertFalse(sources&{'admin','admin/dashboard','spool','files'})
        self.assertFalse([volume for volume in hermes['volumes'] if ':/data/files' in volume])
        self.assertEqual(hermes['environment']['NOCHEH_DASHBOARD_HOME'],'/dashboard-state/home')
        # The dashboard chat page is off until Nocheh has its own chat page (Telegram only).
        self.assertNotIn('NOCHEH_BROWSER_CHAT',hermes['environment'])
        # make dev keeps its mounted home and the base service's lockdown.
        class Loader(yaml.SafeLoader):pass
        Loader.add_constructor('!reset',lambda loader,node:None)
        development=yaml.load((ROOT/'docker-compose.dev.yml').read_text(),Loader=Loader)['services']['hermes']
        self.assertEqual(development['environment']['HOME'],'/workspace/data/local/hermes')
        self.assertFalse({'read_only','tmpfs','cap_drop','security_opt','cap_add'}&set(development))

    def test_the_telegram_bot_is_the_only_service_given_the_token_and_waits_only_for_the_app(self):
        import yaml
        from tools.operations.installation.configuration import ROOT
        compose=yaml.safe_load((ROOT/'docker-compose.yml').read_text())['services']
        holders={name for name,service in compose.items() if 'TELEGRAM_BOT_TOKEN' in (service.get('environment') or {})}
        self.assertEqual(holders,{'nocheh-telegram'})
        bot=compose['nocheh-telegram']
        # An agent restart must not stop polling, and the incident file outlives the bot's restart.
        self.assertEqual(bot['depends_on'],{'nocheh-app':{'condition':'service_healthy'}})
        self.assertEqual((bot['image'],bot['command'],bot['read_only'],bot['networks']),
                         ('${NOCHEH_IMAGES:-nocheh}-hermes:local',['python','-m','services.telegram.server'],True,['default']))
        self.assertNotIn('build',bot);self.assertNotIn('ports',bot)
        self.assertEqual(bot['volumes'],['${NOCHEH_STATE_DIR:-./data/local}/spool:/data/spool',
                                         '${NOCHEH_STATE_DIR:-./data/local}/telegram:/telegram-state'])
        self.assertEqual((bot['environment']['NOCHEH_TELEGRAM_STATE'],bot['environment']['PORT']),('/telegram-state','8784'))
        self.assertEqual(compose['nocheh-app']['environment']['TELEGRAM_URL'],'http://nocheh-telegram:8784')
        services={row['service']:row for row in describe([{'service':'nocheh-telegram','state':'running','health':'healthy'}],{})}
        self.assertEqual((services['nocheh-telegram']['expected_state'],services['nocheh-telegram']['state']),('running','running'))

    def test_the_whatsapp_door_alone_holds_its_link_runs_locked_down_and_waits_only_for_the_app(self):
        import yaml
        from tools.operations.installation.configuration import ROOT
        compose=yaml.safe_load((ROOT/'docker-compose.yml').read_text())
        services,anchor=compose['services'],compose['x-service']
        door=services['nocheh-whatsapp']
        state='${NOCHEH_STATE_DIR:-./data/local}'
        # Only the door mounts the linked device's keys.
        holders={name for name,service in services.items() if any('/whatsapp:' in str(volume) for volume in service.get('volumes') or [])}
        self.assertEqual(holders,{'nocheh-whatsapp'})
        self.assertEqual(door['volumes'],[state+'/spool:/data/spool',state+'/whatsapp:/whatsapp-state'])
        # The app's own image, without the shared anchor and its database logins.
        self.assertEqual((door['image'],door['build']['target'],door['command']),
                         (anchor['image'],'runtime',['node','dist/src/whatsapp/main.js']))
        self.assertFalse(set(door['environment'])&{'PGHOST','NOCHEH_ARCHIVE_PASSWORD','NOCHEH_DERIVED_PASSWORD','NOCHEH_CONTROL_PASSWORD','AGENT_KEY'})
        self.assertEqual((door['read_only'],door['tmpfs'],door['cap_drop'],door['security_opt'],door['init'],door['networks']),
                         (True,['/tmp'],['ALL'],['no-new-privileges:true'],True,['default']))
        self.assertEqual((door['user'],door['restart'],door['stop_grace_period']),('${NOCHEH_UID:-1000}:${NOCHEH_GID:-1000}','unless-stopped','60s'))
        self.assertNotIn('ports',door)
        self.assertEqual(door['depends_on'],{'nocheh-app':{'condition':'service_healthy'}})
        self.assertIn("fetch('http://127.0.0.1:8791/health')",' '.join(door['healthcheck']['test']))
        environment=door['environment']
        self.assertEqual((environment['WHATSAPP_ENABLED'],environment['NOCHEH_WHATSAPP_STATE'],environment['PORT'],environment['ARCHIVE_URL']),
                         ('${WHATSAPP_ENABLED:-false}','/whatsapp-state','8791','http://nocheh-app:8780'))
        # The app and the broker each build the door's adapter; both know the owner's WhatsApp number.
        for name in ('nocheh-app','nocheh-security'):
            self.assertEqual(services[name]['environment']['WHATSAPP_URL'],'http://nocheh-whatsapp:8791')
        self.assertEqual(anchor['environment']['WHATSAPP_OWNER_ID'],'${WHATSAPP_OWNER_ID:-}')
        listed={row['service']:row for row in describe([{'service':'nocheh-whatsapp','state':'running','health':'healthy'}],{})}
        self.assertEqual((listed['nocheh-whatsapp']['expected_state'],listed['nocheh-whatsapp']['state']),('running','running'))
        # make dev runs the watched build in the runtime image, keeping the base service's lockdown and state.
        class Loader(yaml.SafeLoader):pass
        Loader.add_constructor('!reset',lambda loader,node:None)
        development=yaml.load((ROOT/'docker-compose.dev.yml').read_text(),Loader=Loader)['services']['nocheh-whatsapp']
        self.assertEqual(development['command'],['node','tools/development/dev-node-run.mjs','dist/src/whatsapp/main.js'])
        self.assertFalse({'read_only','tmpfs','cap_drop','security_opt','environment'}&set(development))
