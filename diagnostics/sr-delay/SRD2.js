// SRD2. Exact paths only. No upstream requests, credentials, logs or storage.
(function () {
  "use strict";
  const base = "https://oauth2-open.qianwen.com/sr-delay-v2/";
  const url = $request.url;
  const method = String($request.method || "").toUpperCase();
  const timer = typeof setTimeout === "function";
  const start = Date.now();
  let sent = false;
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
  function reply(step, code, status) {
    send(status || 200, "application/json", JSON.stringify({
      id:"SRD2", step, code, timer, ms:Date.now()-start
    }));
  }
  function page() {
    "use strict";
    const el = id => document.getElementById(id);
    const button = el("go");
    const explain = {
      NO_TIMER:"脚本没有 setTimeout", TIMER_THROW:"定时器启动异常",
      BODY:"未读到预期测试体", METHOD:"方法不符", ROUTE:"路径不符",
      EARLY:"定时器提前触发", ERROR:"脚本同步异常"
    };
    async function probe(step, label, ms) {
      const row = el("rows").insertRow();
      const cells = [label,"…","—","—","等待"].map(v => {
        const c = row.insertCell(); c.textContent = v; return c;
      });
      function end(message, ok) {
        cells[1].textContent = String(Math.round(performance.now()-start));
        cells[4].textContent = message;
        row.className = ok ? "yes" : "no";
        return !!ok;
      }
      const start = performance.now();
      let phase = "fetch";
      try {
        const opts = {method:"GET", credentials:"omit", cache:"no-store", redirect:"error"};
        if (step !== "G") {
          opts.method = "POST";
          opts.headers = {"Content-Type":"application/json","X-Siri-Token":"local-probe"};
          opts.body = JSON.stringify({step});
        }
        const r = await fetch("probe",opts);
        cells[2].textContent = String(r.status);
        phase = "读体";
        const text = await r.text();
        let data;
        try { data = JSON.parse(text); }
        catch (_) { return end(r.ok ? "非 JSON" : "HTTP 错误"); }
        if (!data || data.id !== "SRD2") return end(r.ok ? "非 SRD2" : "HTTP 错误");
        if (typeof data.ms === "number") cells[3].textContent = String(data.ms);
        if (Object.prototype.hasOwnProperty.call(explain,data.code)) return end(explain[data.code]);
        if (!r.ok) return end("HTTP 错误");
        if (data.step !== step || data.code !== "OK" || typeof data.ms !== "number" ||
            typeof data.timer !== "boolean") return end("标记不符");
        if (data.ms + 10 < ms) return end("延迟不足");
        return end(ms ? "回调完成" : (data.timer ? "同步通过" : "通过·无计时器"), true);
      } catch (e) {
        const name = ["AbortError","TypeError","TimeoutError","NetworkError"].includes(e && e.name) ? e.name : "Error";
        return end(phase + " " + name);
      }
    }
    button.onclick = async function () {
      button.disabled = true;
      el("rows").textContent = "";
      const stages = [["G","GET 即时",0],["P","POST 即时",0],["S","POST 250ms",250],["L","POST 20s",20000]];
      for (const [step,label,ms] of stages) {
        el("state").textContent = "正在测 " + label;
        if (!await probe(step,label,ms)) {
          el("state").textContent = "已停在 " + label + "，请记录表格。";
          return;
        }
      }
      el("state").textContent = "四项通过，请记录表格。";
    };
  }
  try {
    if (url === base && method === "GET") {
      send(200, "text/html", `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>SRD2</title>
<link rel="icon" href="data:,"><style>
body{font:16px system-ui;margin:14px;color:#192e48}h1{font-size:22px}p{line-height:1.5}
button{font:inherit;background:#17589c;color:white;padding:11px 17px;border:0;border-radius:9px}
button:disabled{opacity:.5}table{width:100%;font-size:13px;border-collapse:collapse}
td,th{text-align:left;padding:10px 2px;border-bottom:1px solid #ccc}
td:last-child{overflow-wrap:anywhere;max-width:25vw}.yes td:last-child{color:#006046}.no td:last-child{color:#a21821}
</style><h1>SRD2 · 本地响应诊断</h1>
<p>入口已命中 · 脚本定时器${timer ? "存在" : "缺失"}。不调用模型。保持前台，首项失败即停。</p>
<button id="go">开始测试</button><p id="state" role="status">等待开始</p>
<table><thead><tr><th>阶段</th><th>总 ms</th><th>HTTP</th><th>脚本 ms</th><th>结果</th></tr></thead><tbody id="rows"></tbody></table>
<p>总耗时含浏览器收包。脚本耗时来自诊断回包。横杠表示未取得对应数据。页面不自动重试。</p>
<script>(${page.toString()})();</script></html>`);
      return;
    }
    if (url !== base + "probe") return reply("-", "ROUTE",404);
    if (method === "GET") return reply("G","OK");
    if (method !== "POST") return reply("-","METHOD",405);
    // Only three fixed, equal-length test messages. No arbitrary delay or reflection.
    const body = $request.body;
    if (body === '{"step":"P"}') return reply("P","OK");
    const step = body === '{"step":"S"}' ? "S" : body === '{"step":"L"}' ? "L" : "";
    if (!step) return reply("-","BODY",400);
    if (!timer) return reply(step,"NO_TIMER");
    const ms = step === "S" ? 250 : 20000;
    try {
      setTimeout(function () {
        reply(step,Date.now()-start+10 < ms ? "EARLY" : "OK");
      },ms);
    } catch (_) { reply(step,"TIMER_THROW"); }
  } catch (_) { reply("-","ERROR",500); }
})();
