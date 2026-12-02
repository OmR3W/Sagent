// node electron/github.check.ts — gh çıktılarını ayrıştırma, issue istemi, Action şablonu
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanLog, installReviewWorkflow, issuePrompt, parseChecks, reviewWorkflow } from './github.ts';

// CI denetimleri: kırılan başta, Actions işinin kimliği bağlantıdan, eski commit durumları da
const checks = parseChecks([
  {
    __typename: 'CheckRun',
    name: 'test',
    workflowName: 'CI',
    status: 'COMPLETED',
    conclusion: 'SUCCESS',
    detailsUrl: 'https://github.com/o/r/actions/runs/1/job/11',
  },
  {
    __typename: 'CheckRun',
    name: 'lint',
    workflowName: 'CI',
    status: 'IN_PROGRESS',
    conclusion: '',
    detailsUrl: 'https://github.com/o/r/actions/runs/1/job/12',
  },
  {
    __typename: 'CheckRun',
    name: 'build',
    workflowName: 'build',
    status: 'COMPLETED',
    conclusion: 'FAILURE',
    detailsUrl: 'https://github.com/o/r/actions/runs/2/job/21',
  },
  { __typename: 'CheckRun', name: 'deploy', status: 'COMPLETED', conclusion: 'SKIPPED', detailsUrl: '' },
  { __typename: 'StatusContext', context: 'netlify', state: 'ERROR', targetUrl: 'https://netlify.app/x' },
]);
assert.deepEqual(
  checks.map(c => [c.name, c.state, c.job]),
  [
    ['build', 'fail', '21'],
    ['netlify', 'fail', undefined],
    ['CI / lint', 'pending', '12'],
    ['CI / test', 'ok', '11'],
    ['deploy', 'skip', undefined],
  ],
);

// gh run view --log-failed: iş\tadım\tzaman satır
const log =
  'build\tSet up job\t2026-12-01T10:00:00.1234567Z Runner\nbuild\tRun npm test\t﻿2026-12-01T10:00:05.0000000Z FAIL x.check.ts\nbuild\tRun npm test\t2026-12-01T10:00:05.1Z   expected 1';
assert.equal(cleanLog(log), '[Set up job] Runner\n[Run npm test] FAIL x.check.ts\n[Run npm test]   expected 1');
assert.equal(cleanLog(log, 1), '[Run npm test]   expected 1');

// Issue → istem: gövde ve yorumlar, uzun gövde kırpılır
const p = issuePrompt({
  number: 7,
  title: 'Çökme',
  url: 'https://github.com/o/r/issues/7',
  body: 'x'.repeat(7000),
  comments: [{ author: { login: 'ayse' }, body: 'bende de' }],
});
assert.match(p, /^GitHub issue #7: Çökme\nhttps:\/\/github\.com\/o\/r\/issues\/7\n\nx{6000}\n…\(kırpıldı\)/);
assert.match(p, /\*\*ayse:\*\* bende de/);
assert.match(issuePrompt({ number: 1, title: 't', url: 'u', body: '', comments: [] }), /\(açıklama yok\)\n\nBu issue'yu çöz/);

// Şablon: GitHub ifadeleri kaçışsız kalır, anahtar bayrakla değil ortamla gider
assert.match(reviewWorkflow(), /SAGENT_API_KEY: \$\{\{ secrets\.SAGENT_API_KEY \}\}/);
assert.doesNotMatch(reviewWorkflow(), /\\\$|--api-key/);
assert.doesNotMatch(reviewWorkflow(), /\t/, 'YAML sekme kabul etmez');

const top = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent-gh-'));
const r1 = await installReviewWorkflow(top);
assert.ok(r1.ok && fs.readFileSync(r1.data, 'utf-8') === reviewWorkflow());
const r2 = await installReviewWorkflow(top);
assert.ok(!r2.ok && /zaten var/.test(r2.error), 'var olan dosyanın üstüne yazılmaz');
fs.rmSync(top, { recursive: true, force: true });
console.log('github.check: tamam');
