import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const dockerfile = readFileSync(path.join(root, 'Dockerfile'), 'utf8')
const ignore = readFileSync(path.join(root, '.dockerignore'), 'utf8')

// This repository uses a deny-all Docker context followed by explicit exceptions.
// Fail on a different grammar so a future rule cannot silently escape the check.
function contextRules(text) {
  const rules = text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'))
  assert.equal(rules.shift(), '**', 'review this checker when the deny-all policy changes')
  return rules.map(rule => {
    assert.match(rule, /^![a-zA-Z0-9_./*-]+$/, 'unsupported .dockerignore rule')
    const pattern = rule.slice(1).replace(/\/$/, '')
    const segments = pattern.split('/')
    assert.ok(segments.every(segment => segment && segment !== '.' && segment !== '..' && (segment === '**' || !segment.includes('**'))), 'unsupported .dockerignore path')
    const expression = segments.map((segment, index) => {
      if (segment === '**') return index === segments.length - 1 ? '.*' : '(?:[^/]+/)*'
      return segment.replace(/\./g, '\\.').replace(/\*/g, '[^/]*') + (index < segments.length - 1 ? '/' : '')
    }).join('')
    return { pattern, matcher: new RegExp('^' + expression + '$') }
  })
}

function admitted(file, rules) {
  return rules.some(rule => rule.matcher.test(file))
}

function filesBelow(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const absolute = path.join(directory, entry.name)
    if (entry.isDirectory()) return filesBelow(absolute)
    assert.ok(entry.isFile(), 'unsupported COPY directory entry ' + absolute)
    return [path.relative(root, absolute).split(path.sep).join('/')]
  })
}

function localCopySources(text) {
  const instructions = text.replace(/\\\r?\n/g, ' ').split(/\r?\n/).filter(line => /^COPY\s/i.test(line))
  return instructions.flatMap(line => {
    if (/^COPY\s+--from=/i.test(line)) return []
    const words = line.trim().split(/\s+/).slice(1)
    assert.ok(words.length >= 2 && words.every(word => /^[a-zA-Z0-9_./-]+$/.test(word)), 'unsupported local COPY syntax')
    return words.slice(0, -1).map(source => source.replace(/\/$/, ''))
  })
}

test('every local Docker COPY source and its parents are admitted by the context allowlist', () => {
  const rules = contextRules(ignore)
  const sampleRules = contextRules('**\n!plugin/src/**/*.ts')
  assert.ok(admitted('plugin/src/direct.ts', sampleRules))
  assert.ok(admitted('plugin/src/nested/deep/types.d.ts', sampleRules))
  assert.equal(admitted('plugin/src/nested/file.js', sampleRules), false)
  assert.throws(() => contextRules('**\n!plugin/src/*.?s'), /unsupported/)
  assert.throws(() => contextRules('**\n!plugin/src/a**.ts'), /unsupported/)
  const sources = localCopySources(dockerfile)
  assert.ok(sources.length > 0)
  for (const source of sources) {
    const absolute = path.join(root, source)
    assert.ok(existsSync(absolute), 'missing local COPY source ' + source)
    for (let current = source; current !== '.'; current = path.posix.dirname(current)) {
      assert.ok(admitted(current, rules), '.dockerignore excludes COPY source or parent ' + current)
    }
    if (statSync(absolute).isDirectory()) {
      const files = filesBelow(absolute)
      assert.ok(files.length > 0, 'COPY directory is empty ' + source)
      for (const file of files) assert.ok(admitted(file, rules), '.dockerignore excludes COPY directory file ' + file)
    }
  }
})

test('the diagnostic and lock helpers are local COPY sources with explicit context exceptions', () => {
  const sources = localCopySources(dockerfile)
  const rules = contextRules(ignore)
  for (const file of ['docker/qsign-check.mjs', 'docker/locked-run.mjs', 'docker/check-lock.mjs']) {
    assert.ok(sources.includes(file), 'Dockerfile no longer copies required helper ' + file)
    assert.ok(admitted(file, rules), '.dockerignore excludes required helper ' + file)
    assert.equal(admitted(file, rules.filter(rule => rule.pattern !== file)), false, 'removing its exception must exclude ' + file)
  }
})

test('Docker runs the upstream native type check outside its fixed Vitest timeout', () => {
  assert.match(dockerfile, /npm test -- --silent --maxWorkers=2/)
  assert.ok(dockerfile.includes('--exclude test/nativeTypes.test.ts'))
  assert.ok(dockerfile.includes('node scripts/native-types-check.mjs'))
  assert.ok(contextRules(ignore).some(rule => rule.pattern === 'scripts/native-types-check.mjs'))
})
