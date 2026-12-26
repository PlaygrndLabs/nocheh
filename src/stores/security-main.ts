import {settings} from '../config.js';
import {hermesAdapter} from '../hermes-adapter.js';
import {telegramAdapter} from '../frontdoor/telegram.js';
import {whatsappAdapter} from '../frontdoor/whatsapp.js';
import {frontDoors} from '../frontdoor/doors.js';
import {memoryEngine} from '../memory/engines.js';
import {combinedAdapter,runtimeCall} from '../runtime.js';
import {agentWithPrompts,withPrompts} from '../prompts.js';
import {agent} from '../agent/agents.js';
import {ownerNames} from './entities.js';
import {brokerServer} from '../security/broker.js';
import {runtimeStores} from './runtime-pools.js';
import {schemaReady} from './dev-schema.js';
import {storageServices} from './services.js';
import {storageGuardService} from './guard-service.js';
import {servedPolicy,startChatDirectory} from './chats.js';
import {assertStorageActive,assertGuardConfiguration,restoredInactive,storageHealth,storageHeartbeat} from './lifecycle.js';
import {attachVault} from '../vault.js';

const config=settings(),stores=runtimeStores(),call=withPrompts(runtimeCall(combinedAdapter(frontDoors({telegram:telegramAdapter({url:config.telegramUrl,token:config.token}),whatsapp:whatsappAdapter({url:config.whatsappUrl,token:config.token})}),hermesAdapter({url:config.hermesUrl,token:config.agentKey}))),stores.control);
// In development nothing reads before the store setup of this build has finished (dev-schema.ts).
await schemaReady(stores.control);
// Placeholders the broker names in model requests are kept in the derived store (ADR-0518).
attachVault(stores.derived);
const services=storageServices(stores,{dataDir:config.dataDir,detectorVersion:config.detectorVersion,serviceToken:config.token,
  policy:servedPolicy(()=>config.assistant),runtime:call,agent:agentWithPrompts(agent(config),stores.control,()=>ownerNames(stores.control,config.assistant)),memoryEngine:memoryEngine(config)});
// The security service reads chats as the app records them (ADR-0252); a newer guard epoch reloads them.
await startChatDirectory(stores.control,()=>config.assistant);
const server=brokerServer({pool:stores.control,storage:services.turns,token:config.token,agentKey:config.agentKey,model:process.env.NOCHEH_MODEL??'claude-sonnet-5-5',backupModel:process.env.NOCHEH_BACKUP_MODEL??'',
  archive:process.env.ARCHIVE_URL??'http://nocheh-app:8780',hermes:config.hermesUrl,prepare:storageGuardService(services),
  assertActive:()=>assertStorageActive(config.dataDir),assertReady:async()=>{await assertGuardConfiguration(services.guards,config.guardMode);await services.configuration.assert(config.assistant);},health:()=>storageHealth(stores)});
const timer=setInterval(()=>{if(!restoredInactive(config.dataDir))void storageHeartbeat(stores,'nocheh-security').catch(()=>{});},5000);timer.unref();
server.listen(8786,'0.0.0.0');
let stopping=false;
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{
  if(stopping)return;stopping=true;clearInterval(timer);
  server.close(()=>{void stores.close().catch(()=>{process.exitCode=1;});});
});
