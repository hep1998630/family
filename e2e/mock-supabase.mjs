// A fake Supabase (auth + PostgREST + storage subset) for local e2e checks,
// so they never touch the real project. Holds everything in memory.
import http from 'node:http'

export const TOKEN = 'mock-access-token'
/** Like the Supabase API's "max rows": no request returns more. */
export const MAX_ROWS = 1000
export const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
export const USER = { id: '00000000-0000-4000-8000-0000000000aa', email: 'owner@example.com', aud: 'authenticated', role: 'authenticated' }

/**
 * Starts the fake on `port` with `seed` rows; resolves to the http.Server.
 * `missingTables` answer like a table whose migration hasn't been run.
 * `refuse` lists writes RLS refuses, e.g. [['parent_child', 'DELETE']]: like
 * the real database they "succeed" while changing 0 rows.
 */
export function startMockSupabase({ port = 54321, seed = {}, missingTables = [], refuse = [], photoDelayMs = 0 } = {}) {
  const refused = (table, method) => refuse.some(([t, m]) => t === table && m === method)
  const PORT = port
  const db = {
    roots: seed.roots ?? [],
    people: seed.people ?? [],
    partnerships: seed.partnerships ?? [],
    parent_child: seed.parent_child ?? [],
    saved_views: seed.saved_views ?? [],
    // 008: one row; `seed.site_settings` replaces it.
    site_settings: seed.site_settings ?? [{ id: 1, family_name: 'شجرة العائلة', other_site_url: null, updated_at: new Date().toISOString() }],
    admins: seed.admins ?? [{ id: USER.id, role: 'owner', name: 'المالك', created_at: new Date().toISOString() }],
  }
  const UNIQUE = {
    roots: [['id']], people: [['id']], admins: [['id']],
    partnerships: [['id'], ['person_a_id', 'person_b_id']],
    parent_child: [['id'], ['parent_id', 'child_id']],
    saved_views: [['id']],
    site_settings: [['id']],
  }
  // storage: "bucket/path" → { body, type }
  const files = new Map(Object.entries(seed.files ?? {}))
  const failures = [] // { table, method, mode: 'before'|'after' }
  let readDelayMs = 0
  const log = []      // every write, for assertions

  const now = () => new Date().toISOString()
  const parseVal = v => (v === 'null' ? null : v)

  function parseCond(c) {
    const [col, op, ...rest] = c.split('.')
    const val = parseVal(rest.join('.'))
    if (op === 'eq') return r => String(r[col]) === String(val)
    if (op === 'is') return r => r[col] === null
    if (op === 'in') { const set = val.replace(/[()]/g, '').split(','); return r => set.includes(String(r[col])) }
    return () => true
  }
  function parseOr(expr) {
    let e = expr.trim()
    if (e.startsWith('(') && e.endsWith(')')) e = e.slice(1, -1)
    const groups = [...e.matchAll(/and\(([^)]*)\)/g)].map(m => m[1])
    if (groups.length) {
      const ands = groups.map(g => g.split(',').map(parseCond))
      return r => ands.some(fs => fs.every(f => f(r)))
    }
    const ors = e.split(',').map(parseCond)
    return r => ors.some(f => f(r))
  }
  function filtersFrom(url) {
    const fs = []
    for (const [k, v] of url.searchParams) {
      if (['select', 'order', 'limit', 'offset', 'columns', 'on_conflict'].includes(k)) continue
      if (k === 'or') fs.push(parseOr(v))
      else fs.push(parseCond(`${k}.${v}`))
    }
    return r => fs.every(f => f(r))
  }

  function send(res, status, body, headers = {}) {
    res.writeHead(status, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS,PUT,HEAD',
      'Access-Control-Expose-Headers': '*',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    })
    res.end(body !== undefined ? JSON.stringify(body) : undefined)
  }

  function readBody(req) {
    return new Promise(resolve => {
      const chunks = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => resolve(Buffer.concat(chunks)))
    })
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${PORT}`)
    if (req.method === 'OPTIONS') return send(res, 204)
    const raw = await readBody(req)

    // ── control endpoints for the test driver ──
    if (url.pathname === '/__mock/state') return send(res, 200, { db, log, files: [...files.keys()] })
    if (url.pathname === '/__mock/fail') { failures.push(JSON.parse(raw.toString())); return send(res, 200, { ok: true }) }
    // POST [table, method] starts refusing that write (like RLS); DELETE stops all.
    // POST { ms } delays every table read from now on (a slow refresh, like
    // the real site's after a write); { ms: 0 } stops.
    if (url.pathname === '/__mock/delay') { readDelayMs = JSON.parse(raw.toString() || '{}').ms ?? 0; return send(res, 200, { ok: true }) }
    if (url.pathname === '/__mock/refuse') {
      if (req.method === 'DELETE') refuse.length = 0
      else refuse.push(JSON.parse(raw.toString()))
      return send(res, 200, { ok: true })
    }

    // ── auth ──
    if (url.pathname === '/auth/v1/user') {
      const auth = req.headers.authorization ?? ''
      return auth === `Bearer ${TOKEN}` ? send(res, 200, USER) : send(res, 401, { message: 'invalid JWT', code: 'bad_jwt' })
    }
    if (url.pathname === '/auth/v1/logout') return send(res, 204)
    if (url.pathname.startsWith('/auth/v1/')) return send(res, 404, { message: 'not mocked' })

    // ── storage: public photos. Only files that were seeded (seed.files) or
    //    uploaded — and not deleted since — exist; anything else is a 404,
    //    like the real bucket. (Query strings such as ?cacheNonce= are ignored.) ──
    if (req.method === 'GET' && url.pathname.startsWith('/storage/v1/object/public/')) {
      await new Promise(r => setTimeout(r, photoDelayMs))
      const stored = files.get(decodeURIComponent(url.pathname.replace('/storage/v1/object/public/', '')))
      if (!stored) return send(res, 404, { message: 'Object not found' })
      res.writeHead(200, { 'Content-Type': stored.type, 'Access-Control-Allow-Origin': '*' })
      return res.end(stored.body)
    }
    // Upload (supabase-js sends a File as multipart form data).
    if ((req.method === 'POST' || req.method === 'PUT') && url.pathname.startsWith('/storage/v1/object/')) {
      const key = decodeURIComponent(url.pathname.replace('/storage/v1/object/', ''))
      log.push({ table: 'storage', method: req.method, path: key })
      const type = req.headers['content-type'] ?? ''
      let body = raw, fileType = type
      if (type.startsWith('multipart/form-data')) {
        const form = await new Response(raw, { headers: { 'content-type': type } }).formData()
        const file = [...form.values()].find(v => typeof v !== 'string')
        body = Buffer.from(await file.arrayBuffer())
        fileType = file.type || 'application/octet-stream'
      }
      files.set(key, { body, type: fileType })
      return send(res, 200, { Key: key })
    }
    // Remove: DELETE /storage/v1/object/<bucket> with { prefixes: [paths] }.
    if (req.method === 'DELETE' && url.pathname.startsWith('/storage/v1/object/')) {
      const bucket = url.pathname.replace('/storage/v1/object/', '')
      const { prefixes = [] } = JSON.parse(raw.toString() || '{}')
      log.push({ table: 'storage', method: 'DELETE', paths: prefixes })
      const gone = prefixes.filter(p => files.delete(`${bucket}/${p}`))
      return send(res, 200, gone.map(name => ({ name, bucket_id: bucket })))
    }

    // ── RPC: the role checks from 003_add_auth_roles.sql ──
    // ── RPC: delete_person (007) — all or nothing, like the real function ──
    if (url.pathname === '/rest/v1/rpc/delete_person') {
      log.push({ table: 'rpc', method: 'delete_person', body: raw.toString() })
      const fi = failures.findIndex(f => f.table === 'rpc' && f.method === 'delete_person')
      if (fi !== -1) {
        failures.splice(fi, 1)
        return send(res, 500, { message: 'injected delete_person failure', code: 'XX000' })
      }
      const signedIn = (req.headers.authorization ?? '') === `Bearer ${TOKEN}`
      const me = signedIn ? db.admins.find(a => a.id === USER.id) : null
      const { p_id: id } = JSON.parse(raw.toString() || '{}')
      if (!db.people.some(p => p.id === id)) return send(res, 204)
      if (me?.role !== 'owner') return send(res, 403, { message: 'only the owner can delete people', code: '42501' })
      const ids = db.people.filter(p => p.id === id || p.original_person_id === id).map(p => p.id)
      if (db.parent_child.some(r => ids.includes(r.parent_id)) || db.people.some(p => ids.includes(p.mother_id) && !ids.includes(p.id))) {
        return send(res, 400, { message: 'this person still has children — remove or move them first', code: '23503' })
      }
      db.partnerships = db.partnerships.filter(r => !ids.includes(r.person_a_id) && !ids.includes(r.person_b_id))
      db.parent_child = db.parent_child.filter(r => !ids.includes(r.child_id))
      db.people = db.people.filter(p => !ids.includes(p.id))
      return send(res, 204)
    }

    // ── RPC: import_family / undo_import (009) — mirrors the SQL: owner only,
    //    existing rows are left alone, marriages checked in both orders,
    //    updates only fill empty fields, undo refuses once others link in. ──
    if (url.pathname === '/rest/v1/rpc/import_family' || url.pathname === '/rest/v1/rpc/undo_import') {
      const name = url.pathname.split('/').pop()
      log.push({ table: 'rpc', method: name, body: raw.toString() })
      const signedIn = (req.headers.authorization ?? '') === `Bearer ${TOKEN}`
      const me = signedIn ? db.admins.find(a => a.id === USER.id) : null
      if (me?.role !== 'owner') {
        return send(res, 400, { message: name === 'import_family' ? 'فقط مالك الموقع يمكنه الاستيراد' : 'فقط مالك الموقع يمكنه التراجع عن الاستيراد', code: '42501' })
      }
      const { p = {} } = JSON.parse(raw.toString() || '{}')
      if (name === 'import_family') {
        const created = { people: [], parent_child: [], partnerships: [], updates: [] }
        for (const r of p.people ?? []) {
          if (db.people.some(x => x.id === r.id)) continue
          db.people.push({
            id: r.id, name: r.name.trim(), nickname: null, birth_date: null, bio: null, photo_url: null,
            mother_id: null, root_id: r.root_id, gender: r.gender ?? null, is_shortcut: false,
            original_person_id: null, canvas_x: 0, canvas_y: 0, created_at: now(), updated_at: now(),
          })
          created.people.push(r.id)
        }
        for (const r of p.people ?? []) {
          const row = created.people.includes(r.id) && db.people.find(x => x.id === r.id)
          if (row && r.mother_id) row.mother_id = r.mother_id
        }
        for (const r of p.parent_child ?? []) {
          if (db.parent_child.some(x => x.id === r.id || (x.parent_id === r.parent_id && x.child_id === r.child_id))) continue
          db.parent_child.push({ id: r.id, parent_id: r.parent_id, child_id: r.child_id, created_at: now() })
          created.parent_child.push(r.id)
        }
        for (const r of p.partnerships ?? []) {
          const pair = x => (x.person_a_id === r.person_a_id && x.person_b_id === r.person_b_id) || (x.person_a_id === r.person_b_id && x.person_b_id === r.person_a_id)
          if (db.partnerships.some(x => x.id === r.id || pair(x))) continue
          db.partnerships.push({ id: r.id, person_a_id: r.person_a_id, person_b_id: r.person_b_id, created_at: now() })
          created.partnerships.push(r.id)
        }
        for (const u of p.updates ?? []) {
          const row = db.people.find(x => x.id === u.id)
          if (!row) continue
          const filled = {}
          if (u.mother_id && row.mother_id === null) { row.mother_id = u.mother_id; filled.mother_id = u.mother_id }
          if (u.gender && row.gender === null) { row.gender = u.gender; filled.gender = u.gender }
          if (Object.keys(filled).length) created.updates.push({ id: u.id, ...filled })
        }
        return send(res, 200, {
          people: created.people.length, parent_child: created.parent_child.length,
          partnerships: created.partnerships.length, updates: created.updates.length, created,
        })
      }
      // undo_import
      const ids = p.people ?? [], links = p.parent_child ?? [], marriages = p.partnerships ?? []
      const fills = new Map((p.updates ?? []).map(u => [u.id, u]))
      const linked = db.parent_child.some(r => !links.includes(r.id) && (ids.includes(r.parent_id) || ids.includes(r.child_id)))
        || db.partnerships.some(r => !marriages.includes(r.id) && (ids.includes(r.person_a_id) || ids.includes(r.person_b_id)))
        || db.people.some(x => ids.includes(x.original_person_id))
        || db.people.some(x => !ids.includes(x.id) && ids.includes(x.mother_id) && fills.get(x.id)?.mother_id !== x.mother_id)
        || db.saved_views.some(v => ids.includes(v.top_person_id) || ids.includes(v.partner_id))
      if (linked) return send(res, 400, { message: 'لا يمكن التراجع: أُضيفت روابط أو أشخاص لهؤلاء بعد الاستيراد. احذفها أولاً أو عدّل يدوياً.', code: '23503' })
      for (const x of db.people) {
        const f = fills.get(x.id)
        if (f?.mother_id && x.mother_id === f.mother_id) x.mother_id = null
        if (f?.gender && x.gender === f.gender) x.gender = null
      }
      const before = { people: db.people.length, parent_child: db.parent_child.length, partnerships: db.partnerships.length }
      db.partnerships = db.partnerships.filter(r => !marriages.includes(r.id))
      db.parent_child = db.parent_child.filter(r => !links.includes(r.id))
      db.people = db.people.filter(x => !ids.includes(x.id))
      return send(res, 200, {
        people: before.people - db.people.length,
        parent_child: before.parent_child - db.parent_child.length,
        partnerships: before.partnerships - db.partnerships.length,
      })
    }

    // ── RPC: merge_people / undo_merge (010) — mirrors the SQL: owner only,
    //    the blocking conflicts re-checked, duplicates removed instead of
    //    moved, an exact snapshot for undo, undo refused after later edits. ──
    // ── RPC: merge_people / undo_merge (010) and their _many versions (011) —
    //    mirrors the SQL: owner only, the blocking conflicts re-checked,
    //    duplicates removed instead of moved, an exact snapshot for undo, undo
    //    refused after later edits; _many does each pair in order and rolls
    //    everything back on any refusal. ──
    const mergeRpc = url.pathname.match(/^\/rest\/v1\/rpc\/(merge_people|undo_merge|merge_people_many|undo_merge_many)$/)
    if (mergeRpc) {
      const name = mergeRpc[1]
      log.push({ table: 'rpc', method: name, body: raw.toString() })
      const signedIn = (req.headers.authorization ?? '') === `Bearer ${TOKEN}`
      const me = signedIn ? db.admins.find(a => a.id === USER.id) : null
      if (me?.role !== 'owner') {
        return send(res, 400, { message: name.startsWith('merge') ? 'فقط مالك الموقع يمكنه دمج الأشخاص' : 'فقط مالك الموقع يمكنه التراجع عن الدمج', code: '42501' })
      }
      const body = JSON.parse(raw.toString() || '{}')
      const real = id => { const p = db.people.find(x => x.id === id); return p?.original_person_id ?? p?.id ?? id }
      const parentsOf = id => [
        ...db.parent_child.filter(r => real(r.child_id) === id).map(r => real(r.parent_id)),
        ...db.people.filter(x => real(x.id) === id && x.mother_id).map(x => real(x.mother_id)),
      ]
      const person = id => db.people.find(x => x.id === id)
      const fail = b => ({ error: b })
      const ok = b => ({ data: b })
      const mergeOne = p => {
        const { keep: kId, drop: dId } = p ?? {}
        const newName = (p?.name ?? '').trim() || null
        const K = person(kId), D = person(dId)
        if (!K || !D || kId === dId) return fail({ message: 'أحد الشخصين لم يعد موجوداً — حدّث الصفحة.', code: 'P0002' })
        const problems = []
        if (K.is_shortcut || D.is_shortcut) problems.push('لا يمكن دمج بطاقة اختصار — اختر الشخص الأصلي.')
        if (K.gender && D.gender && K.gender !== D.gender) problems.push('الجنس مختلف: أحدهما ذكر والآخر أنثى.')
        if (db.partnerships.some(r => [r.person_a_id, r.person_b_id].sort().join() === [kId, dId].sort().join())) problems.push('هما زوجان — لا يمكن دمج زوجين.')
        const ancestor = (a, b) => { const seen = new Set(); const st = [b]; while (st.length) { for (const p of parentsOf(st.pop())) { if (p === a) return true; if (!seen.has(p)) { seen.add(p); st.push(p) } } } return false }
        if (ancestor(kId, dId) || ancestor(dId, kId)) problems.push('أحدهما من أصول الآخر (أب أو جد…).')
        const roles = x => {
          const mother = x.mother_id ? real(x.mother_id) : parentsOf(x.id).find(p => person(p)?.gender === 'female') ?? null
          const father = db.parent_child.filter(r => real(r.child_id) === x.id).map(r => real(r.parent_id)).find(p => p !== mother && person(p)?.gender !== 'female') ?? null
          return { mother, father }
        }
        const rk = roles(K), rd = roles(D)
        if (rk.father && rd.father && rk.father !== rd.father) problems.push(`الأب مختلف: ${person(rk.father).name} / ${person(rd.father).name}`)
        if (rk.mother && rd.mother && rk.mother !== rd.mother) problems.push(`الأم مختلفة: ${person(rk.mother).name} / ${person(rd.mother).name}`)
        const g = K.gender && D.gender && K.gender !== D.gender ? null : K.gender ?? D.gender
        const kidsOfD = [...new Set([...db.parent_child.filter(r => r.parent_id === dId).map(r => r.child_id), ...db.people.filter(x => x.mother_id === dId).map(x => x.id)])]
        for (const cid of kidsOfD) {
          const c = person(cid)
          if (!c) continue
          const others = db.parent_child.filter(r => r.child_id === cid && r.parent_id !== dId && r.parent_id !== kId).map(r => person(r.parent_id)).filter(Boolean)
          if (g === 'male') {
            const f = others.find(o => o.gender === 'male')
            if (f) problems.push(`«${c.name}» سيصبح له أبوان: ${f.name} و${K.name}.`)
            if (c.mother_id === dId) problems.push(`«${D.name}» مسجّل أمّاً لـ«${c.name}»، والشخص الباقي ذكر.`)
          } else if (g === 'female') {
            const m = (c.mother_id && c.mother_id !== dId && c.mother_id !== kId && person(c.mother_id)) || others.find(o => o.gender === 'female')
            if (m) problems.push(`«${c.name}» ستصبح له أمّان: ${m.name} و${K.name}.`)
          }
        }
        if (problems.length) return fail({ message: `لا يمكن الدمج: ${problems.join(' ؛ ')}`, code: '23514' })

        const snap = { keep: kId, drop: structuredClone(D), keep_before: structuredClone(K), parent_child_moved: [], parent_child_deleted: [], partnerships_moved: [], partnerships_deleted: [], mothers: [], shortcuts: [], saved_views: [] }
        for (const r of [...db.parent_child]) {
          const dup = (r.parent_id === dId && db.parent_child.some(x => x.parent_id === kId && x.child_id === r.child_id))
            || (r.child_id === dId && db.parent_child.some(x => x.child_id === kId && x.parent_id === r.parent_id))
          if (dup) { snap.parent_child_deleted.push(structuredClone(r)); db.parent_child = db.parent_child.filter(x => x !== r) }
        }
        for (const r of db.parent_child) {
          if (r.parent_id !== dId && r.child_id !== dId) continue
          snap.parent_child_moved.push({ id: r.id, parent_id: r.parent_id, child_id: r.child_id })
          if (r.parent_id === dId) r.parent_id = kId
          if (r.child_id === dId) r.child_id = kId
        }
        const otherOf = r => (r.person_a_id === dId ? r.person_b_id : r.person_a_id)
        const dupPairs = db.partnerships.filter(r => (r.person_a_id === dId || r.person_b_id === dId)
          && db.partnerships.some(x => x !== r && [x.person_a_id, x.person_b_id].includes(otherOf(r)) && [x.person_a_id, x.person_b_id].includes(kId)))
        for (const r of db.partnerships) {
          if ((r.person_a_id !== dId && r.person_b_id !== dId) || dupPairs.includes(r)) continue
          snap.partnerships_moved.push({ id: r.id, person_a_id: r.person_a_id, person_b_id: r.person_b_id })
          if (r.person_a_id === dId) r.person_a_id = kId
          if (r.person_b_id === dId) r.person_b_id = kId
        }
        for (const v of db.saved_views) {
          if (v.top_person_id !== dId && v.partner_id !== dId) continue
          snap.saved_views.push({ id: v.id, top_person_id: v.top_person_id, partner_id: v.partner_id })
          if (v.top_person_id === dId) v.top_person_id = kId
          if (v.partner_id === dId) v.partner_id = kId
        }
        snap.partnerships_deleted = structuredClone(dupPairs)
        db.partnerships = db.partnerships.filter(r => !dupPairs.includes(r))
        for (const x of db.people) {
          if (x.mother_id === dId && x.id !== kId) { x.mother_id = kId; snap.mothers.push(x.id) }
          if (x.original_person_id === dId) { x.original_person_id = kId; snap.shortcuts.push(x.id) }
        }
        if (newName) K.name = newName
        for (const f of ['nickname', 'birth_date', 'bio', 'photo_url']) if (!K[f] && D[f]) K[f] = D[f]
        if (!K.gender && D.gender) K.gender = D.gender
        if (!K.mother_id && D.mother_id && D.mother_id !== kId) K.mother_id = D.mother_id
        K.updated_at = now()
        snap.keep_after = structuredClone(K)
        db.people = db.people.filter(x => x.id !== dId)
        return ok({
          moved: { parent_child: snap.parent_child_moved.length, partnerships: snap.partnerships_moved.length, mothers: snap.mothers.length, shortcuts: snap.shortcuts.length, saved_views: snap.saved_views.length },
          removed_duplicates: snap.parent_child_deleted.length + snap.partnerships_deleted.length,
          snapshot: snap,
        })
      }
      const undoOne = s => {
      const kId = s.keep, dId = s.drop?.id
      const K = person(kId)
      const swap = v => (v === dId ? kId : v)
      const FIELDS = ['name', 'nickname', 'birth_date', 'bio', 'photo_url', 'gender', 'mother_id', 'root_id', 'is_shortcut', 'original_person_id']
      const changed = !K || person(dId)
        || FIELDS.some(f => (K[f] ?? null) !== (s.keep_after?.[f] ?? null))
        || s.parent_child_moved.some(m => !db.parent_child.some(r => r.id === m.id && r.parent_id === swap(m.parent_id) && r.child_id === swap(m.child_id)))
        || s.partnerships_moved.some(m => !db.partnerships.some(r => r.id === m.id && r.person_a_id === swap(m.person_a_id) && r.person_b_id === swap(m.person_b_id)))
        || s.mothers.some(id => person(id)?.mother_id !== kId)
        || s.shortcuts.some(id => person(id)?.original_person_id !== kId)
        || s.saved_views.some(m => !db.saved_views.some(v => v.id === m.id && v.top_person_id === swap(m.top_person_id) && (v.partner_id ?? null) === swap(m.partner_id ?? null)))
      if (changed) return fail({ message: 'لا يمكن التراجع: تغيّرت بيانات هذا الشخص أو روابطه بعد الدمج. عدّلها يدوياً.', code: '40001' })
      db.people.push(structuredClone(s.drop))
      db.parent_child.push(...structuredClone(s.parent_child_deleted))
      for (const m of s.parent_child_moved) Object.assign(db.parent_child.find(r => r.id === m.id), { parent_id: m.parent_id, child_id: m.child_id })
      db.partnerships.push(...structuredClone(s.partnerships_deleted))
      for (const m of s.partnerships_moved) Object.assign(db.partnerships.find(r => r.id === m.id), { person_a_id: m.person_a_id, person_b_id: m.person_b_id })
      for (const id of s.mothers) person(id).mother_id = dId
      for (const id of s.shortcuts) person(id).original_person_id = dId
      for (const m of s.saved_views) Object.assign(db.saved_views.find(v => v.id === m.id), { top_person_id: m.top_person_id, partner_id: m.partner_id })
      for (const f of ['name', 'nickname', 'birth_date', 'bio', 'photo_url', 'gender', 'mother_id']) K[f] = s.keep_before[f]
        return ok({ restored: dId })
      }
      const tables = ['people', 'parent_child', 'partnerships', 'saved_views']
      const saved = structuredClone(Object.fromEntries(tables.map(t => [t, db[t]])))
      const rollback = () => Object.assign(db, saved)
      if (name === 'merge_people') { const r = mergeOne(body.p); return r.error ? send(res, 400, r.error) : send(res, 200, r.data) }
      if (name === 'undo_merge') { const r = undoOne(body.s ?? {}); return r.error ? send(res, 400, r.error) : send(res, 200, r.data) }
      if (name === 'merge_people_many') {
        const pairs = body.p?.pairs ?? []
        const snapshots = []
        for (const [i, pair] of pairs.entries()) {
          const k = person(pair.keep)?.name ?? '؟', d = person(pair.drop)?.name ?? '؟'
          const r = mergeOne(pair)
          if (r.error) {
            rollback()
            return send(res, 400, { ...r.error, message: `لم يتم أي دمج. تعذّر دمج «${d}» مع «${k}» (${i + 1} من ${pairs.length}): ${r.error.message}` })
          }
          snapshots.push(r.data.snapshot)
        }
        return send(res, 200, { snapshots })
      }
      // undo_merge_many: last merge first, all or nothing
      const restored = []
      for (const snap of [...(body.s?.snapshots ?? [])].reverse()) {
        const r = undoOne(snap)
        if (r.error) { rollback(); return send(res, 400, { ...r.error, message: `لم يتم التراجع عن أي شيء: ${r.error.message}` }) }
        restored.push(r.data.restored)
      }
      return send(res, 200, { restored })
    }

    const rpc = url.pathname.match(/^\/rest\/v1\/rpc\/(is_owner|is_admin)$/)
    if (rpc) {
      const signedIn = (req.headers.authorization ?? '') === `Bearer ${TOKEN}`
      const me = signedIn ? db.admins.find(a => a.id === USER.id) : null
      return send(res, 200, rpc[1] === 'is_owner' ? me?.role === 'owner' : !!me)
    }

    // ── PostgREST ──
    const m = url.pathname.match(/^\/rest\/v1\/([a-z_]+)$/)
    if (!m) return send(res, 404, { message: `no route ${url.pathname}` })
    const table = m[1]
    if (req.method === 'GET' && readDelayMs) await new Promise(r => setTimeout(r, readDelayMs))
    if (!db[table] || missingTables.includes(table)) {
      return send(res, 404, { message: `Could not find the table 'public.${table}' in the schema cache`, code: 'PGRST205' })
    }
    const match = filtersFrom(url)
    const accept = req.headers.accept ?? ''
    const prefer = req.headers.prefer ?? ''

    const fi = req.method === 'GET' ? -1 : failures.findIndex(f => f.table === table && f.method === req.method)
    const failure = fi === -1 ? null : failures.splice(fi, 1)[0]

    // Like 005_saved_views.sql's trigger: the partner must be a partner of the top person.
    if (table === 'saved_views' && (req.method === 'POST' || req.method === 'PATCH')) {
      const input = JSON.parse(raw.toString() || '{}')
      const rows = req.method === 'POST' ? [].concat(input) : db.saved_views.filter(match).map(r => ({ ...r, ...input }))
      const bad = rows.find(r => r.partner_id && !db.partnerships.some(p =>
        (p.person_a_id === r.top_person_id && p.person_b_id === r.partner_id) ||
        (p.person_b_id === r.top_person_id && p.person_a_id === r.partner_id)))
      if (bad) return send(res, 400, { message: `saved view partner ${bad.partner_id} is not a partner of ${bad.top_person_id}`, code: '23514' })
    }

    if (failure?.mode === 'before') return send(res, 500, { message: `injected ${req.method} failure on ${table}`, code: 'XX000' })

    let status = 200, body
    if (req.method === 'GET' || req.method === 'HEAD') {
      let rows = db[table].filter(match)
      // order=a.asc,b.desc — several keys, like PostgREST.
      const keys = (url.searchParams.get('order') ?? '').split(',').filter(Boolean).map(k => k.split('.'))
      if (keys.length) {
        rows = [...rows].sort((a, b) => {
          for (const [col, dir] of keys) {
            const x = String(a[col]), y = String(b[col])
            if (x !== y) return (x < y ? -1 : 1) * (dir === 'desc' ? -1 : 1)
          }
          return 0
        })
      }
      // offset/limit (what .range() sends), and the API's 1000-row cap.
      const offset = Number(url.searchParams.get('offset') ?? 0)
      const limit = Math.min(Number(url.searchParams.get('limit') ?? MAX_ROWS), MAX_ROWS)
      rows = rows.slice(offset, offset + limit)
      if (accept.includes('vnd.pgrst.object')) {
        if (rows.length !== 1) return send(res, 406, { message: 'JSON object requested, multiple (or no) rows returned', code: 'PGRST116' })
        body = rows[0]
      } else body = rows
    } else if (req.method === 'POST') {
      const input = JSON.parse(raw.toString() || '[]')
      const rows = Array.isArray(input) ? input : [input]
      const inserted = []
      for (const r of rows) {
        const row = { created_at: now(), ...(table === 'roots' || table === 'people' ? { updated_at: now() } : {}), ...r }
        if (!row.id) row.id = crypto.randomUUID()
        const clash = (UNIQUE[table] ?? []).some(cols => db[table].some(x => cols.every(c => x[c] === row[c])))
        if (clash) return send(res, 409, { message: 'duplicate key value violates unique constraint', code: '23505' })
        db[table].push(row); inserted.push(row)
        log.push({ table, method: 'POST', row })
      }
      status = 201
      body = prefer.includes('return=representation') ? (accept.includes('vnd.pgrst.object') ? inserted[0] : inserted) : undefined
    } else if (req.method === 'PATCH') {
      const patch = JSON.parse(raw.toString() || '{}')
      // Like 008's RLS: only the owner may update site_settings — anyone
      // else's update "succeeds" with 0 rows.
      const ownerOnly = table === 'site_settings'
        && db.admins.find(a => a.id === USER.id && (req.headers.authorization ?? '') === `Bearer ${TOKEN}`)?.role !== 'owner'
      const rows = refused(table, 'PATCH') || ownerOnly ? [] : db[table].filter(match)
      rows.forEach(r => Object.assign(r, patch))
      log.push({ table, method: 'PATCH', patch, count: rows.length })
      status = prefer.includes('return=representation') ? 200 : 204
      body = status === 200 ? (accept.includes('vnd.pgrst.object') ? rows[0] : rows) : undefined
    } else if (req.method === 'DELETE') {
      const gone = refused(table, 'DELETE') ? [] : db[table].filter(match)
      db[table] = db[table].filter(r => !gone.includes(r))
      log.push({ table, method: 'DELETE', count: gone.length })
      status = prefer.includes('return=representation') ? 200 : 204
      body = status === 200 ? gone : undefined
    }

    if (failure?.mode === 'after') return send(res, 500, { message: `injected lost response for ${req.method} on ${table}`, code: 'XX000' })
    return status === 204 ? send(res, 204) : send(res, status, body)
  })

  return new Promise(resolve => server.listen(PORT, () => resolve(server)))
}
