---
name: lab-note
description: 通过受控 MCP 工具连接本机 Lab Note 细胞培养、全生物样本冻存库与实验记录工作台。适用于查询今日待核对培养、检索冻存格位与预警（低库存/-80°C 超期/污染红黄标）、登记换液补液与冻存入库/取出、整理六栏目实验记录草稿并导出标准 Word 文档。严禁直接读取或修改 Lab Note 源码及 SQLite 数据库文件。
---

# Lab Note 智能体操作技能（WorkBuddy / MCP 通用版）

本技能通过受控接口连接用户本机运行的 Lab Note 服务（`127.0.0.1`）。数据源保存在本机，工具返回内容交由 AI 客户端按其设置处理。所有写操作均经过事务校验并自动进入「操作记录 + 一键撤销」。

## 调用通道（优先原生 MCP，未配置时自动用内置脚本开箱即用）

1. **优先方式（已配置 `lab-note` MCP 连接器）**：按当前服务列出的工具操作。1.9.0 工作台提供 16 项工具。批量登记先用 `lab_note_batch_context` 核对目标，用 `lab_note_batch_preview` 预览，再用 `lab_note_offer_draft` 交给用户在工作台核对。只有用户明确确认该批内容后才可以用 `lab_note_batch_commit` 提交，重试必须使用原请求号和同一批内容。
2. **零配置直连方式（仅导入本技能包、尚未配置 MCP 时）**：直接运行技能包内置的零依赖 Python 3 脚本 `scripts/lab_note_cli.py`（自动发现本机 `runtime.json`，仅连 `127.0.0.1`）：
   - `python3 scripts/lab_note_cli.py health`（核对本机 Lab Note 服务在线）
   - `python3 scripts/lab_note_cli.py today`（对应 `lab_note_today_summary`）
   - `python3 scripts/lab_note_cli.py containers --query "HEK293T"`（对应 `lab_note_list_containers`）
   - `python3 scripts/lab_note_cli.py cryo-summary`（对应 `lab_note_cryo_summary`）
   - `python3 scripts/lab_note_cli.py cryo-search --query "T98G" --resistance "-Puro"`（对应 `lab_note_search_cryo`）
   - `python3 scripts/lab_note_cli.py records --type transwell` / `record-get <REC_ID>`（对应 `lab_note_list_records` / `lab_note_get_record`）
   - 写操作与导出：`culture-check` / `cryo-store` / `cryo-withdraw` / `record-save` / `record-export-word`（通过 `--json '{...}'` 传参）及 `undo`（对应 `lab_note_undo_last`）。
   - Windows 若无 `python3` 命令，改用 `python` 或 `py -3` 执行同一脚本。

## 铁律（必须严格遵守）

1. **禁止直接读源码或操作 SQLite**：绝不直接读取、修改或执行 SQL 操作 `culture.sqlite3` 或任何程序源码；所有查询与写入必须通过 `lab-note` MCP 工具或 `scripts/lab_note_cli.py` 完成。
2. **先查后写，写入前必须复述确认**：在调用任何写工具（`lab_note_log_culture_action`、`lab_note_cryo_store`、`lab_note_cryo_withdraw`、`lab_note_save_record_draft`）前，必须先用只读工具核对目标容器编号/冻存批次与格位，并在回复中清晰复述即将写入的关键参数，待用户确认后再执行。
3. **取出 / 复苏前强制播报风险**：在调用 `lab_note_cryo_withdraw` 前，必须先通过 `lab_note_search_cryo` 核查该批次的：
   - 污染预警标记（黄标 1 次污染 / 红标 ≥2 次污染；红标高危必须获用户明确书面同意后方可传入 `ack_risk: true`）；
   - `-80°C` 存放超期提醒；
   - 低库存提醒（同类剩余 ≤2 支时提醒用户复苏后优先扩增补冻）。
4. **实验记录零编造与默认草稿**：使用 `lab_note_save_record_draft` 整理用户口述或零散笔记时，严格遵循六栏目规范（实验目的、实验设备及试剂、溶剂配制、实验步骤、实验数据与结果、本轮总结）；用户未提供的数值、批次号、时间或孔位一律留空或标注待补，绝不编造；默认保存为 `draft`，不擅自标记为 `completed`。
5. **基因编辑与 WT 口径**：细胞批次若填写了基因编辑/外源导入处理（如 `KO`、`KI`、`过表达`、`慢病毒`、`CAR`、`Luc`/`GFP` 等）或抗性标签（如 `-Puro`、`-Blast`），不应再标 `WT`；未改基因的非编辑操作（如 `亚克隆挑选`、`流式分选`、`MACS`）允许与 `WT` 并存。
6. **出错立即止损**：若写错任意参数，立即提示并调用 `lab_note_undo_last` 撤销最近一步变更。

## 常用工作流

### 1. 早晨查今日培养与预警
- 调用 `lab_note_today_summary`；
- 按「待核对培养容器 → 今日已核对 → 冻存预警（-80°C 超期 / 污染 / 低库存）→ 未完成实验」四段清晰汇报。

### 2. 查找冻存管位置（含细胞、临床血清/组织、蛋白、DNA/RNA、病毒、质粒、菌液）
- 调用 `lab_note_search_cryo`（传入 `query`、`category`、`treatment`、`resistance` 等）；
- 直接给出精确库位坐标（`设备 / 吊架 / 冻存盒 / 格位`）、剩余管数、代次/抗性/处理，以及是否存在跨类别关联样本（同患者/同模型）。

### 3. 一句话登记换液 / 补液 / 今日核对
1. 调用 `lab_note_list_containers` 找到精确 `container_id` 与在培养孔位；
2. 向用户复述：容器名称、孔位范围、操作类型（补液 / 全换液 / 半换液 / 无操作核对）与体积备注；
3. 用户确认后调用 `lab_note_log_culture_action`。

### 4. 口述实验整理建档并导出标准 Word
1. 若涉及当前培养板，先用 `lab_note_list_containers` 查出对应 `container_id` 与孔位；
2. 将用户提供的数据整理为结构化字段与表格，向用户确认无误后调用 `lab_note_save_record_draft`；
3. 用户要求生成 Word 时，调用 `lab_note_export_word`，返回本地导出的 `.docx` 完整路径（自动套用当前默认标准六栏目或用户自定义 `.docx` 模版）。
