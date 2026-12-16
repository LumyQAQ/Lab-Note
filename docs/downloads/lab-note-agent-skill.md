---
name: lab-note
description: 通过本机 Lab Note 工作台查询今日待核对项目、冻存库位和实验记录，登记用户确认的操作，整理记录草稿并导出 Word。用户提到 Lab Note 或希望处理这份工作台里的记录时使用。
---

# Lab Note

先让用户在同一台电脑打开 Lab Note 桌面版或便携版。根据当前 Agent 已有的连接选择一条路径：

- 有原生 MCP 工具时，使用 `lab-note` 服务提供的 `lab_note_*` 工具。首次连接可调用只读的 `lab_note_today_summary`。
- 有本机 Python 3 时，运行本技能目录中的 `scripts/lab_note_cli.py`。从本技能所在目录执行 `python3 scripts/lab_note_cli.py health`，收到 `ok: true` 后可用 `today`、`containers`、`cryo-search`、`records` 或 `record-get`。从其他目录调用时，传脚本的绝对路径；Windows 可用 `py -3` 或 `python`。系统找不到 Python 时，可用本机 Lab Note 复制的 MCP 配置中 `command` 指定的解释器运行同一脚本。用 `--help` 和子命令的 `--help` 查看实际参数。

安装到特定客户端或排查连接时，阅读随包的 `references/clients.md`，或打开[在线接入说明](https://lumyqaq.github.io/Lab-Note/#agent-guide)。连接脚本通过本机回环访问工作台。遇到权限或连接错误，只报告原因，核对是否选择了同一台电脑的本地任务及正确的工作台。凭据由工具在本机发现，不要求用户粘贴 Token 或发送数据库。工具结果会进入当前 Agent 对话，只取回答所需的记录。

## 查询和登记

1. 查询库存或培养状态时，按工具返回的名称、容器编号、批次、库位和时间回答；多条记录匹配时请用户指定目标。返回结果为空时如实说明。
2. 登记前用只读工具核对目标，向用户复述将写入的记录、数量、孔位及时间，得到确认后再提交。冻存取出前展示该批次已有的污染、低库存和超期提示；只有收到用户对红标风险的明确确认，才传 `ack_risk: true`。保留工作台对 WT 与修饰或抗性标签的校验。
3. 整理口述内容时保留原始事实，按工作台六栏目保存为草稿，用户未提供的内容留空或标为待补。需要导出时用 `lab_note_export_word` 或 `record-export-word`，返回工作台给出的文件路径。
4. 所有读写走工作台接口，勿直接打开或改写 SQLite 数据库。写入结果不明时先查询核对，避免重复登记。撤销前核对“最近一步”是否正是用户要撤回的操作，再请用户确认。

## 批量草稿

当本机服务提供批量工具时，用 `lab_note_batch_context` 核对目标，再用 `lab_note_batch_preview` 预览。优先通过 `lab_note_offer_draft` 让用户在工作台核对和保存，交接草稿后不要重复提交。只有用户明确确认同一批内容、版本和预览后，才可使用 `lab_note_batch_commit`，并保留原请求号以防重复登记。
