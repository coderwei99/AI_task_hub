import { readFileSync, writeFileSync } from 'node:fs';

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const version = process.argv[2]?.replace(/^v/, '');

if (!version || !SEMVER.test(version)) {
  console.error('Usage: node scripts/bump-version.mjs <version>');
  console.error('Example: node scripts/bump-version.mjs 1.0.0-alpha.2');
  process.exit(1);
}

const edits = [
  ...['package.json', 'web/package.json', 'server/package.json', 'shared/package.json'].map(
    (file) => ({
      file,
      pattern: /^(\s*"version":\s*")[^"]*(")/m,
      replacement: `$1${version}$2`,
    }),
  ),
  {
    file: 'server/src/index.ts',
    pattern: /(\bversion:\s*')[^']*(')/,
    replacement: `$1${version}$2`,
  },
  {
    file: 'web/src/i18n/locales/zh.ts',
    pattern: /(footer:\s*'v)[^']*( · 本地单机')/,
    replacement: `$1${version}$2`,
  },
  {
    file: 'web/src/i18n/locales/en.ts',
    pattern: /(footer:\s*'v)[^']*( · Local')/,
    replacement: `$1${version}$2`,
  },
];

let changed = 0;
for (const { file, pattern, replacement } of edits) {
  const text = readFileSync(file, 'utf8');
  const count = text.match(new RegExp(pattern.source, `${pattern.flags}g`))?.length ?? 0;
  if (count !== 1) {
    throw new Error(`${file}: expected exactly one version pattern, found ${count}`);
  }
  const next = text.replace(pattern, replacement);
  if (next === text) {
    console.log(`unchanged  ${file}`);
  } else {
    writeFileSync(file, next);
    changed += 1;
    console.log(`updated    ${file}`);
  }
}

console.log(
  changed === 0 ? `Already at ${version}` : `Version set to ${version} in ${changed} files`,
);
