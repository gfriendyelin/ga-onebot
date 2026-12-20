import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

test('a report-only conflict cannot pass the release or PR check', () => {
  const file = 'docs/qsign-integration/UPSTREAM_CANDIDATE.md'
  if (existsSync(file)) assert.doesNotMatch(readFileSync(file, 'utf8'), /^结果：conflict$/m)
  assert.match(readFileSync('upstream.lock','utf8').trim(), /^[0-9a-f]{40}$/)
})
