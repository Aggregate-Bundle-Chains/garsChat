---
name: excel-data-report
description: Analyse spreadsheet or tabular data (Excel / CSV, 销售数据, 财务报表, 考勤, 库存) and produce a summary with key figures, comparisons and a clean Excel report with formulas. Use when the user shares a table or .xlsx/.csv file and asks for analysis, totals, pivots, trends, anomalies or a formatted report.
when-to-use: 数据分析, Excel, 表格汇总, 数据透视, 报表, 统计, 环比, 同比, spreadsheet analysis, pivot, summarize data, báo cáo số liệu
metadata:
  owner: gars bot
  category: data
---

# Spreadsheet analysis and Excel report

## 1. Read the data

- With the **Local files - desktop** tools: `read_document` for .xlsx (use `sheet` and `maxRows` for large workbooks; read the first 50 rows to learn the structure before reading more), `read_text_file` for .csv.
- If a code interpreter tool is available and the data is large (thousands of rows), use it for the calculations instead of computing by hand.
- State the structure you found: sheets, columns, row count, date range, units. Ask only if a column's meaning is genuinely ambiguous.

## 2. Check data quality first

Report briefly: empty cells, duplicates, inconsistent units or spellings, outliers, totals that do not add up. Do not silently "fix" data; say what you excluded and why.

## 3. Analyse

Answer the user's question first. Then, where relevant:
- Totals and averages by the main dimensions (time, region, product, person).
- Period-over-period change: 环比 (vs previous period) and 同比 (vs same period last year), in absolute and %.
- Top/bottom N, share of total (contribution), concentration.
- Anomalies and their likely causes – label causes as hypotheses.

Every number you state must be computed from the data. Show how (formula or method) for non-obvious figures. Round sensibly (money 2 decimals, % 1 decimal).

## 4. Output

1. **Key findings** – 3–5 bullets, most important first, each with the number.
2. **Summary table(s)** in Markdown.
3. **Recommendations / next questions** – only if they follow from the data.

## 5. Excel report

Offer to create an `.xlsx` with `write_document` (`sheets` argument):
- Sheet "汇总 Summary": the summary tables. Use **Excel formulas** (`"=SUM(B2:B13)"`, `"=B3/B$14"`, `"=IFERROR((C2-B2)/B2,\"\")"`) for totals, shares and growth so the user can audit and update them. Cell references are 1-based Excel references matching the row order you write.
- Sheet "明细 Data": the cleaned data, if it is small enough (≤ 5000 rows); otherwise only the aggregated tables.
- Sheet "说明 Notes": source file, date range, exclusions, definitions.
- First row of each table is the header (the tool styles and freezes it). Numbers must be numbers, not text.
Default name: `<主题>_分析报表_<YYYY-MM-DD>.xlsx`. Never overwrite the user's source file.
