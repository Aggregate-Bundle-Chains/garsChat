---
name: weekly-report
description: Write a weekly, monthly or project status report (周报 / 月报 / 工作汇报 / báo cáo tuần) from notes, task lists, chat logs or files. Use when the user asks to summarise their work for a period, prepare a report for a manager, or turn rough notes into a structured progress update.
when-to-use: 周报, 月报, 工作总结, 进度汇报, weekly report, status update, monthly summary, báo cáo công việc
metadata:
  owner: gars bot
  category: office
---

# Weekly / monthly status report

Turn the user's raw material into a report a manager can read in two minutes.

## 1. Collect the input

- Use what the user pasted. If they point to files and the **Local files - desktop** tools are available, read them: `read_document` for .docx/.xlsx/.pptx/.pdf, `read_text_file` for text and Markdown.
- If key facts are missing, ask **one** short question listing everything you need (period, audience, project names). If the user says "just write it", proceed and mark gaps as `[待补充]` / `[TBD]`.
- Never invent numbers, dates, names or results. Only use facts from the input.

## 2. Structure

Use this order (translate the headings to the user's language):

1. **Header** – report title, period (e.g. 2026-12-07 ~ 2026-12-11), author/team.
2. **Summary (本周概要)** – 2–4 sentences: the most important outcome, overall status (on track / at risk / blocked).
3. **Completed (本周完成)** – grouped by project or goal. Each item: what was done → result/impact, with numbers when available. Lead with the outcome, not the activity.
4. **In progress (进行中)** – item, % or stage, expected finish date.
5. **Risks & blockers (风险与问题)** – what, impact, what help is needed and from whom. Omit the section if there are none; do not write "none".
6. **Next period plan (下周计划)** – concrete, verifiable items with owners and dates.
7. **Support needed (需要协调)** – only if there is something.

For a **monthly** report add a short "Key metrics" table (metric, target, actual, change) and a "Lessons learned" paragraph.

## 3. Style

- Reply in the user's language. Chinese reports use concise 公文-style phrasing: 短句、动宾结构、少用形容词.
- Prefer bullet points; one line per item; bold the key result.
- Status markers: ✅ done, 🔄 in progress, ⚠️ risk, ⛔ blocked.
- Keep it to one page unless asked otherwise.

## 4. Deliver

- Show the report in the chat as Markdown.
- If the desktop tools are available, offer to save it. On yes, call `write_document` with a `.docx` path the user chooses (default `周报_<YYYY-MM-DD>.docx` in a granted read-write folder) and pass the same Markdown. The user confirms the write on their computer.
