/**
 * 命令白名单解析、危险链式操作符检测与前缀匹配模块
 */

function hasShellChaining(command) {
  const s = String(command || '');
  if (!s.trim()) return false;
  if (/[\r\n]/.test(s)) return true;

  let quote = '';
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    const next = s[i + 1] || '';

    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < s.length) {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = '';
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '&' || ch === '>' || ch === '<' || ch === '`') {
      return true;
    }
    if (ch === '$' && next === '(') {
      return true;
    }
  }

  return false;
}

const DESTRUCTIVE_PATTERNS = [
  /(?:^|\s)rm\s+-[a-z]*[rf]/i,
  /(?:^|\s)(?:del|erase)\s+\/[a-z]*[sq]/i,
  /(?:^|\s)(?:rmdir|rd)\s+\/[a-z]*s/i,
  /remove-item\b[^\r\n]*-recurse/i,
  /(?:^|\s)(?:format|diskpart|mkfs|shutdown)\b/i,
  /(?:^|\s)dd\s+if=/i,
  /git\s+reset\s+--hard/i,
  /git\s+push\b[^\r\n]*(?:--force|-f\b)/i,
  /git\s+clean\s+-[a-z]*f/i,
  /\b(?:drop\s+table|drop\s+database|truncate\s+table)\b/i,
];

function isDestructiveCommand(command) {
  const s = String(command || '').trim();
  if (!s) return false;
  return DESTRUCTIVE_PATTERNS.some((re) => re.test(s));
}

function tokenizeCommandHead(command) {
  const tokens = [];
  const s = String(command || '').trim();
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m = null;
  while ((m = re.exec(s)) !== null && tokens.length < 4) {
    tokens.push(m[1] ?? m[2] ?? m[3]);
  }
  return tokens;
}

const TWO_TOKEN_PREFIX_ROOTS = new Set([
  'npm',
  'pnpm',
  'yarn',
  'npx',
  'bun',
  'git',
  'docker',
  'kubectl',
  'cargo',
  'go',
  'pip',
  'pip3',
  'uv',
  'rtk',
]);

function suggestAllowPattern(command) {
  const trimmed = String(command || '').trim();
  if (!trimmed) {
    return { pattern: '', exactOnly: true, risky: true, label: '' };
  }

  if (hasShellChaining(trimmed) || isDestructiveCommand(trimmed)) {
    return {
      pattern: trimmed,
      exactOnly: true,
      risky: true,
      label: trimmed.length > 48 ? `${trimmed.slice(0, 45)}...` : trimmed,
    };
  }

  const tokens = tokenizeCommandHead(trimmed);
  if (tokens.length === 0) {
    return { pattern: trimmed, exactOnly: true, risky: true, label: trimmed };
  }

  const t0 = tokens[0].toLowerCase();
  const t1 = (tokens[1] || '').toLowerCase();
  let prefix = tokens[0];

  if (t0 === 'python' || t0 === 'python3' || t0 === 'py') {
    if (t1 === '-m' && tokens[2]) {
      prefix = `${tokens[0]} -m ${tokens[2]}`;
    } else if (tokens[1] && !tokens[1].startsWith('-')) {
      prefix = `${tokens[0]} ${tokens[1]}`;
    }
  } else if (t0 === 'node' && tokens[1] === '--check') {
    prefix = `${tokens[0]} --check`;
  } else if (TWO_TOKEN_PREFIX_ROOTS.has(t0) && tokens[1] && !tokens[1].startsWith('-')) {
    prefix = `${tokens[0]} ${tokens[1]}`;
  }

  const pattern = `${prefix} *`;
  return {
    pattern,
    exactOnly: false,
    risky: false,
    label: pattern,
  };
}

function matchCommandAllowlist(command, rules = []) {
  const trimmed = String(command || '').trim();
  if (!trimmed || !Array.isArray(rules) || rules.length === 0) return '';

  const chained = hasShellChaining(trimmed);
  const destructive = isDestructiveCommand(trimmed);

  for (const rawRule of rules) {
    const rule = String(rawRule || '').trim();
    if (!rule) continue;

    if (trimmed === rule) {
      return rule;
    }

    if (rule.endsWith(' *')) {
      if (chained || destructive) continue;
      const prefix = rule.slice(0, -2).trim();
      if (!prefix) continue;
      if (trimmed === prefix || trimmed.startsWith(`${prefix} `)) {
        return rule;
      }
    }
  }

  return '';
}

module.exports = {
  hasShellChaining,
  isDestructiveCommand,
  suggestAllowPattern,
  matchCommandAllowlist,
};
