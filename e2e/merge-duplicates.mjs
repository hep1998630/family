// «دمج أشخاص مكررين»: only the owner sees it; a suggested pair is merged
// (the children follow the kept person), undone exactly, merged again (and
// then no longer suggested); a conflicting manual pair can't be merged.
//
//   npm run e2e:merge-duplicates
//
// Runs against an in-memory fake Supabase — never the real database. All
// names are made up.
import { chromium } from 'playwright'
import { authCookie, checker, startApp } from './harness.mjs'
import { makeSeed } from './seed.mjs'
import { USER } from './mock-supabase.mjs'

const seed = makeSeed()
const ROOT = seed.roots[0].id
const t = '2026-01-01T00:00:00.000Z'
const uid = n => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`
const byName = name => seed.people.find(p => p.name === name)
const mohammed = byName('محمد')
// محمد's daughter زينب — also entered in another branch as «زينب محمد», the
// wife of سامر, with their two children.
const zainab = seed.parent_child.filter(r => r.parent_id === mohammed.id).map(r => seed.people.find(p => p.id === r.child_id)).find(p => p.name === 'زينب')
const KHATIB = uid(1)
seed.roots.push({ id: KHATIB, name: 'عائلة الخطيب', canvas_x: 0, canvas_y: 0, created_at: t, updated_at: t })
const row = (id, name, gender, extra = {}) => ({ id, name, nickname: null, birth_date: null, bio: null, photo_url: null, mother_id: null,
  root_id: KHATIB, gender, is_shortcut: false, original_person_id: null, canvas_x: 0, canvas_y: 0, created_at: t, updated_at: t, ...extra })
const samer = row(uid(2), 'سامر', 'male')
const zainab2 = row(uid(3), 'زينب محمد', 'female', { birth_date: '1980' })
const kids = [row(uid(4), 'نادر', 'male', { mother_id: zainab2.id }), row(uid(5), 'لمى', 'female', { mother_id: zainab2.id })]
seed.people.push(samer, zainab2, ...kids)
seed.parent_child.push(...kids.map((k, i) => ({ id: uid(10 + i), parent_id: samer.id, child_id: k.id, created_at: t })))
seed.partnerships.push({ id: uid(20), person_a_id: samer.id, person_b_id: zainab2.id, created_at: t })
seed.saved_views = [{ id: uid(30), name: 'عائلة سامر', top_person_id: samer.id, depth: null, partner_id: zainab2.id, sort_order: 0, created_by: null, created_at: t, updated_at: t }]

const { check, finish } = checker()
const strip = db => JSON.stringify(['people', 'parent_child', 'partnerships', 'saved_views'].map(k =>
  db[k].map(({ updated_at, ...r }) => r).sort((a, b) => a.id.localeCompare(b.id))))

async function session(role, body) {
  const s = structuredClone(seed)
  s.admins = [{ id: USER.id, role, name: role === 'owner' ? 'المالك' : 'محرر', created_at: t }]
  const { app, mockUrl, stop } = await startApp({ seed: s })
  const state = async () => (await (await fetch(`${mockUrl}/__mock/state`)).json())
  const browser = await chromium.launch()
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } })
    ctx.setDefaultTimeout(60_000)
    await ctx.addCookies([authCookie()])
    await ctx.addInitScript(() => localStorage.setItem('family-tree:view', 'tree'))
    const page = await ctx.newPage()
    await page.goto(`${app}/edit?root=${ROOT}`)
    await page.locator(`#person-${mohammed.id}`).waitFor()
    await body(page, state, app)
    await ctx.close()
  } finally {
    await browser.close()
    await stop()
  }
}
const openMenu = page => page.getByRole('button', { name: /^الحساب/ }).click()

console.log('── editor')
await session('editor', async page => {
  await openMenu(page)
  await page.getByRole('button', { name: 'تسجيل الخروج' }).waitFor()
  check(await page.getByRole('button', { name: 'دمج أشخاص مكررين' }).count() === 0, 'an editor does not see «دمج أشخاص مكررين»')
})

console.log('── owner')
await session('owner', async (page, state, app) => {
  const start = (await state()).db
  await openMenu(page)
  await page.getByRole('button', { name: 'دمج أشخاص مكررين' }).click()
  const dialog = page.getByTestId('merge-dialog')
  await dialog.waitFor()
  check(true, 'the owner sees «دمج أشخاص مكررين»')

  const suggestion = page.locator(`[data-testid="merge-suggestion"][data-drop="${zainab2.id}"]`)
  await suggestion.waitFor()
  check(await suggestion.getAttribute('data-keep') === zainab.id, 'suggested: keep محمد\'s daughter زينب, merge «زينب محمد» into her')
  check((await suggestion.textContent()).includes('الاسم مع اسم الأب: «زينب محمد» = زينب بنت محمد'), 'with its reason')
  check((await suggestion.textContent()).includes('زينب بنت محمد بن مصطفى'), 'and her lineage')

  const reviewAndMerge = async () => {
    await page.locator(`[data-testid="merge-suggestion"][data-drop="${zainab2.id}"]`).getByRole('button', { name: 'مراجعة الدمج' }).click()
    await page.getByTestId('merge-preview').waitFor()
  }
  await reviewAndMerge()
  const preview = page.getByTestId('merge-preview')
  check((await preview.textContent()).includes('سيبقى:') && (await preview.textContent()).includes('سيُحذف:'), 'preview: «سيبقى» / «سيُحذف»')
  const moves = await page.getByTestId('merge-moves').textContent()
  check(moves.includes('سينتقل ابنان وزواج واحد إلى زينب.'), `«${moves.split('.')[0]}.»`)
  check(moves.includes('تاريخ الميلاد'), 'her empty birth date is filled from the other entry')
  check(await page.getByTestId('merge-conflicts').count() === 0, 'no conflicts')

  // ── Merge ──
  await page.getByRole('button', { name: 'دمج', exact: true }).click()
  await page.getByText('تم الدمج').waitFor()
  let db = (await state()).db
  const kept = db.people.find(p => p.id === zainab.id)
  check(!db.people.some(p => p.id === zainab2.id), '«زينب محمد» removed')
  check(kids.every(k => db.people.find(p => p.id === k.id).mother_id === zainab.id), 'the children\'s mother is now زينب')
  check(db.partnerships.some(r => [r.person_a_id, r.person_b_id].sort().join() === [samer.id, zainab.id].sort().join()), 'سامر is married to زينب')
  check(kept.name === 'زينب' && kept.root_id === ROOT && kept.birth_date === '1980', 'زينب keeps her name and branch; empty birth date filled')
  check(db.saved_views[0].partner_id === zainab.id, 'the saved view now shows سامر with زينب')

  // ── Undo ──
  await page.getByRole('button', { name: 'تراجع عن الدمج' }).click()
  await page.getByText('تم التراجع عن الدمج.').waitFor()
  db = (await state()).db
  check(strip(db) === strip(start), 'undo restores everything exactly')

  // ── Merge again ──
  await page.locator(`[data-testid="merge-suggestion"][data-drop="${zainab2.id}"]`).waitFor()
  await reviewAndMerge()
  await page.getByRole('button', { name: 'دمج', exact: true }).click()
  await page.getByText('تم الدمج').waitFor()
  await page.waitForFunction(id => !document.querySelector(`[data-testid="merge-suggestion"][data-drop="${id}"]`), zainab2.id)
  check(true, 'merged again; the pair is gone from the suggestions')

  // ── A conflicting pair, picked by hand ──
  await page.getByRole('tab', { name: 'اختيار يدوي' }).click()
  const pickA = page.getByTestId('merge-pick-a'), pickB = page.getByTestId('merge-pick-b')
  await pickA.getByRole('textbox').fill('سارة')
  await pickA.getByRole('button', { name: /^سارة/ }).first().click()
  await pickB.getByRole('textbox').fill('محمد بن')
  await pickB.getByRole('button', { name: 'محمد بن مصطفى', exact: true }).click()
  await page.getByTestId('merge-conflicts').waitFor()
  const conflicts = await page.getByTestId('merge-conflicts').textContent()
  check(conflicts.includes('الجنس مختلف') && conflicts.includes('هما زوجان'), `conflicts in red: «${conflicts}»`)
  check(await page.getByRole('button', { name: 'دمج', exact: true }).isDisabled(), '«دمج» is disabled')

  // ── The children now show under the kept person ──
  await dialog.getByRole('button', { name: 'إغلاق' }).click()
  await dialog.waitFor({ state: 'detached' })
  await page.goto(`${app}/edit?root=${KHATIB}`)
  await page.locator(`#person-${kids[0].id}`).waitFor({ state: 'attached' })
  const khatibText = await page.locator('main').innerText().catch(() => page.locator('body').innerText())
  check(!khatibText.includes('زينب محمد') && khatibText.includes('زينب'), 'in سامر\'s branch, زينب (not «زينب محمد») is shown with him')
  check(await page.locator(`#person-${kids[1].id}`).count() === 1, 'and their children are under them')

  // ── From the profile popup ──
  await page.goto(`${app}/edit?root=${ROOT}`)
  const node = page.locator(`#person-${mohammed.id}`)
  await node.waitFor()
  await node.click(); await node.click()
  await page.getByRole('button', { name: 'دمج مع شخص آخر' }).click()
  await page.getByTestId('merge-dialog').waitFor()
  check((await page.getByTestId('merge-pick-a').textContent()).includes('محمد بن مصطفى'), 'the profile\'s «دمج مع شخص آخر» opens with that person chosen')
})

finish()
