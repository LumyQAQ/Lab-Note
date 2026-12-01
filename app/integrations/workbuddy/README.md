# Lab Note × WorkBuddy（及通用 MCP 客户端）接入指南

通过这套零依赖技能包，你可以在 **腾讯 WorkBuddy**（也兼容 Claude Desktop、Cursor、Codex、Antigravity）中用自然语言直接查询和登记 Lab Note 细胞培养、冻存库位与实验记录。

- **零第三方依赖**：`mcp/lab_note_mcp.py` 仅使用 Python 3 标准库，无需 `pip install` 或 `npm`。
- **本机服务连接**：仅连接本机 `127.0.0.1` 的 Lab Note 服务，自动通过 `runtime.json` 发现端口与会话凭证，无需手动填端口或 Token。
- **安全可撤销**：所有写入走 Lab Note 事务校验层（含污染红标拦截、基因编辑 `WT` 防呆），支持随时一键撤销。

## 3 步快速接入

1. **打开本机 Lab Note**：像平时一样启动 Lab Note 工作台（启动后会自动在数据目录生成 `runtime.json`）。
2. **复制 MCP 配置到 WorkBuddy**：
   - 在 Lab Note 左侧进入 **「数据与备份」 → 「AI 助手 / WorkBuddy 接入」**，点击 **「一键复制 MCP 配置 JSON」**（已自动填好你电脑上的真实绝对路径，无需手改）。
   - 打开 WorkBuddy 的 **连接器 / MCP 设置**，粘贴并保存。
   - （可选）若希望 WorkBuddy 在 Lab Note 未打开时自动拉起后台服务，在 `args` 数组末尾追加 `"--auto-start"` 即可。
3. **导入技能包**：
   - 将本目录下的 `lab-note-skill/SKILL.md` 导入 WorkBuddy 技能库。

## 试试这样对 WorkBuddy 说

- 「帮我看看今天还有哪些细胞培养还没核对，顺便查一下有没有 -80°C 超期或低库存的冻存管。」
- 「查一下 T98G-Luci 还有几管，分别在哪个液氮盒哪一格？」
- 「把今天 1 号培养箱的 HEK293T T75 登记为补液 2 mL 并标记今日已核对。」
- 「帮我把刚才这段 Transwell 侵袭实验记录整理成草稿，按默认六栏目模版导出 Word。」

MCP 工具返回的数据会交给所连接的 AI 客户端。是否由该客户端发送到云端，取决于它的服务与设置。
