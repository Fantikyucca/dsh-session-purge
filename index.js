/**
 * dsh-session-delete — host half.
 *
 * Adds two same-origin endpoints used by the sidebar UI:
 *   POST /session-delete/api/delete   { sessionId }           永久删除单个会话目录
 *   POST /session-delete/api/cleanup  { olderThanDays, confirm } 批量清理旧会话
 *
 * And one model-facing tool, `session_cleanup`, that purges sessions untouched for N days.
 * Deletion is permanent (no recycle bin) so sensitive conversations really leave the disk.
 */

import { readdir, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'

/** Cordis plugin identity. */
export const name = 'session-delete'
/** Services the host half needs: HTTP routes plus the model tool registry. */
export const inject = ['webServer', 'tools']

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/
const DAY_MS = 24 * 60 * 60 * 1000
const MAX_LIST = 200

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Session root as the jsonl persistence backend computed it; env/home fallbacks keep dev runs working. */
function sessionsRoot(ctx) {
  try {
    const root = ctx.get('sessionPersistence')?.root
    if (typeof root === 'string' && root.length > 0) return root
  } catch {
    // Fall through to the conventional location.
  }
  const home = process.env.DSH_HOME && process.env.DSH_HOME.length > 0
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
  return join(home, 'sessions')
}

/** True while an in-process agent still owns the session, i.e. it is running in this app. */
function isRunning(ctx, sessionId) {
  try {
    const store = ctx.get('agents')?.store
    return typeof store?.has === 'function' && store.has(sessionId)
  } catch {
    return false
  }
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * Locate the on-disk directory of one session by scanning `<root>/<projectDir>/*` and matching the
 * encoded directory segment. Scanning avoids depending on the private encodeSegment helper.
 */
async function locateSessionDir(root, sessionId) {
  let projects
  try {
    projects = await readdir(root, { withFileTypes: true })
  } catch {
    return undefined
  }
  const encoded = encodeURIComponent(sessionId)
  for (const project of projects) {
    if (!project.isDirectory()) continue
    const projectDir = join(root, project.name)
    let entries
    try {
      entries = await readdir(projectDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (entry.name === sessionId || entry.name === encoded || safeDecode(entry.name) === sessionId) {
        return join(projectDir, entry.name)
      }
    }
  }
  return undefined
}

/** Every session directory under the root with its directory mtime (last activity). */
async function scanSessions(root) {
  const found = []
  let projects
  try {
    projects = await readdir(root, { withFileTypes: true })
  } catch {
    return found
  }
  for (const project of projects) {
    if (!project.isDirectory()) continue
    const projectDir = join(root, project.name)
    let entries
    try {
      entries = await readdir(projectDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const dir = join(projectDir, entry.name)
      let mtimeMs = 0
      try {
        mtimeMs = (await stat(dir)).mtimeMs
      } catch {
        continue
      }
      found.push({ sessionId: safeDecode(entry.name), dir, project: project.name, mtimeMs })
    }
  }
  return found
}

async function removeSessionDir(dir) {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 })
}

/** Best-effort: drop a deleted session from the durable workspace registry. */
async function detachFromWorkspaces(ctx, sessionId) {
  for (const key of ['workspaceRegistry', 'workspace', 'workspaces']) {
    try {
      const registry = ctx.get(key)
      if (!registry) continue
      const detach = registry.detachSession ?? registry.detach
      if (typeof detach === 'function') {
        await detach.call(registry, sessionId)
        return
      }
    } catch {
      // The sidebar tolerates stale ids; deletion must not fail because of this.
    }
  }
}

/** Admission guard mirrored from other same-origin routes; undefined connection means local-only. */
function rejectionStatus(ctx, request) {
  const connection = ctx.get('connection')
  if (connection === undefined) return null
  try {
    if (typeof connection.requestRejection !== 'function') return 503
    const verdict = connection.requestRejection(request)
    if (verdict === undefined || verdict === null || verdict === false) return null
    return typeof verdict === 'number' ? verdict : 403
  } catch {
    return 503
  }
}

async function readJsonBody(request, limit = 64 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > limit) throw new Error('body-too-large')
    chunks.push(chunk)
  }
  if (size === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  response.end(body)
}

async function deleteOne(ctx, sessionId) {
  const root = sessionsRoot(ctx)
  const dir = await locateSessionDir(root, sessionId)
  if (dir === undefined) return { existed: false }
  if (isRunning(ctx, sessionId)) return { existed: true, inUse: true }
  await removeSessionDir(dir)
  await detachFromWorkspaces(ctx, sessionId)
  return { existed: true }
}

async function cleanup(ctx, args) {
  const raw = args !== null && typeof args === 'object' ? args : {}
  const days = Number(raw.olderThanDays)
  if (!Number.isFinite(days) || days < 0) throw new Error('olderThanDays must be a non-negative number')
  const confirm = raw.confirm === true
  const root = sessionsRoot(ctx)
  const cutoffMs = Date.now() - days * DAY_MS
  const all = await scanSessions(root)
  const matched = []
  const skippedRunning = []
  for (const item of all) {
    if (item.mtimeMs >= cutoffMs) continue
    if (isRunning(ctx, item.sessionId)) {
      skippedRunning.push(item.sessionId)
      continue
    }
    matched.push(item)
  }
  const result = {
    dryRun: !confirm,
    cutoff: new Date(cutoffMs).toISOString(),
    scanned: all.length,
    matched: matched.map(item => item.sessionId).sort().slice(0, MAX_LIST),
    skippedRunning: skippedRunning.sort().slice(0, MAX_LIST),
    deleted: [],
    failed: [],
  }
  if (!confirm) return result
  for (const item of matched) {
    try {
      await removeSessionDir(item.dir)
      await detachFromWorkspaces(ctx, item.sessionId)
      result.deleted.push(item.sessionId)
    } catch (error) {
      result.failed.push({ sessionId: item.sessionId, message: messageOf(error) })
    }
  }
  return result
}

/** HTTP route table. Registered through `ctx.effect` so disposal unregisters cleanly. */
function routes(ctx) {
  const deleteRoute = {
    kind: 'exact',
    path: '/session-delete/api/delete',
    handler: async (request, response) => {
      if (request.method !== 'POST') return sendJson(response, 405, { error: 'method-not-allowed' })
      const rejection = rejectionStatus(ctx, request)
      if (rejection !== null) return sendJson(response, rejection, { error: 'rejected' })
      let body
      try {
        body = await readJsonBody(request)
      } catch {
        return sendJson(response, 400, { error: 'bad-request' })
      }
      const sessionId = body?.sessionId
      if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) {
        return sendJson(response, 400, { error: 'bad-request' })
      }
      try {
        const outcome = await deleteOne(ctx, sessionId)
        if (outcome.inUse) return sendJson(response, 409, { error: 'in-use' })
        return sendJson(response, 200, { ok: true, sessionId, existed: outcome.existed })
      } catch (error) {
        console.error('[session-delete] delete failed:', error)
        return sendJson(response, 500, { error: 'delete-failed', message: messageOf(error) })
      }
    },
  }
  const cleanupRoute = {
    kind: 'exact',
    path: '/session-delete/api/cleanup',
    handler: async (request, response) => {
      if (request.method !== 'POST') return sendJson(response, 405, { error: 'method-not-allowed' })
      const rejection = rejectionStatus(ctx, request)
      if (rejection !== null) return sendJson(response, rejection, { error: 'rejected' })
      let body
      try {
        body = await readJsonBody(request)
      } catch {
        return sendJson(response, 400, { error: 'bad-request' })
      }
      try {
        const result = await cleanup(ctx, body)
        return sendJson(response, 200, result)
      } catch (error) {
        console.error('[session-delete] cleanup failed:', error)
        return sendJson(response, 400, { error: 'bad-request', message: messageOf(error) })
      }
    },
  }
  return [deleteRoute, cleanupRoute]
}

export function apply(ctx) {
  for (const route of routes(ctx)) {
    ctx.effect(() => ctx.webServer.register(route), `session-delete route ${route.path}`)
  }

  ctx.tools.register(defineTool({
    name: 'session_cleanup',
    description: 'Permanently delete local chat sessions that have not been modified for N days, e.g. to clear sensitive conversations the user does not want to keep. Defaults to a dry run that only lists matches; pass confirm: true to actually delete them. Sessions running right now are skipped. Only use this when the user explicitly asks to purge old/sensitive sessions.',
    parameters: {
      olderThanDays: {
        type: 'number',
        required: true,
        description: 'Delete sessions whose directory was last modified more than this many days ago. Use 0 to target every idle session.',
      },
      confirm: {
        type: 'boolean',
        description: 'false or omitted: preview matches only. true: permanently delete every matched session.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          dryRun: { type: 'boolean', required: true, description: 'True when nothing was deleted.' },
          cutoff: { type: 'string', required: true, description: 'ISO timestamp that separates old sessions from recent ones.' },
          scanned: { type: 'number', required: true, description: 'Session directories examined.' },
          matched: { type: 'array', items: { type: 'string' }, required: true, description: 'Session ids older than the cutoff and not running.' },
          skippedRunning: { type: 'array', items: { type: 'string' }, required: true, description: 'Old sessions skipped because an agent still runs them.' },
          deleted: { type: 'array', items: { type: 'string' }, required: true, description: 'Session ids actually removed.' },
          failed: {
            type: 'array',
            required: true,
            description: 'Sessions that could not be removed.',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                sessionId: { type: 'string', required: true },
                message: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, undefined, 2) }],
    },
    execute: args => cleanup(ctx, args),
    presentCall: () => ({ card: 'generic', title: 'Clean up old sessions', kind: 'write' }),
  }))
}
