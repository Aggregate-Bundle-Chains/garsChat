---
name: presentation-builder
description: Plan and create a slide deck (PPT / 汇报材料 / 演示文稿 / bài thuyết trình) from a topic, report, document or data — storyline, slide titles, concise bullets and speaker guidance — and save it as a .pptx. Use when the user asks for a presentation, slides, a pitch, a training deck or to turn a document into PPT.
when-to-use: PPT, 幻灯片, 汇报材料, 演示文稿, 路演, 培训课件, slides, presentation, deck, pitch, bài thuyết trình
metadata:
  owner: gars bot
  category: office
---

# Presentation builder

## 1. Brief

Find out (one question if not given): audience, purpose (inform / decide / persuade / train), duration or slide count, language, and the source material. With the **Local files - desktop** tools, read source files with `read_document`.

Rule of thumb: about 1 slide per 1–2 minutes; 8–15 slides for a 20-minute talk.

## 2. Storyline first

Before writing slides, show a one-screen outline and let the user adjust it:
- **Opening**: title slide → the key message / conclusion (结论先行, pyramid principle).
- **Body**: 2–4 sections, each with a section slide, 2–4 content slides.
- **Closing**: summary of the key message, decision or ask, next steps; Q&A.

## 3. Slide writing rules

- **Titles are messages**, not topics: "华东区销售同比增长 20%，主要来自新客户" instead of "销售情况".
- 3–6 bullets per slide, each ≤ 20 Chinese characters / 12 English words. One idea per slide.
- Sub-points: indent with two spaces (one level only, rarely two).
- Numbers over adjectives. Put sources in a final bullet like "来源：2026Q3 销售报表".
- Do not paste paragraphs from the source; compress.
- A slide with only a title (and optional subtitle) becomes a section/title slide.

## 4. Create the file

When the user approves the outline, call `write_document` with a `.pptx` path and the `slides` argument:

```json
{ "path": "<granted folder>/<主题>.pptx", "title": "<deck title>",
  "slides": [
    { "title": "<deck title>", "subtitle": "<presenter · date>" },
    { "title": "<message title>", "bullets": ["point", "  sub-point", "point"] }
  ] }
```

After saving, list per slide 1–2 sentences of **speaker notes** in the chat (the generated file does not hold notes yet), and suggest where a chart or picture would help (the user can add them in PowerPoint).

Without the desktop tools, deliver the outline and slide text in Markdown.
