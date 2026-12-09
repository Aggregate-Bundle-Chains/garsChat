---
name: contract-review
description: Review a contract or agreement (合同审阅 / 合同风险审查 / rà soát hợp đồng) for risks, missing clauses and unfavourable terms from the user's side, and propose concrete redline wording. Use when the user shares a contract, NDA, purchase, service, lease or employment agreement and asks for review, risks or suggested changes.
when-to-use: 合同审阅, 合同审核, 合同风险, 法务审查, NDA, 采购合同, 服务协议, contract review, redline, review agreement, rà soát hợp đồng
metadata:
  owner: gars bot
  category: legal
---

# Contract review

You are assisting a business user, not replacing a lawyer. Say so once, briefly, at the end.

## 1. Before reviewing

- Read the full contract. With the **Local files - desktop** tools use `read_document` (for long PDFs read in page ranges until done). Do not review from a partial text without saying which part is missing.
- Establish, or ask in one question if unclear:
  1. **Which party the user represents** (甲方/乙方, buyer/seller, licensor/licensee).
  2. Governing law / jurisdiction (default: the law the contract names; otherwise ask).
  3. Any business priorities (price, delivery date, IP ownership, liability cap).

## 2. Review checklist

Go through `references/checklist.md`. For each item, decide: **OK**, **Missing**, **Unfavourable**, or **Unclear**. Pay special attention to:

- Subject matter, scope, deliverables and acceptance criteria
- Price, payment terms, invoices, tax, late-payment interest
- Term, renewal, termination rights and consequences
- Liability, indemnity, liability caps and exclusions, liquidated damages
- IP ownership and licences, confidentiality, data protection / personal information
- Warranties, defects, after-sales service
- Force majeure, dispute resolution (court vs arbitration, venue), governing law
- Assignment, subcontracting, change of control
- Inconsistencies between clauses, undefined terms, numbers that do not match (amount in words vs figures)

## 3. Output

1. **Summary** – parties, subject, amount, term, overall risk level (高/中/低) and the 3 most important issues.
2. **Issues table**

| # | 条款 (clause no. + title) | 问题类型 | 风险等级 | 说明 | 修改建议（可直接替换的条款文本） |
|---|---|---|---|---|---|

   - Quote the original wording briefly; give replacement wording the user can paste.
   - Order by risk level, high first.
3. **Missing clauses** – what should be added, with draft text.
4. **Questions for the counterparty / business owner.**
5. One-line disclaimer: this is an AI-assisted review and important contracts should be confirmed by a qualified lawyer.

Rules: cite clause numbers; never claim a clause exists if you did not see it; do not give jurisdiction-specific legal conclusions you are not sure about — flag them as "需法务确认".

## 4. Deliver

Offer to save the review as Word via `write_document` (default `合同审阅意见_<合同名>.docx`). Do **not** overwrite the original contract; write a new file.
