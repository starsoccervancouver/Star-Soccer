/* One shared queue per coordinator keeps roster reads and projections below 5 requests/sec. */
export function createAirtableTransport({fetchFn=fetch,intervalMs=250,maxReadRetries=2,maxRetryWaitMs=5000,overlapReads=false,sleep=ms=>new Promise(r=>setTimeout(r,ms)),clock=()=>Date.now()}={}){
 let last=-Infinity,cooldown=0,nextLane=0,startQueue=Promise.resolve();
 const lanes=Array(overlapReads?3:1).fill(Promise.resolve());
 function waitForStart(signal){
  const turn=startQueue.then(async()=>{
   let deadline;
   do{
    deadline=Math.max(last+intervalMs,cooldown);
    signal?.throwIfAborted();const pause=deadline-clock();if(pause>0)await sleep(pause);
   }while(cooldown>deadline);
   signal?.throwIfAborted();last=clock();
  });
  startQueue=turn.catch(()=>{});
  return turn;
 }
 async function request(url,options,readonly){
  let waited=0;
  for(let attempt=0;;attempt++){
   await waitForStart(options.signal);
   let response,failure;try{response=await fetchFn(url,options);}catch(error){failure=error;}
   const retry=readonly&&attempt<maxReadRetries&&!options.signal?.aborted&&(failure||[429,500,502,503,504].includes(response?.status));
   if(!retry){if(failure)throw failure;return response;}
   const hint=response?.headers?.get('retry-after'),seconds=hint&&/^\d+(?:\.\d+)?$/.test(hint)?Number(hint)*1000:NaN,date=hint?Date.parse(hint):NaN;
   const requested=Number.isFinite(seconds)?seconds:Number.isFinite(date)?Math.max(0,date-clock()):0,delay=Math.max(500*2**attempt,requested);
   // A long Retry-After is returned to the caller instead of sleeping past our budget.
   if(waited+delay>maxRetryWaitMs){if(failure)throw failure;return response;}
   if(overlapReads)cooldown=Math.max(cooldown,clock()+delay);
   await response?.body?.cancel();waited+=delay;await sleep(delay);
  }
 }
 return (url,options={})=>{
  const readonly=(options.method||'GET').toUpperCase()==='GET';
  // Only independent reads may overlap. A write waits for prior reads and bars later ones.
  const lane=nextLane++%lanes.length;
  const ready=readonly?lanes[lane]:Promise.all(lanes);
  const task=ready.then(()=>request(url,options,readonly)),finished=task.then(()=>{},()=>{});
  if(readonly)lanes[lane]=finished;else lanes.fill(finished);
  return task;
 };
}
