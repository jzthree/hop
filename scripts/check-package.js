#!/usr/bin/env node
'use strict';
// Before `npm pack` / `npm publish`: the built parts are there. Without them
// an install tried, and failed, to build them on every command (0.11.125).
const fs = require('fs');
const path = require('path');

const need = ['hay-web/index.html', 'hay/apps/server/dist/lib.js', 'hay/apps/cli/dist/index.js'];
const missing = need.filter((f) => !fs.existsSync(path.join(__dirname, '..', f)));
if (missing.length) {
    console.error(`Not built: ${missing.join(', ')}. Run \`npm run build\` first.`);
    process.exit(1);
}
