import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let activePage;
mock.module('../dist/chrome.js', { namedExports: {
  HOME_DIR: tmpdir(), getFlowPage: async () => activePage, inEnglish: u => u,
} });
const { freshMedia, waitForEditedMedia, waitForEditCompletion, runEdit } = await import('../dist/flow.js');
const source = 'title:source';
const tile = (id = source, extra = {}) => ({ id, name: id.slice(6), label: id.slice(6), kind: 'video', busy: false, ...extra });

function gridPage(frames) {
  let tick = -1;
  return {
    waitForTimeout: async () => { tick++; },
    evaluate: async () => frames[Math.min(tick, frames.length - 1)],
  };
}

test('ordinary generation still rejects the old source; edit recovers it', async () => {
  const page = gridPage([[tile()]]);
  await page.waitForTimeout();
  assert.deepEqual(await freshMedia(page, [source], 'video'), []);
  assert.equal(await waitForEditedMedia(page, [source], source), source);
});
test('a genuinely new result wins over the source', async () => {
  assert.equal(await waitForEditedMedia(gridPage([[tile(), tile('title:edited')]]), [source], source), 'title:edited');
});
test('busy source is not returned until ready and stable', async () => {
  assert.equal(await waitForEditedMedia(gridPage([[tile(source, { busy: true })], [tile()]]), [source], source), source);
});
test('wrong-kind, upload and unrelated old tiles stay excluded', async () => {
  const page = gridPage([[tile('title:old'), tile(source, { kind: 'image' }), tile('title:fm-upload', { label: 'fm-upload' })]]);
  await assert.rejects(waitForEditedMedia(page, [source, 'title:old'], source, 2), /Do not regenerate/);
});
test('a missing edited source times out without retrying generation', async () => {
  await assert.rejects(waitForEditedMedia(gridPage([[]]), [source], source, 2), /recover it with flow_download/);
});

function progressPage(texts) {
  let tick = -1;
  return { waitForTimeout: async () => { tick++; }, locator: () => ({ first() { return this; }, innerText: async () => texts[Math.min(tick, texts.length - 1)] }) };
}
test('edit completion requires observed progress', async () => {
  await assert.rejects(waitForEditCompletion(progressPage(['Ready']), {}, 'change color', 2), /Do not resubmit/);
  await waitForEditCompletion(progressPage(['15%', '90%', 'Ready']), {}, 'change color');
});
test('failure replacing progress is not treated as success', async () => {
  await assert.rejects(waitForEditCompletion(progressPage(['50%', 'Unable to generate']), {}, 'change color'), /failed edit: Unable/);
});

// Replay the complete runEdit orchestration, failing only the final download lookup.
// No browser, network or paid generation is used.
test('a post-generation download failure retains the measured edit charge', async () => {
  let submitted = false, progressReads = 0, balances = 0;
  const loc = selector => ({
    first() { return this; }, last() { return this; }, locator: loc,
    count: async () => 0, isVisible: async () => false, isEnabled: async () => true,
    scrollIntoViewIfNeeded: async () => {}, getAttribute: async () => 'source',
    click: async () => { if (selector === 'Start generation') submitted = true; },
    waitFor: async () => { if (submitted && selector.startsWith('flow-grid-tile-container')) throw new Error('simulated download lookup failure'); },
    innerText: async () => selector === 'main' ? (progressReads++ === 0 ? '50%' : 'Ready') : String(balances++ === 0 ? 697 : 694),
  });
  activePage = {
    url: () => 'https://flow.google.com/project/35424098-55f5-4ffa-bbe2-81eeed1c5b06',
    waitForTimeout: async () => {}, waitForURL: async () => {},
    keyboard: { press: async () => {}, type: async () => {} },
    locator: loc, getByRole: (_role, options) => loc(String(options.name)),
    evaluate: async fn => {
      const code = String(fn);
      if (code.includes('kind:')) return [tile()];
      if (code.includes('.map(eval(js))')) return [source];
      return undefined;
    },
  };
  const dir = mkdtempSync(join(tmpdir(), 'flow-edit-test-'));
  const job = { params: { edit_asset: 'source', prompt: 'change color', output_dir: dir, file_stem: 'edit', type: 'video' } };
  try {
    await assert.rejects(runEdit(job), /finished file is in Flow/);
    assert.equal(job.credits, 3);
    assert.equal(job.progress, undefined);
    assert.equal(submitted, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
