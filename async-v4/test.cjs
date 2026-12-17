// Node 22+, offline. node test.cjs
const fs=require("node:fs"), vm=require("node:vm"), assert=require("node:assert/strict");
const path=require("node:path"), {randomBytes}=require("node:crypto");
const source=fs.readFileSync(path.join(__dirname,"SiriLLM.web.js"),"utf8");
const compiled=new vm.Script(source);
const reader=new vm.Script(fs.readFileSync(path.join(__dirname,"SiriLLM.read.js"),"utf8"));
const probe=new vm.Script(fs.readFileSync(path.join(__dirname,"SiriLLM.probe.js"),"utf8"));
let generation=0,interference=0,limit=0,failWrite="";
const settings={Provider:"relay",RelayURL:"https://stub.invalid/v1",RelayModel:"text",
  ImageProvider:"relay",ImageModel:"gpt-image-1"};
const draft="fake-test-credential", prompt="fake-private-input";
const store=new Map([["SiriLLMSettings",JSON.stringify(settings)]]);
const calls=[],logs=[],runs=[];let teardown=false;
let offset=0, upstream, token;
class Clock extends Date { static now(){return Date.now()+offset} }
function run(url,action="",body="",headers={},method="POST") {
  const script=/^\/siri-llm\/api\/(status|part|release)$/.test(url+action)?reader:(url+action==="/siri-llm/api/probe"?probe:compiled);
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
    script.runInNewContext({Date:Clock,TextDecoder,TextEncoder,setTimeout:(fn,ms)=>stopped?null:setTimeout(fn,limit?Math.min(ms,limit):ms),clearTimeout,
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
  assert.match(page.body,/Async V4/);
  assert.equal((await run("/siri-llm/api/status","","",{},"GET")).status,405);
  for(const action of ["test","draw","probe","status","part","release"]) {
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

  const sample=name=>fs.readFileSync(path.join(__dirname,"../async-v3",name+".json"));
  const task=kind=>({kind,id:newJob(kind).id});
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const receipt=j=>data("status",j);
  assert.equal((await api("draw",newJob("draw"))).status,404);
  assert.equal((await api("probe",{...task("hold"),prompt})).status,400);
  assert.equal((await api("probe",{...task("hold"),url:"https://fake.invalid/"})).status,400);
  const req=[];
  upstream=opts=>{req.push(opts);return {data:sample("small"),delay:20,cancel:true}};
  const a=task("hold"),b=task("early");
  const awaiting=data("probe",a);
  assert.equal((await data("probe",a)).state,"running");
  assert.equal((await receipt(b)).state,"missing");
  assert.equal((await awaiting).state,"ready");
  const main=await receipt(a);
  assert.equal(main.result.phase,"ok");
  assert.equal(main.result.after,false);
  assert.equal(main.result.bytes,2447);
  assert.equal((await data("release",a)).state,"released");
  assert.equal((await data("probe",a)).state,"expired");
  limit=70;
  assert.equal((await data("probe",b)).state,"accepted");
  assert.equal((await data("release",b)).state,"running");
  await pause(90);
  assert.equal((await receipt(b)).result.phase,"no_callback");
  assert.equal((await receipt(b)).result.callback,undefined);
  assert.equal(req.length,2);
  assert.equal(JSON.stringify(req[0]),JSON.stringify(req[1]));
  assert.equal(JSON.stringify(req[0].headers),'{"Accept":"application/json"}');
  assert.equal(req[0]["auto-cookie"],false);
  assert.equal(req[0]["auto-redirect"],false);
  assert.equal(req[0].credentials,"omit");
  assert(!req[0].policy && !req[0].body);
  assert.equal(req[0].url,"https://raw.githubusercontent.com/tokuchanyacop-sys/siri-llm-patched/7f5f599b23d7e6dbb08255a14e9d68d94139f0d5/async-v3/small.json");
  await data("release",b);
  // If the entire runtime disappears, only the issued checkpoint remains.
  teardown=true;
  const vanished=task("early");
  assert.equal((await data("probe",vanished)).state,"accepted");
  teardown=false;
  offset+=15000;
  assert.equal((await receipt(vanished)).result.phase,"returned");
  assert.equal((await data("release",vanished)).state,"released");
  upstream=()=>({data:sample("small"),delay:5});
  const early=task("early");
  assert.equal((await data("probe",early)).state,"accepted");
  await pause(30);
  assert.equal((await receipt(early)).result.after,true);
  assert.equal((await receipt(early)).result.phase,"ok");
  await data("release",early);
  for(const [fixture,phase,category] of [
    [{throws:true},"sync","other"],[{ignore:true},"no_callback"],
    [{error:"network unreachable "+draft},"error","network"],
    [{error:"DNS "+prompt},"error","dns"],[{error:"cancelled"},"error","cancel"],
    [{error:"timed out"},"error","timeout"],[{omit:true},"malformed"],
    [{status:403,data:"private"},"http"],[{data:"{}"},"length"],
    [{data:"X".repeat(2446)},"format"],[{delay:120,data:sample("small")},"no_callback"]
  ]) {
    const j=task("hold"),before=calls.length;
    upstream=()=>fixture;
    assert.equal((await data("probe",j)).state,"ready");
    const out=await receipt(j);
    assert.equal(out.result.phase,phase);
    if(category) assert.equal(out.result.category,category);
    assert(!JSON.stringify(out).includes(draft));
    assert(!JSON.stringify(out).includes(prompt));
    assert.equal(calls.length,before+1);
    await data("release",j);
  }
  limit=0;
  const simple=task("simple");
  let minimal;
  upstream=opts=>{minimal=opts;return {data:sample("small").toString()}};
  await data("probe",simple);
  assert.equal(minimal.headers,undefined);
  assert.equal(minimal.url,req[0].url);
  assert.equal((await receipt(simple)).result.phase,"ok");
  await data("release",simple);
  const big=task("large"),payload=sample("large");
  upstream=()=>({data:payload});
  await data("probe",big);
  const collected=await receipt(big);
  assert.equal(collected.result.bytes,1402511);
  assert.equal(collected.parts,22);
  const parts=[];
  for(let index=0;index<collected.parts;index++)parts.push((await data("part",{...big,index})).data);
  assert.equal(parts.join("")===JSON.parse(payload).data[0].b64_json,true);
  assert.equal((await data("part",{...task("large"),index:0})).state,"missing");
  await data("release",big);
  assert(![...store].some(([k,v])=>k.startsWith("SiriLLM.Async4.large.")&&!k.endsWith(".seen")&&v));
  const gone=task("large");
  await data("probe",gone);
  offset+=181000;
  assert.equal((await receipt(gone)).state,"missing");
  await pause(90);
  assert.equal((await receipt(a)).state,"missing");
  assert(!JSON.stringify([...store]).includes(draft));
  assert(!JSON.stringify([...store]).includes(prompt));
  assert.equal(logs.length,0);
  assert(runs.every(rec=>rec.done===1));
  console.log("PASS auth, state/save, single-submit, errors, chunk reconstruction, cleanup, expiry",calls.length);
}
if(require.main===module) check().catch(e=>{console.error(e);process.exitCode=1});
module.exports={run,entry,calls,chat,setMock(fn){upstream=fn}};
