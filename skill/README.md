# Deployment Skills

Place shared deployment skills in this directory. Each skill should live in its own folder with a
`SKILL.md` file, for example:

```text
skill/
  my-shared-skill/
    SKILL.md
    references/
      notes.md
```

These skills are loaded at server startup, exposed read-only to all users with Skills enabled, and
are not persisted as Skill documents in MongoDB.

## gars bot office skills

This directory ships the gars bot office skills (`weekly-report`, `meeting-minutes`, `contract-review`,
`excel-data-report`, `presentation-builder`, `business-email`, `document-summary`) and three footwear factory skills (`shoe-production-planning`,
`shoe-quality-inspection`, `shoe-bom-material`). They are used by the
preset office agents (`npm run seed-office-agents`). See `docs/garschat/OFFICE-AGENTS.md`.
