import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const { GITHUB_RUN_ID: run, DIGEST: digest } = process.env
if (!/^[0-9a-f]{64}$/.test(digest) || !/^\d+$/.test(run)) throw new Error('Invalid artifact identity')
const dir = mkdtempSync(join(tmpdir(), 'ga-patch-'))
execFileSync('gh', ['run', 'download', run, '--name', 'candidate-' + digest, '--dir', dir], { stdio: 'inherit' })
const file = join(dir, 'candidate.patch')
if (createHash('sha256').update(readFileSync(file)).digest('hex') !== digest) throw new Error('Patch digest mismatch')
execFileSync('git', ['apply', '--index', '--binary', file], { stdio: 'inherit' })
