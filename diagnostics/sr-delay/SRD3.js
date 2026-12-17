// SRD3. Only the two local routes below. No outbound script calls.
(function () {
  "use strict";
  const base = "https://oauth2-open.qianwen.com/sr-delay-v3/";
  const key = "SRD3.local.timer.v1";
  const delays = {short:250, long:22000, after:1000};
  let run, op, sent = false;
  function send(status, type, body) {
    if (sent) return;
    sent = true;
    $done({response:{status, headers:{
      "Content-Type":type + "; charset=utf-8",
      "Cache-Control":"no-store",
      "Referrer-Policy":"no-referrer",
      "X-Content-Type-Options":"nosniff",
      "Content-Security-Policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    },body}});
  }
  function reply(code, mark) {
    send(200,"application/json",JSON.stringify({id:"SRD3",run,op,code,mark}));
  }
  function read() {
    const raw = $persistentStore.read(key);
    if (raw == null || raw === "") return null;
    const m = JSON.parse(raw);
    if (!m || typeof m.run !== "string" || !/^(short|long|after)$/.test(m.kind) ||
        !Number.isSafeInteger(m.start) || m.start <= 0 ||
        !Number.isSafeInteger(m.end) || m.end < 0) throw Error();
    return m;
  }
  function save(mark) {
    const value = mark ? JSON.stringify(mark) : "";
    if ($persistentStore.write(value,key) === false) return false;
    const stored = $persistentStore.read(key);
    return stored === value || (!mark && stored == null);
  }
  function probe() {
    const match = /^\{"run":"([0-9a-f]{32})","op":"(short|long|after|read|clear)"\}$/.exec($request.body);
    if (!match) return send(400,"text/plain","SRD3");
    run = match[1];
    op = match[2];
    if (op === "read" || op === "clear") {
      const m = read();
      if (!m) return reply("empty");
      if (m.run !== run) return reply("other");
      if (op === "read") return reply("ok",m);
      return reply(save(null) ? "ok" : "write");
    }
    if (typeof setTimeout !== "function") return reply("timer");
    const mark = {run,kind:op,start:Date.now(),end:0};
    if (!save(mark)) return reply("write");
    try {
      setTimeout(function () {
        try {
          // A late timer must not recreate a cleared marker or replace another round.
          const m = read();
          if (!m || m.run !== run || m.kind !== op || m.start !== mark.start || m.end) {
            if (op !== "after") reply("changed");
            return;
          }
          mark.end = Date.now();
          const ok = save(mark);
          if (op !== "after") reply(ok ? "ok" : "write",mark);
        } catch (_) { if (op !== "after") reply("store"); }
      },delays[op]);
    } catch (_) { return reply("timer"); }
    if (op === "after") reply("ok",mark);
  }

  // Runs only in the foreground browser page.
  function page(delays) {
    "use strict";
    const el = id => document.getElementById(id);
    const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
    const ms = n => Math.round(n) + " ms";
    const errors = {empty:"未读到标记",other:"另一轮标记",changed:"标记已变更",
      write:"写入或复核失败",store:"存储读写异常",timer:"定时器不可用"};
    let run;
    async function call(op) {
      const t = performance.now();
      let response;
      try {
        response = await fetch("probe",{method:"POST",credentials:"omit",cache:"no-store",
          redirect:"error",headers:{"Content-Type":"application/json"},body:JSON.stringify({run,op})});
      } catch (e) {
        const at = Date.now();
        const name = e && e.name === "TypeError" ? "TypeError" : "错误";
        return {failure:at, elapsed:performance.now()-t, error:"fetch " + name};
      }
      const status = "HTTP " + response.status;
      if (!response.ok) return {error:status};
      let data;
      try { data = await response.json(); }
      catch (_) { return {error:status + "，读体或解析失败"}; }
      if (!data || data.id !== "SRD3" || data.run !== run || data.op !== op)
        return {error:status + "，响应标识不符"};
      if (data.code !== "ok") return {error:errors[data.code] || "响应异常",code:data.code};
      return {mark:data.mark,status};
    }
    function valid(m,kind) {
      return m && m.run === run && m.kind === kind && Number.isSafeInteger(m.start) &&
        m.start > 0 && Number.isSafeInteger(m.end) && m.end >= 0;
    }
    async function inspect(kind, earliest, initial) {
      const r = await call("read");
      if (r.error) return {error:["empty","other"].includes(r.code) ? r.error : "回读失败 · " + r.error};
      const m = r.mark;
      if (!valid(m,kind) || m.start < earliest || m.start > Date.now() ||
          (initial && (m.start !== initial.start || (initial.end && m.end !== initial.end))))
        return {error:"轮次、阶段或开始时间不符"};
      if (!m.end) return {error:"仅有开始标记，未见完成写入"};
      if (m.end > Date.now() || m.end-m.start < delays[kind]-10)
        return {error:"时间异常或回调提前"};
      return {mark:m};
    }
    async function control(kind) {
      const wall = Date.now(), t = performance.now();
      const r = await call(kind);
      const returned = Date.now();
      const prefix = ms(performance.now()-t) + " · ";
      if (r.error) { el(kind).textContent = prefix + r.error; return false; }
      if (!valid(r.mark,kind) || (kind === "short" ? !r.mark.end : r.mark.end !== 0)) {
        el(kind).textContent = prefix + "响应标记无效";
        return false;
      }
      if (kind === "after") await wait(delays.after+600);
      const check = await inspect(kind,wall,r.mark);
      const label = kind === "short" ? "跨请求读写通过" :
        (check.mark && check.mark.end > returned ? "回包后仍有写入" : "无法确认回包后写入");
      el(kind).textContent = prefix + (check.error || label + " · 回调 " + ms(check.mark.end-check.mark.start));
      return !!check.mark;
    }
    async function longTest() {
      el("state").textContent = "等待长请求自然返回或报错…";
      const wall = Date.now(), t = performance.now();
      const r = await call("long");
      el("long").textContent = ms(r.elapsed || performance.now()-t) + " · " + (r.error || r.status);
      el("state").textContent = "保留页面，等待独立回读…";
      await wait(Math.max(0,delays.long+2500-(performance.now()-t)));
      const check = await inspect("long",wall,valid(r.mark,"long") ? r.mark : null);
      const m = check.mark;
      el("read").textContent = check.error || "启动 +" + ms(m.start-wall) + " · 完成 +" +
        ms(m.end-wall) + " · 脚本 " + ms(m.end-m.start);
      if (!r.failure) return (r.error ? "已收到 HTTP 响应，响应异常" : "长请求正常返回") +
        "，本轮未观察到 fetch 断连。";
      if (!m) return "断连后是否继续执行未知。" + check.error + "，不能判定脚本已终止。";
      if (Math.abs((Date.now()-wall)-(performance.now()-t)) > 300 ||
          Math.abs(r.failure-wall-r.elapsed) > 300 || m.start >= r.failure)
        return "时钟或开始时间不符，无法判断断连后是否继续。";
      if (m.end <= r.failure) return "完成写入未晚于浏览器报错，断连后是否继续未知。";
      return "浏览器报错后脚本仍执行。晚 " + ms(m.end-r.failure) + " 写入同轮完成标记。";
    }
    el("go").onclick = async function () {
      el("go").disabled = true;
      for (const id of ["short","long","read","after","clean"]) el(id).textContent = "—";
      run = null;
      const started = performance.now();
      try {
        run = Array.from(crypto.getRandomValues(new Uint8Array(16)),v => v.toString(16).padStart(2,"0")).join("");
        el("id").textContent = run;
        el("state").textContent = "验证 250 ms 回调和跨请求读写…";
        if (!await control("short")) {
          el("state").textContent = "预检未通过，未启动长测。";
          return;
        }
        el("state").textContent = await longTest();
        el("after").textContent = "单独测试中…";
        await control("after");
      } catch (_) { el("state").textContent = "页面运行异常，测试未完成。"; }
      finally {
        const c = run ? await call("clear") : null;
        el("clean").textContent = (!c ? "未启动" : c.code === "empty" ? "未见标记" :
          c.error ? "未确认清理 · " + c.error : "标记已清空") + " · 总计 " + ms(performance.now()-started);
        el("go").disabled = false;
      }
    };
  }
  try {
    if ($request.url === base && $request.method === "GET") {
      return send(200,"text/html",`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>SRD3</title>
<link rel="icon" href="data:,"><style>
body{font:16px/1.5 system-ui;color:#173551;margin:20px auto;padding:0 16px;max-width:36rem}
h1{font-size:22px}button{font:inherit;color:white;background:#135998;border:0;padding:11px 18px;border-radius:10px}
button:disabled{opacity:.5}#state{padding:12px;background:#eaf5ff;border-radius:9px;font-weight:600}
dl{display:grid;grid-template-columns:auto 1fr;gap:12px;font-size:14px}dd{margin:0;overflow-wrap:anywhere}
dt{font-weight:600}small{font-size:12px;color:#4b6277;overflow-wrap:anywhere}
</style><h1>SRD3 · 断连后还会执行吗？</h1>
<p>仅本机定时测试，不调用模型。请保持 Safari 亮屏前台约 30 秒，勿切换网络、关代理或并行测试。</p>
<button id="go">开始自动测试</button><p id="state" role="status">等待开始</p>
<dl><dt>短测</dt><dd id="short">—</dd><dt>长 POST</dt><dd id="long">—</dd>
<dt>独立回读</dt><dd id="read">—</dd><dt>另测 $done 后</dt><dd id="after">—</dd>
<dt>清理</dt><dd id="clean">—</dd></dl>
<small>编号 <span id="id">—</span><br>＋时间从长请求发起算起。断连以浏览器 fetch 报错为观察点，不能定位底层断开原因。另测先安排 1 秒回调再立即调用 $done，与长测分开。请等清理结束后截图，测完停用模块。</small>
<script>(${page.toString()})(${JSON.stringify(delays)});</script></html>`);
    }
    if ($request.url !== base+"probe" || $request.method !== "POST") return send(404,"text/plain","SRD3");
    probe();
  } catch (_) { reply("store"); }
})();
