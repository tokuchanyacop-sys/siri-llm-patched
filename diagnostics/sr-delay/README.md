# Shadowrocket 本地延迟测试

1. 在 Shadowrocket 的「配置」→「模块」中添加下面的远程模块地址并启用。脚本会从 GitHub 固定版本加载，无需导入本地文件。
   
   ```text
   https://raw.githubusercontent.com/tokuchanyacop-sys/siri-llm-patched/main/diagnostics/sr-delay/SRLocalDelay.sgmodule
   ```

2. 确认模块、脚本和该域名原有的 HTTPS 解密已生效，再在 Safari 地址栏粘贴下方地址，保留末尾斜杠。仅在显示「SR 本地延迟测试 · SRD1」时继续。未命中拦截时可能访问真实站点，请停止，勿登录或输入密钥。需禁止外发时，请在脚本下载后使用能维持本机拦截的隔离网络。

   ```text
   https://oauth2-open.qianwen.com/sr-delay-90b1634f/
   ```

3. 点「开始四档测试」，保持亮屏和前台。页面依次等待 5、9、12、20 秒，全部通过约 46 秒。脚本在本地返回固定的 26 字节 JSON，不调用模型，不记录日志。若后两档都在约 10 秒失败，说明该入口可能存在等待限制。小回包通过仍不能证明原面板或大图链路正常。
4. 测完关闭页面，停用并删除 **SR Local Delay 5-20**，保留原 Siri 模块。删除后不要再访问测试地址。

尚未在 iPhone 真机验证。Safari 与系统设置内的浏览环境可能不同。
