// Siri panel V5.1 local routes. No provider configuration, model calls or prompts.
(function(){
"use strict";
function send(status,payload) {
  $done({response:{status,headers:{"Content-Type":"application/json; charset=utf-8",
    "Cache-Control":"no-store","X-Content-Type-Options":"nosniff"},body:JSON.stringify(payload)}});
}
function header(key) {
  return Object.entries($request.headers||{}).find(([name])=>name.toLowerCase()===key)?.[1];
}
function allowed(){
  const session=jobGet("SiriLLMPanelToken"),token=header("x-siri-token"),now=Date.now();
  if (typeof token!=="string" || !/^[a-f0-9]{32}$/.test(token) || typeof session?.token!=="string" ||
      session.token.length!==token.length || !Number.isFinite(session.t) || now<session.t || now-session.t>=7200000)
    return false;
  let diff=0;
  for (let j=0;j<token.length;j++) diff|=token.charCodeAt(j)^session.token.charCodeAt(j);
  if (diff!==0) return false;
  $persistentStore.write(JSON.stringify({token,t:now}),"SiriLLMPanelToken");
  return true;
}
const jobRoot = "SiriLLM.Async51.", partBytes = 49152;
class PanelFault extends Error {}
function failJob(text) { throw new PanelFault(text); }
function jobPut(key, value) {
  if ($persistentStore.write(value,key) === false || ($persistentStore.read(key) || "") !== value)
    failJob("本机存储写入失败，请检查可用空间。");
}
function jobGet(key) {
  const text = $persistentStore.read(key);
  return text ? JSON.parse(text) : null;
}
function slotKey(kind) { return jobRoot + kind; }
function jobClear(key, slot) {
  for (let j=0; j<slot.parts; ++j) {
    const name = key+"."+j;
    if (($persistentStore.read(name)||"").startsWith(slot.id+":")) jobPut(name,"");
  }
  if (jobGet(key)?.id === slot.id) jobPut(key,"");
}
function jobSlot(key) {
  const slot = jobGet(key);
  if (slot && Date.now() >= slot.expires) { jobClear(key,slot); return null; }
  return slot;
}
function jobBytes(data) {
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer,data.byteOffset,data.byteLength);
  if (Object.prototype.toString.call(data)==="[object ArrayBuffer]") return new Uint8Array(data);
  if (Array.isArray(data)) return Uint8Array.from(data);
  return new Uint8Array(0);
}
function jobText(data) {
  if (typeof data==="string") return data;
  const bytes=jobBytes(data);
  if (typeof TextDecoder==="function") return new TextDecoder().decode(bytes);
  let raw="";
  for (let j=0;j<bytes.length;j+=8192) raw+=String.fromCharCode(...bytes.subarray(j,j+8192));
  return decodeURIComponent(escape(raw));
}

function serve(){
  if ($request.method!=="POST") return send(405,{state:"invalid"});
  const site=header("sec-fetch-site");
  if (site && site!=="same-origin") return send(403,{state:"auth"});
  if (!allowed()) return send(401,{state:"auth"});
  const route=/^https:\/\/[^/?#]+\/siri-llm\/api\/(status|part|release)$/.exec($request.url);
  if (!route) return send(404,{state:"invalid"});
  let input;
  try { input=JSON.parse(typeof $request.body==="string"?$request.body:jobText($request.bodyBytes??$request.body)); }
  catch (_) { return send(400,{state:"invalid"}); }
  const {kind,id,index}=input||{};
  if (!["test","draw","check"].includes(kind) || typeof id!=="string" || !/^[a-f0-9]{32}$/.test(id))
    return send(400,{state:"invalid"});
  if(kind!=="test" && input.protocol!==51) return send(400,{state:"invalid"});
  const reply=(state,extra={})=>send(200,{kind,id,state,protocol:51,...extra});
  try {
    const key=slotKey(kind),slot=jobSlot(key);
    if (!slot || slot.id!==id) return reply("missing");
    if (route[1]==="status") return reply(slot.state,{result:slot.result,parts:slot.parts,
      phase:slot.phase,elapsed:slot.elapsed,calls:slot.calls});
    // A stale read cannot clear a pending write. Running slots age out after two minutes.
    if (slot.state!=="ready") return reply("running");
    if (route[1]==="release") {
      const r=slot.result||{};
      const {cut,observed}=input;
      const ordered=[r.origin,r.issued,r.callback,cut,observed].every(Number.isSafeInteger) &&
        r.origin+r.issued<cut && cut<=observed && observed<r.origin+r.callback;
      const passed=kind==="check" && ordered && input.displayed===true && slot.state==="ready" &&
        slot.result?.phase==="stored" && slot.result.size===1051861 && slot.parts===22 && slot.next===slot.parts;
      jobClear(key,slot);
      if (passed) jobPut(slotKey("permit"),JSON.stringify({id,expires:Date.now()+600000}));
      return reply("released",{passed});
    }
    if (kind==="test" || !Number.isInteger(index) || index<0 || index>=slot.parts)
      return reply("missing");
    const chunk=$persistentStore.read(key+"."+index);
    if (!chunk?.startsWith(id+":")) return reply("storage");
    if (kind==="check" && (slot.next||0)===index) {
      slot.next=index+1;
      jobPut(key,JSON.stringify(slot));
    }
    return reply("part",{index,data:chunk.slice(id.length+1)});
  } catch (_) { return reply("storage"); }
}
try { serve(); } catch (_) { send(500,{state:"storage"}); }
})();
