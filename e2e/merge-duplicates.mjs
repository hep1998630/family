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
// A great-great-grandchild, deeper than the tree first draws: «عرض في الشجرة»
// (?focus=) must still find them, even from another branch's link.
const yusuf = seed.parent_child.filter(r => r.parent_id === mohammed.id).map(r => seed.people.find(p => p.id === r.child_id)).find(p => p.name === 'يوسف')
const greatGrandson = seed.parent_child.filter(r => r.parent_id === yusuf.id).map(r => seed.people.find(p => p.id === r.child_id))[0]
const deep = { ...row(uid(40), 'حمزة', 'male'), root_id: ROOT }
seed.people.push(deep)
seed.parent_child.push({ id: uid(41), parent_id: greatGrandson.id, child_id: deep.id, created_at: t })
// A cascade: أحمد's daughter «آمنة» married «جابر»; she was entered again as
// «آمنة أحمد», also his wife. Both copies have «بلال» and «هبة»; only the
// second has «رنا».
const ahmad = byName('أحمد')
const amna = seed.parent_child.filter(r => r.parent_id === ahmad.id).map(r => seed.people.find(p => p.id === r.child_id)).find(p => p.name === 'آمنة')
const jaber = row(uid(50), 'جابر', 'male')
const amna2 = row(uid(51), 'آمنة أحمد', 'female')
const kidsA = [row(uid(52), 'بلال', 'male', { mother_id: amna.id }), row(uid(53), 'هبة', 'female', { mother_id: amna.id })]
const kidsB = [row(uid(54), 'بلال', 'male', { mother_id: amna2.id }), row(uid(55), 'هبة', 'female', { mother_id: amna2.id }), row(uid(56), 'رنا', 'female', { mother_id: amna2.id })]
seed.people.push(jaber, amna2, ...kidsA, ...kidsB)
seed.parent_child.push(...[...kidsA, ...kidsB].map((k, i) => ({ id: uid(60 + i), parent_id: jaber.id, child_id: k.id, created_at: t })))
seed.partnerships.push({ id: uid(70), person_a_id: amna.id, person_b_id: jaber.id, created_at: t }, { id: uid(71), person_a_id: jaber.id, person_b_id: amna2.id, created_at: t })
// One in-law who fits two people: «عمر علي» (husband of نسرين, no parents) —
// علي's son عمر in عائلة المصطفى, or another علي's son عمر in عائلة النجار.
const NAJJAR = uid(80)
seed.roots.push({ id: NAJJAR, name: 'عائلة النجار', canvas_x: 0, canvas_y: 0, created_at: t, updated_at: t })
const ali2 = { ...row(uid(81), 'علي', 'male'), root_id: NAJJAR }
const omar2 = { ...row(uid(82), 'عمر', 'male'), root_id: NAJJAR }
const omarInLaw = row(uid(83), 'عمر علي', 'male'), nisreen = row(uid(84), 'نسرين', 'female')
seed.people.push(ali2, omar2, omarInLaw, nisreen)
seed.parent_child.push({ id: uid(85), parent_id: ali2.id, child_id: omar2.id, created_at: t })
seed.partnerships.push({ id: uid(86), person_a_id: omarInLaw.id, person_b_id: nisreen.id, created_at: t })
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
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'])
    await ctx.addCookies([authCookie()])
    await ctx.addInitScript(() => localStorage.setItem('family-tree:view', 'tree'))
    const page = await ctx.newPage()
    await page.goto(`${app}/edit?root=${ROOT}`)
    await page.locator(`#person-${mohammed.id}`).waitFor()
    await body(page, state, app, ctx, mockUrl)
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
// E2E_SHOTS=<dir> saves screenshots at desktop and phone width (for the PR).
const shot = async (page, name) => {
  if (!process.env.E2E_SHOTS) return
  await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-desktop.png` })
  const size = page.viewportSize()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-phone.png` })
  await page.setViewportSize(size)
  await page.waitForTimeout(300)
}
/** No sideways scrolling inside the merge screen at phone width (RTL, large text). */
const fitsPhone = async page => {
  const size = page.viewportSize()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(300)
  const ok = await page.evaluate(() => {
    const d = document.querySelector('[data-testid="merge-dialog"]')
    const scroller = d.querySelector('.overflow-y-auto')
    return d.getAttribute('dir') === 'rtl' && scroller.scrollWidth <= scroller.clientWidth + 1
      && [...d.querySelectorAll('[data-testid="person-details"]')].every(c => c.getBoundingClientRect().width <= 390)
  })
  await page.setViewportSize(size)
  await page.waitForTimeout(300)
  return ok
}
/**
 * Whether #person-<id> is fully on screen, highlighted, and centred — or as
 * centred as the canvas allows (a corner node can't be scrolled any further).
 */
const centred = async (page, id) => {
  const el = page.locator(`#person-${id}`)
  await el.waitFor({ state: 'visible' })
  const highlighted = await page.waitForSelector(`#person-${id}.person-node--highlighted`, { timeout: 5000 }).then(() => true, () => false)
  await page.waitForTimeout(1200) // smooth scroll
  const box = await el.boundingBox()
  const s = await page.evaluate(() => {
    const x = document.querySelector('.branch-scroll'), r = x.getBoundingClientRect()
    return { left: x.scrollLeft, top: x.scrollTop, maxLeft: x.scrollWidth - x.clientWidth, maxTop: x.scrollHeight - x.clientHeight,
      x: r.x, y: r.y, w: x.clientWidth, h: x.clientHeight }
  })
  if (!box || !highlighted) return false
  const inside = box.x >= s.x && box.y >= s.y && box.x + box.width <= s.x + s.w && box.y + box.height <= s.y + s.h
  const near = (c, mid, span, pos, max) => Math.abs(c - mid) < span / 4 || pos <= 0 || pos >= max - 1
  return inside
    && near(box.x + box.width / 2, s.x + s.w / 2, s.w, s.left, s.maxLeft)
    && near(box.y + box.height / 2, s.y + s.h / 2, s.h, s.top, s.maxTop)
}

await session('owner', async (page, state, app, ctx, mockUrl) => {
  const start = (await state()).db
  await openMenu(page)
  await page.getByRole('button', { name: 'دمج أشخاص مكررين' }).click()
  const dialog = page.getByTestId('merge-dialog')
  await dialog.waitFor()
  check(true, 'the owner sees «دمج أشخاص مكررين»')

  const suggestion = page.locator(`[data-testid="merge-suggestion"][data-drop="${zainab2.id}"]`)
  await suggestion.waitFor()
  check(await suggestion.getAttribute('data-keep') === zainab.id, 'suggested: keep محمد\'s daughter زينب, merge «زينب محمد» into her')
  const reason = await suggestion.getByTestId('merge-reason').textContent()
  check(reason === 'تظهر مرتين: مرة ابنةً لمحمد (في فرع عائلة المصطفى)، ومرة زوجةً لسامر باسم «زينب محمد» بلا والدين.', `the reason in family terms: «${reason}»`)
  const cards = suggestion.getByTestId('person-details')
  const keepCard = await cards.nth(0).innerText(), dropCard = await cards.nth(1).innerText()
  check(keepCard.includes('الأب: محمد بن مصطفى — الأم: سارة') && keepCard.includes('الإخوة: يوسف، عمر، آمنة'),
    'her card: father, mother and siblings by name')
  check(dropCard.includes('الزوج: سامر (من خارج العائلة)') && dropCard.includes('الأبناء: نادر، لمى') && dropCard.includes('لا أب مسجّل'),
    'the other card: husband, children, «لا أب مسجّل»')
  check(dropCard.includes('الفرع: عائلة الخطيب') && keepCard.includes('الفرع: عائلة المصطفى'), 'both branches named')
  await shot(page, 'merge-suggestions')
  check(await fitsPhone(page), 'RTL, cards stacked, no sideways scrolling at 390px')

  // ── «عرض في الشجرة ↗» in a new tab, centred on her ──
  const [tab] = await Promise.all([ctx.waitForEvent('page'), cards.nth(0).getByRole('link', { name: 'عرض في الشجرة ↗' }).click()])
  await tab.waitForLoadState()
  check(new URL(tab.url()).searchParams.get('focus') === zainab.id, `new tab: ${new URL(tab.url()).search}`)
  check(await centred(tab, zainab.id), 'her card is visible, highlighted and centred there')
  check(await dialog.isVisible(), 'the merge screen stays open in the first tab')
  await tab.goto(`${app}/edit?root=${KHATIB}&focus=${deep.id}`)
  check(await centred(tab, deep.id), 'a focus link to a great-great-grandchild (from another branch\'s root) still shows them highlighted and as centred as the canvas allows')
  await tab.close()

  // ── Search, dismiss, copy ──
  const search = page.getByTestId('merge-search')
  await search.fill('نادر')
  check(await page.locator('[data-testid="merge-suggestion"]').count() === 1 && await suggestion.isVisible()
    && (await page.getByTestId('merge-count').textContent()) === 'اقتراح واحد', 'search by a child\'s name finds the pair («اقتراح واحد»)')
  await search.fill('اسم غير موجود')
  check(await page.locator('[data-testid="merge-suggestion"]').count() === 0, 'a name in neither card: nothing')
  await search.fill('')
  const total = await page.locator('[data-testid="merge-suggestion"]').count()
  await suggestion.getByRole('button', { name: 'ليسا نفس الشخص' }).click()
  check(await suggestion.count() === 0 && await page.locator('[data-testid="merge-suggestion"]').count() === total - 1, '«ليسا نفس الشخص» hides it')
  await page.getByRole('button', { name: /^نسخ للمراجعة$/ }).click()
  await page.getByText('تم النسخ').waitFor()
  let copied = await page.evaluate(() => navigator.clipboard.readText())
  check(!copied.includes('زينب محمد'), 'a dismissed pair is not copied')
  await page.getByRole('button', { name: /^إظهار المخفية/ }).click()
  check(await suggestion.isVisible(), '«إظهار المخفية» brings it back')
  await page.getByRole('button', { name: /^نسخ للمراجعة$/ }).click()
  copied = await page.evaluate(() => navigator.clipboard.readText())
  check(copied.includes('زينب محمد') && copied.includes('زينب بنت محمد بن مصطفى') && copied.includes('الأبناء: نادر، لمى'),
    'copied text has both entries with their details')
  check((await suggestion.textContent()).includes('زينب بنت محمد بن مصطفى'), 'and her lineage')

  const reviewAndMerge = async () => {
    await page.locator(`[data-testid="merge-suggestion"][data-drop="${zainab2.id}"]`).getByRole('button', { name: 'مراجعة الدمج' }).click()
    await page.getByTestId('merge-preview').waitFor()
  }
  await reviewAndMerge()
  const preview = page.getByTestId('merge-preview')
  check((await preview.textContent()).includes('سيبقى') && (await preview.textContent()).includes('سيُحذف')
    && await preview.getByTestId('person-details').count() === 2, 'preview: both detail cards, «سيبقى» / «سيُحذف»')
  check(await preview.getByRole('button', { name: /^⇄ اعكس/ }).isVisible(), 'with «اعكس»')
  await shot(page, 'merge-preview')
  check(await fitsPhone(page), 'the preview fits a phone too')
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

  // ── One in-law, two candidates: ONE suggestion ──
  const group = page.locator(`[data-testid="merge-suggestion"][data-drop="${omarInLaw.id}"]`)
  check(await group.count() === 1 && await group.getAttribute('data-candidates') === '2', '«عمر علي» (two possible people) is one suggestion')
  check((await group.textContent()).includes('قد يكون أحد هؤلاء:') && await group.getByTestId('merge-candidate').count() === 2
    && await group.getByRole('button', { name: 'مراجعة الدمج' }).count() === 2, '«قد يكون أحد هؤلاء:», each with its card and «مراجعة الدمج»')

  // ── A cascade: آمنة's copies and their same children ──
  const amnaPair = page.locator(`[data-testid="merge-suggestion"][data-drop="${amna2.id}"]`)
  await amnaPair.getByRole('button', { name: 'مراجعة الدمج' }).click()
  const cascadeBox = page.getByTestId('merge-cascade')
  await cascadeBox.waitFor()
  const subs = cascadeBox.getByTestId('merge-cascade-item')
  check(await subs.count() === 2 && await subs.evaluateAll(els => els.every(e => e.dataset.status === 'merge' && e.querySelector('input').checked)),
    '«سيُدمج معه أيضاً»: بلال and هبة, ticked')
  check((await cascadeBox.textContent()).includes('(الأبناء)'), 'labelled «(الأبناء)»')
  check((await page.getByTestId('merge-moves').textContent()).includes('سيُدمج ابنان متطابقان، وينتقل ابن واحد إلى آمنة.'), 'what really happens: «سيُدمج ابنان متطابقان، وينتقل ابن واحد…»')
  // Untick هبة: she stays two people.
  await cascadeBox.locator(`[data-drop="${kidsB[1].id}"] input`).uncheck()
  check((await page.getByTestId('merge-moves').textContent()).includes('سيُدمج ابن واحد متطابق، وينتقل ابنان إلى آمنة.'), 'unticking هبة updates the text')
  await cascadeBox.scrollIntoViewIfNeeded()
  await shot(page, 'merge-cascade')
  check(await fitsPhone(page), 'the cascade list fits a phone')
  const beforeCascade = (await state()).db
  // The refreshed list arrives slowly (like on the real site): nothing stale may be clickable meanwhile.
  await fetch(`${mockUrl}/__mock/delay`, { method: 'POST', body: JSON.stringify({ ms: 5000 }) })
  await page.getByRole('button', { name: 'دمج', exact: true }).click()
  await page.getByText('تم الدمج').waitFor()
  await page.getByTestId('merge-refreshing').waitFor()
  check((await page.getByTestId('merge-refreshing').textContent()).includes('جارٍ تحديث القائمة'), '«جارٍ تحديث القائمة…» while the fresh data is on its way')
  const staleIds = [amna2.id, kidsB[0].id]
  check(await page.evaluate(ids => ![...document.querySelectorAll('[data-testid="merge-suggestion"], [data-testid="merge-candidate"]')]
    .some(el => ids.includes(el.dataset.drop) || ids.includes(el.dataset.keep)), staleIds), 'no suggestion names a removed person')
  check(await page.getByRole('button', { name: 'مراجعة الدمج' }).evaluateAll(bs => bs.length > 0 && bs.every(b => b.disabled)), 'and the review buttons wait')
  db = (await state()).db
  const kidsOf = id => db.people.filter(p => p.mother_id === id || db.parent_child.some(r => r.parent_id === id && r.child_id === p.id)).map(p => p.name).sort()
  check(!db.people.some(p => p.id === amna2.id || p.id === kidsB[0].id), '«آمنة أحمد» and the second «بلال» merged away')
  check(JSON.stringify(kidsOf(amna.id)) === JSON.stringify(['بلال', 'رنا', 'هبة', 'هبة']), `under آمنة: ${kidsOf(amna.id).join('، ')} (one بلال; هبة unticked, so twice)`)
  check(JSON.stringify(kidsOf(jaber.id)) === JSON.stringify(['بلال', 'رنا', 'هبة', 'هبة']) && db.partnerships.filter(r => [r.person_a_id, r.person_b_id].includes(jaber.id)).length === 1,
    'جابر: one wife, no duplicated بلال')
  await fetch(`${mockUrl}/__mock/delay`, { method: 'POST', body: JSON.stringify({ ms: 0 }) })
  await page.getByTestId('merge-refreshing').waitFor({ state: 'detached', timeout: 30_000 })
  check(await page.getByRole('button', { name: 'مراجعة الدمج' }).first().isEnabled(), 'fresh data in: the buttons work again')

  // Undo all of it — also under a slow refresh.
  await fetch(`${mockUrl}/__mock/delay`, { method: 'POST', body: JSON.stringify({ ms: 5000 }) })
  await page.getByRole('button', { name: 'تراجع عن الدمج' }).click()
  await page.getByText('تم التراجع عن الدمج.').waitFor()
  check(await page.getByTestId('merge-refreshing').isVisible()
    && await page.getByRole('button', { name: 'مراجعة الدمج' }).evaluateAll(bs => bs.every(b => b.disabled)), 'after undo too, the list waits for fresh data')
  db = (await state()).db
  check(strip(db) === strip(beforeCascade), 'undo restores the whole cascade exactly')
  await fetch(`${mockUrl}/__mock/delay`, { method: 'POST', body: JSON.stringify({ ms: 0 }) })
  await page.getByTestId('merge-refreshing').waitFor({ state: 'detached', timeout: 30_000 })
  await page.locator(`[data-testid="merge-suggestion"][data-drop="${amna2.id}"]`).waitFor()

  // Merge it again with everything ticked: no same-named siblings remain.
  await page.locator(`[data-testid="merge-suggestion"][data-drop="${amna2.id}"]`).getByRole('button', { name: 'مراجعة الدمج' }).click()
  await page.getByTestId('merge-cascade').waitFor()
  await page.getByRole('button', { name: 'دمج', exact: true }).click()
  await page.getByText('تم الدمج').waitFor()
  db = (await state()).db
  check(JSON.stringify(kidsOf(amna.id)) === JSON.stringify(['بلال', 'رنا', 'هبة']), `all ticked: ${kidsOf(amna.id).join('، ')} — each once`)
  await page.getByTestId('merge-refreshing').waitFor({ state: 'detached', timeout: 30_000 })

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
