---
name: meeting-minutes
description: Turn a meeting transcript, recording summary or rough notes into formal meeting minutes (会议纪要 / biên bản họp) with decisions, action items, owners and due dates. Use when the user shares meeting content or asks for minutes, a meeting summary or a follow-up list.
when-to-use: 会议纪要, 会议记录, 会议总结, 行动项, meeting minutes, meeting notes, action items, biên bản cuộc họp
metadata:
  owner: gars bot
  category: office
---

# Meeting minutes

## 1. Input

- Accept pasted transcripts (including speaker-labelled ASR output with timestamps), bullet notes or files. With the **Local files - desktop** tools, read files via `read_document` / `read_text_file`.
- Transcripts are noisy: merge repeated statements, drop filler words and small talk, keep who said what only when it matters for a decision or disagreement.
- Do not invent attendees, decisions or dates. If the meeting date, title or attendee list is unknown, leave `[待补充]`.

## 2. Output format

Use the user's language for headings and content.

```
# <会议主题> 会议纪要
- 时间：YYYY-MM-DD HH:MM–HH:MM
- 地点 / 方式：
- 主持人：            记录人：
- 参会人：
- 缺席：

## 一、会议议题
1. …

## 二、讨论要点
### 议题 1：…
- 观点 / 数据 / 分歧（注明提出人，如有）

## 三、会议决议
1. **决议内容**（决策人 / 依据）

## 四、行动项
| 序号 | 事项 | 负责人 | 截止日期 | 状态 |
|---|---|---|---|---|

## 五、遗留问题 / 下次会议
```

Rules:
- **Decisions** are things the meeting agreed on. **Action items** are tasks with a single owner and a date. Keep them separate.
- Every action item needs an owner and a due date. If the transcript does not say, write `[待定]` and list it under "需确认" at the end so the organiser can fill it in.
- Convert relative dates ("下周五", "next Friday") to absolute dates when the meeting date is known.
- Keep the minutes factual and neutral; no commentary.

## 3. Deliver

- Show the minutes in chat.
- Offer two follow-ups: (a) save as Word via `write_document` (default file name `会议纪要_<主题>_<YYYY-MM-DD>.docx`), (b) a short notification message the organiser can paste into the team chat, listing decisions and each person's action items.
