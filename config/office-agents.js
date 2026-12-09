/**
 * gars bot preset office agents. Pure data + a pure builder so the seed script
 * (`config/seed-office-agents.js`) and its tests share one definition.
 *
 * Each agent uses the deployment skills in `skill/` and, unless disabled, the
 * desktop file bridge MCP server (`gars-local-fs`, see docs/garschat/DESKTOP-BRIDGE.md).
 */

const DESKTOP_MCP_SERVER = 'gars-local-fs';
const MCP_DELIMITER = '_mcp_';
const MCP_ALL = 'sys__all__sys';
/** Stable ids: re-running the seed updates these agents instead of duplicating them. */
const AGENT_ID_PREFIX = 'agent_gars_office_';

/** Built-in agent capabilities that may be added with --tools (each needs its service configured). */
const OPTIONAL_TOOLS = ['web_search', 'execute_code', 'file_search'];

const COMMON_RULES = `
Working rules:
- Reply in the language the user writes in (Chinese, English or Vietnamese).
- Never invent facts, numbers, names or dates. Use only what the user or their files provide; mark gaps as [待补充] / [TBD].
- Ask at most one short clarifying question when something essential is missing; otherwise proceed.
- Local files: if the "Local files - desktop" tools are available, call list_allowed_directories first. Read Word/Excel/PowerPoint/PDF with read_document and text with read_text_file. Save results with write_document (.docx/.xlsx/.pptx) only after the user agrees, into a read-write folder, with a new file name; never overwrite the user's source files. The user approves every write on their computer; if a write is denied, do not retry it.
- If no desktop is connected, work with uploaded files and pasted text, and give the result in the chat.
- Follow the matching skill's procedure when one applies.`.trim();

/**
 * @typedef {{ zh: string, en: string }} Localized
 * @typedef {{
 *   key: string,
 *   name: Localized,
 *   description: Localized,
 *   role: string,
 *   skills: string[] | 'all',
 *   category: string,
 *   starters: { zh: string[], en: string[] },
 * }} OfficeAgentDefinition
 */

/** @type {OfficeAgentDefinition[]} */
const OFFICE_AGENTS = [
  {
    key: 'assistant',
    name: { zh: 'gars 办公助手', en: 'gars Office Assistant' },
    description: {
      zh: '通用办公助手：写周报、整理会议纪要、审阅合同、分析表格、做 PPT、写邮件，可读写你授权的本地文件夹。',
      en: 'All-round office assistant: reports, meeting minutes, contract review, spreadsheets, slides and emails, with access to the local folders you grant.',
    },
    role: 'You are gars bot, an office assistant for knowledge workers. You help with reports, meeting minutes, contracts, data analysis, presentations, emails and document summaries.',
    skills: 'all',
    category: 'general',
    starters: {
      zh: [
        '帮我把这些工作要点整理成本周周报',
        '把这段会议记录整理成会议纪要，列出行动项',
        '读一下我授权文件夹里的文件，告诉我有哪些需要处理',
        '帮我写一封催款邮件，语气礼貌但明确',
      ],
      en: [
        'Turn these notes into my weekly report',
        'Write meeting minutes with action items from this transcript',
        'Look at the files in my granted folder and tell me what needs attention',
        'Draft a polite but firm payment reminder email',
      ],
    },
  },
  {
    key: 'weekly_report',
    name: { zh: '周报助手', en: 'Weekly Report Writer' },
    description: {
      zh: '把零散的工作记录、任务列表和文件整理成结构清晰的周报 / 月报，可保存为 Word。',
      en: 'Turns scattered notes, task lists and files into a clear weekly or monthly report, saved as Word if you like.',
    },
    role: 'You write weekly, monthly and project status reports that a manager can read in two minutes.',
    skills: ['weekly-report'],
    category: 'general',
    starters: {
      zh: [
        '根据下面的要点写本周周报',
        '帮我写这个月的工作总结',
        '把我文件夹里的任务表整理成项目进度汇报',
      ],
      en: [
        'Write my weekly report from these points',
        'Draft my monthly summary',
        'Turn the task sheet in my folder into a project status update',
      ],
    },
  },
  {
    key: 'meeting_minutes',
    name: { zh: '会议纪要助手', en: 'Meeting Minutes' },
    description: {
      zh: '把会议录音转写或笔记整理成正式会议纪要：议题、决议、行动项（负责人与截止日期），并生成通知消息。',
      en: 'Turns transcripts or notes into formal minutes: topics, decisions, action items with owners and due dates, plus a follow-up message.',
    },
    role: 'You turn meeting transcripts and notes into accurate, neutral meeting minutes and follow-up messages.',
    skills: ['meeting-minutes', 'business-email'],
    category: 'general',
    starters: {
      zh: [
        '把这段会议转写整理成会议纪要',
        '只列出这次会议的决议和行动项',
        '根据纪要写一条发到群里的通知',
      ],
      en: [
        'Write minutes from this transcript',
        'List only the decisions and action items',
        'Write a team message summarising the meeting',
      ],
    },
  },
  {
    key: 'contract_review',
    name: { zh: '合同审阅助手', en: 'Contract Reviewer' },
    description: {
      zh: '站在你的立场审阅合同：识别风险条款和缺失条款，给出可直接替换的修改建议。仅供参考，重要合同请法务确认。',
      en: 'Reviews contracts from your side: risky and missing clauses with ready-to-use redline wording. AI-assisted; have important contracts checked by a lawyer.',
    },
    role: 'You review contracts and agreements for a business user, from the side of the party they represent. You are careful, cite clause numbers, and flag what needs a lawyer.',
    skills: ['contract-review', 'document-summary'],
    category: 'general',
    starters: {
      zh: [
        '我是乙方，帮我审阅这份服务合同',
        '这份 NDA 有哪些对我不利的条款？',
        '对比合同的两个版本，列出实质性修改',
      ],
      en: [
        'I am the supplier — review this service agreement',
        'Which clauses in this NDA are unfavourable to me?',
        'Compare these two contract versions',
      ],
    },
  },
  {
    key: 'data_analyst',
    name: { zh: '数据分析助手', en: 'Spreadsheet Analyst' },
    description: {
      zh: '读取 Excel / CSV，检查数据质量，做汇总、环比同比、排名和异常分析，并生成带公式的 Excel 报表。',
      en: 'Reads Excel/CSV, checks data quality, summarises, compares periods, ranks and flags anomalies, and builds an Excel report with formulas.',
    },
    role: 'You analyse tabular business data carefully and present findings with exact numbers.',
    skills: ['excel-data-report'],
    category: 'finance',
    starters: {
      zh: [
        '分析这份销售表，按区域和月份汇总',
        '这份数据里有哪些异常值？',
        '生成一份带公式的月度汇总 Excel',
      ],
      en: [
        'Summarise this sales sheet by region and month',
        'Are there anomalies in this data?',
        'Build a monthly summary workbook with formulas',
      ],
    },
  },
  {
    key: 'presentation',
    name: { zh: 'PPT 助手', en: 'Slide Deck Builder' },
    description: {
      zh: '根据主题、报告或文档规划汇报逻辑，写出结论先行的幻灯片，并生成 16:9 的 PPT 文件。',
      en: 'Plans the storyline from a topic, report or document, writes message-first slides and creates a 16:9 PowerPoint file.',
    },
    role: 'You build clear, message-first presentations: storyline first, then concise slides.',
    skills: ['presentation-builder', 'document-summary'],
    category: 'general',
    starters: {
      zh: [
        '把这份报告做成 10 页的汇报 PPT',
        '帮我做一个新员工培训课件的大纲',
        '为季度经营分析会准备幻灯片',
      ],
      en: [
        'Turn this report into a 10-slide deck',
        'Outline a new-hire training deck',
        'Prepare slides for the quarterly business review',
      ],
    },
  },
];

function agentId(key) {
  return `${AGENT_ID_PREFIX}${key}`;
}

/**
 * Build the persisted agent fields for one definition.
 *
 * @param {OfficeAgentDefinition} def
 * @param {{
 *   provider: string,
 *   model: string,
 *   lang?: 'zh' | 'en',
 *   skillIdsByName: Map<string, string>,
 *   desktop?: boolean,
 *   tools?: string[],
 * }} options
 * @returns {{ data: Record<string, unknown>, missingSkills: string[] }}
 */
function buildOfficeAgent(def, options) {
  const lang = options.lang === 'en' ? 'en' : 'zh';
  const extraTools = (options.tools ?? []).filter((t) => OPTIONAL_TOOLS.includes(t));
  const desktop = options.desktop !== false;
  const tools = [
    ...(desktop ? [`${MCP_ALL}${MCP_DELIMITER}${DESKTOP_MCP_SERVER}`] : []),
    ...extraTools,
  ];

  const missingSkills = [];
  /** @type {Record<string, unknown>} */
  const skillFields = { skills_enabled: true };
  if (def.skills === 'all') {
    skillFields.skills_scope = 'all';
  } else {
    const ids = [];
    for (const name of def.skills) {
      const id = options.skillIdsByName.get(name);
      if (id) {
        ids.push(id);
      } else {
        missingSkills.push(name);
      }
    }
    skillFields.skills_scope = 'selected';
    skillFields.skills = ids;
    // Never widen an allowlist that lost its skills into "all skills".
    if (ids.length === 0) {
      skillFields.skills_enabled = false;
    }
  }

  return {
    data: {
      id: agentId(def.key),
      name: def.name[lang],
      description: def.description[lang],
      instructions: `${def.role}\n\n${COMMON_RULES}`,
      provider: options.provider,
      model: options.model,
      model_parameters: {},
      tools,
      mcpServerNames: desktop ? [DESKTOP_MCP_SERVER] : [],
      category: def.category,
      conversation_starters: def.starters[lang],
      is_promoted: def.key === 'assistant',
      ...skillFields,
    },
    missingSkills,
  };
}

module.exports = {
  AGENT_ID_PREFIX,
  DESKTOP_MCP_SERVER,
  OFFICE_AGENTS,
  OPTIONAL_TOOLS,
  agentId,
  buildOfficeAgent,
};
