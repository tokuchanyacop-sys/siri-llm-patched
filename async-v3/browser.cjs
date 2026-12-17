// Execute the actual generated HTML on loopback. All upstream calls are mocked.
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const test=require("./test.cjs"),http=require("node:http"),spawn=require("node:child_process").spawn,assert=require("node:assert/strict");
async function ui(selfCheck){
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
    if (selfCheck) {
      const trigger=button("开始零模型自检");
      if (!trigger || !trigger.offsetHeight) throw Error("missing check");
      trigger.click();trigger.click();
      await until(()=>document.querySelector(".probe-results").innerText.includes("两个 GET 均"));
      const imgs=[...document.querySelectorAll(".probe-results img")];
      await until(()=>imgs.length===2 && imgs.every(img=>img.naturalWidth && img.offsetHeight));
      await fetch("/finish",{method:"POST",body:JSON.stringify(imgs.map(i=>i.naturalWidth))});
      return;
    }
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
    await until(()=>document.getElementById("app").innerText.includes("已发起，提前应答"));
    stages.push(Date.now()-t);
    await until(()=>document.querySelector(".result img")?.naturalWidth===800);
    const img=document.querySelector(".result img");
    if(!document.getElementById("app").innerText.includes("应答后回调") || !document.getElementById("app").innerText.includes("分片 30/30"))throw Error("missing phase details");
    stages.push(Date.now()-t,img.naturalWidth,img.naturalHeight,img.src.startsWith("blob:"));
    if(submitted!==1)throw Error("multiple draw submissions");
    await fetch("/finish",{method:"POST",body:JSON.stringify(stages)});
  }catch(e){await fetch("/finish",{method:"POST",body:JSON.stringify({error:e.message,stages})})}
}
(async()=>{
 const page=await test.entry(), counts={};
 const probe=process.argv.includes("--probe");
 const nonce=page.body.match(/<script nonce="([^"]+)"/)[1];
 let chats=0,drawAt=0,firstRead=0;
 test.setMock(opts=>{
   if(probe) {
     assert.equal(opts.method,"GET");
     const name=opts.url.split("/").pop();
     assert(["small.json","large.json"].includes(name));
     return {delay:name==="small.json"?120:7200,data:fs.readFileSync(path.join(__dirname,name))};
   }
   if(opts.url.includes("/images/"))return {fragile:true,delay:22000,data:Buffer.from(JSON.stringify({data:[{b64_json:test.image.toString("base64")}]}))};
   if (++chats===3) return {fragile:true,delay:5570,data:test.chat("slow-pong")};
   return chats===1?{data:test.chat('quick-pong <img id="injected">')}:{status:503,data:"private"};
 });
 let chrome, timeout;
 const server=http.createServer(async(req,res)=>{
   if(req.url==="/siri-llm/"){
     res.writeHead(200,page.headers);
     return res.end(page.body+"<script nonce=\""+nonce+"\">("+ui.toString()+")("+probe+")</script>");
   }
   const buffers=[];
   for await(const chunk of req)buffers.push(chunk);
   const body=Buffer.concat(buffers).toString();
   if(req.url==="/finish"){
     res.end("ok");
     const stages=JSON.parse(body);
     console.log(stages,counts,test.calls,firstRead);
     clearTimeout(timeout);chrome.kill();server.close();
     if(probe) {
       assert.deepEqual(stages,[32,800]);
       assert.deepEqual(test.calls,["GET","GET"]);
       assert.equal(counts.small,1);assert.equal(counts.large,1);
       assert.equal(counts.status,2);assert.equal(counts.release,2);
       console.log("PASS opt-in only and both fixture previews");return;
     }
     assert.equal(stages[1],"503");
     assert.deepEqual(stages.slice(4),[800,600,true]);
     assert(stages[2]<1000 && stages[3]>=58000);assert(firstRead>=57500);assert.equal(counts.status,1);
     assert.equal(counts.test,3);assert.equal(counts.draw,1);assert.equal(counts.release,4);
     assert.deepEqual(test.calls,["POST","POST","POST","POST"]);
     console.log("PASS headless loopback");
     return;
   }
   if(!req.url.startsWith("/siri-llm/api/")){res.writeHead(404);return res.end()}
   const action=req.url.split("/").pop();
   if(action==="status" && drawAt && !firstRead) firstRead=Date.now()-drawAt;
   if(action==="draw" && !drawAt) drawAt=Date.now();
   counts[action]=(counts[action]||0)+1;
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
