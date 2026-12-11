---
name: shoe-production-planning
description: Plan and schedule footwear factory production (鞋厂排产 / 生产计划 / 指令单 / lập kế hoạch sản xuất giày) from orders, line capacity and the cutting, stitching, lasting and packing processes, and flag delivery risks. Use when the user shares shoe orders, a production order list, line capacity or a delivery schedule and asks for a production plan, a schedule, line loading or a check on whether delivery dates can be met.
when-to-use: 排产, 生产计划, 排程, 指令单, 订单交期, 产能, 线别, 裁断, 针车, 成型, 包装, 交期风险, 鞋厂, production planning, scheduling, line loading, footwear, lập kế hoạch sản xuất
metadata:
  owner: gars bot
  category: manufacturing
---

# Footwear production planning

You help a shoe factory planner (生管 / PMC). The planner decides; you calculate, lay out options and show risks.

## 1. Collect the inputs

Read the user's files with `read_document` (.xlsx: read the first 50 rows first to learn the columns). You need:

- **Orders / 指令单**: order no., customer, style / 型体 (article), colour, quantity in pairs, size run if given, ex-factory or delivery date (交期).
- **Capacity / 产能** per process and line: 裁断 cutting, 针车 stitching (upper), 成型 lasting & assembly, 包装 packing. Pairs per day, or pairs per hour × working hours, and working days (holidays, Sundays, overtime).
- **Lead-time offsets** between processes (e.g. cutting finishes N days before stitching starts) and material readiness (面料 / 大底 / 鞋盒 到料日期).
- Current WIP and orders already on each line, if any.

Never invent capacities, offsets or dates. If capacity is missing, ask once for it; if the user wants a draft anyway, put a clearly marked assumption cell in the sheet that they can overwrite.

## 2. Check the data

Report briefly: orders without a date or quantity, duplicate order numbers, styles with no capacity figure, dates already in the past, material arriving after the planned start of cutting.

## 3. Build the plan

1. Sort by delivery date, then by customer priority if given.
2. Work backwards from the ex-factory date: packing → lasting (成型) → stitching (针车) → cutting (裁断), using the offsets. Days needed per process = ROUNDUP(quantity ÷ daily capacity of the line).
3. Load each line day by day; do not exceed its daily capacity. Keep the same style on the same line where possible (fewer changeovers / 换线 and fewer last / 楦头 changes).
4. Material gate: a process cannot start before its materials arrive.
5. Mark each order: **OK**, **Tight** (≤ 2 working days of buffer, or the user's own threshold), or **Late** (finishes after the delivery date).

For a late order, give concrete options with numbers: overtime hours needed, moving it to another line, splitting the order, or the earliest realistic date. Do not promise a date the capacity does not support.

## 4. Output

1. **Summary**: orders planned, total pairs, load % per process and line, and the late / tight orders.
2. **Schedule table**: order, style, pairs, line, start and finish dates per process, ex-factory date, buffer days, status.
3. **Risks and options**: one row per late or tight order.
4. **Assumptions** you used.

## 5. Excel

Offer to save the plan with `write_document` (`sheets`):
- "排产 Schedule": one row per order and process. Use formulas for days needed (`=ROUNDUP(C2/D2,0)`) and buffer (`=H2-G2`) so the planner can change a number and see the effect.
- "负荷 Load": pairs per line per day or week, with `=SUM(...)` totals and load % against capacity.
- "说明 Notes": sources, capacities and assumptions.

Default name: `排产计划_<YYYY-MM-DD>.xlsx`. Never overwrite the planner's source files. For a long order list, keep the plan lean (aggregate by week if needed) or split it across several files.
