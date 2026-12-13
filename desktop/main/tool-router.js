const TOOL_GROUPS = {
  core: {
    id: 'core',
    label: '核心编码与命令行',
    summary: '项目上下文、文件读写、搜索、大纲、编辑与终端命令执行',
  },
  browser: {
    id: 'browser',
    label: '浏览器实测与截图',
    summary: '打开页面、DOM 快照、点击输入、Console/网络诊断与页面截图',
  },
  office: {
    id: 'office',
    label: 'Office 文档与 PDF',
    summary: 'Word / Excel / PPT / PDF 读写、HTML 转 PDF、OCR 识别与格式互转',
  },
  memory: {
    id: 'memory',
    label: '跨会话记忆与黑板',
    summary: '读写项目记忆黑板、检索历史 Antigravity 会话与交接记录',
  },
  ops: {
    id: 'ops',
    label: '外部连接器与专业工具',
    summary: '第三方 MCP 连接器（如数据库、GitHub、Notion、文档或平台运维等自定义工具）',
  },
};

function classifyToolGroup(toolName) {
  const name = String(toolName || '').trim();
  if (!name || name === 'load_tool_group') return 'core';
  if (!name.includes('.')) return 'core';

  const prefix = name.split('.')[0].toLowerCase();
  if (prefix === 'core-coder' || prefix === 'core-exec') return 'core';
  if (prefix === 'ext-browser') return 'browser';
  if (prefix === 'ext-office') return 'office';
  if (prefix === 'ext-agy-memory') return 'memory';
  return 'ops';
}

const INTENT_MATCHERS = [
  {
    group: 'browser',
    regex: /(浏览器|网页|页面|前端|截图|screenshot|console|控制台|network|网络请求|dom|元素|点击|登录页|localhost:\d+|127\.0\.0\.1:\d+|chrome|edge|devtools)/i,
  },
  {
    group: 'office',
    regex: /(word|docx|excel|xlsx|ppt|pptx|pdf|ocr|办公文档|表格导出|转pdf|图片压缩|图片裁剪)/i,
  },
  {
    group: 'memory',
    regex: /(黑板|记忆黑板|项目黑板|blackboard|agy-memory|antigravity|历史会话|历史记录|上次会话|迁移|board_read|board_post|search_sessions|read_session)/i,
  },
  {
    group: 'ops',
    regex: /(数据库|sql|mysql|postgres|kingbase|sqlite|redis|查表|表结构|github|notion|飞书|连接器|nci|平台状态|平台日志|lighthouse|运维平台|platform_status|platform_logs)/i,
  },
];

function detectIntentGroups(promptText = '') {
  const text = String(promptText || '');
  if (!text.trim()) return [];
  const matched = [];
  for (const rule of INTENT_MATCHERS) {
    if (rule.regex.test(text)) {
      matched.push(rule.group);
    }
  }
  return matched;
}

function buildUpdateTodoMetaTool() {
  return {
    name: 'update_todo',
    description: '更新当前会话的动态任务进度清单（多步复杂研发任务推荐使用，用于向用户实时汇报各子任务状态）。',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: '任务清单标题（简短扼要）',
        },
        items: {
          type: 'array',
          description: '完整任务项列表（按执行顺序排列）',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '任务项 ID' },
              content: { type: 'string', description: '任务描述（简明中文）' },
              status: {
                type: 'string',
                enum: ['pending', 'in_progress', 'done', 'skipped'],
                description: '状态：pending(待开始) | in_progress(进行中) | done(已完成) | skipped(已跳过)',
              },
            },
            required: ['content', 'status'],
          },
        },
      },
      required: ['items'],
    },
    risk: 'read',
  };
}

function buildAskQuestionMetaTool() {
  return {
    name: 'ask_question',
    description: '当存在需求歧义、方案取舍或关键参数需用户拍板时，在对话中展示交互式选择题卡片并等待用户作答后继续执行。',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: '本次提问卡片标题',
        },
        questions: {
          type: 'array',
          description: '问题列表（1-4 题）',
          items: {
            type: 'object',
            properties: {
              question: { type: 'string', description: '问题描述' },
              options: {
                type: 'array',
                items: { type: 'string' },
                description: '备选选项列表（推荐项放第一位）',
              },
              multiSelect: { type: 'boolean', description: '是否允许多选' },
              allowCustom: { type: 'boolean', description: '是否允许用户输入补充说明' },
            },
            required: ['question', 'options'],
          },
        },
      },
      required: ['questions'],
    },
    risk: 'read',
  };
}

function buildReadSkillMetaTool() {
  return {
    name: 'read_skill',
    description: '读取「可用技能索引」中指定技能的 SKILL.md 全文（不受工作区沙箱限制，只读）。任务命中某技能时先调用再按规范执行。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '技能名（即索引中 `/` 后面的名称，不含斜杠）' },
      },
      required: ['name'],
    },
    risk: 'read',
  };
}

function buildLoadToolGroupMetaTool(availableInactiveGroups = []) {
  const ids = availableInactiveGroups.map((g) => g.id);
  const descLines = availableInactiveGroups.map((g) => `${g.id}(${g.count}个: ${g.summary})`).join('；');
  return {
    name: 'load_tool_group',
    description: `按需解锁并加载尚未激活的扩展工具组，调用后下一轮立即可使用对应工具。当前未激活组：${descLines}`,
    inputSchema: {
      type: 'object',
      properties: {
        group: {
          type: 'string',
          enum: ids,
          description: `要激活的工具组 ID（可选：${ids.join(', ')}）`,
        },
        reason: {
          type: 'string',
          description: '激活该工具组的简短原因',
        },
      },
      required: ['group'],
    },
    risk: 'read',
  };
}

function buildRoutedToolSet({ allTools = [], activeGroups = [], promptText = '', mode = 'code', hasSkills = false } = {}) {
  const validTools = Array.isArray(allTools) ? allTools.filter((t) => t && t.name) : [];
  const detected = detectIntentGroups(promptText);
  const resolvedGroups = new Set(['core', ...(Array.isArray(activeGroups) ? activeGroups : []), ...detected]);

  const groupBuckets = new Map();
  for (const t of validTools) {
    const g = classifyToolGroup(t.name);
    if (!groupBuckets.has(g)) groupBuckets.set(g, []);
    groupBuckets.get(g).push(t);
  }

  const selectedTools = [];
  const availableInactiveGroups = [];

  for (const [gId, list] of groupBuckets.entries()) {
    if (resolvedGroups.has(gId)) {
      selectedTools.push(...list);
    } else if (list.length > 0) {
      const meta = TOOL_GROUPS[gId] || { id: gId, label: gId, summary: '扩展工具组' };
      availableInactiveGroups.push({
        id: gId,
        label: meta.label,
        summary: meta.summary,
        count: list.length,
        sampleNames: list.slice(0, 6).map((x) => x.name),
      });
    }
  }

  const seenNames = new Set(selectedTools.map((t) => t.name));
  if (!seenNames.has('update_todo')) {
    selectedTools.push(buildUpdateTodoMetaTool());
    seenNames.add('update_todo');
  }
  if (!seenNames.has('ask_question')) {
    selectedTools.push(buildAskQuestionMetaTool());
    seenNames.add('ask_question');
  }

  if (hasSkills && !seenNames.has('read_skill')) {
    selectedTools.push(buildReadSkillMetaTool());
    seenNames.add('read_skill');
  }

  if (availableInactiveGroups.length > 0 && !seenNames.has('load_tool_group')) {
    selectedTools.push(buildLoadToolGroupMetaTool(availableInactiveGroups));
  }

  let routingPromptNote = '';
  if (availableInactiveGroups.length > 0) {
    const itemsText = availableInactiveGroups
      .map((g) => `- \`${g.id}\`（${g.label}，${g.count} 个工具）：${g.summary}`)
      .join('\n');
    routingPromptNote = [
      '【扩展工具按需路由】',
      '为提升响应速度与调用准确率，当前仅挂载了核心工具与命中意图的分组。若执行过程中需要以下领域工具，请先调用 `load_tool_group(group=...)` 立即解锁：',
      itemsText,
    ].join('\n');
  }

  return {
    selectedTools,
    resolvedGroups: Array.from(resolvedGroups),
    availableInactiveGroups,
    routingPromptNote,
    mode,
  };
}

module.exports = {
  TOOL_GROUPS,
  classifyToolGroup,
  detectIntentGroups,
  buildRoutedToolSet,
};
