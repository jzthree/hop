'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const HOP = path.join(ROOT, 'hop');
const SKILL_NAMES = ['hop-ceo', 'hop-manager', 'hop-session', 'hop-wiki', 'hopa'];
const WIKI_BUNDLED_FILES = [
  'SKILL.md',
  'scripts/wiki',
  'assets/GUIDE.md',
  'assets/server/server.py',
  'assets/server/app.html',
  'assets/server/app.js'
];
const CEO_BUNDLED_FILES = [
  'SKILL.md',
  'scripts/ceo',
  'assets/digest-template.html'
];

function createAgentHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-agent-skill-'));
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  return home;
}

function runSkillCommand(home, command) {
  return spawnSync(process.execPath, [HOP, command, 'install'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      HOME: home,
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
      CODEX_HOME: path.join(home, '.codex')
    }
  });
}

test('agent-skill installs current bundled instructions for Claude and Codex', () => {
  const home = createAgentHome();
  try {
    const result = runSkillCommand(home, 'agent-skill');
    assert.equal(result.status, 0, result.stderr || result.stdout);

    for (const name of SKILL_NAMES) {
      const source = fs.readFileSync(path.join(ROOT, 'skills', name, 'SKILL.md'), 'utf8');
      assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', name, 'SKILL.md'), 'utf8'), source);
      assert.equal(fs.readFileSync(path.join(home, '.codex', 'skills', name, 'SKILL.md'), 'utf8'), source);
    }

    for (const rel of WIKI_BUNDLED_FILES) {
      const srcPath = path.join(ROOT, 'skills', 'hop-wiki', rel);
      const srcBuf = fs.readFileSync(srcPath);
      const claudeDest = path.join(home, '.claude', 'skills', 'hop-wiki', rel);
      const codexDest = path.join(home, '.codex', 'skills', 'hop-wiki', rel);
      assert.equal(Buffer.compare(fs.readFileSync(claudeDest), srcBuf), 0, rel);
      assert.equal(Buffer.compare(fs.readFileSync(codexDest), srcBuf), 0, rel);
    }
    assert.ok(fs.statSync(path.join(home, '.claude', 'skills', 'hop-wiki', 'scripts', 'wiki')).mode & 0o111);
    assert.ok(fs.statSync(path.join(home, '.codex', 'skills', 'hop-wiki', 'scripts', 'wiki')).mode & 0o111);

    for (const rel of CEO_BUNDLED_FILES) {
      const srcPath = path.join(ROOT, 'skills', 'hop-ceo', rel);
      const srcBuf = fs.readFileSync(srcPath);
      assert.equal(Buffer.compare(fs.readFileSync(path.join(home, '.claude', 'skills', 'hop-ceo', rel)), srcBuf), 0, rel);
      assert.equal(Buffer.compare(fs.readFileSync(path.join(home, '.codex', 'skills', 'hop-ceo', rel)), srcBuf), 0, rel);
    }
    assert.ok(fs.statSync(path.join(home, '.claude', 'skills', 'hop-ceo', 'scripts', 'ceo')).mode & 0o111);
    assert.ok(fs.statSync(path.join(home, '.codex', 'skills', 'hop-ceo', 'scripts', 'ceo')).mode & 0o111);

    const second = runSkillCommand(home, 'agent-skill');
    assert.equal(second.status, 0, second.stderr || second.stdout);
    assert.match(second.stdout, /already current/i);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('claude-skill remains a Claude-only compatibility command', () => {
  const home = createAgentHome();
  try {
    const result = runSkillCommand(home, 'claude-skill');
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(fs.existsSync(path.join(home, '.claude', 'skills', 'hopa', 'SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(home, '.codex', 'skills', 'hopa', 'SKILL.md')), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
