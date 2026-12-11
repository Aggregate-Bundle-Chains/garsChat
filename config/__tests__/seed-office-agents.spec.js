const mongoose = require('mongoose');
const { logger } = require('@librechat/data-schemas');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { AccessRoleIds, PrincipalType, ResourceType } = require('librechat-data-provider');

jest.mock('../connect', () => jest.fn().mockResolvedValue(true));

logger.silent = true;

const { OFFICE_AGENTS, agentId, buildOfficeAgent } = require('../office-agents');
const { parseArgs, seedOfficeAgents } = require('../seed-office-agents');

const SKILL_IDS = new Map(
  [
    'weekly-report',
    'meeting-minutes',
    'business-email',
    'contract-review',
    'document-summary',
    'excel-data-report',
    'presentation-builder',
    'shoe-production-planning',
    'shoe-quality-inspection',
    'shoe-bom-material',
  ].map((name, i) => [name, `de91000000000000000000${String(i).padStart(2, '0')}`]),
);

describe('office agent definitions', () => {
  it('have unique keys, valid agent ids and both languages', () => {
    const keys = OFFICE_AGENTS.map((d) => d.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const def of OFFICE_AGENTS) {
      expect(agentId(def.key)).toMatch(/^agent_[A-Za-z0-9_-]+$/);
      for (const lang of ['zh', 'en']) {
        expect(def.name[lang]).toBeTruthy();
        expect(def.description[lang].length).toBeGreaterThan(20);
        expect(def.starters[lang].length).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('builds a skill allowlist and attaches the desktop MCP server', () => {
    const def = OFFICE_AGENTS.find((d) => d.key === 'contract_review');
    const { data, missingSkills } = buildOfficeAgent(def, {
      provider: 'DeepSeek',
      model: 'deepseek-chat',
      skillIdsByName: SKILL_IDS,
    });
    expect(missingSkills).toEqual([]);
    expect(data).toMatchObject({
      id: 'agent_gars_office_contract_review',
      provider: 'DeepSeek',
      model: 'deepseek-chat',
      skills_enabled: true,
      skills_scope: 'selected',
      skills: [SKILL_IDS.get('contract-review'), SKILL_IDS.get('document-summary')],
      tools: ['sys__all__sys_mcp_gars-local-fs'],
      mcpServerNames: ['gars-local-fs'],
      name: '合同审阅助手',
    });
    expect(data.instructions).toContain('read_document');
  });

  it('uses every skill for the general assistant and English texts on request', () => {
    const def = OFFICE_AGENTS.find((d) => d.key === 'assistant');
    const { data } = buildOfficeAgent(def, {
      provider: 'openAI',
      model: 'gpt-5.4',
      lang: 'en',
      skillIdsByName: SKILL_IDS,
      desktop: false,
      tools: ['web_search', 'bogus'],
    });
    expect(data.skills_scope).toBe('all');
    expect(data.skills).toBeUndefined();
    expect(data.tools).toEqual(['web_search']);
    expect(data.mcpServerNames).toEqual([]);
    expect(data.name).toBe('gars Office Assistant');
    expect(data.is_promoted).toBe(true);
  });

  it('files the footwear factory agents under production with their own skills', () => {
    const shoe = OFFICE_AGENTS.filter((d) => d.key.startsWith('shoe_'));
    expect(shoe.map((d) => d.key)).toEqual(['shoe_planner', 'shoe_quality', 'shoe_material']);
    for (const def of shoe) {
      const { data, missingSkills } = buildOfficeAgent(def, {
        provider: 'DeepSeek',
        model: 'deepseek-chat',
        skillIdsByName: SKILL_IDS,
      });
      expect(missingSkills).toEqual([]);
      expect(data.category).toBe('production');
      expect(data.skills).toHaveLength(2);
      expect(data.mcpServerNames).toEqual(['gars-local-fs']);
    }
  });

  it('disables skills instead of widening an allowlist whose skills are missing', () => {
    const def = OFFICE_AGENTS.find((d) => d.key === 'weekly_report');
    const { data, missingSkills } = buildOfficeAgent(def, {
      provider: 'p',
      model: 'm',
      skillIdsByName: new Map(),
    });
    expect(missingSkills).toEqual(['weekly-report']);
    expect(data.skills_enabled).toBe(false);
    expect(data.skills).toEqual([]);
  });
});

describe('parseArgs', () => {
  it('requires owner, provider and model', () => {
    expect(() => parseArgs(['--owner=a@b.c'])).toThrow(/--provider, --model/);
  });
  it('parses all options', () => {
    expect(
      parseArgs([
        '--owner=A@B.C',
        '--provider=Qwen',
        '--model=qwen-max',
        '--lang=en',
        '--tools=web_search,execute_code',
        '--no-desktop',
        '--private',
        '--dry-run',
      ]),
    ).toEqual({
      owner: 'a@b.c',
      provider: 'Qwen',
      model: 'qwen-max',
      lang: 'en',
      tools: ['web_search', 'execute_code'],
      desktop: false,
      publicView: false,
      dryRun: true,
    });
  });
  it('rejects unknown options and tools', () => {
    expect(() => parseArgs(['--owner=a', '--provider=p', '--model=m', '--tools=shell'])).toThrow(
      /Unknown --tools/,
    );
    expect(() => parseArgs(['--nope'])).toThrow(/Unknown option/);
  });
});

describe('seedOfficeAgents (in-memory MongoDB)', () => {
  let mongoServer;
  let owner;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    const { User } = require('~/db/models');
    const db = require('~/models');
    await db.seedDefaultRoles();
    owner = await User.create({ name: 'Admin', email: 'admin@test.com', role: 'ADMIN' });
  }, 120_000);

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  const base = {
    owner: 'admin@test.com',
    provider: 'DeepSeek',
    model: 'deepseek-chat',
    lang: 'zh',
    tools: [],
    desktop: true,
    publicView: true,
  };

  it('dry run writes nothing', async () => {
    const results = await seedOfficeAgents({ ...base, dryRun: true });
    expect(results.every((r) => r.action === 'create')).toBe(true);
    const { Agent } = require('~/db/models');
    expect(await Agent.countDocuments()).toBe(0);
  });

  it('creates the agents with the repository skills, owner and public view grants', async () => {
    const results = await seedOfficeAgents({ ...base, dryRun: false });
    expect(results.map((r) => r.action)).toEqual(OFFICE_AGENTS.map(() => 'created'));
    const { Agent, AclEntry } = require('~/db/models');
    const contract = await Agent.findOne({ id: 'agent_gars_office_contract_review' }).lean();
    expect(contract.author.toString()).toBe(owner._id.toString());
    expect(contract.skills).toHaveLength(2);
    expect(contract.skills_enabled).toBe(true);
    const acl = await AclEntry.find({
      resourceType: ResourceType.AGENT,
      resourceId: contract._id,
    }).lean();
    expect(acl.map((e) => e.principalType).sort()).toEqual(
      [PrincipalType.PUBLIC, PrincipalType.USER].sort(),
    );
    expect(acl.find((e) => e.principalType === PrincipalType.USER).roleId).toBeDefined();
    expect(AccessRoleIds.AGENT_VIEWER).toBeDefined();
  });

  it('re-running updates in place without duplicates', async () => {
    const results = await seedOfficeAgents({
      ...base,
      dryRun: false,
      model: 'deepseek-reasoner',
      lang: 'en',
    });
    expect(results.map((r) => r.action)).toEqual(OFFICE_AGENTS.map(() => 'updated'));
    const { Agent, AclEntry } = require('~/db/models');
    expect(await Agent.countDocuments()).toBe(OFFICE_AGENTS.length);
    const contract = await Agent.findOne({ id: 'agent_gars_office_contract_review' }).lean();
    expect(contract.model).toBe('deepseek-reasoner');
    expect(contract.name).toBe('Contract Reviewer');
    expect(await AclEntry.countDocuments({ resourceType: ResourceType.AGENT })).toBe(
      OFFICE_AGENTS.length * 2,
    );
  });

  it('fails clearly for an unknown owner', async () => {
    await expect(seedOfficeAgents({ ...base, owner: 'nobody@test.com' })).rejects.toThrow(
      /No user with email/,
    );
  });
});
