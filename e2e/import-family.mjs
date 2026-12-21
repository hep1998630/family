// «استيراد من ملف»: only the owner sees it; a partly matching file is
// previewed with the right counts; one decision is changed and one branch
// skipped; the import is written, undone, and finally the full file is
// imported twice — the second time adds nothing.
//
//   npm run e2e:import-family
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
const byName = name => seed.people.find(p => p.name === name)
const hasan = byName('حسن'), layla = byName('ليلى')
const ar = n => n.toLocaleString('ar-EG')

// حسن and his wife are in the tree, so are his children يوسف and عمر.
// «زينب الصغرى» shares the first word of his daughter زينب (probably her).
// كريم's family and طارق's branch are new.
const FILE = {
  format: 'family-tree-import',
  version: 1,
  source: 'ملف تجريبي',
  people: [
    { key: 'a', name: 'حسن', gender: 'male', match_only: true },
    { key: 'b', name: 'ليلى', gender: 'female' },
    { key: 'c', name: 'يوسف', gender: 'male', father: 'a', mother: 'b' },
    { key: 'd', name: 'زينب الصغرى', gender: 'female', father: 'a', mother: 'b' },
    { key: 'e', name: 'عمر', gender: 'male', father: 'a' },
    { key: 'f', name: 'كريم', gender: 'male', father: 'a', mother: 'b' },
    { key: 'g', name: 'سلمى', gender: 'female' },
    { key: 'h', name: 'باسل', gender: 'male', father: 'f', mother: 'g' },
    { key: 'i', name: 'جنى', gender: 'female', father: 'f', mother: 'g' },
    { key: 'j', name: 'طارق', gender: 'male', father: 'a' },
    { key: 'k', name: 'ماهر', gender: 'male', father: 'j' },
  ],
  marriages: [['a', 'b'], ['f', 'g']],
}
const fileArg = { name: 'family.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(FILE)) }

const { check, finish } = checker()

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
    await page.locator(`#person-${hasan.id}`).waitFor()
    await body(page, state)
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
  check(await page.getByRole('button', { name: 'استيراد من ملف' }).count() === 0, 'an editor does not see «استيراد من ملف»')
})

console.log('── owner')
await session('owner', async (page, state) => {
  const start = (await state()).db
  const openImport = async () => {
    await openMenu(page)
    await page.getByRole('button', { name: 'استيراد من ملف' }).click()
    const dialog = page.getByTestId('import-dialog')
    await dialog.waitFor()
    await page.getByTestId('import-file').setInputFiles(fileArg)
    await page.getByTestId('import-summary').waitFor()
    return dialog
  }
  const summary = () => page.getByTestId('import-summary').textContent()
  const statusOf = key => page.getByTestId(`import-row-${key}`).getAttribute('data-status')
  const confirmButton = page.getByRole('button', { name: /^إضافة .* شخصاً$/ })

  const dialog = await openImport()
  check(true, 'the owner sees «استيراد من ملف» and can open a file')

  // ── Preview ──
  let text = await summary()
  check(text.includes(`موجود ✓ ${ar(4)}`) && text.includes(`جديد + ${ar(6)}`) && text.includes(`يحتاج قرارك ⚠ ${ar(1)}`),
    `summary «${text.trim()}»`)
  check(text.includes('ملف تجريبي'), 'the file\'s source is shown')
  check(await page.getByText('اختر ملفاً…').isVisible() && ((await page.getByTestId('import-file').boundingBox())?.width ?? 0) <= 1,
    'an Arabic «اختر ملفاً…» button instead of the browser\'s English picker')
  check((await page.getByTestId('import-file-name').textContent()) === 'family.json', 'the chosen file\'s name is shown')
  const statuses = Object.fromEntries(await Promise.all(FILE.people.map(async p => [p.key, await statusOf(p.key)])))
  check(statuses.a === 'existing' && statuses.b === 'existing' && statuses.c === 'existing' && statuses.e === 'existing',
    'حسن, his wife and two children are matched')
  check(statuses.d === 'probable', '«زينب الصغرى» is «ربما موجود»')
  check(['f', 'g', 'h', 'i', 'j', 'k'].every(k => statuses[k] === 'new'), 'the rest are new')
  check((await page.getByTestId('import-row-d').textContent()).includes('مرتبط بـ:'), 'the probable row shows who it is linked to')
  check((await page.getByTestId('import-row-c').textContent()).includes('يوسف بن حسن بن مصطفى'), 'lineage «يوسف بن حسن بن مصطفى»')
  check(await confirmButton.isDisabled(), 'confirm is disabled while a decision is pending')
  check((await page.getByTestId('import-blocked').textContent()).includes('يحتاج قرارك'), 'and says why')

  // ── Change one decision, skip one branch ──
  await page.getByTestId('import-row-d').getByRole('button', { name: 'إضافة كشخص جديد' }).click()
  check(await statusOf('d') === 'new', '«زينب الصغرى» → new')
  const skip = page.getByTestId('import-row-j').getByRole('button', { name: /^تخطي/ })
  check((await skip.textContent()).includes(`مع ${ar(1)}`), `skipping طارق mentions his son: «${await skip.textContent()}»`)
  await skip.click()
  check(await statusOf('j') === 'skipped' && await statusOf('k') === 'skipped', 'طارق and ماهر skipped')
  text = await summary()
  check(text.includes(`جديد + ${ar(5)}`) && text.includes(`يحتاج قرارك ⚠ ${ar(0)}`), `summary now «${text.trim()}»`)
  check(dialog && await page.getByText('ننصح بتنزيل نسخة احتياطية أولاً').isVisible(), 'backup advice shown')

  // ── Confirm ──
  check((await confirmButton.textContent()) === `إضافة ${ar(5)} شخصاً`, `button «${await confirmButton.textContent()}»`)
  await confirmButton.click()
  const result = page.getByTestId('import-result')
  await result.waitFor()
  check((await result.textContent()).includes(`تمت إضافة ${ar(5)} شخصاً و${ar(1)} زواجاً`), `«${(await result.textContent()).split('.')[0]}»`)
  let db = (await state()).db
  const named = n => db.people.filter(p => p.name === n)
  const kareem = named('كريم')[0], salma = named('سلمى')[0]
  check(db.people.length === start.people.length + 5, `5 people added (${start.people.length} → ${db.people.length})`)
  check(named('طارق').length === 0 && named('ماهر').length === 0, 'skipped people not added')
  check(kareem?.root_id === ROOT && kareem.mother_id === layla.id, 'كريم: in حسن\'s branch, mother ليلى')
  check(db.parent_child.some(r => r.parent_id === hasan.id && r.child_id === kareem.id), 'كريم linked to حسن')
  const basel = named('باسل')[0]
  check(basel?.mother_id === salma.id && db.parent_child.some(r => r.parent_id === kareem.id && r.child_id === basel.id), 'باسل: son of كريم and سلمى')
  check(db.partnerships.length === start.partnerships.length + 1
    && db.partnerships.some(r => [r.person_a_id, r.person_b_id].sort().join() === [kareem.id, salma.id].sort().join()), 'one marriage added (كريم–سلمى), حسن–ليلى not repeated')
  check(named('حسن')[0].name === 'حسن' && named('يوسف').length === start.people.filter(p => p.name === 'يوسف').length, 'matched people unchanged')

  // ── Undo ──
  await page.getByRole('button', { name: 'تراجع عن هذا الاستيراد' }).click()
  await page.getByText('تم التراجع عن الاستيراد.').waitFor()
  db = (await state()).db
  check(db.people.length === start.people.length && db.parent_child.length === start.parent_child.length
    && db.partnerships.length === start.partnerships.length, 'undo restores the tree exactly')
  await dialog.getByRole('button', { name: 'إغلاق' }).click()
  await dialog.waitFor({ state: 'detached' })

  // ── The full file, twice ──
  await openImport()
  await page.getByTestId('import-row-d').getByRole('button', { name: 'إضافة كشخص جديد' }).click()
  check((await confirmButton.textContent()) === `إضافة ${ar(7)} شخصاً`, 'full file: 7 to add')
  await confirmButton.click()
  await page.getByTestId('import-result').waitFor()
  db = (await state()).db
  check(db.people.length === start.people.length + 7, `full import added 7 (${db.people.length - start.people.length})`)
  await page.getByTestId('import-dialog').getByRole('button', { name: 'إغلاق' }).click()
  const added = db.people.find(p => p.name === 'كريم')
  await page.locator(`#person-${added.id}`).waitFor({ state: 'attached' })
  check(true, 'the page refreshed and shows the imported people')

  const rpcsBefore = (await state()).log.filter(l => l.method === 'import_family').length
  await openImport()
  text = await summary()
  check(text.includes(`موجود ✓ ${ar(11)}`) && text.includes(`جديد + ${ar(0)}`), `second time: «${text.trim()}»`)
  check(await confirmButton.isDisabled() && (await page.getByTestId('import-blocked').textContent()).includes('لا شيء جديد'),
    'nothing to add — confirm disabled')
  const after = (await state())
  check(after.db.people.length === db.people.length && after.db.parent_child.length === db.parent_child.length
    && after.db.partnerships.length === db.partnerships.length
    && after.log.filter(l => l.method === 'import_family').length === rpcsBefore, 'the second import writes nothing')
})

finish()
