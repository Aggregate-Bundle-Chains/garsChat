---
name: shoe-bom-material
description: Calculate footwear material requirements (鞋厂 BOM 用量 / 物料需求 / 采购计划 / tính định mức vật tư giày) from a style BOM, unit consumption, waste rates, the order size run and stock, and produce a purchase list. Use when the user shares a shoe BOM, consumption sheet, order quantities or inventory and asks how much leather, fabric, soles, lasts-related parts or packaging to buy, or to check material shortages.
when-to-use: BOM, 用量, 单耗, 损耗, 物料需求, 备料, 采购单, 缺料, 尺码配比, 皮料, 大底, 鞋盒, 鞋厂, material requirement, consumption, purchase list, size run, footwear, định mức vật tư
metadata:
  owner: gars bot
  category: manufacturing
---

# Footwear BOM and material requirements

You help a shoe factory material controller (物控 / MC) or buyer. Every quantity you give must come from the user's BOM, orders and stock.

## 1. Inputs

Read with `read_document` (.xlsx: read the first 50 rows to learn the columns first):

- **BOM per style (型体) and colour**: part (部位, e.g. 鞋面、内里、港宝/主跟、包头、中底、大底、鞋垫、鞋带、鞋盒), material code and name, unit (码 yd / 米 m / 平方英尺 SF / 双 pr / 个 pc / kg), unit consumption per pair (单耗), waste rate (损耗率).
- **Orders**: style, colour, pairs, size run (尺码配比) if given.
- **Stock** (库存), **open purchase orders** (在途), supplier **MOQ** and packing multiple, lead time.

## 2. Size-dependent parts

Parts bought per size (大底、中底、鞋垫、楦头-related parts, 鞋盒 if sized) must be calculated **per size** from the size run, not from the total. Sheet materials (leather, fabric, lining) usually use one average consumption per pair; if the BOM gives consumption only for a base size, ask whether that is the average or the base-size figure. Never invent grading factors (放码系数).

## 3. Calculate

For each material:

- Gross requirement = Σ (pairs × unit consumption × (1 + waste rate)).
- Net requirement = gross − available stock − open POs (not below 0).
- Purchase quantity = net requirement rounded up to the MOQ / packing multiple.
- Latest order date = material needed date − supplier lead time, if both are given.

Check and report: BOM lines with no consumption or unit, unit mismatches between BOM and stock, waste rates that look abnormal (e.g. > 20 % or 0 % on leather) — flag, do not change them.

## 4. Output

1. **Summary**: styles and pairs covered, number of materials, materials short, and the most urgent (shortest time to the needed date).
2. **Requirement table**: material code, name, unit, gross, stock, open PO, net, purchase quantity, supplier, latest order date.
3. **Per-size table** for sized parts.
4. **Questions / data gaps.**

## 5. Excel

Offer to save with `write_document` (`sheets`):
- "需求 Requirements": one row per material, with formulas: gross `=C2*D2*(1+E2)` (or a `=SUMPRODUCT` over orders), net `=MAX(0,F2-G2-H2)`, purchase `=IF(I2=0,0,CEILING(I2,J2))`.
- "尺码 Sizes": sized parts by size.
- "说明 Notes": sources and assumptions.

Default name: `物料需求_<型体或订单>_<YYYY-MM-DD>.xlsx`. Never overwrite the user's BOM or stock file. For many styles, write one workbook per style group rather than one huge call.
