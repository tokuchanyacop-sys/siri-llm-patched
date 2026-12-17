// Execute the actual generated HTML on loopback. All upstream calls are mocked.
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const test=require("./test.cjs"),http=require("node:http"),spawn=require("node:child_process").spawn,assert=require("node:assert/strict");
async function ui(mode){
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  const button=name=>[...document.querySelectorAll("button")].find(b=>b.textContent.includes(name));
  const until=async f=>{
    for(let j=0;j<950;++j){if(f())return;await wait(80)}
    throw Error("missing test UI")
  };
  const stages=[];
  const post=window.fetch; let submitted=0,refreshes=0;
  // The first state read has already started. Wait for each subsequent statistics
  // refresh before starting a separate test: the panel intentionally blocks overlap.
  window.fetch=async(url,opts)=>{
    if(url==="api/long") submitted++;
    const response=await post(url,opts);
    if(url==="api/state"){
      const json=response.json.bind(response);
      response.json=async()=>{const body=await json();refreshes++;return body};
    }
    return response;
  };
  try {
    await until(()=>button("模型设置"));
    if (mode!=="chat") {
      button("模型设置").click();
      if(!button("单次绘图").disabled) throw Error("initial gate");
      const trigger=button("开始零模型在途对照");
      const t=Date.now();
      trigger.click();trigger.click();
      await until(()=>button("返回面板") && !button("返回面板").disabled);
      const dialog=document.querySelector(".native-diag");
      const check=dialog.innerText;
      if(check.includes("fixture-proxy") || submitted!==1) throw Error("unsafe panel");
      if(dialog.querySelector("article").getBoundingClientRect().bottom>innerHeight)throw Error("overflow");
      stages.push(Date.now()-t,check,dialog.querySelector("img")?.naturalWidth||0);
      button("返回面板").click();
      if(button("单次绘图").disabled!==["drop","fast"].includes(mode))throw Error("gate");
      if(mode==="paid") {
        button("单次绘图").click();
        await until(()=>button("确认单次绘图"));
        if(submitted!==1)throw Error("premature post");
        button("确认单次绘图").click();
        await until(()=>document.querySelector(".result img")?.naturalWidth===800);
        if(!button("单次绘图").disabled||submitted!==2)throw Error("repeat");
        const detail=document.querySelector(".result .meta").innerText;
        if(!detail.includes("面板连接中断") || !detail.includes("分片 22/22"))throw Error("missing receipt");
        stages.push(detail);
        stages.push("manual");
      }
      await fetch("/finish",{method:"POST",body:JSON.stringify(stages)});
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
    await until(()=>refreshes>=1);
    twice("发送测试");
    await until(()=>document.getElementById("app").innerText.includes("HTTP 503"));
    stages.push("503");
    await until(()=>refreshes>=2);
    const slow=Date.now();
    twice("发送测试");
    await until(()=>document.getElementById("app").innerText.includes("slow-pong"));
    if(Date.now()-slow<5570)throw Error("early response");
    console.log("slow",Date.now()-slow);
    if (button("画一张试试") || submitted) throw Error("draw should be disabled");
    await fetch("/finish",{method:"POST",body:JSON.stringify(stages)});
  }catch(e){await fetch("/finish",{method:"POST",body:JSON.stringify({error:e.message,stages})})}
}
(async()=>{
 const page=await test.entry(), counts={};
 const mode=process.argv[2]||"chat",probe=mode!=="chat";
 const nonce=page.body.match(/<script nonce="([^"]+)"/)[1];
 let chats=0,longStart=0,sent=0,query=0,paidQuery=0;
 test.setMock(opts=>{
   if(probe) {
     if(opts.method==="GET")sent=Date.now()-longStart;
     return {delay:mode==="paid" && opts.method==="POST"?22000:mode==="fast"?75:2500,
       data:fs.readFileSync(path.join(__dirname,"../async-v3/large.json")),ignore:mode==="drop",fragile:true};
   }
   if (++chats===3) return {fragile:true,delay:5570,data:test.chat("slow-pong")};
   return chats===1?{data:test.chat('quick-pong <img id="injected">')}:{status:503,data:"private"};
 });
 let chrome, timeout;
 const server=http.createServer(async(req,res)=>{
   if(req.url==="/siri-llm/"){
     res.writeHead(200,page.headers);
     return res.end(page.body+"<script nonce=\""+nonce+"\">("+ui.toString()+")("+JSON.stringify(mode)+")</script>");
   }
   const buffers=[];
   for await(const chunk of req)buffers.push(chunk);
   const body=Buffer.concat(buffers).toString();
   if(req.url==="/finish"){
     res.end("ok");
     const stages=JSON.parse(body);
     console.log(stages,counts,test.calls);
     clearTimeout(timeout);chrome.kill();server.close();
     if(probe) {
       assert(sent<600);
       if(mode!=="fast"){assert(query>=26900);assert.match(stages[1],/面板已取消等待/)}
       assert.equal(counts.long,mode==="paid"?2:1);
       assert.equal(counts.status,counts.long);
       assert.equal(counts.release,counts.long);
       if(mode==="paid")assert(paidQuery>=57900);
       if(mode==="drop") {
         assert.equal(stages[2],0);assert.match(stages[1],/到期未见原生回调/);
         assert.deepEqual(test.calls,["GET"]);
       } else {
         assert.equal(stages[2],800);assert(stages[1].includes("22/22"));
         assert.match(stages[1],mode==="fast"?/未解锁/:/自检通过/);
         assert.equal(counts.part,22*counts.long);
         assert.deepEqual(test.calls,mode==="paid"?["GET","POST"]:["GET"]);
       }
       console.log("native GET and first independent read (ms)",sent,query);
     } else {
       assert.equal(stages[1],"503");
       assert.equal(counts.test,3);
       assert.deepEqual(test.calls,["POST","POST","POST"]);
     }
     console.log("PASS headless loopback",mode);
     return;
   }
   if(!req.url.startsWith("/siri-llm/api/")){res.writeHead(404);return res.end()}
   const action=req.url.split("/").pop();
   counts[action]=(counts[action]||0)+1;
   if(action==="long"){
     longStart=Date.now();
     if(counts.long===2) {
       res.writeHead(200,{"Content-Type":"application/json","Content-Length":1024});
       res.write("{");
       setTimeout(()=>res.destroy(),15000);
     }
   }
   if(action==="status"&&!query)query=Date.now()-longStart;
   else if(action==="status")paidQuery=Date.now()-longStart;
   const result=await test.run(req.url,"",body,req.headers);
   if(!res.destroyed){res.writeHead(result.status,result.headers);res.end(result.body)}
 });
 server.listen(0,"127.0.0.1",()=>{
   const profile=fs.mkdtempSync(path.join(os.tmpdir(),"siri-async-test-"));
   chrome=spawn(process.env.CHROME||"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",["--headless=new","--window-size=390,844","--disable-background-networking","--no-first-run","--disable-sync","--disable-extensions","--user-data-dir="+profile,"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1","http://127.0.0.1:"+server.address().port+"/siri-llm/"],{stdio:"ignore"});
   chrome.once("close",()=>fs.rmSync(profile,{recursive:true,maxRetries:3}));
   timeout=setTimeout(()=>{console.error("timed out",counts);chrome.kill();server.close();process.exitCode=1},130000);
 });
})()
