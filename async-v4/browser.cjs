// Execute the actual generated HTML on loopback. All upstream calls are mocked.
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const test=require("./test.cjs"),http=require("node:http"),spawn=require("node:child_process").spawn,assert=require("node:assert/strict");
async function ui(selfCheck){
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
    if(url==="api/draw") submitted++;
    const response=await post(url,opts);
    if(url==="api/state"){
      const json=response.json.bind(response);
      response.json=async()=>{const body=await json();refreshes++;return body};
    }
    return response;
  };
  try {
    await until(()=>button("模型设置"));
    if (selfCheck) {
      const trigger=button("开始零模型对照");
      if (!trigger?.offsetHeight) throw Error("missing trigger");
      trigger.click();trigger.click();
      const dialog=document.querySelector(".native-diag");
      await until(()=>dialog && !button("返回面板").disabled);
      if (submitted || dialog.innerText.includes("fixture-proxy") ||
          !dialog.contains(document.elementFromPoint(150,240)))throw Error("unsafe panel");
      const sheet=dialog.querySelector("article").getBoundingClientRect();
      if(sheet.bottom>innerHeight || dialog.scrollWidth>dialog.clientWidth)throw Error("summary overflow");
      const rows=Array.from(dialog.querySelectorAll("section"),x=>x.innerText);
      await fetch("/finish",{method:"POST",body:JSON.stringify(rows)});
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
 let chats=0;
 const requests=[];
 test.setMock(opts=>{
   if(probe) {
     requests.push(JSON.stringify(opts));
     const name=opts.url.split("/").pop();
     assert(["small.json","large.json"].includes(name));
     if(mode==="minimal" && opts.headers)return {error:"network unreachable"};
     return {delay:name==="small.json"?120:800,data:fs.readFileSync(path.join(__dirname,"../async-v3",name)),cancel:mode==="cancel"};
   }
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
     console.log(stages,counts,test.calls);
     clearTimeout(timeout);chrome.kill();server.close();
     if(probe) {
       assert.equal(stages.length,3);
       assert.deepEqual(test.calls,["GET","GET","GET"]);
       assert.equal(requests[0],requests[1]);
       assert.equal(counts.probe,3);assert.equal(counts.status,3);assert.equal(counts.release,3);
       if(mode==="minimal") {
         assert.match(stages[0],/网络连接/);
         assert.match(stages[2],/简化参数/);
         assert.match(stages[2],/解码通过/);
       }else{
         assert.match(stages[0],/应答前回调/);
         assert.match(stages[1],mode==="cancel"?/到期未见回调/:/应答后回调/);
         assert.match(stages[2],/1402511 B/);
         assert.match(stages[2],/22 片解码通过/);
       }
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
   const result=await test.run(req.url,"",body,req.headers);
   if(!res.destroyed){res.writeHead(result.status,result.headers);res.end(result.body)}
 });
 server.listen(0,"127.0.0.1",()=>{
   const profile=fs.mkdtempSync(path.join(os.tmpdir(),"siri-async-test-"));
   chrome=spawn(process.env.CHROME||"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",["--headless=new","--window-size=390,844","--disable-background-networking","--no-first-run","--disable-sync","--disable-extensions","--user-data-dir="+profile,"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1","http://127.0.0.1:"+server.address().port+"/siri-llm/"],{stdio:"ignore"});
   chrome.once("close",()=>fs.rmSync(profile,{recursive:true,maxRetries:3}));
   timeout=setTimeout(()=>{console.error("timed out",counts);chrome.kill();server.close();process.exitCode=1},110000);
 });
})()
