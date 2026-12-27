// Guard: shared assets must carry no legacy brand traces (subtask #511).
// disposition: exempt-test-fixture (#672 §7 plaintext registration):
// legacy tokens below are written in plaintext for auditability; the
// EXEMPT map strips only exact registered literals in exact files
// (exempt-guard purge keys / exempt-test-fixture constants). Any other
// legacy occurrence in any scanned file still fails. No whole-file pass.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.join(__dirname, '..', '..', '..', '..');
const sharedDirs = ['agents', 'skills', 'roles', 'tools', 'plugins', 'knowledge_base', 'mcp-servers'];
const legacy = /cyberstrike|cyber[-_ ]strike|csai|aipentest|sycun/i;
const EXEMPT = new Map([
  // exempt-guard: legacy token purge keys, delete-only (lib/storage.js)
  ['plugins/browser-extension/panghusec-browser-extension/lib/storage.js',
    ["'csai_token_expires_at'", "'csai_token'"]],
  // exempt-test-fixture: proves purge + non-adoption (tests/auth.test.cjs)
  ['plugins/browser-extension/panghusec-browser-extension/tests/auth.test.cjs',
    ["'csai_token_expires_at'", "'csai_token'"]],
  // exempt-test-fixture: this guard's own plaintext lexicon + EXEMPT literals
  ['plugins/browser-extension/panghusec-browser-extension/tests/trace-guard.test.cjs',
    ["'csai_token_expires_at'", "'csai_token'",
     'cyberstrike', 'cyber[-_ ]strike', 'csai', 'aipentest', 'sycun']],
]);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

test('shared assets contain no legacy brand traces in paths or contents', () => {
  const hits = [];
  for (const dir of sharedDirs) {
    for (const file of walk(path.join(repoRoot, dir))) {
      const rel = path.relative(repoRoot, file);
      if (legacy.test(rel)) hits.push(`${rel} (path)`);
      let text = fs.readFileSync(file, 'utf8');
      for (const lit of EXEMPT.get(rel) || []) {
        if (!text.includes(lit)) hits.push(`${rel} (missing exempt literal ${lit})`);
        text = text.split(lit).join('');
      }
      if (legacy.test(text)) hits.push(`${rel} (content)`);
    }
  }
  assert.deepEqual(hits, []);
});

test('renamed shared assets exist under PanghuSec names', () => {
  for (const rel of [
    'skills/panghusec-agent-demo/SKILL.md',
    'plugins/browser-extension/panghusec-browser-extension/manifest.json',
    'plugins/burp-suite/panghusec-burp-extension/src/main/java/burp/PanghuSecApiClient.java',
    'plugins/burp-suite/panghusec-burp-extension/src/main/java/burp/PanghuSecPanel.java',
  ]) assert.ok(fs.existsSync(path.join(repoRoot, rel)), rel);
  const skill = fs.readFileSync(path.join(repoRoot, 'skills/panghusec-agent-demo/SKILL.md'), 'utf8');
  assert.match(skill, /^name: panghusec-agent-demo$/m);
  for (const [file, id] of [
    ['agents/orchestrator.md', 'panghusec-deep'],
    ['agents/orchestrator-supervisor.md', 'panghusec-supervisor'],
    ['agents/orchestrator-plan-execute.md', 'panghusec-plan-execute'],
  ]) assert.match(fs.readFileSync(path.join(repoRoot, file), 'utf8'), new RegExp(`^id: ${id}$`, 'm'));
});

test('extension storage keys and CSS variables use panghusec- prefix', () => {
  const ext = path.join(repoRoot, 'plugins/browser-extension/panghusec-browser-extension');
  const storage = fs.readFileSync(path.join(ext, 'lib/storage.js'), 'utf8');
  const keys = [...storage.matchAll(/'panghusec-[a-z-]+'/g)].map(m => m[0]);
  assert.ok(keys.length >= 13, `expected >=13 panghusec storage keys, got ${keys.length}`);
  const css = fs.readFileSync(path.join(ext, 'panel/panel.css'), 'utf8');
  const defined = new Set([...css.matchAll(/(--panghusec-[a-z0-9-]+)\s*:/g)].map(m => m[1]));
  const used = new Set([...css.matchAll(/var\((--panghusec-[a-z0-9-]+)\)/g)].map(m => m[1]));
  assert.ok(defined.size >= 20, `expected >=20 CSS variables, got ${defined.size}`);
  for (const v of used) assert.ok(defined.has(v), `undefined CSS variable ${v}`);
});
