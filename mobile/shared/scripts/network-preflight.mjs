#!/usr/bin/env node
// Checks that the public networks the UI tests sync against are up, before the tests run
// and again after they fail, so a network outage reads as infrastructure, not a red test.
//
//   node mobile/shared/scripts/network-preflight.mjs [network ...]   (default: preview preprod)
//
// For each network: the indexer answers a block query and its newest block is recent (a
// stalled indexer leaves a wallet "syncing" forever), and the node reports peers and is not
// catching up itself. Endpoints come from core's DEFAULT_NETWORKS, so build core first.
// Exits 1 when an indexer check still fails after a few attempts. A node failure is only a
// warning: the tests sync through the indexer and never submit, and some public RPC
// endpoints refuse unlisted callers (preprod answers 403), which says nothing about them.

import { DEFAULT_NETWORKS } from '@shieldedtech/moth-wallet/types/network';

const networks = process.argv.length > 2 ? process.argv.slice(2) : ['preview', 'preprod'];
const MAX_BLOCK_AGE_S = Number(process.env.PREFLIGHT_MAX_BLOCK_AGE_S ?? 600);
const ATTEMPTS = 3;
const RETRY_DELAY_MS = 10_000;
const REQUEST_TIMEOUT_MS = 15_000;
const onActions = process.env.GITHUB_ACTIONS === 'true';

async function postJson(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function checkIndexer(url) {
  const reply = await postJson(url, { query: '{ block { height timestamp } }' });
  const block = reply?.data?.block;
  if (!block) throw new Error(`no block in reply${reply?.errors ? `: ${JSON.stringify(reply.errors).slice(0, 200)}` : ''}`);
  const ageS = Math.round((Date.now() - Number(block.timestamp)) / 1000);
  if (!(ageS <= MAX_BLOCK_AGE_S)) throw new Error(`newest block ${block.height} is ${ageS}s old (limit ${MAX_BLOCK_AGE_S}s)`);
  return `block ${block.height}, ${ageS}s old`;
}

async function checkNode(url) {
  const reply = await postJson(url, { jsonrpc: '2.0', id: 1, method: 'system_health', params: [] });
  const health = reply?.result;
  if (!health) throw new Error(`no health in reply${reply?.error ? `: ${JSON.stringify(reply.error).slice(0, 200)}` : ''}`);
  if (health.isSyncing) throw new Error('node is still syncing');
  if (health.shouldHavePeers && !(health.peers > 0)) throw new Error('node has no peers');
  return `${health.peers} peers`;
}

async function withRetries(check, url) {
  let lastError;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      return { ok: true, detail: await check(url) };
    } catch (err) {
      lastError = err;
      if (attempt < ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    }
  }
  return { ok: false, detail: lastError?.cause?.code ?? lastError?.message ?? String(lastError) };
}

// A name core doesn't know is a mistake in the caller, not an outage: say so, separately.
const unknown = networks.filter((id) => !DEFAULT_NETWORKS[id]);
if (unknown.length > 0) {
  console.error(`unknown network(s): ${unknown.join(', ')}; known: ${Object.keys(DEFAULT_NETWORKS).join(', ')}`);
  process.exit(2);
}

let failed = 0;
for (const id of networks) {
  const config = DEFAULT_NETWORKS[id];
  for (const [label, check, url, required] of [
    ['indexer', checkIndexer, config.indexerUrl, true],
    ['node', checkNode, config.nodeUrl, false],
  ]) {
    const result = await withRetries(check, url);
    if (result.ok) {
      console.log(`ok   ${id} ${label}: ${result.detail} (${url})`);
    } else if (required) {
      failed += 1;
      const message = `${id} ${label} unavailable: ${result.detail} (${url})`;
      console.log(onActions ? `::error title=Public network down::${message}` : `FAIL ${message}`);
    } else {
      const message = `${id} ${label} unavailable: ${result.detail} (${url}); the UI tests don't use it`;
      console.log(onActions ? `::warning title=Public node unreachable::${message}` : `WARN ${message}`);
    }
  }
}

if (failed > 0) {
  console.log(`${failed} check(s) failed: a public network the UI tests need is down. This is not a test failure.`);
  process.exit(1);
}
