'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const IGNORED_DIRECTORIES = new Set([
  '.git',
  '.agents',
  '.codex',
  'artifacts',
  'data',
  'node_modules',
  'obj',
  'bin',
  '__pycache__',
]);
const TEXT_EXTENSIONS = new Set([
  '.cjs',
  '.cs',
  '.html',
  '.json',
  '.manifest',
  '.md',
  '.ps1',
  '.py',
  '.vbs',
  '.xml',
  '.yml',
  '.yaml',
]);
const RULES = [
  ['私钥', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i],
  ['GitHub 令牌', /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/],
  ['OpenAI 令牌', /\bsk-[A-Za-z0-9_-]{20,}\b/],
  ['Google API 密钥', /\bAIza[A-Za-z0-9_-]{20,}\b/],
  ['Slack 令牌', /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
  ['微信用户标识', /@[a-z0-9._-]*wechat\b/i],
  ['微信用户 ID', /\bwxid[_][a-z0-9_-]{4,}\b/i],
  ['微信会话目录', /\bxwechat[_]files\b/i],
  ['本机用户目录', /(?:[A-Za-z]:\\Users\\|\/Users\/)[^\s"'`]+/i],
];

function listFiles(directory) {
  const files = [];

  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!IGNORED_DIRECTORIES.has(entry.name)) {
        files.push(...listFiles(path.join(directory, entry.name)));
      }
      continue;
    }

    if (entry.isFile() && TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      files.push(path.join(directory, entry.name));
    }
  }

  return files;
}

function lineNumber(source, index) {
  return source.slice(0, index).split(/\r?\n/).length;
}

function main() {
  const findings = [];
  const forbiddenPaths = ['config/projects.json'];

  for (const relativePath of forbiddenPaths) {
    if (fs.existsSync(path.join(PROJECT_ROOT, relativePath))) {
      findings.push({ file: relativePath, line: 1, rule: '私有运行配置' });
    }
  }

  for (const filePath of listFiles(PROJECT_ROOT)) {
    const source = fs.readFileSync(filePath, 'utf8');
    const relativePath = path.relative(PROJECT_ROOT, filePath).replaceAll('\\', '/');

    for (const [rule, pattern] of RULES) {
      const match = source.match(pattern);

      if (match && Number.isInteger(match.index)) {
        findings.push({ file: relativePath, line: lineNumber(source, match.index), rule });
      }
    }
  }

  if (findings.length > 0) {
    for (const finding of findings) {
      console.error(`${finding.file}:${finding.line} ${finding.rule}`);
    }

    process.exitCode = 1;
    return;
  }

  console.log('公开发布审计通过：未发现常见密钥、微信用户标识或本机用户目录。');
}

main();
