// The Flow tab has one owner at a time: a direct call that holds it makes queued jobs wait, and a running job makes
// direct calls refuse. Pacing is switched off so the queue starts jobs at once.
import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.FLOW_MCP_PAUSE_MIN_S = '0';
process.env.FLOW_MCP_PAUSE_MAX_S = '0';
const { JobQueue } = await import('../dist/queue.js');
const params = { prompt: 'p', type: 'image', max_credits: 0, output_dir: '.', file_stem: 'scene-01' };
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

test('a queued job waits while a direct call holds the Flow tab', async () => {
  const ran = [];
  const q = new JobQueue(async (job) => { ran.push(job.id); return []; });
  const release = q.hold('busy');
  const job = q.add(params);
  await tick(1300);
  assert.equal(job.status, 'queued');
  assert.deepEqual(ran, []);
  release();
  for (let i = 0; i < 50 && job.status !== 'done'; i++) await tick();
  assert.equal(job.status, 'done');
});

test('a direct call is refused while a job runs; several direct calls may hold the tab and a job waits for all', async () => {
  let finish;
  const q = new JobQueue(() => new Promise((r) => (finish = () => r([]))));
  const job = q.add(params);
  for (let i = 0; i < 50 && job.status !== 'running'; i++) await tick();
  assert.throws(() => q.hold('busy'), /busy/);
  finish();
  for (let i = 0; i < 50 && job.status !== 'done'; i++) await tick();
  // Two direct calls may hold the tab together (they take turns in LocalCore); a job waits for both.
  const r1 = q.hold('busy');
  const r2 = q.hold('busy');
  const next = q.add(params);
  await tick(1300);
  assert.equal(next.status, 'queued');
  r1();
  r1(); // a second release is harmless
  await tick(1300);
  assert.equal(next.status, 'queued');
  r2();
  for (let i = 0; i < 50 && next.status !== 'running'; i++) await tick();
  assert.equal(next.status, 'running');
  finish();
});

test('a failed job is never re-queued automatically', async () => {
  let calls = 0;
  const q = new JobQueue(async () => { calls++; throw new Error("Flow's agent could not run this batch: it drew nothing. Nothing was made one by one instead."); });
  const job = q.add({ ...params, retries: 1 });
  for (let i = 0; i < 100 && job.status !== 'failed'; i++) await tick();
  await tick(200);
  assert.equal(job.status, 'failed');
  assert.equal(calls, 1);
});
