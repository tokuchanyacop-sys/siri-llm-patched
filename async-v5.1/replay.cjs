// Deterministic offline replay of the exact V5 scripts. All timers, HTTP and storage are local fakes.
const vm=require("node:vm"),fs=require("node:fs"),path=require("node:path");
const assert=require("node:assert/strict"),{randomBytes}=require("node:crypto");
const base=path.join(__dirname,"../async-v5");
const picture=fs.readFileSync(path.join(base,"../async-v3/large.json"));
const load=(name,dir=base)=>new vm.Script(fs.readFileSync(path.join(dir,"SiriLLM."+name+".js"),"utf8"));
const old=load("draw"),reader=load("read"),previous=load("read",path.join(base,"../async-v4"));
const stub="https://panel.invalid/siri-llm/api/";
function host(options={}) {
  const origin=1_800_000_000_000;
  let now=0, calls=0, cb, done=0, lost=false;
  const timers=[],id=randomBytes(16).toString("hex"),token=randomBytes(16).toString("hex");
  const store=new Map([["SiriLLMPanelToken",JSON.stringify({token,t:origin})]]);
  class Clock extends Date { static now(){return origin+now;} }
  const env={
    Date:Clock, TextDecoder, TextEncoder, console:{log(){throw Error("unexpected logging")}},
    $persistentStore:{
      read:key=>store.get(key),
      write:(value,key)=>{
        if (options.failIssued && value.includes('"phase":"issued"')){lost=true;return false}
        store.set(key,value);return true;
      }
    },
    $rocket:{},$httpClient:Object.freeze({get:(opts,f)=>{calls++;cb=f}}),
    setTimeout:(fn,ms)=>{const t={fn,ms};timers.push(t);return t},
    clearTimeout:t=>{if(t)t.cancel=true}
  };
  if (options.noClient) delete env.$httpClient;
  if (options.noTimer) delete env.setTimeout;
  if (options.noDecoder) delete env.TextDecoder;
  if (options.noClear) delete env.clearTimeout;
  const run=(script,action)=>{
    let result;
    const body={id,kind:"check",...options.extra};
    script.runInNewContext({...env,$request:{url:stub+action,method:"POST",body:JSON.stringify(body),
      headers:{"X-Siri-Token":token,"Sec-Fetch-Site":"same-origin"}},
      $done:r=>{if(action==="long")done++;result=JSON.parse(r.response.body)}});
    return result;
  };
  run(options.script||old,"long");
  return {
    at(t){now=t},
    fire(ms){const timer=timers.find(t=>t.ms===ms);if(!timer.cancel)timer.fn()},
    receive(){cb(null,Object.freeze({status:200,headers:Object.freeze({})}),picture)},
    status:(script=reader)=>run(script,"status"),
    release:(script=reader)=>run(script,"release"),
    keys:()=>[...store.keys()],
    phase(){return this.status()?.result?.phase},
    info(){return {calls,done,lost,timers:timers.map(t=>t.ms)}}
  };
}
for (const order of [[20000,44000],[44000,20000]]) {
  const h=host();
  assert.equal(h.phase(),"delay");
  h.at(12800); // browser loss, no $done and no status polling
  h.at(47005);
  for(const t of order)h.fire(t);
  assert.equal(h.phase(),"not_sent");
  assert.equal(h.status().result.sent,undefined);
  assert.equal(h.info().calls,0);
  assert.equal(h.info().done,1);
  assert.equal(h.status().result.ms,47005);
  console.log("V5 queued timers",order,h.status().result,"native GETs",h.info().calls);
}
{
  const h=host();
  h.at(47000);assert.equal(h.phase(),"delay");
  h.fire(20000);assert.equal(h.phase(),"not_sent");
  assert.equal(h.status(previous).state,"invalid");
  h.at(227000);assert.equal(h.status().state,"missing");
}
{
  const h=host({noClear:true,noDecoder:true});
  h.at(20000);h.fire(20000);assert.equal(h.phase(),"issued");
  h.at(22100);h.receive();assert.equal(h.phase(),"stored");
  h.at(47000);h.fire(44000);assert.equal(h.phase(),"stored");
  assert.equal(h.info().done,1);
}
{
  const h=host();
  h.at(20000);h.fire(20000);
  h.at(44000);h.fire(44000);assert.equal(h.phase(),"no_callback");
  h.at(47000);h.receive();assert.equal(h.phase(),"no_callback");
  assert.equal(h.status().result.sent,20000);
}
{
  const h=host({failIssued:true});
  h.at(20000);h.fire(20000);
  assert(h.info().lost);assert.equal(h.info().calls,1);
  assert.equal(h.phase(),"storage");
}
{
  const h=host({noClient:true});h.at(20000);h.fire(20000);
  assert.equal(h.phase(),"sync");
  assert.equal(host({noTimer:true}).phase(),"timer_error");
  const still=host();still.at(120000);assert.equal(still.status().state,"missing");
}
console.log("PASS V5 read-before-write, TTL, mixed versions, frozen callback, missing globals, lost checkpoint and late response");
module.exports={host,load};

{
  // V5's reader can delete a still-running overdue job while its timers are paused.
  const h=host();h.at(47000);assert.equal(h.phase(),"delay");
  assert.equal(h.release().state,"released");
  h.fire(20000);
  assert.equal(h.status().state,"missing");
}
const draw51=load("draw",__dirname),read51=load("read",__dirname);
function fresh(opts={}){return host({script:draw51,extra:{protocol:51},...opts});}
{
  const h=fresh();
  assert.equal(h.status(read51).result.phase,"issued");
  assert.deepEqual(h.info().timers,[24000]);
  assert.equal(h.info().calls,1);
  h.at(47000);
  assert.equal(h.release(read51).state,"running");
  h.fire(24000);
  assert.equal(h.status(read51).result.phase,"no_callback");
  assert.equal(h.status(read51).result.deadlineFired,47000);
  assert.equal(h.info().calls,1);
  assert.equal(h.release(read51).state,"released");
}
{
  const h=fresh({noClear:true,noDecoder:true});
  h.at(2800);h.receive();
  assert.equal(h.status(read51).result.phase,"stored");
  h.at(47000);h.fire(24000);
  assert.equal(h.status(read51).result.phase,"stored");
  assert.equal(h.status().state,"missing");
  assert.equal(h.info().done,1);
  assert.equal(h.info().calls,1);
}
{
  const h=fresh({noClient:true});assert.equal(h.status(read51).result.phase,"sync");
  const t=fresh({noTimer:true});assert.equal(t.status(read51).result.phase,"timer_error");
  assert.equal(t.info().calls,0);
  assert.equal(host({extra:{protocol:51}}).info().calls,0);
  assert.equal(host({script:draw51}).info().calls,0);
  assert.equal(host().status(read51).state,"invalid");
}
console.log("PASS V5.1 immediate native launch, isolated state, expiry-safe read, mixed version rejection and deferred timer");
