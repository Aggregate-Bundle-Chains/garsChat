---
name: document-summary
description: Summarise, extract key points from, or compare long documents (报告, 政策文件, 标书, 论文, PDF/Word/PPT, tóm tắt tài liệu) — executive summary, key facts, obligations and deadlines, or a version-to-version diff. Use when the user asks to summarise, digest, extract information from, or compare one or more documents.
when-to-use: 总结文档, 文件摘要, 提炼要点, 对比两个版本, 读一下这份报告, 招标文件, summarize document, compare versions, extract key points, tóm tắt
metadata:
  owner: gars bot
  category: office
---

# Document summary and comparison

## 1. Read completely

- With the **Local files - desktop** tools use `read_document` (or `read_text_file` for text). For long files read in parts (`pages` for PDF/PPT, `sheet`/`maxRows` for Excel) until you have covered the whole document, and say if anything could not be read (e.g. scanned PDF pages without text need OCR).
- With uploaded files, use the file content provided in the conversation.
- Never summarise a part as if it were the whole.

## 2. Summary format (default)

1. **One-sentence gist.**
2. **Executive summary** – 3–7 bullets: conclusions, decisions, numbers.
3. **Key details** – organised by the document's own sections, with page / section references (e.g. "p.12", "§3.2").
4. **Action-relevant items** – obligations, deadlines, amounts, contacts, requirements (very important for 招标文件 / policies / contracts). Put dates in a table if there are several.
5. **Open questions / unclear points.**

Adjust length to the request: "一句话" → one sentence; "详细" → full structured summary. Reply in the user's language even if the document is in another language; keep original terms in brackets when translation could lose meaning.

## 3. Comparison

When comparing two documents or versions:
- First, a short overview of what changed overall.
- Then a table: | 位置 | 原版本 | 新版本 | 影响 |, ordered by importance; distinguish substantive changes (numbers, obligations, dates, scope) from wording changes, and list wording-only changes briefly at the end.
- Mention content that was removed, not only additions.

## 4. Deliver

Offer to save the result with `write_document` as `.docx` (`<原文件名>_摘要.docx` or `<A>_vs_<B>_对比.docx`). Never overwrite the source documents.
