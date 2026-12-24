import {existsSync} from 'node:fs';
import {join} from 'node:path';
import type {Settings} from '../config.js';
import {startLoops,type Wake} from '../worker-loops.js';
import {workflowClient} from '../workflows/client.js';
import {publishOutbox,rearmWaiting,retireSupersededSourceWorkflows} from '../workflows/store.js';
import {reviveSchedules} from '../workflows/schedules.js';
import {drainSourceSpool,spoolNews} from './capture.js';
import {requestStrandedSources} from './native-review.js';
import {expireStageTimings} from './stage-timings.js';
import {restoredInactive,storageHeartbeat} from './lifecycle.js';
import type {StorageServices} from './services.js';

/** How many events one look at the outbox publishes. */
const publishBatch=25;

export function startStorageCapture(s:StorageServices,config:Settings,interval=1000) {
  const status:Record<string,string>={arrivals:'starting',capture:'starting',sends:'starting',reconciliation:'starting',guards:'starting',outbox:'starting',heartbeat:'starting',timings:'starting',reminders:'starting',topics:'starting',pinned:'starting',notices:'starting',reads:'starting',workflows:'starting',scans:'starting',cards:'starting',imports:'starting',voices:'starting',machines:'starting',answers:'starting',members:'starting',adds:'starting',failures:'starting',reviews:'starting'};
  let publisher:ReturnType<typeof workflowClient>|undefined,configured=false,staleSourcesReconciled=false,strandedRequested=false,schedulesArmed=false,schedulesRevived=false,reviveLogged=false,lostChecked=0,started=new Date(),timingsExpired=0,sendsExpired=0,remindersChecked=0,topicsChecked=0,statusChecked=0,noticesChecked=0,readsChecked=0,workflowsChecked=0,scansChecked=0,cardsChecked=0,importsChecked=0,voicesChecked=0,machinesChecked=0,answersExpired=0,membersChecked=0,addsChecked=0,failuresChecked=0,reviewsSettled=false,settleTries=0,settleChecked=0;
  const arrived=spoolNews(config.dataDir);
  const jobs:Record<string,(wake:Wake)=>Promise<unknown>>={
    // A new message is taken in, and the work for it published, as soon as it is seen (ADR-0484): this look is four times
    // as frequent as the other stages and reads one folder. Their own intervals stay as the way a missed one is found.
    arrivals:async wake=>{if(await arrived())wake('capture');},
    capture:async wake=>{if(await drainSourceSpool(s.capture,config.dataDir))wake('outbox');},
    // The front doors' send records, in their own stage so an outage here never holds up source capture.
    // The owner's "Keep delivery logs" days expire them, checked hourly.
    sends:async()=>{
      await s.chatSends.drain(config.dataDir);
      // A message Telegram said is gone when Nocheh replied, reacted or edited is hidden, and a reply running for it stops,
      // as the owner's hide does (ADR-0319).
      // A message an edit marked off the record with #OTR is hidden the same way (ADR-0404).
      for(const events of [...await s.retirements.hideGone(),...await s.retirements.hideOffRecord()]){await s.telegram.cancelRetired(events);await s.continuations.cancelRetired(events);}
      if(Date.now()-sendsExpired<3600000)return;sendsExpired=Date.now();await s.chatSends.expire();
    },
    reconciliation:()=>s.capture.reconcile(),
    guards:async()=>{
      await s.guards.reconcile();await s.selections.reconcile();await s.learned.reconcile();
      if(!configured){await s.configuration.configure(config.assistant,config.guardMode);configured=true;}
    },
    outbox:async wake=>{
      if(existsSync(join(config.dataDir,'workflows/inactive'))){status.outbox='inactive';return;}
      if(!staleSourcesReconciled)staleSourcesReconciled=(await retireSupersededSourceWorkflows(s.stores.control))<100;
      if(staleSourcesReconciled&&!strandedRequested)strandedRequested=(await requestStrandedSources(s.stores.control,started))<100;
      // A schedule waits in Inngest until its next run. A full restart can lose that wait, and the schedule would never run
      // again, so each waiting schedule is armed again once at startup, and one whose run is two minutes overdue with no
      // word from Inngest is armed again. A schedule a Run now left with no open run starts again at startup (ADR-0266).
      // A repair that fails never holds up publishing: it is logged once and tried again on the next pass.
      if(!schedulesRevived)try{await reviveSchedules(s.stores.control);schedulesRevived=true;}
      catch(error){if(!reviveLogged)console.error(JSON.stringify({event:'schedule_revive_failed',code:(error as {code?:unknown})?.code}));reviveLogged=true;}
      if(!schedulesArmed)schedulesArmed=(await rearmWaiting(s.stores.control,['schedules'],null))<100;
      if(Date.now()-lostChecked>=60000){lostChecked=Date.now();await rearmWaiting(s.stores.control,['schedules'],'2 minutes');}
      publisher??=workflowClient('pipeline');
      // A full batch that ends with new work leaves more: the next one follows at once. New work always goes first, so one
      // that ends with a repeat found no more. An event the engine accepted but has not received yet is sent again every
      // 30 s, at the stage's own pace, or a long queue in the engine would keep it full.
      let fresh=false;const published=await publishOutbox(s.stores.control,async(event,first)=>{await publisher!.send(event);fresh=first;},publishBatch);
      if(published===publishBatch&&fresh)wake('outbox');
    },
    heartbeat:()=>storageHeartbeat(s.stores,config.service),
    // Stage timings are diagnostics with the same bounded retention as workflow history.
    timings:async()=>{if(Date.now()-timingsExpired<3600000)return;await expireStageTimings(s.stores.control);timingsExpired=Date.now();},
    // Task reminders that are due go to whoever set them (ADR-0265 D9): the owner's to the owner's private chat, a member's to
    // their own private chat; a full batch is followed by the next one at once.
    reminders:async()=>{if(Date.now()-remindersChecked<15000)return;if(await s.tasks.remind()<20)remindersChecked=Date.now();},
    // A tracked topic's stage shows in its Telegram topic name (ADR-0394); no message is sent.
    topics:async()=>{if(Date.now()-topicsChecked<15000)return;topicsChecked=Date.now();await s.tasks.showTopics();},
    // A group's status message (ADR-0396) is sent, edited when its tasks changed, or removed; only where the owner turned it on.
    pinned:async()=>{if(Date.now()-statusChecked<15000)return;statusChecked=Date.now();await s.taskStatus.show();},
    // News of a branch goes to its task's group or topic (ADR-0401), only where the owner turned it on.
    notices:async()=>{if(Date.now()-noticesChecked<5000)return;noticesChecked=Date.now();await s.taskCode.notify();},
    // Auto update (ADR-0395): the messages that wait are read for what they say about their project's tasks, in their own
    // stage, so a slow model never holds up capture; a full batch is followed by the next one at once.
    reads:async()=>{if(Date.now()-readsChecked<3000)return;if(await s.taskReads.run()<5)readsChecked=Date.now();},
    // Each project group's note on how it works is learned from its own messages, one group at a time (ADR-0413).
    workflows:async()=>{if(Date.now()-workflowsChecked<60000)return;workflowsChecked=Date.now();await s.taskReads.learnWorkflows();},
    // A history scan the owner approved reads its next window of past messages (ADR-0414); a done window is followed by the next at once.
    scans:async()=>{if(Date.now()-scansChecked<5000)return;if(!await s.taskReads.scanNext())scansChecked=Date.now();},
    // A change auto update was not sure of goes to the owner's private chat with Apply and Dismiss, and its message says
    // how it ended once answered or replaced (ADR-0416).
    cards:async()=>{if(Date.now()-cardsChecked<5000)return;cardsChecked=Date.now();await s.taskUpdateCards.run();},
    // An import becomes ready once its messages are prepared; the owner hears about it once.
    imports:async()=>{if(Date.now()-importsChecked<30000)return;await s.imports.settle();importsChecked=Date.now();},
    // Voice notes saved before transcription was set up are transcribed a few at a time.
    voices:async()=>{if(Date.now()-voicesChecked<60000)return;voicesChecked=Date.now();await s.voices.transcribe();},
    // A stopped machine job's programs on its machine are ended, and log rows a stopped process left running are closed.
    machines:async()=>{if(Date.now()-machinesChecked<5000)return;machinesChecked=Date.now();await s.machines.cleanupTick();},
    // Answer privately buttons nobody used, taps without /start and answers never delivered expire, checked hourly; the
    // rows stay as the record (ADR-0249).
    answers:async()=>{if(Date.now()-answersExpired<3600000)return;await s.privateAnswers.expire();answersExpired=Date.now();},
    // A member spend or pause notice that did not go is sent again, also when no member job ticks any more that day.
    members:async()=>{if(Date.now()-membersChecked<60000)return;membersChecked=Date.now();await s.jobs.members.retryUnsent();},
    // A failed scheduled run's notice that could not go, such as during an internet outage, goes once it can (ADR-0266).
    failures:async()=>{if(Date.now()-failuresChecked<60000)return;failuresChecked=Date.now();await s.telegramActions.retryScheduleFailures();},
    // Someone added Nocheh to a group or removed it: leave, the card for the owner's own add, and the owner's notes
    // (ADR-0253). A full batch is followed by the next one at once.
    adds:async()=>{if(Date.now()-addsChecked<5000)return;if(await s.chatAdds.settle()<20)addsChecked=Date.now();},
    // Notes reviews closed as uncertain are asked about once more after a start: once a minute until the agent answered
    // for each, at most 30 times, in their own stage so a slow agent never holds up other work (ADR-0344).
    reviews:async()=>{
      if(reviewsSettled||settleTries>=30||Date.now()-settleChecked<60000||existsSync(join(config.dataDir,'workflows/inactive')))return;
      settleChecked=Date.now();settleTries++;reviewsSettled=await s.reviews.settleClosed();
    },
  };
  const stop=startLoops(Object.fromEntries(Object.entries(jobs).map(([stage,run])=>[stage,async(wake:Wake)=>{
    if(restoredInactive(config.dataDir)){status[stage]='inactive';return;}
    status[stage]='working';await run(wake);if(status[stage]==='working')status[stage]='ready';
  }])),interval,stage=>{status[stage]='unavailable';console.error(JSON.stringify({event:'worker_stage_failed',stage}));},{arrivals:interval/4});
  return {stop,status:()=>({...status})};
}
