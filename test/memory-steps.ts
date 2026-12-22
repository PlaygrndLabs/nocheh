import assert from 'node:assert/strict';

/** One failed memory step as the log says it: which count, which step, and the error's class and code. */
export type LoggedStep={count:string;step:string;kind:string;code?:unknown};
/** Runs `work` and gives back the failed memory steps it logged (memoryStepFailed), in order. Each one's place is checked
 *  to be files and lines alone, and no line may hold any of `never`: a reason never holds what the step was reading. */
export async function failedSteps(work:()=>Promise<unknown>,never:readonly string[]=[]):Promise<LoggedStep[]> {
  const lines:string[]=[],warn=console.warn;
  console.warn=(...args:unknown[])=>{if(String(args[0]).includes('"memory_step_failed"'))lines.push(String(args[0]));else warn(...args);};
  try{await work();}finally{console.warn=warn;}
  for(const text of never)assert.ok(!lines.some(line=>line.includes(text)),'a failed step\'s log line holds none of its text');
  return lines.map(line=>{
    const {event,frames,...step}=JSON.parse(line) as LoggedStep&{event:string;frames:string[]};
    assert.equal(event,'memory_step_failed');
    assert.ok(frames.length>0&&frames.every(frame=>/^at [^/]+$/.test(frame)),'a failed step says where it failed');
    return step;
  });
}
