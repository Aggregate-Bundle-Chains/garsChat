/**
 * Create or update the gars bot preset office agents.
 *
 *   npm run seed-office-agents -- --owner=admin@example.com --provider=DeepSeek --model=deepseek-chat
 *
 * Options:
 *   --owner=<email>       Account that owns the agents (required; usually an admin).
 *   --provider=<name>     Endpoint: openAI, anthropic, google, or a custom endpoint name such as DeepSeek / Qwen.
 *   --model=<model>       Model id offered by that endpoint.
 *   --lang=zh|en          Names, descriptions and conversation starters (default zh).
 *   --tools=a,b           Extra built-in tools: web_search, execute_code, file_search (each needs its service configured).
 *   --no-desktop          Do not attach the desktop file bridge (gars-local-fs).
 *   --private             Do not share the agents with everyone (default: everyone may view and use them).
 *   --dry-run             Show what would change without writing.
 *
 * Safe to re-run: agents have fixed ids (agent_gars_office_*) and are updated in place.
 */
const path = require('path');
const { runAsSystem } = require('@librechat/data-schemas');
const { initializeDeploymentSkills } = require('@librechat/api');
const { AccessRoleIds, ResourceType, PrincipalType } = require('librechat-data-provider');

require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const connect = require('./connect');
const { OFFICE_AGENTS, OPTIONAL_TOOLS, buildOfficeAgent } = require('./office-agents');

function parseArgs(argv) {
  const args = { desktop: true, publicView: true, dryRun: false, lang: 'zh', tools: [] };
  for (const raw of argv) {
    const [flag, ...rest] = raw.split('=');
    const value = rest.join('=');
    if (flag === '--owner') args.owner = value.trim().toLowerCase();
    else if (flag === '--provider') args.provider = value.trim();
    else if (flag === '--model') args.model = value.trim();
    else if (flag === '--lang') args.lang = value.trim();
    else if (flag === '--tools')
      args.tools = value
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
    else if (flag === '--no-desktop') args.desktop = false;
    else if (flag === '--private') args.publicView = false;
    else if (flag === '--dry-run') args.dryRun = true;
    else throw new Error(`Unknown option: ${raw}`);
  }
  const missing = ['owner', 'provider', 'model'].filter((k) => !args[k]);
  if (missing.length) throw new Error(`Missing ${missing.map((m) => `--${m}`).join(', ')}`);
  if (!['zh', 'en'].includes(args.lang)) throw new Error('--lang must be zh or en');
  const unknown = args.tools.filter((t) => !OPTIONAL_TOOLS.includes(t));
  if (unknown.length)
    throw new Error(
      `Unknown --tools: ${unknown.join(', ')} (allowed: ${OPTIONAL_TOOLS.join(', ')})`,
    );
  return args;
}

async function seedOfficeAgents(args) {
  await connect();
  const db = require('~/models');
  const { grantPermission } = require('~/server/services/PermissionService');

  const owner = await db.findUser({ email: args.owner });
  if (!owner)
    throw new Error(
      `No user with email ${args.owner}; create the account first (npm run create-user)`,
    );

  // Registers deployment skill ids so createAgent/updateAgent keep them.
  const registry = await initializeDeploymentSkills({ projectRoot: path.resolve(__dirname, '..') });
  const skillIdsByName = new Map(registry.list().map((s) => [s.name, s._id.toString()]));
  console.log(`Deployment skills: ${[...skillIdsByName.keys()].join(', ') || '(none)'}`);

  const results = [];
  for (const def of OFFICE_AGENTS) {
    const { data, missingSkills } = buildOfficeAgent(def, { ...args, skillIdsByName });
    if (missingSkills.length)
      console.warn(`  ! ${data.id}: skills not found in skill/: ${missingSkills.join(', ')}`);
    const existing = await db.getAgent({ id: data.id });
    if (args.dryRun) {
      results.push({ id: data.id, name: data.name, action: existing ? 'update' : 'create' });
      continue;
    }
    let agent;
    if (existing) {
      const { id: _id, ...update } = data;
      agent = await db.updateAgent({ id: data.id }, update, {
        updatingUserId: owner._id.toString(),
      });
    } else {
      agent = await db.createAgent({
        ...data,
        author: owner._id,
        authorName: owner.name || owner.username || owner.email,
      });
    }
    const grants = [
      {
        principalType: PrincipalType.USER,
        principalId: agent.author,
        accessRoleId: AccessRoleIds.AGENT_OWNER,
      },
    ];
    if (args.publicView) {
      grants.push({
        principalType: PrincipalType.PUBLIC,
        principalId: null,
        accessRoleId: AccessRoleIds.AGENT_VIEWER,
      });
    }
    for (const g of grants) {
      await grantPermission({
        ...g,
        resourceType: ResourceType.AGENT,
        resourceId: agent._id,
        grantedBy: owner._id,
      });
    }
    results.push({ id: data.id, name: data.name, action: existing ? 'updated' : 'created' });
  }
  return results;
}

if (require.main === module) {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    console.error(
      'Usage: npm run seed-office-agents -- --owner=<email> --provider=<endpoint> --model=<model> [--lang=zh|en] [--tools=web_search,execute_code,file_search] [--no-desktop] [--private] [--dry-run]',
    );
    process.exit(2);
  }
  runAsSystem(() => seedOfficeAgents(args))
    .then((results) => {
      for (const r of results) console.log(`  ${r.action.padEnd(8)} ${r.id}  ${r.name}`);
      console.log(
        args.dryRun ? 'Dry run: nothing was written.' : `Done: ${results.length} office agent(s).`,
      );
      process.exit(0);
    })
    .catch((error) => {
      console.error(`seed-office-agents failed: ${error.message}`);
      process.exit(1);
    });
}

module.exports = { parseArgs, seedOfficeAgents };
