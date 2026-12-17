// Execute the actual generated HTML on loopback. All upstream calls are mocked.
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const test=require("./test.cjs"),http=require("node:http"),spawn=require("node:child_process").spawn,assert=require("node:assert/strict");
async function ui(){
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  const button=name=>[...document.querySelectorAll("button")].find(b=>b.textContent.includes(name));
  const until=async f=>{
    for(let j=0;j<950;++j){if(f())return;await wait(80)}
    throw Error("wait failed: "+document.body.innerText.slice(-260))
  };
  const stages=[];
  const post=window.fetch; let submitted=0;
  window.fetch=(url,opts)=>{if(url==="api/draw") submitted++; return post(url,opts)};
  try {
    await until(()=>button("模型设置"));
    button("模型设置").click();
    await until(()=>button("发送测试"));
    const twice=name=>{const el=button(name);el.click();el.click()};
    const start=Date.now();
    twice("发送测试");
    await until(()=>document.getElementById("app").innerText.includes("quick-pong"));
    if(document.querySelector("#injected"))throw Error("XSS");
    stages.push(Date.now()-start);
    twice("发送测试");
    await until(()=>document.getElementById("app").innerText.includes("HTTP 503"));
    stages.push("503");
    const slow=Date.now();
    twice("发送测试");
    await until(()=>document.getElementById("app").innerText.includes("slow-pong"));
    if(Date.now()-slow<5570)throw Error("early response");
    console.log("slow",Date.now()-slow);
    const t=Date.now();
    twice("画一张试试");
    twice("发送测试"); // cannot overlap draw
    await until(()=>document.getElementById("app").innerText.includes("连接中断") || (Date.now()-t>=15000 && document.getElementById("app").innerText.includes("回读")));
    stages.push(Date.now()-t);
    await until(()=>document.querySelector(".result img")?.naturalWidth===800);
    const img=document.querySelector(".result img");
    stages.push(Date.now()-t,img.naturalWidth,img.naturalHeight,img.src.startsWith("blob:"));
    if(submitted!==1)throw Error("multiple draw submissions");
    await fetch("/finish",{method:"POST",body:JSON.stringify(stages)});
  }catch(e){await fetch("/finish",{method:"POST",body:JSON.stringify({error:e.message,stages})})}
}
(async()=>{
 const page=await test.entry(), counts={};
 const nonce=page.body.match(/<script nonce="([^"]+)"/)[1];
 let chats=0,drawAt=0,firstRead=0;
 test.setMock(opts=>{
   if(opts.url.includes("/images/"))return {fragile:!process.argv.includes("--reset"),delay:22000,data:Buffer.from(JSON.stringify({data:[{b64_json:test.image.toString("base64")}]}))};
   if (++chats===3) return {fragile:true,delay:5570,data:test.chat("slow-pong")};
   return chats===1?{data:test.chat('quick-pong <img id="injected">')}:{status:503,data:"private"};
 });
 let chrome, timeout;
 const server=http.createServer(async(req,res)=>{
   if(req.url==="/siri-llm/"){
     res.writeHead(200,page.headers);
     return res.end(page.body+"<script nonce=\""+nonce+"\">("+ui.toString()+")()</script>");
   }
   const buffers=[];
   for await(const chunk of req)buffers.push(chunk);
   const body=Buffer.concat(buffers).toString();
   if(req.url==="/finish"){
     res.end("ok");
     const stages=JSON.parse(body);
     console.log(stages,counts,test.calls,firstRead);
     clearTimeout(timeout);chrome.kill();server.close();
     assert.equal(stages[1],"503");
     assert.deepEqual(stages.slice(4),[800,600,true]);
     assert(stages[2]>=15000 && stages[3]>=58000);assert(firstRead>=57500);assert.equal(counts.status,1);
     assert.equal(counts.test,3);assert(counts.draw===1 || (process.argv.includes("--reset") && counts.draw===2));assert.equal(counts.release,4);
     assert.deepEqual(test.calls,["POST","POST","POST","POST"]);
     console.log("PASS headless loopback");
     return;
   }
   if(!req.url.startsWith("/siri-llm/api/")){res.writeHead(404);return res.end()}
   const action=req.url.split("/").pop();
   if(action==="status" && !firstRead) firstRead=Date.now()-drawAt;
   if(action==="draw" && !drawAt) drawAt=Date.now();
   counts[action]=(counts[action]||0)+1;
   if(action==="draw"){
     if (!process.argv.includes("--reset")) {
       res.writeHead(200,{"Content-Type":"application/json","Content-Length":1024});
       res.write("{");
     }
     setTimeout(()=>res.destroy(),15000);
   }
   const result=await test.run(req.url,"",body,req.headers);
   if(!res.destroyed){res.writeHead(result.status,result.headers);res.end(result.body)}
 });
 server.listen(0,"127.0.0.1",()=>{
   const profile=fs.mkdtempSync(path.join(os.tmpdir(),"siri-async-test-"));
   chrome=spawn(process.env.CHROME||"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",["--headless=new","--disable-background-networking","--no-first-run","--disable-sync","--disable-extensions","--user-data-dir="+profile,"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1","http://127.0.0.1:"+server.address().port+"/siri-llm/"],{stdio:"ignore"});
   chrome.once("close",()=>fs.rmSync(profile,{recursive:true,maxRetries:3}));
   timeout=setTimeout(()=>{console.error("timed out",counts);chrome.kill();server.close();process.exitCode=1},110000);
 });
})()
