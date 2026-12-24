import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {Settings} from '../config.js';
import type {RuntimeCall} from '../runtime.js';
import {connectWorkflows,pipelineWorkerConcurrency,workflowClient} from '../workflows/client.js';
import {workflowFunctions} from '../workflows/engine.js';
import {observation,type Observation,type WorkflowOperation} from '../workflows/pipeline.js';
import {registerWorker,type WorkflowFamily} from '../workflows/store.js';
import {superviseConnection} from '../workflows/supervisor.js';
import {assertGuardConfiguration,restoredInactive,storageHeartbeat} from './lifecycle.js';
import type {StorageServices} from './services.js';
import {backgroundFamilies,storageWorkflowOperations} from './workflow-operations.js';

/** Hermes starts only once this app is healthy, and nearly every job calls it, if only for the secret check. A job taken up
 * before it listens would be refused, fail and wait 30 s. So at a start a job asks again after `retry` until the agent has
 * answered once. After `limit` jobs run anyway: some need no agent, and an agent that stays down must not hold them. */
export function agentStart(answers:()=>Promise<unknown>,{limit=120000,every=500,retry=3000,log=(line:string)=>console.log(line)}={}):()=>Observation|null {
  const started=Date.now();let open=false;
  void (async()=>{
    for(let waited=false;!open;waited=true) {
      const up=await answers().then(()=>true,()=>false),ms=Date.now()-started;
      open=up||ms>=limit;
      if(!open)await delay(every,undefined,{ref:false});
      else if(waited)log(JSON.stringify({event:up?'agent_ready':'agent_wait_timeout',waited_ms:ms}));
    }
  })();
  return ()=>open?null:observation('waiting','admission',0,Date.now()+retry,'runtime_unavailable');
}

export function startStorageWorkflows(s:StorageServices,config:Settings,call:RuntimeCall) {
  const inactive=()=>restoredInactive(config.dataDir)||existsSync(join(config.dataDir,'workflows/inactive'));
  if(inactive())return {state:()=> 'inactive',close:async()=>{}};
  let stopping=false;
  const agentWait=agentStart(()=>s.agent.status());
  const operations:Partial<Record<WorkflowFamily,WorkflowOperation>>={};
  for(const [family,operation] of Object.entries(storageWorkflowOperations(s,call,()=>stopping)))operations[family as WorkflowFamily]=async(...args)=>{
    if(stopping||inactive())return observation('waiting','admission',0,Date.now()+30000,'owner_paused');
    const wait=agentWait();if(wait)return wait;
    await assertGuardConfiguration(s.guards,config.guardMode);await s.configuration.assert(config.assistant);return operation(...args);
  };
  const service=superviseConnection(async()=>{
    const client=workflowClient('pipeline');
    return connectWorkflows('pipeline',client,workflowFunctions(client,s.stores.control,operations,backgroundFamilies(Object.keys(operations) as WorkflowFamily[])),
      undefined,pipelineWorkerConcurrency);
  },async()=>{
    await registerWorker(s.stores.control,'pipeline',Object.keys(operations) as WorkflowFamily[]);
    await storageHeartbeat(s.stores,'workflow-pipeline');
  });
  return {state:service.state,async close(){stopping=true;await service.close();}};
}
