// Node 22+, offline. node test.cjs
const fs=require("node:fs"), vm=require("node:vm"), assert=require("node:assert/strict");
const path=require("node:path"), {randomBytes}=require("node:crypto"), zlib=require("node:zlib");
const source=fs.readFileSync(path.join(__dirname,"SiriLLM.web.js"),"utf8");
const compiled=new vm.Script(source);
const reader=new vm.Script(fs.readFileSync(path.join(__dirname,"SiriLLM.read.js"),"utf8"));
let generation=0,interference=0,limit=0,failWrite="";
const settings={Provider:"relay",RelayURL:"https://stub.invalid/v1",RelayModel:"text",
  ImageProvider:"relay",ImageModel:"gpt-image-1"};
const draft="fake-test-credential", prompt="fake-private-input";
const store=new Map([["SiriLLMSettings",JSON.stringify(settings)]]);
const calls=[],logs=[],runs=[];let teardown=false;
let offset=0, upstream, token;
class Clock extends Date { static now(){return Date.now()+offset} }
function run(url,action="",body="",headers={},method="POST") {
  const script=/^\/siri-llm\/api\/(status|part|release)$/.test(url+action)?reader:compiled;
  const sequence=++generation;
  const rec={done:0,called:false};runs.push(rec);
  const stopped=teardown;
  const request={url:"https://panel.invalid"+url+action,method,headers,body};
  function mock(opts,callback) {
    if (!rec.called) assert.equal(rec.done,0);
    rec.called=true;
    calls.push(opts.method);
    const job=upstream(opts);
    if(job.throws) throw Error("synthetic");
    if(job.ignore || stopped) return;
    setTimeout(()=>{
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
function png(){
  const int=n=>{let b=Buffer.alloc(4); b.writeUInt32BE(n);return b};
  function chunk(name,data){
    const payload=Buffer.concat([Buffer.from(name),data]);
    return Buffer.concat([int(data.length),payload,int(zlib.crc32(payload))]);
  }
  const rows=Array.from({length:600},()=>Buffer.concat([Buffer.of(0),randomBytes(800*3)]));
  return Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),
    chunk("IHDR",Buffer.concat([int(800),int(600),Buffer.of(8,2,0,0,0)])),
    chunk("IDAT",zlib.deflateSync(Buffer.concat(rows))),chunk("IEND",Buffer.alloc(0))]);
}
const image=png();
const newJob=kind=>({kind,id:randomBytes(16).toString("hex"),values:{RelayKey:draft},prompt});
const chat=text=>Buffer.from(JSON.stringify({choices:[{message:{content:text}}]}));
async function check(){
  const page=await entry();
  const data=async(action,job)=>JSON.parse((await api(action,job)).body);
  assert.equal((await data("state",{})).ok,true);
  assert.equal((await data("save",{set:{Timeout:"45"}})).ok,true);
  assert.equal((await data("state",{})).values.Timeout,"45");
  assert.match(page.body,/Async V3/);
  assert.equal((await run("/siri-llm/api/status","","",{},"GET")).status,405);
  for(const action of ["test","draw","small","large","status","part","release"]) {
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
  const b64=image.toString("base64");

  async function ready(j) {
    for (let i=0;i<40;i++) {
      await new Promise(resolve=>setTimeout(resolve,10));
      const r=await data("status",j);
      if (r.state==="ready") return r;
    }
    throw Error("No committed receipt");
  }
  // Check that the first native request precedes the one and only early response.
  const drawing=newJob("draw"),startCount=calls.length;
  upstream=()=>({delay:40,data:JSON.stringify({data:[{b64_json:b64}]})});
  const first=await data("draw",drawing);
  assert.equal(first.state,"accepted");
  assert(JSON.stringify(first).length<128);
  assert.equal((await data("draw",drawing)).state,"running");
  assert.equal((await data("test",newJob("test"))).state,"busy");
  assert.equal(calls.length,startCount+1);
  const collected=await ready(drawing);
  assert.equal(collected.result.calls[0].afterAck,true);
  assert.equal(collected.result.calls[0].status,200);
  await data("release",drawing);
  assert.equal((await data("draw",drawing)).state,"expired");
  assert.equal(calls.length,startCount+1);
  for (const fixture of [{ignore:true},{error:"secret "+draft},{data:"{}"},{status:503,data:"error"},{delay:65,data:"late"}]) {
    upstream=()=>fixture;
    const j=newJob("draw"),before=calls.length;
    limit=35;
    assert.equal((await data("draw",j)).state,"accepted");
    limit=0;
    const result=(await ready(j)).result;
    assert.equal(result.ok,false);
    assert(!result.error.includes(draft));
    if (fixture.ignore||fixture.delay) assert.match(result.error,/未见原生/);
    await data("release",j);
    assert.equal(calls.length,before+1);
  }
  for (const kind of ["small","large"]) {
    const j={kind,id:newJob(kind).id};
    const before=calls.length;
    let options;
    upstream=opts=>{
      options=opts;
      return {data:fs.readFileSync(path.join(__dirname,kind+".json"))};
    };
    assert.equal((await data(kind,{...j,values:{RelayKey:draft}})).state,"invalid");
    assert.equal(calls.length,before);
    assert.equal((await data(kind,j)).state,"accepted");
    const result=await ready(j);
    assert.equal(result.result.ok,true);
    assert.equal(result.result.calls[0].afterAck,true);
    assert.equal(result.result.size,kind==="small"?1814:1051861);
    assert.equal(calls.length,before+1);
    assert.equal(options.method,"GET");
    assert.equal(options.url,"https://raw.githubusercontent.com/tokuchanyacop-sys/siri-llm-patched/7f5f599b23d7e6dbb08255a14e9d68d94139f0d5/async-v3/"+kind+".json");
    assert.equal(options.credentials,"omit");
    assert.equal(options["auto-cookie"],false);
    assert.equal(options["auto-redirect"],false);
    assert.equal(JSON.stringify(options.headers),'{"Accept":"application/json"}');
    assert(!options.body && !options.policy);
    assert(!JSON.stringify(options).includes(j.id));
    assert.equal((await data("part",{...j,index:0})).state,"part");
    assert.equal((await data("part",{...j,id:newJob(kind).id,index:0})).state,"missing");
    await data("release",j);
    assert.equal((await data("status",j)).state,"missing");
  }
  // Simulate the entire runtime being torn down on $done, including all timers.
  const stopped={kind:"small",id:newJob("small").id};
  teardown=true;
  upstream=()=>({delay:2,data:"{}"});
  assert.equal((await data("small",stopped)).state,"accepted");
  teardown=false;
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal((await data("status",stopped)).phase,"原生调用已发起");
  assert.equal((await data("release",stopped)).state,"running");
  offset+=15000;
  assert.equal((await data("release",stopped)).state,"released");
  assert.equal((await data("status",stopped)).state,"missing");

  const full=newJob("draw");
  upstream=()=>({data:JSON.stringify({data:[{b64_json:b64}]})});
  failWrite="SiriLLM.Async3.draw.1";
  await data("draw",full);
  const failed=await ready(full);
  failWrite="";
  assert.match(failed.result.error,/存储失败/);
  assert.equal(failed.result.calls[0].status,200);
  assert(!store.get("SiriLLM.Async3.draw.0"));
  await data("release",full);
  for(const obj of [{data:[{b64_json:b64}]},{images:[{b64}]},
    {candidates:[{content:{parts:[{inlineData:{data:b64}}]}}]},
    {data:[{url:"https://images.invalid/demo.png?sig=private"}]}]){
    const j=newJob("draw"),before=calls.length;
    upstream=opts=>{
      if(opts.method==="POST")return {data:Buffer.from(JSON.stringify(obj))};
      assert(!JSON.stringify(opts.headers).includes(draft));
      return {data:image.buffer.slice(image.byteOffset,image.byteOffset+image.byteLength)};
    };
    assert.equal((await data("draw",j)).state,"accepted");
    const got=await ready(j);
    assert.equal(got.result.ok,true,JSON.stringify(got));
    assert.equal(got.result.size,image.length);
    assert(JSON.stringify(got).length<1024);
    assert.equal((await data("part",{...j,index:got.parts})).state,"missing");
    const pieces=[];
    for(let index=0;index<got.parts;index++) {
      const p=await data("part",{...j,index});
      assert.equal(p.index,index);
      pieces.push(Buffer.from(p.data,"base64"));
    }
    assert(Buffer.concat(pieces).equals(image));
    assert.deepEqual(calls.slice(before),obj.data?.[0].url?["POST","GET"]:["POST"]);
    if(obj.candidates) offset+=181000;
    else await data("release",j);
    assert.equal((await data("status",j)).state,"missing");
    assert(![...store].some(([k,v])=>k.startsWith("SiriLLM.Async3.draw.")&&!k.endsWith(".seen")&&v));
  }
  assert(!JSON.stringify([...store]).includes(draft));
  assert(!JSON.stringify([...store]).includes(prompt));
  assert.equal(logs.length,0);
  assert(runs.every(rec=>rec.done===1));
  console.log("PASS auth, state/save, single-submit, errors, chunk reconstruction, cleanup, expiry",image.length,calls.length);
}
if(require.main===module) check().catch(e=>{console.error(e);process.exitCode=1});
module.exports={run,entry,calls,image,chat,setMock(fn){upstream=fn}};
