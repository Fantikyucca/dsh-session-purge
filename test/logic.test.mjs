/**
 * Logic test for the host half without a live Harness: stub the tool helper, mount the plugin on a
 * fake Cordis context, then exercise the cleanup tool and both HTTP routes against a temporary
 * session root shaped like `<root>/<projectDir>/<sessionId>`.
 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pluginSource = join(here, '..', 'index.js')
const stubUrl = pathToFileURL(join(here, 'stub-tools.mjs')).href

const source = await readFile(pluginSource, 'utf8')
const patched = source.replace(
  "from '@deepseek-ai/dsh-tools'",
  `from '${stubUrl}'`,
)
const workdir = await mkdtemp(join(tmpdir(), 'session-delete-test-'))
const modulePath = join(workdir, 'plugin-under-test.mjs')
await writeFile(modulePath, patched)

const root = join(workdir, 'sessions')
const project = join(root, '--C--Desktop-demo--')
await mkdir(join(project, 'sess-old'), { recursive: true })
await mkdir(join(project, 'sess-running'), { recursive: true })
await mkdir(join(project, 'sess-new'), { recursive: true })
await writeFile(join(project, 'sess-old', 'session.jsonl'), '{}\n')
await writeFile(join(project, 'sess-running', 'session.jsonl'), '{}\n')
await writeFile(join(project, 'sess-new', 'session.jsonl'), '{}\n')
const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000)
await utimes(join(project, 'sess-old'), old, old)
await utimes(join(project, 'sess-running'), old, old)

const tools = new Map()
const routes = []
const services = {
  sessionPersistence: { root },
  agents: { store: new Map([['sess-running', { id: 'sess-running' }]]) },
}
const ctx = {
  get: name => services[name],
  effect: callback => { callback(); return () => {} },
  webServer: { register: route => { routes.push(route); return () => {} } },
  tools: { register: definition => { tools.set(definition.name, definition) } },
}

const plugin = await import(pathToFileURL(modulePath).href)
plugin.apply(ctx)

assert.equal(routes.length, 2, 'two routes registered')
assert.ok(tools.has('session_cleanup'), 'tool registered')
const deleteRoute = routes.find(route => route.path === '/session-delete/api/delete')
const cleanupRoute = routes.find(route => route.path === '/session-delete/api/cleanup')
assert.ok(deleteRoute && cleanupRoute, 'route paths')

function fakeResponse() {
  return {
    status: 0,
    body: '',
    writeHead(status) { this.status = status },
    end(body) { this.body = body === undefined ? '' : String(body) },
    json() { return JSON.parse(this.body) },
  }
}

function fakeRequest(method, payload) {
  const stream = Readable.from(payload === undefined ? [] : [Buffer.from(JSON.stringify(payload))])
  stream.method = method
  return stream
}

const preview = await tools.get('session_cleanup').execute({ olderThanDays: 30 }, {})
assert.equal(preview.dryRun, true)
assert.deepEqual(preview.matched, ['sess-old'], 'only the idle old session matches')
assert.deepEqual(preview.skippedRunning, ['sess-running'], 'running session skipped')

const notFound = fakeResponse()
await deleteRoute.handler(fakeRequest('POST', { sessionId: 'missing' }), notFound)
assert.equal(notFound.status, 200)
assert.equal(notFound.json().existed, false)

const inUse = fakeResponse()
await deleteRoute.handler(fakeRequest('POST', { sessionId: 'sess-running' }), inUse)
assert.equal(inUse.status, 409)

const removed = fakeResponse()
await deleteRoute.handler(fakeRequest('POST', { sessionId: 'sess-old' }), removed)
assert.equal(removed.status, 200)
assert.equal(removed.json().existed, true)

const confirmed = await tools.get('session_cleanup').execute({ olderThanDays: 30, confirm: true }, {})
assert.equal(confirmed.dryRun, false)
assert.deepEqual(confirmed.deleted, [], 'old session already removed by the route')

const cleanupHttp = fakeResponse()
await cleanupRoute.handler(fakeRequest('POST', { olderThanDays: 30, confirm: true }), cleanupHttp)
assert.equal(cleanupHttp.status, 200)
assert.deepEqual(cleanupHttp.json().deleted, ['sess-running'].filter(() => false), 'nothing left to delete')

const kept = await readFile(join(project, 'sess-new', 'session.jsonl'), 'utf8')
assert.equal(kept, '{}\n', 'recent session untouched')
await rm(workdir, { recursive: true, force: true })
console.log('session-delete host logic: OK')
