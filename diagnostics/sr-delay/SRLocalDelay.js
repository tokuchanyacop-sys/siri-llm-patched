// Local-only diagnostic. No imports, credentials, logging or persistent storage.
(function () {
  "use strict";
  const base = "https://oauth2-open.qianwen.com/sr-delay-90b1634f/";
  const delays = [5, 9, 12, 20];
  function send(status, type, body) {
    $done({response: {status: status, headers: {
      "Content-Type": type + "; charset=utf-8",
      "Cache-Control": "no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
    }, body: body}});
  }
  function page() {
    "use strict";
    const byId = id => document.getElementById(id);
    const start = byId("run");
    const state = byId("state");
    const rows = byId("rows");
    const now = () => performance.now();
    const ms = n => Math.round(n) + " ms";
    const errorName = e => ["AbortError","TypeError","SyntaxError","NetworkError","TimeoutError"].includes(e && e.name) ? e.name : "Error";
    async function test(seconds) {
      const row = rows.insertRow();
      const cells = [seconds + " 秒","…","—","—","等待"].map(value => {
        const cell = row.insertCell();
        cell.textContent = value;
        return cell;
      });
      const t = now();
      let stage = "fetch";
      try {
        const response = await fetch("api/" + seconds, {
          method: "POST", credentials: "omit", cache: "no-store",
          headers: {"Content-Type": "application/json", "X-Siri-Token": "local-probe"},
          body: JSON.stringify({})
        });
        cells[2].textContent = String(response.status);
        stage = "JSON";
        const copy = response.clone();
        const data = await response.json();
        cells[1].textContent = ms(now() - t);
        if (response.status === 401) cells[4].textContent = "401 拒绝";
        else if (!response.ok) cells[4].textContent = "HTTP 错误";
        else if (!data || data.ok !== true || data.probe !== "SRD1") cells[4].textContent = "非诊断回包";
        else {
          cells[4].textContent = "通过";
          stage = "计长";
          // Fixed compact ASCII JSON, all values verified below.
          const expected = JSON.stringify({ok:true,probe:"SRD1"});
          if (JSON.stringify(data) === expected) cells[3].textContent = String((await copy.arrayBuffer()).byteLength);
          else cells[4].textContent = "回包不匹配";
        }
      } catch (e) {
        cells[1].textContent = ms(now() - t);
        cells[4].textContent = stage + " " + errorName(e);
      }
    }
    start.onclick = async function () {
      start.disabled = true;
      rows.textContent = "";
      try {
        for (const n of [5,9,12,20]) {
          state.textContent = "正在测 " + n + " 秒，请保持前台";
          await test(n);
        }
        state.textContent = "已结束，请记录四行结果";
      } finally { start.disabled = false; }
    };
  }
  const url = $request.url;
  if (url === base && $request.method === "GET") {
    const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>SR 本地延迟测试</title>
<link rel="icon" href="data:,">
<style>body{font:16px system-ui;margin:16px;color:#172339}h1{font-size:21px}p{line-height:1.5}button{padding:12px 18px;background:#19487d;color:white;border:0;border-radius:8px;font:inherit}button:disabled{opacity:.5}table{width:100%;font-size:13px;border-collapse:collapse}td,th{text-align:left;padding:9px 2px;border-bottom:1px solid #c9d0d8}td:last-child{overflow-wrap:anywhere;max-width:25vw}</style>
<h1>SR 本地延迟测试 · SRD1</h1>
<p>只返回固定小 JSON，不调用模型。请保持亮屏和前台。全通过约需 46 秒。</p>
<button id="run">开始四档测试</button>
<p id="state" role="status">等待开始</p>
<table><thead><tr><th>延迟</th><th>耗时</th><th>HTTP</th><th>体 B</th><th>结果</th></tr></thead><tbody id="rows"></tbody></table>
<p>体 B 为浏览器读取的 JSON 字节数。未收到响应头时 HTTP 显示 —。页面不设短超时，不自动重试。</p>
<script>(${page.toString()})();</script></html>`;
    return send(200, "text/html", html);
  }
  const delay = delays.find(n => url === base + "api/" + n);
  if (delay && $request.method === "POST") {
    return setTimeout(function () {
      send(200, "application/json", JSON.stringify({ok:true,probe:"SRD1"}));
    }, delay * 1000);
  }
  send(404, "application/json", '{"ok":false}');
})();
