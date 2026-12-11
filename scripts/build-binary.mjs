// Build the standalone binary: node scripts/build-binary.mjs [--target=bun-linux-x64] [--outfile dist/mcp-code-mode]
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const args = process.argv.slice(2);
const outIdx = args.indexOf('--outfile');
const outfile = args.find((a) => a.startsWith('--outfile='))?.slice(10)
  ?? (outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : 'dist/mcp-code-mode');
const extra = args.filter((a) => a.startsWith('--target='));
const res = spawnSync('bun', [
  'build', '--compile', '--minify',
  '--define', `__CODEMODE_NAME__=${JSON.stringify(pkg.name)}`,
  '--define', `__CODEMODE_VERSION__=${JSON.stringify(pkg.version)}`,
  ...extra,
  'src/run.mjs', '--outfile', outfile,
], { stdio: 'inherit', cwd: new URL('..', import.meta.url)});
if (res.error) console.error(`build failed: ${res.error.message} (is bun installed and in PATH?)`);
process.exit(res.status ?? 1);
