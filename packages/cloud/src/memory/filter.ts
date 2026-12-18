/**
 * Simple Hub-side memory secret filter.
 *
 * It rejects common credential shapes, private keys, passwords and one-time
 * codes given as such, and long high-entropy strings. Reasons never include the
 * matched text so rejected content is neither stored nor logged.
 */

export interface MemoryFilterResult {
  allowed: boolean;
  reason?: string;
}

interface Rule {
  reason: string;
  pattern: RegExp;
}

const KEY_PREFIX_RULES: readonly Rule[] = [
  { reason: "it looks like an API key", pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/ },
  { reason: "it looks like an API key", pattern: /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{10,}\b/ },
  { reason: "it looks like a GitHub token", pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { reason: "it looks like a GitHub token", pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { reason: "it looks like an AWS access key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { reason: "it looks like a Slack token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { reason: "it looks like a Google API key", pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { reason: "it looks like a Google token", pattern: /\bya29\.[0-9A-Za-z_-]{20,}\b/ },
  { reason: "it looks like a GitLab token", pattern: /\bglpat-[A-Za-z0-9_-]{16,}\b/ },
  { reason: "it looks like an npm token", pattern: /\bnpm_[A-Za-z0-9]{20,}\b/ },
  { reason: "it looks like a PyPI token", pattern: /\bpypi-[A-Za-z0-9_-]{20,}\b/ },
  { reason: "it looks like a webhook secret", pattern: /\bwhsec_[A-Za-z0-9]{16,}\b/ },
  {
    reason: "it looks like a signed token",
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  },
  {
    reason: "it looks like a bearer token",
    pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/i,
  },
];

const PRIVATE_KEY_RULE: Rule = {
  reason: "it looks like a private key",
  pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
};

const PASSWORD_RULES: readonly Rule[] = [
  {
    reason: "it contains what looks like a password",
    // "password is hunter2", "password: hunter2", "my password is ..."
    pattern:
      /\b(?:password|passwd|pwd|passphrase)\b\s*(?:is|are|=|:)\s*["'`]?[^\s"'`,;]{2,}/i,
  },
  {
    reason: "it contains what looks like a password",
    // "密码是 abc123", "密码：abc123"
    pattern: /(?:密码|口令|通行码|解锁码)\s*(?:是|为|:|：|=)\s*[^\s，。！？；,.;!?]{2,}/,
  },
];

const ONE_TIME_CODE_RULES: readonly Rule[] = [
  {
    reason: "it contains what looks like a one-time code",
    pattern:
      /\b(?:otp|one[- ]time (?:code|password|passcode)|verification code|verify code|2fa code|auth(?:entication)? code|security code)\b\s*(?:is|are|=|:|：)?\s*["'`]?(?=[A-Za-z0-9-]*\d)[A-Za-z0-9-]{4,10}\b/i,
  },
  {
    reason: "it contains what looks like a one-time code",
    pattern:
      /(?:验证码|校验码|动态码|一次性(?:密码|验证码))\s*(?:是|为|:|：|=)?\s*(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{4,10}/,
  },
];

function shannonEntropy(value: string): number {
  const counts = new Map<string, number>();
  for (const char of value) {
    counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function looksHighEntropy(token: string): boolean {
  if (token.length < 24) return false;
  const entropy = shannonEntropy(token);
  if (/^[0-9a-fA-F]{32,}$/.test(token) && entropy >= 3.0) return true;
  const hasUpper = /[A-Z]/.test(token);
  const hasLower = /[a-z]/.test(token);
  const hasDigit = /\d/.test(token);
  const hasSymbol = /[+/=_-]/.test(token);
  const classes = Number(hasUpper) + Number(hasLower) + Number(hasDigit) + Number(hasSymbol);
  if (hasUpper && hasLower && hasDigit && entropy >= 3.6) return true;
  if (token.length >= 32 && classes >= 3 && entropy >= 4.0) return true;
  return false;
}

function containsHighEntropyString(text: string): boolean {
  // Ignore URL paths/hosts so ordinary links are not treated as secrets.
  const scrubbed = text.replace(/\bhttps?:\/\/[^\s]+/gi, " ");
  const tokens = scrubbed.match(/[A-Za-z0-9+/=_-]{24,}/g) ?? [];
  return tokens.some(looksHighEntropy);
}

export function filterMemoryText(text: string): MemoryFilterResult {
  for (const rule of KEY_PREFIX_RULES) {
    if (rule.pattern.test(text)) return { allowed: false, reason: rule.reason };
  }
  if (PRIVATE_KEY_RULE.pattern.test(text)) {
    return { allowed: false, reason: PRIVATE_KEY_RULE.reason };
  }
  for (const rule of PASSWORD_RULES) {
    if (rule.pattern.test(text)) return { allowed: false, reason: rule.reason };
  }
  for (const rule of ONE_TIME_CODE_RULES) {
    if (rule.pattern.test(text)) return { allowed: false, reason: rule.reason };
  }
  if (containsHighEntropyString(text)) {
    return { allowed: false, reason: "it contains a long high-entropy string" };
  }
  return { allowed: true };
}

/**
 * Ordinary memory sentences in English and Chinese that the filter must pass.
 * Kept next to the filter so tests and future tuning use the same corpus.
 */
export const ORDINARY_MEMORY_SENTENCES: readonly string[] = [
  "Reply in English and keep answers short.",
  "The user prefers window seats on evening flights.",
  "The main machine is mbp.",
  "This repository uses pnpm for package management.",
  "Always use metric units when converting measurements.",
  "The user's time zone is Asia/Shanghai.",
  "Prefer concise bullet points for summaries.",
  "The project's design documents live in docs/design.",
  "Use TypeScript strict mode for new code.",
  "The user is learning to cook Sichuan food.",
  "Call the user Alex, not Alexander.",
  "Use the 24-hour clock when giving times.",
  "Weekly reports are due on Friday afternoon.",
  "The user dislikes phone calls and prefers email.",
  "Keep code examples in Rust when relevant.",
  "请用中文回答，尽量简洁。",
  "用户喜欢靠窗的座位和晚上的航班。",
  "用户住在上海，时区是 Asia/Shanghai。",
  "这个仓库使用 pnpm 管理依赖。",
  "会议通常安排在周五下午三点。",
  "用户更喜欢喝咖啡，不喜欢加糖。",
  "回答时使用公制单位。",
  "用户的名字是陈先生，请这样称呼他。",
  "代码示例尽量使用 TypeScript。",
  "每周五提交周报，内容包括本周进展和下周计划。",
  "用户不喜欢推销电话，更喜欢邮件沟通。",
  "这个项目的设计文档放在 docs/design 目录下。",
  "把重要的事情记下来，方便以后查看。",
  "用户目前在学做川菜。",
  "请记住我喜欢喝咖啡。",
  "用户每天早上七点起床。",
];
