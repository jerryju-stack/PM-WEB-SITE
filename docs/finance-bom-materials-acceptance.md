# 单层 BOM 与共享报价 · 本地验收

2026-12-01，Windows，Node 24.22.3，pnpm 11.25.0。原始代码基线为 `b2d6fc01`。新增结构的 SQLite 迁移编号为 14。

## 复现与盘点

在原始夹具中，FDM 与 EC 的 CLP-008 各有自己的 `p08.part_price`。只修改 FDM 行后，FDM 为 ¥0.58，EC 仍为 ¥0.48，项目直接材料额从 ¥6,462,080 变为 ¥6,466,880。差额 ¥4,800 对应 FDM 的 48,000 件，EC 的 16,000 件未计入涨价。

本地 `data/project-station.sqlite` 的一致性备份为结构版本 1，财务版本数为零。另用 SQLite 备份接口从仓库已有 BOM 验收库取得结构版本 13 的副本，草稿 revision 0，批准版 revision 1。副本 SHA-256 为 `a8686375e512becd505b3a1c8dc89e4f72cb88de9af3cd33cfba303da75caccb`。同一草稿两次盘点的 JSON 逐字节一致。16 条用量属于 8 种跨产品共用件，其余 24 条各有独立物料。真实单价、附件和本机登录资料留在 Git 忽略的目录内。

在仓库根目录的 PowerShell 中执行下列命令。第一个命令列出副本中的 Case。没有本次副本的机器可先运行下文的预览脚本，使用其输出的模拟库和 Case ID。

~~~powershell
$db = '.deploy/bom-materials-baseline/native.sqlite'
$caseId = 'ab5065c9-0822-4115-af64-32eb0b340f7a'
node scripts/finance-bom-inventory.ts $db
$report = node scripts/finance-bom-inventory.ts $db $caseId | ConvertFrom-Json
$report.counts
$review = '.deploy/bom-materials-baseline/review.json'
$report.reviewTemplate | ConvertTo-Json -Depth 12 | Set-Content -Encoding utf8 $review
node scripts/finance-bom-inventory.ts $db $caseId $review
node scripts/finance-bom-trial.ts $db $caseId $review
~~~

盘点命令以 SQLite 只读模式在同一读事务中读取数据。每行带有父件、市场、期间、原始料号、规格、单位、用量输入键、各字段证据、采购凭据、原币与计价基数。明细包括物料和报价的独立判定、候选原行、可计算的金额差和未决原因。只有汇总金额时可从 `aggregates` 回到原输入。验证过的附件放在副本同级的 `uploads` 目录时，`attachmentRows` 记录表格地址和对应财务输入。

复核文件的 `fingerprint` 与输入快照绑定。`decisions` 以盘点行的 `key` 为键，每项填写 `reason` 并保存业务依据。支持以下操作。

| 操作 | 复核字段 |
| --- | --- |
| 关联已有物料 | `material` 填写报告中已确认的 `material-…` ID，基本单位须一致 |
| 单独保留物料 | `material` 填 `independent`；人工确认的新分组也可使用同一业务标识 |
| 采用一份凭据 | 在同一采购条件的各使用行将 `select` 填为同一个候选来源行键 |
| 分开采购 | 在相关行填写有合同或采购组织依据的 `purchase` 范围 |
| 暂缓 | `defer: true` 暂缓选价；`material: "defer"` 暂缓身份判定 |

`finance-bom-trial.ts` 每次在 `.deploy/bom-materials-trials` 中新建一致性副本。它先校验历史证据，再调用财务服务预览、保存和重试，并核对迁移后的审计链。已迁移的副本返回原指纹与 revision。未决草稿继续按旧行计算。已确认缺价的用量可保留数量，待取得凭据后在明细补录原币报价和计价数量。

## 隔离验收实测

每个编号由 `tests/finance-bom-materials.test.ts` 从独立夹具执行，8 项通过。仓库 `pnpm check` 运行 299 个测试，299 个通过。下列金额均为 CNY。

| 项 | 预期 | 实测 |
| --- | --- | --- |
| A1 迁移与重跑 | 40 条用量、32 个物料、8 种共用件；原四项指标对平 | 40 / 32 / 8。每台 ¥323.10，模具 ¥164,260，直接材料占比 53.85%，相对批准版差额 ¥0；总直接材料额 ¥6,462,080。重复迁移不增加 revision |
| A2 项目需求 | 卡扣 64,000 件，可追到两条用量 | FDM 48,000、EC 16,000。采购额 ¥30,720，含到岸调整 ¥32,000。两条行价格均为只读投影 |
| A3 一次改价 | ¥0.48 → ¥0.58，FDM +¥4,800，EC +¥1,600 | 两个产品入口产生同一候选。项目 +¥6,400，直接材料额 ¥6,468,480，需求仍为 64,000 件；批准基线保留 ¥0.48 |
| A4 仅改 FDM 单耗 | 4 → 5，增加 12,000 件 | FDM 60,000、EC 16,000，采购额 ¥36,480，项目直接材料额 ¥6,468,080，增加 ¥6,000 |
| A5 市场、合同、期间 | 市场分摊，合同与后续期独立 | FDM 的 7,000 / 5,000 台分别贡献 28,000 / 20,000 件。独立 EC 合同和下一期 ¥0.70 的选价都保留原值 |
| A6 单位、身份、缺项 | 千件价可换算；冲突可追溯；缺价时数量可见 | ¥480/千件得到 ¥0.48/件；件与千克、不同规格、缺料号、原币不同及同条件不同价均进入复核。确认零价显示 ¥0；缺价显示缺项及已知小计。两个缺价引用补录同一凭据后合计 ¥30,720 |
| A7 权限、冻结、并发 | 读者不能写，旧 revision 被拒，同一请求只保存一次，历史可重现 | BOM 编辑角色完成保存；读者、跨项目引用和冻结写入被拒。旧 revision 冲突，同一请求返回原回执。版本比较得出 FDM 每台 +¥0.40、EC 每台 +¥0.20，批准后再开草稿保留选价 |
| A8 故障、恢复与页面 | 事务失败全部回滚，恢复后审计可验，真实路由可操作 | 在插入用量时注入故障，revision 与物料表均回到原值。重试成功，备份恢复后快照摘要、外键、历史证据均通过。桌面和手机均完成按物料定位、改价、预览、保存及刷新 |

## 归档与待确认数据

- 在结构版本 11 的旧库副本上，归档财务 Case 有 336 条可追溯的展示明细。全部保留旧计算，副本升级后历史证据通过校验。
- CASE-001 的另一份本地验收副本含 348 条财务展示行。附件有 390 条组件记录，其中 380 条用量大于零，326 条通过产品、市场与工作表行地址关联到财务明细。另有 54 条正用量附件行缺少匹配的逐行财务报价。10 条零用量记录也保留在清单内。
- 采购复核需要料号主数据及基本单位、规格或换算凭证，并需确认供应商、合同或采购组织、原币、计价数量和有效期。归档附件行与财务报价行的关联只证明出处。身份和采购范围的未决项继续沿用历史值。
- 采购金额按原币报价、计价基数、当期 Case 汇率和预测需求计算。直接材料额另含每基本单位到岸调整；一次性模具按现有资产引用计费。选价粒度为 Case 的经营期间，报价有效区间必须覆盖相应使用行。期间内不能唯一选价的记录留待复核。

## 复验入口与文件

~~~powershell
node --test tests/finance-bom-materials.test.ts
pnpm check
node scripts/verify-finance-bom-v7.mjs
node scripts/verify-finance-bom-archive.mjs
node scripts/finance-bom-preview.ts --shared
~~~

预览使用 127.0.0.1:18768，打印草稿、批准版和本机随机登录文件的位置。`--shared --reuse` 可重新打开已生成的验收 Case。浏览器脚本使用本机 Chrome 与 Playwright。归档回归从本机已有的 CASE-001 清单创建新副本，覆盖 8 个市场、32 个年度成本、读者权限和旧报价保存，验证 1440 / 390 像素与浅色 / 深色四种组合。

| 调整 | 主要文件 |
| --- | --- |
| 只读盘点、来源与隔离试算 | `lib/finance-bom-inventory.ts`、`lib/finance-bom-components.ts`、`scripts/finance-bom-inventory.ts`、`scripts/finance-bom-trial.ts` |
| SQLite、快照与备份 | `lib/migrations.ts`、`lib/finance-schema.ts`、`lib/finance-bom-storage.ts`、`lib/finance-contracts.ts`、`lib/snapshots.ts` |
| 报价投影、保存和版本对比 | `lib/finance-bom-model.ts`、`lib/finance-bom-commands.ts`、`lib/finance-business.ts`、`lib/finance-bom-workspace.ts`、`lib/finance-preview.ts`、`lib/finance.ts`、`lib/finance-comparison-sources.ts` |
| 页面与验收 | `src/finance-bom.ts`、`src/finance.css`、`scripts/finance-bom-preview.ts`、两个 BOM 浏览器脚本、`tests/finance-bom-materials.test.ts`、`tests/finance-shared-draft.test.ts` |
