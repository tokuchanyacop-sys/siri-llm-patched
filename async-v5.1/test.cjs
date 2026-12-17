// Node 22+, offline. node test.cjs
const fs=require("node:fs"), vm=require("node:vm"), assert=require("node:assert/strict");
const path=require("node:path"), {randomBytes}=require("node:crypto");
const source=fs.readFileSync(path.join(__dirname,"SiriLLM.web.js"),"utf8");
const compiled=new vm.Script(source);
const reader=new vm.Script(fs.readFileSync(path.join(__dirname,"SiriLLM.read.js"),"utf8"));
const probe=new vm.Script(fs.readFileSync(path.join(__dirname,"SiriLLM.draw.js"),"utf8"));
let generation=0,interference=0,limit=0,failWrite="";
const settings={Provider:"relay",RelayURL:"https://stub.invalid/v1",RelayModel:"text",
  ImageProvider:"relay",ImageModel:"gpt-image-1"};
const draft="fake-test-credential", prompt="fake-private-input";
const store=new Map([["SiriLLMSettings",JSON.stringify(settings)]]);
const calls=[],logs=[],runs=[];let teardown=false;
let offset=0, upstream, token;
class Clock extends Date { static now(){return Date.now()+offset} }
function run(url,action="",body="",headers={},method="POST") {
  const script=/^\/siri-llm\/api\/(status|part|release)$/.test(url+action)?reader:(url+action==="/siri-llm/api/long"?probe:compiled);
  const sequence=++generation;
  const rec={done:0,called:false};runs.push(rec);
  const stopped=teardown;
  const request={url:"https://panel.invalid"+url+action,method,headers,body};
  function mock(opts,callback) {
    if (!rec.called) assert.equal(rec.done,0);
    rec.called=true;
    calls.push(opts.method||"GET");
    const job=upstream(opts);
    if(job.throws) throw Error("synthetic");
    if(job.ignore || stopped) return;
    setTimeout(()=>{
      if(job.cancel && rec.done) return;
      if(job.fragile && sequence!==generation){interference++;return}
      callback(job.error||null,job.omit?undefined:Object.freeze({status:job.status||200,headers:{}}),job.data);
    },job.delay||0);
  }
  return new Promise((resolve,reject)=>{
    script.runInNewContext({Date:Clock,TextDecoder,TextEncoder,setTimeout:(fn,ms)=>stopped?null:setTimeout(fn,limit===1?(ms===20000?15:150):limit?Math.min(ms,limit):ms),clearTimeout,
      $rocket:{},$request:request,$httpClient:{get:mock,post:mock},
      $persistentStore:{read:k=>store.get(k),write:(v,k)=>{if(v && k===failWrite)return false;store.set(k,v);return true}},
      console:{log:(...a)=>logs.push(a)},$done:r=>{
        rec.done++;
        if (r.response.body.includes('"state":"accepted"')) assert.equal(rec.called,true);
        resolve(r.response)
      },crypto:require("node:crypto").webcrypto});
  });
}
const api=(action,data,auth=token)=>run("/siri-llm/api/",action,JSON.stringify(data),{"X-Siri-Token":auth});
async function entry(){
  const r=await run("/gateway/oauth/banned","","",{},"GET");
  assert.equal(r.status,302);
  token=new URL(r.headers.Location).searchParams.get("t");
  assert.match(token,/^[0-9a-f]{32}$/);
  const page=await run("/siri-llm/?t="+token,"","",{},"GET");
  assert.equal(page.status,200);
  assert.match(page.headers["Content-Security-Policy"],/img-src data: blob:/);
  return page;
}
const newJob=kind=>({kind,id:randomBytes(16).toString("hex"),values:{RelayKey:draft},prompt});
const chat=text=>Buffer.from(JSON.stringify({choices:[{message:{content:text}}]}));
async function check(){
  const page=await entry();
  const data=async(action,job)=>JSON.parse((await api(action,job)).body);
  assert.equal((await data("state",{})).ok,true);
  assert.equal((await data("save",{set:{Timeout:"45"}})).ok,true);
  assert.equal((await data("state",{})).values.Timeout,"45");
  assert.match(page.body,/Async V5.1/);
  assert.equal((await run("/siri-llm/api/status","","",{},"GET")).status,405);
  for(const action of ["test","draw","long","status","part","release"]) {
    assert.equal((await api(action,newJob("test"),"invalid")).status,401);
    assert.equal((await run("/siri-llm/api/",action,"{}",{"X-Siri-Token":token,"Sec-Fetch-Site":"cross-site"})).status,403);
  }
  assert.equal(calls.length,0);
  const policyJob=newJob("test");
  policyJob.values.Policy="fixture-proxy";
  let request;
  upstream=opts=>{request=opts;return {data:chat("ok")}};
  await data("test",policyJob);
  assert.equal(request.headers["X-Surge-Proxy"],"fixture-proxy");
  assert.equal(request["auto-redirect"],false);
  await data("release",policyJob);
  calls.length=0;
  const job=newJob("test");
  upstream=()=>({data:chat("pong "+draft+" "+prompt),delay:30});
  const pending=data("test",job);
  assert.equal((await data("test",job)).state,"running");
  assert.equal((await data("status",newJob("test"))).state,"missing");
  const fast=await pending;
  assert.equal(fast.state,"ready");
  assert.match(fast.result.reply,/pong/);
  assert.equal((await data("state",{})).status.testOk,true);
  assert.equal(calls.length,1);
  assert.equal((await data("test",job)).result.reply,fast.result.reply);
  assert(!JSON.stringify([...store]).includes(draft));
  assert(!JSON.stringify([...store]).includes(prompt));
  await data("release",job);
  assert.equal((await data("test",job)).state,"expired");
  assert.equal(calls.length,1);
  for(const fixture of [{status:503,data:draft},{status:422,data:prompt},{data:""},{data:chat("")},
    {error:"socket hang up "+draft},{data:"<html>bad</html>"},{error:"timeout"}]){
    const j=newJob("test"), before=calls.length;
    upstream=()=>fixture;
    const failure=await data("test",j);
    assert.equal(failure.result.ok,false);
    assert.equal(calls.length,before+1);
    assert(!JSON.stringify(failure).includes(draft));
    await data("release",j);
    assert.equal((await data("status",j)).state,"missing");
  }
  for (const [fixture,reason] of [[{omit:true},"状态码"],[{throws:true},"调用原生"],[{error:"timeout"},"原生回调报告超时"],[{ignore:true},"未见原生 HTTP 回调"]]) {
    const j=newJob("test"),before=calls.length;
    upstream=()=>fixture;
    limit=60;
    const out=await data("test",j);
    limit=0;
    assert(out.result.error.includes(reason));
    assert.equal(calls.length,before+1);
    await data("release",j);
  }
  // Compress only the JS deadline in these fault-injection tests.
  const late=newJob("test");
  upstream=()=>({delay:100,data:chat("late")});
  limit=30;
  const expired=await data("test",late);
  limit=0;
  assert.match(expired.result.error,/未见原生/);
  const next=newJob("test");
  await data("release",late);
  upstream=()=>({data:chat("next")});
  await data("test",next);
  await new Promise(done=>setTimeout(done,120));
  assert.equal((await data("status",next)).result.reply,"next");
  await data("release",next);
  const fragile=newJob("test");
  upstream=()=>({fragile:true,delay:30,data:chat("fragile-ok")});
  limit=90;
  const promise=data("test",fragile);
  await data("status",fragile); // intentionally invalidate this synthetic callback
  assert.match((await promise).result.error,/未见原生/);
  assert.equal(interference,1);
  await data("release",fragile);
  const passive=newJob("test");
  const safe=await data("test",passive);
  assert.equal(safe.result.reply,"fragile-ok");
  assert.equal(interference,1);
  limit=0;
  await data("release",passive);

  const image=fs.readFileSync(path.join(__dirname,"../async-v3/large.json"));
  const task=kind=>({kind,id:newJob(kind).id,protocol:51});
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const receipt=j=>data("status",j);
  const release=async(j,displayed=false)=>{
    const {result:r}=await receipt(j);
    const cut=r?.origin+r?.issued+1;
    return data("release",{...j,displayed,cut,observed:cut+1});
  };
  const open=j=>data("long",j);
  const checkJob=()=>task("check");
  const payment=permit=>({...newJob("draw"),protocol:51,permit,confirm:true,values:{RelayKey:draft,Policy:"fixture-proxy"}});
  const count=calls.length;
  assert.equal((await api("draw",newJob("draw"))).status,404);
  assert.equal((await api("long",{...checkJob(),values:{}})).status,400);
  assert.equal((await api("long",{...checkJob(),prompt})).status,400);
  assert.equal((await open(payment(checkJob().id))).state,"locked");
  assert.equal(calls.length,count);
  limit=1; // accelerated server timers in this unit test only
  async function sample(){
    let external;
    upstream=opts=>{external=opts;return {data:image,delay:20,cancel:true}};
    const j=checkJob(),before=calls.length;
    const pending=open(j);
    assert.equal((await receipt(j)).result.phase,"issued");
    assert.equal((await open(j)).state,"running");
    assert.equal(calls.length,before+1);
    assert.equal((await pending).state,"ready");
    assert.equal(external.url,"https://raw.githubusercontent.com/tokuchanyacop-sys/siri-llm-patched/7f5f599b23d7e6dbb08255a14e9d68d94139f0d5/async-v3/large.json");
    assert.deepEqual(calls.slice(before),["GET"]);
    assert.equal(external.credentials,"omit");
    assert.equal(external["auto-cookie"],false);
    assert.equal(external["auto-redirect"],false);
    assert.equal(JSON.stringify(external.headers),'{"Accept":"application/json"}');
    assert(!external.policy && !external.body && !JSON.stringify(external).includes(j.id));
    const out=await receipt(j);
    assert.equal(out.result.phase,"stored");
    assert(out.result.callback>=out.result.sent && out.result.stored>=out.result.callback);
    assert.equal(out.result.bytes,1402511);
    assert.equal(out.parts,22);
    return j;
  }
  async function unlock(){
    const j=await sample(),parts=[];
    for(let index=0;index<22;index++)parts.push((await data("part",{...j,index})).data);
    assert(parts.join("")===JSON.parse(image).data[0].b64_json);
    assert.equal((await release(j,true)).passed,true);
    assert.equal((await open(j)).state,"expired");
    assert(![...store].some(([k,v])=>k.startsWith("SiriLLM.Async51.check.")&&!k.endsWith(".seen")&&v));
    return j.id;
  }
  const incomplete=await sample();
  assert.equal((await release(incomplete,true)).passed,false);
  assert.equal((await open(payment(incomplete.id))).state,"locked");
  const premature=await sample();
  for(let index=0;index<22;index++)await data("part",{...premature,index});
  assert.equal((await data("release",{...premature,displayed:true,cut:1,observed:2})).passed,false);
  assert.equal((await open(payment(premature.id))).state,"locked");
  const once=await unlock(),job1=payment(once);
  assert.equal((await open({...job1,confirm:false})).state,"locked");
  let request1;
  const initial=calls.length;
  upstream=opts=>{request1=opts;return {delay:35,data:image,cancel:true}};
  const running=open(job1);
  assert.equal((await open(job1)).state,"running");
  assert.equal((await open(payment(once))).state,"busy");
  assert.equal((await running).state,"ready");
  const collected=await receipt(job1);
  assert.equal(collected.result.phase,"stored");
  assert.equal(request1.headers["X-Surge-Proxy"],"fixture-proxy");
  assert.equal(request1.headers.Authorization,"Bearer "+draft);
  assert.equal(request1["auto-redirect"],false);
  assert.equal((await data("part",{...task("draw"),index:0})).state,"missing");
  await release(job1);
  assert.equal((await open(job1)).state,"expired");
  assert.equal((await open(payment(once))).state,"locked");
  assert.deepEqual(calls.slice(initial),["POST"]);
  for(const [what,phase] of [[{status:503,data:draft},"http"],[{error:"network "+prompt},"error"],
      [{ignore:true},"no_callback"],[{throws:true},"sync"],[{data:""},"empty"],[{data:"{}"},"format"]]){
    const j=payment(await unlock()),n=calls.length;
    upstream=()=>what;
    await open(j);
    assert.equal((await receipt(j)).result.phase,phase);
    assert.deepEqual(calls.slice(n),["POST"]);
    await release(j);
  }
  const linked=payment(await unlock()),n=calls.length;
  upstream=opts=>{
    if(opts.method==="POST")return {data:JSON.stringify({data:[{url:"https://image.invalid/png"}]})};
    assert(!opts.headers.Authorization && opts.headers["X-Surge-Proxy"]==="fixture-proxy");
    return {data:Buffer.from(JSON.parse(image).data[0].b64_json,"base64")};
  };
  await open(linked);
  assert.equal((await receipt(linked)).result.phase,"stored");
  assert.deepEqual(calls.slice(n),["POST","GET"]);
  await release(linked);
  const hit=checkJob();
  failWrite="SiriLLM.Async51.check.1";
  upstream=()=>({data:image});
  await open(hit);
  failWrite="";
  assert.equal((await receipt(hit)).result.phase,"storage");
  assert.equal((await release(hit,true)).passed,false);
  assert(!store.get("SiriLLM.Async51.check.0"));
  const pass=await unlock();
  offset+=601000;
  assert.equal((await open(payment(pass))).state,"locked");
  const vanished=checkJob();
  teardown=true;
  const before=calls.length;
  open(vanished);
  teardown=false;
  runs.pop(); // this simulated dead runtime cannot invoke $done
  offset+=48000;
  assert.equal((await receipt(vanished)).result.phase,"issued");
  assert.equal((await release(vanished)).state,"running");
  offset+=73000;
  assert.equal((await receipt(vanished)).state,"missing");
  assert.equal(calls.length,before+1);
  assert(!JSON.stringify([...store]).includes(draft));
  assert(!JSON.stringify([...store]).includes(prompt));
  assert.equal(logs.length,0);
  assert(runs.every(rec=>rec.done===1));
  console.log("PASS auth, state/save, single-submit, errors, chunk reconstruction, cleanup, expiry",calls.length);
}
if(require.main===module) check().catch(e=>{console.error(e);process.exitCode=1});
module.exports={run,entry,calls,chat,setMock(fn){upstream=fn}};
