'use strict';

const { spawnSync } = require('node:child_process');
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
  '.toml',
  '.txt',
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
  ['Codex 会话目录', /(?:[A-Za-z]:\\|\/)[^\s"'`]*\.codex[\\/]sessions\b/i],
];
const FORBIDDEN_TRACKED_PATHS = [
  ['私有运行配置', (file) => file === 'config/projects.json'],
  ['运行数据', (file) => file === 'data' || file.startsWith('data/')],
  ['本机桌面程序', (file) => file === '程序' || file.startsWith('程序/')],
  ['本地代理配置', (file) => file === '.agents' || file.startsWith('.agents/') || file === '.codex' || file.startsWith('.codex/')],
  ['环境变量文件', (file) => /(?:^|\/)\.env(?:\.|$)/i.test(file)],
  ['证书或密钥文件', (file) => /\.(?:pem|key|pfx|p12)$/i.test(file)],
  ['二进制或图片', (file) => /\.(?:exe|dll|msi|png|jpe?g|gif|webp|ico|zip|7z)$/i.test(file)],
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

function runGit(argumentsToPass) {
  const result = spawnSync('git', argumentsToPass, {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    windowsHide: true,
  });

  if (result.error || result.status !== 0) {
    throw new Error(result.error?.message || result.stderr || 'git 命令执行失败');
  }

  return result.stdout;
}

function auditTrackedPaths(findings) {
  const trackedFiles = runGit(['ls-files', '-z']).split('\0').filter(Boolean);

  for (const file of trackedFiles) {
    for (const [rule, matches] of FORBIDDEN_TRACKED_PATHS) {
      if (matches(file)) {
        findings.push({ file, line: 1, rule });
      }
    }
  }
}

function auditGitHistory(findings) {
  const source = runGit(['log', '--all', '--format=', '--no-ext-diff', '-p']);

  for (const [rule, pattern] of RULES) {
    const match = source.match(pattern);

    if (match && Number.isInteger(match.index)) {
      findings.push({ file: 'git-history', line: lineNumber(source, match.index), rule });
    }
  }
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

  try {
    auditTrackedPaths(findings);
    auditGitHistory(findings);
  } catch (error) {
    findings.push({ file: 'git', line: 1, rule: `无法完成 Git 审计：${error.message || error}` });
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
