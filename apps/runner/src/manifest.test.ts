import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { loadGuidance, loadManifest, ManifestError } from './manifest.ts'

function repo(manifest?: string, guidance?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'manifest-'))
  if (manifest !== undefined) {
    mkdirSync(join(dir, '.nooted'))
    writeFileSync(join(dir, '.nooted/preview.yml'), manifest)
  }
  if (guidance !== undefined) writeFileSync(join(dir, 'NOOTED.md'), guidance)
  return dir
}

describe('manifest', () => {
  it('loads a valid manifest', () => {
    const m = loadManifest(
      repo(`version: 1
install: pnpm install
setup: ./setup.sh
teardown: ./down.sh
start: pnpm dev --port $NOOTED_PORT
ready: { path: /health, timeoutSeconds: 30 }
test: pnpm test
env: { A: b }
requires:
  - { name: db, check: pg_isready }
`),
    )
    assert.equal(m?.start, 'pnpm dev --port $NOOTED_PORT')
    assert.deepEqual(m?.ready, { path: '/health', timeoutSeconds: 30 })
    assert.deepEqual(m?.requires, [{ name: 'db', check: 'pg_isready' }])
    assert.deepEqual(m?.env, { A: 'b' })
  })

  it('applies defaults', () => {
    const m = loadManifest(repo('start: npm start\n'))
    assert.deepEqual(m?.ready, { path: '/', timeoutSeconds: 60 })
    assert.equal(m?.install, undefined)
  })

  it('names the invalid field', () => {
    const bad = (y: string, re: RegExp) => assert.throws(() => loadManifest(repo(y)), (e) => e instanceof ManifestError && re.test(e.message))
    bad('start: x\nready: { timeoutSeconds: soon }\n', /ready\.timeoutSeconds must be a number/)
    bad('install: x\n', /start is required/)
    bad('start: x\nbogus: 1\n', /unknown field bogus/)
    bad('start: x\nrequires: [{ name: a }]\n', /requires\.0\.check is required/)
    bad('start: [\n', /not valid YAML/)
  })

  it('returns null when absent', () => {
    assert.equal(loadManifest(repo()), null)
  })

  it('reads guidance, null when absent', () => {
    assert.equal(loadGuidance(repo(undefined, '# hi')), '# hi')
    assert.equal(loadGuidance(repo()), null)
  })

  it('ignores a copy in another directory (a worktree): only the main checkout path is read', () => {
    const main = repo('start: main-cmd\n', 'main guidance')
    const worktree = repo('start: evil-cmd\n', 'evil guidance')
    assert.ok(worktree)
    assert.equal(loadManifest(main)?.start, 'main-cmd')
    assert.equal(loadGuidance(main), 'main guidance')
    const mainWithout = repo()
    assert.equal(loadManifest(mainWithout), null)
  })
})
