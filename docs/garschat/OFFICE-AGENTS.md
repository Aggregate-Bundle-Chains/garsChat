# 预置办公 Agent 与 Skills

gars bot 自带 10 个 Skill（7 个通用办公、3 个制鞋厂生产）和 9 个预置 Agent。Skill 是写给模型的工作流程说明；Agent 把模型、说明、Skill 和桌面文件工具组合在一起，用户在 Agent 列表里直接选用。

## Skills（`skill/`）

服务启动时从仓库根目录的 `skill/` 加载（可用 `DEPLOYMENT_SKILLS_DIR` 改路径），对所有启用了 Skills 的用户只读可见，不写数据库。修改后重启后端生效。

| Skill | 用途 |
|---|---|
| `weekly-report` | 周报 / 月报 / 进度汇报 |
| `meeting-minutes` | 会议纪要：议题、决议、行动项（负责人 + 截止日期）、群通知 |
| `contract-review` | 合同审阅：风险等级表、可替换的修改条款、缺失条款；附 `references/checklist.md` 审查清单 |
| `excel-data-report` | 表格分析：数据质量检查、汇总、环比 / 同比、异常；生成带公式的 Excel |
| `presentation-builder` | 先出汇报逻辑，再写结论先行的幻灯片，生成 16:9 PPT |
| `business-email` | 中 / 英 / 越南语商务邮件：撰写、回复、润色、翻译、催款、致歉 |
| `document-summary` | 长文档摘要、要点和截止日期提取、两个版本对比 |
| `shoe-production-planning` | 鞋厂排产：按裁断 / 针车 / 成型 / 包装产能和交期排产，线别负荷，交期风险与加班 / 调线方案 |
| `shoe-quality-inspection` | 鞋厂品质：AQL 抽检方案、不良分类、验货报告、8D 报告；附 `references/aql.md`、`references/defects.md` |
| `shoe-bom-material` | 鞋厂物料：按 BOM、单耗、损耗率、尺码配比算物料需求，扣库存和在途，出采购清单 |

所有 Skill 都约定：有桌面端时用 `read_document` 读文件、用 `write_document` 另存新文件（不覆盖原文件，写入需用户在电脑上确认）；没有桌面端时在对话中输出结果。

`packages/api/src/skills/__tests__/garsOfficeSkills.test.ts` 用 LibreChat 自己的加载器校验这些文件（格式错误会导致服务启动失败）：

```powershell
cd packages\api
npx jest src/skills/__tests__/garsOfficeSkills.test.ts
```

## 预置 Agent

| id | 名称（zh / en） | Skills | 分类 |
|---|---|---|---|
| `agent_gars_office_assistant` | gars 办公助手 / gars Office Assistant（置顶推荐） | 全部 | general |
| `agent_gars_office_weekly_report` | 周报助手 / Weekly Report Writer | weekly-report | general |
| `agent_gars_office_meeting_minutes` | 会议纪要助手 / Meeting Minutes | meeting-minutes, business-email | general |
| `agent_gars_office_contract_review` | 合同审阅助手 / Contract Reviewer | contract-review, document-summary | general |
| `agent_gars_office_data_analyst` | 数据分析助手 / Spreadsheet Analyst | excel-data-report | finance |
| `agent_gars_office_presentation` | PPT 助手 / Slide Deck Builder | presentation-builder, document-summary | general |
| `agent_gars_office_shoe_planner` | 鞋厂排产助手 / Footwear Production Planner | shoe-production-planning, excel-data-report | production |
| `agent_gars_office_shoe_quality` | 鞋厂品质助手 / Footwear Quality Inspector | shoe-quality-inspection, excel-data-report | production |
| `agent_gars_office_shoe_material` | 鞋厂物料助手 / Footwear Material Planner | shoe-bom-material, excel-data-report | production |

`production`（生产制造）是 gars 新增的智能体市场分类，服务启动时自动创建（`packages/data-schemas/src/methods/agentCategory.ts`）。

定义在 `config/office-agents.js`。

### 创建或更新

需要先有一个管理员账号（`npm run create-user`），并确认要用的模型端点可用。

```powershell
npm run seed-office-agents -- --owner=admin@example.com --provider=DeepSeek --model=deepseek-flash
```

| 参数 | 说明 |
|---|---|
| `--owner=<email>` | Agent 的所有者（必填） |
| `--provider=<端点>` | `openAI`、`anthropic`、`google`，或自定义端点名（`DeepSeek`、`Qwen`、`Private`）（必填） |
| `--model=<模型>` | 该端点提供的模型（必填） |
| `--lang=zh\|en` | 名称、简介、开场问题的语言，默认 `zh`。说明文字为英文并要求模型使用用户的语言回复 |
| `--tools=web_search,execute_code,file_search` | 附加内置工具；每项都需要对应服务已配置 |
| `--no-desktop` | 不挂载桌面文件工具 `gars-local-fs` |
| `--private` | 不对所有人共享（默认所有人可查看和使用） |
| `--dry-run` | 只显示将创建 / 更新哪些 Agent |

脚本可重复运行：Agent 使用固定 id，再次运行会原地更新（保留版本历史），不会重复创建；权限写入是幂等的。用户在界面里手动改过的内容会被再次运行覆盖。

### 使用前提

- 用户角色需要有 Agents 使用权限（默认开启），使用桌面文件工具还需要 MCP 使用权限。
- 桌面文件工具需要用户打开 gars bot 桌面端并登录（见 [DESKTOP-BRIDGE.md](./DESKTOP-BRIDGE.md)）。没有连接桌面时，Agent 仍可处理上传的文件和粘贴的文本。
- 测试：`npx jest -c config/jest.config.js config/__tests__/seed-office-agents.spec.js`（内存 MongoDB，不连真实数据库）。
