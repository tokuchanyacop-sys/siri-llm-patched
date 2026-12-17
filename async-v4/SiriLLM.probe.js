// V4 only requests two fixed public files. No access to model settings.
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
const jobRoot = "SiriLLM.Async4.", partBytes = 49152;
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


// Authenticated control only. No caller-provided URL, headers, credentials, policy or payload.
const root="https://raw.githubusercontent.com/tokuchanyacop-sys/siri-llm-patched/7f5f599b23d7e6dbb08255a14e9d68d94139f0d5/async-v3/";
const kinds=["hold","early","large","simple"];
let done=false;
function once(status,obj) {
  if (done) return;
  done=true;
  send(status,obj);
}
function category(err) {
  let msg="";
  try { msg=String(err?.message||err||""); } catch (_) {}
  if (/time.?out|timed out|超时|-1001/i.test(msg)) return "timeout";
  if (/certificat|ssl|tls|证书/i.test(msg)) return "tls";
  if (/host|dns|resolve|解析|-1003/i.test(msg)) return "dns";
  if (/cancel|取消|-999/i.test(msg)) return "cancel";
  if (/unreachable|network|offline|connect|网络|连接|-1009/i.test(msg)) return "network";
  return "other";
}
function sizeOf(data) {
  if (typeof data==="string") {
    if (/^[\x00-\x7F]*$/.test(data)) return data.length;
    if (typeof TextEncoder==="function") return new TextEncoder().encode(data).length;
    return unescape(encodeURIComponent(data)).length;
  }
  return data==null ? 0 : jobBytes(data).length;
}
function start(){
  if ($request.method!=="POST") return once(405,{state:"invalid"});
  if (!/^https:\/\/[^/?#]+\/siri-llm\/api\/probe$/.test($request.url)) return once(404,{state:"invalid"});
  const site=header("sec-fetch-site");
  if (site && site!=="same-origin") return once(403,{state:"auth"});
  if (!allowed()) return once(401,{state:"auth"});
  let input;
  try { input=JSON.parse(typeof $request.body==="string"?$request.body:jobText($request.bodyBytes??$request.body)); }
  catch (_) { return once(400,{state:"invalid"}); }
  const {kind,id}=input||{};
  if (!kinds.includes(kind) || typeof id!=="string" || !/^[a-f0-9]{32}$/.test(id) || Object.keys(input).length!==2)
    return once(400,{state:"invalid"});
  const reply=state=>once(200,{kind,id,state});
  const key=slotKey(kind),now=Date.now(),large=kind==="large";
  const seconds=large?24:12;
  const old=jobSlot(key);
  if (old?.id===id) return reply(old.state);
  const seen=(jobGet(key+".seen")||[]).filter(x=>x.until>now);
  if (seen.some(x=>x.id===id)) return reply("expired");
  if (old || [...kinds,"test"].some(k=>jobSlot(slotKey(k))?.state==="running")) return reply("busy");
  const record={phase:"dispatch",ms:0};
  const slot={id,state:"running",result:record,parts:0,expires:now+90000,releaseAt:now+seconds*1000+500};
  jobPut(key+".seen",JSON.stringify([...seen,{id,until:now+300000}]));
  jobPut(key,JSON.stringify(slot));
  let settled=false,timer;
  const elapsed=()=>Date.now()-now;
  const owns=()=>jobGet(key)?.id===id;
  function save(phase) {
    if (!owns()) return false;
    record.phase=phase;
    record.ms=elapsed();
    jobPut(key,JSON.stringify(slot));
    return true;
  }
  function finish(phase) {
    if (settled) return;
    settled=true;
    if (typeof clearTimeout==="function") clearTimeout(timer);
    slot.state="ready";
    slot.expires=Date.now()+180000;
    try { reply(save(phase)?"ready":"expired"); }
    catch (_) { reply("storage"); }
  }
  function callback(error,res,body){
    if (settled) return;
    // A frozen or malformed response must not prevent recording callback entry.
    record.callback=elapsed();
    record.after=done;
    try {
      if (!save("entered")) return finish("expired");
      const code=Number(res?.status??res?.statusCode);
      if (Number.isInteger(code) && code>=100 && code<=599) record.status=code;
      if (error) record.category=category(error);
      const raw=body??res?.bodyBytes??res?.body;
      record.bytes=sizeOf(raw);
      if (error) return finish("error");
      if (!record.status) return finish("malformed");
      if (code!==200) return finish("http");
      if (!save("received")) return finish("expired");
      const text=jobText(raw).trim();
      if (text.length!==(large?1402510:2446)) return finish("length");
      let b64;
      try { b64=JSON.parse(text)?.data?.[0]?.b64_json; } catch (_) {}
      const size=large?1051861:1814;
      if (typeof b64!=="string" || !b64.startsWith("iVBORw0KGgo") || b64.length!==4*Math.ceil(size/3) ||
          /[^A-Za-z0-9+/=]/.test(b64)) return finish("format");
      record.size=size;
      record.mime="image/png";
      slot.parts=Math.ceil(b64.length/65536);
      if (!save("writing")) return finish("expired");
      for (let n=0;n<slot.parts;n++) {
        if (!owns()) return finish("expired");
        jobPut(key+"."+n,id+":"+b64.slice(n*65536,(n+1)*65536));
      }
      finish("ok");
    } catch (err) {
      record.category=err instanceof PanelFault?"storage":"exception";
      finish(record.category);
    }
  }
  const url=root+(large?"large":"small")+".json";
  const opts=kind==="simple" ? {url,timeout:seconds,"auto-cookie":false,"auto-redirect":false} :
    {method:"GET",url,headers:{Accept:"application/json"},credentials:"omit","auto-cookie":false,
      timeout:seconds,redirection:false,"auto-redirect":false};
  try { timer=setTimeout(()=>finish("no_callback"),seconds*1000); }
  catch (_) { return finish("timer_error"); }
  // One closure owns this request, its watchdog and the single $done.
  try { $httpClient.get(opts,callback); }
  catch (err) {
    if (!settled) { record.category=category(err); finish("sync"); }
    return;
  }
  if (settled) return;
  try { save("returned"); } catch (_) { return finish("storage"); }
  if (kind==="early") reply("accepted");
}
try { start(); } catch (_) { once(500,{state:"storage"}); }
})();
