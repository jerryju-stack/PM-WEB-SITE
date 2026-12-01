# SQLite 外部 BOM 查询契约 v1

迁移 16 提供三个只读视图。每次查询均绑定 `project_id` 和 `case_version_id`。两者都是 TEXT，本地作用域对应财务表的 `project_id, version_id`。本地财务草稿的并发 revision、总成修订和企业外部版本分别保存。

| 视图或表 | 键与字段 | 含义 |
| --- | --- | --- |
| `finance_external_material_v1` | `material_id, system_id, client, external_material_no` | 从物料原记录的 `external.system/client/part` 投影。三个标识均为非空文本并原样比较，整组 NULL 表示未映射。同一 Case 内三元组唯一。 |
| `finance_external_header_v1` | `definition_id, revision_id, parent_material_id, base_yield, base_unit` | 总成定义标识可跨修订复用。修订键定位该 Case 内的一条表头。基准量为十进制文本，基本单位与父物料一致。 |
| `finance_bom_external_headers` | `revision_id, system_id, client, category, bom_no, alternative, external_version, plant, usage, valid_from, valid_to` | 每修订可挂一个外部表头。前五个外部标识必填。可选外部版本、工厂、用途参与外部唯一键，NULL 分别按同一个未知值判重。有效期为可空日期上下文。 |
| `finance_external_position_v1` | `revision_id, position_id, slot, display_order, parent_material_id, child_material_id, base_yield, base_unit, quantity, unit, mode, child_revision_id` | 按稳定位置区分重复子件。位置用量是每基准批次的数量。排序字段只控制展示。 |
| 同一位置视图 | `root_usage, product, market, period, mapped, external_node` | 每个适用成品入口及市场、期间各一行，市场专用选用优先。未引用的修订保留位置，范围列为 NULL。一个位置可在多条成品范围中出现。该视图供结构查询，预测需求与金额由服务端沿路径计算。 |
| `finance_bom_external_nodes` | `revision_id, position_id, external_node` | 两个复合外键分别指向同 Case 的外部表头和实际所属位置。一个表头内外部节点唯一。未映射位置仍出现在视图中，`mapped=0`。 |

物料、表头、节点的外部编号都按文本绑定。例如合成料号 `00000018` 可用于 Client `100` 和 `200`。查询结果保留全部前导零。两条装配位置使用相同子件时，用各自的位置键或外部节点分别定位。

三条带绑定参数的 SQL 可由 SQLite 客户端依次执行。专项测试直接加载这份文件，绑定合成数据并断言结果。[正查、反查与表头明细查询](sql/finance-bom-external-v1.sql)

可在隔离库内通过 `financeService(store).saveOfflineBomMappings(actor, project, version, {revision, requestKey, reason, records}, context)` 写映射。记录种类为 `material`、`header` 或 `position`，每项提供本地 `key` 与 `external` 对象，传入 NULL 可清除对应关系。删除表头关联时，须在同一批清除其节点。该本地入口沿用 BOM 编辑权限、共享草稿、并发修订、审计及回执。网站使用独立的正常 BOM 命令保存结构。空映射 Case 可完整试算、批准和恢复。

迁移先只读扫描既有物料记录。如发现不完整或重复的外部三元组，报告项目、Case、物料键和冲突原值，迁移回滚。需由负责主数据的人员确认归属。完整 DDL、索引、视图与冻结触发器见 [迁移实现](../lib/finance-bom-mappings.ts)。
