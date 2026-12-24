/** Runs another stage now, or once more right after the run it is in: what a stage just brought does not wait for the next tick. */
export type Wake=(stage:string)=>void;
/** Each stage progresses independently, but never overlaps another run of itself. A stage named in `often` has its own interval. */
export function startLoops(jobs:Record<string,(wake:Wake)=>Promise<unknown>>,interval=1000,
  failure:(stage:string)=>void=stage=>console.error(JSON.stringify({event:'worker_stage_failed',stage})),often:Record<string,number>={}):()=>Promise<void> {
  let stopped=false;
  const active=new Map<string,Promise<void>>(),again=new Set<string>();
  const run=(stage:string)=>{
    if (stopped || active.has(stage)) return;
    const promise=Promise.resolve().then(()=>jobs[stage]!(wake)).then(()=>{},()=>failure(stage))
      .finally(()=>{active.delete(stage);if(again.delete(stage))run(stage);});
    active.set(stage,promise);
  };
  const wake:Wake=stage=>{if(active.has(stage))again.add(stage);else run(stage);};
  const timers=Object.keys(jobs).map(stage=>{run(stage);return setInterval(()=>run(stage),often[stage]??interval);});
  return async()=>{stopped=true;for(const timer of timers)clearInterval(timer);await Promise.all(active.values());};
}
