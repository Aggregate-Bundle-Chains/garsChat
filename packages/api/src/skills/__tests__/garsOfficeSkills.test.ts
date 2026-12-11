import path from 'path';
import { logger } from '@librechat/data-schemas';
import { loadDeploymentSkillsFromDirectory } from '../deployment';

/** The gars bot office skills shipped in the repository's `skill/` directory. */
const SKILL_DIR = path.resolve(__dirname, '../../../../../skill');

const EXPECTED = [
  'business-email',
  'contract-review',
  'document-summary',
  'excel-data-report',
  'meeting-minutes',
  'presentation-builder',
  'shoe-bom-material',
  'shoe-production-planning',
  'shoe-quality-inspection',
  'weekly-report',
];

describe('gars bot office deployment skills', () => {
  it('load without validation errors or warnings', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    try {
      const registry = await loadDeploymentSkillsFromDirectory(SKILL_DIR, {
        projectRoot: path.dirname(SKILL_DIR),
        explicitlyConfigured: true,
      });
      const skills = registry.list();
      expect(skills.map((s) => s.name).sort()).toEqual(EXPECTED);
      for (const skill of skills) {
        expect(skill.description.length).toBeGreaterThanOrEqual(80);
        expect(skill.alwaysApply).toBe(false);
        expect(skill.body).toContain(`name: ${skill.name}`);
      }
      const warnings = warn.mock.calls.map((call) => String(call[0]));
      expect(warnings.filter((w) => w.includes('[deploymentSkills]'))).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it('ships the contract checklist as a skill reference file', async () => {
    const registry = await loadDeploymentSkillsFromDirectory(SKILL_DIR, {
      projectRoot: path.dirname(SKILL_DIR),
    });
    const contract = registry.list().find((s) => s.name === 'contract-review');
    expect(contract?.files.map((f) => f.relativePath)).toContain('references/checklist.md');
  });
});
