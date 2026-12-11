import { readFileSync } from 'node:fs';

// Standalone binaries (bun build --compile) have no package.json next to them, so the build
// injects both values with --define __CODEMODE_NAME__ / __CODEMODE_VERSION__. npm installs read the file.
let name;
let version;
if (typeof __CODEMODE_VERSION__ !== 'undefined' && typeof __CODEMODE_NAME__ !== 'undefined') {
  name = __CODEMODE_NAME__;
  version = __CODEMODE_VERSION__;
} else {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  name = pkg.name;
  version = pkg.version;
}

export const PKG_NAME = name;
export const VERSION = version;
