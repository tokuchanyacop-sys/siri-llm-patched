// Node 22+, offline. node test.cjs
const fs=require("node:fs"), vm=require("node:vm"), assert=require("node:assert/strict");
const path=require("node:path"), {randomBytes}=require("node:crypto"), zlib=require("node:zlib");
const source=fs.readFileSync(path.join(__dirname,"SiriLLM.web.js"),"utf8");
const compiled=new vm.Script(source);
const settings={Provider:"relay",RelayURL:"https://stub.invalid/v1",RelayModel:"text",
  ImageProvider:"relay",ImageModel:"gpt-image-1"};
const draft="fake-test-credential", prompt="fake-private-input";
const store=new Map([["SiriLLMSettings",JSON.stringify(settings)]]);
const calls=[],logs=[];
let offset=0, upstream, token;
class Clock extends Date { static now(){return Date.now()+offset} }
function run(url,action="",body="",headers={},method="POST") {
  const request={url:"https://panel.invalid"+url+action,method,headers,body};
  function mock(opts,callback) {
    calls.push(opts.method);
    const job=upstream(opts);
    setTimeout(()=>callback(job.error||null,{status:job.status||200,headers:{}},job.data),job.delay||0);
  }
  return new Promise((resolve,reject)=>{
    compiled.runInNewContext({Date:Clock,TextDecoder,TextEncoder,setTimeout,clearTimeout,
      $rocket:{},$request:request,$httpClient:{get:mock,post:mock},
      $persistentStore:{read:k=>store.get(k),write:(v,k)=>{store.set(k,v);return true}},
      console:{log:(...a)=>logs.push(a)},$done:r=>resolve(r.response),crypto:require("node:crypto").webcrypto});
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
  for(const action of ["test","draw","status","part","release"]) {
    assert.equal((await api(action,newJob("test"),"invalid")).status,401);
    assert.equal((await run("/siri-llm/api/",action,"{}",{"X-Siri-Token":token,"Sec-Fetch-Site":"cross-site"})).status,403);
  }
  assert.equal(calls.length,0);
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
  const b64=image.toString("base64");
  for(const obj of [{data:[{b64_json:b64}]},{images:[{b64}]},
    {candidates:[{content:{parts:[{inlineData:{data:b64}}]}}]},
    {data:[{url:"https://images.invalid/demo.png?sig=private"}]}]){
    const j=newJob("draw"),before=calls.length;
    upstream=opts=>{
      if(opts.method==="POST")return {data:Buffer.from(JSON.stringify(obj))};
      assert(!JSON.stringify(opts.headers).includes(draft));
      return {data:image.buffer.slice(image.byteOffset,image.byteOffset+image.byteLength)};
    };
    const got=await data("draw",j);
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
    assert(![...store].some(([k,v])=>k.startsWith("SiriLLM.Async1.draw.")&&!k.endsWith(".seen")&&v));
  }
  assert(!JSON.stringify([...store]).includes(draft));
  assert(!JSON.stringify([...store]).includes(prompt));
  assert.equal(logs.length,0);
  console.log("PASS auth, state/save, single-submit, errors, chunk reconstruction, cleanup, expiry",image.length,calls.length);
}
if(require.main===module) check().catch(e=>{console.error(e);process.exitCode=1});
module.exports={run,entry,calls,image,chat,setMock(fn){upstream=fn}};
