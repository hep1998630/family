// A daughter of the family married to a son of the family: their children
// are drawn under the FATHER, even though her side of the tree is drawn
// first; her side shows «ابنان — عند والدهما عمر ↗», and tapping it centres
// and highlights him.
//
//   npm run e2e:children-under-father
//
// Runs against an in-memory fake Supabase — never the real database. All
// names are made up.
import { chromium } from 'playwright'
import { checker, startApp } from './harness.mjs'
import { makeSeed } from './seed.mjs'

const seed = makeSeed()
const ROOT = seed.roots[0].id
const t = '2026-01-01T00:00:00.000Z'
const childOf = (parentName, name) => {
  const parent = seed.people.find(p => p.name === parentName && seed.parent_child.some(r => r.child_id === p.id && r.parent_id === seed.people.find(f => f.name === 'مصطفى').id))
  return seed.parent_child.filter(r => r.parent_id === parent.id).map(r => seed.people.find(p => p.id === r.child_id)).find(p => p.name === name)
}
// محمد comes before أحمد under the founder, so زينب is reached before عمر.
const zainab = childOf('محمد', 'زينب')
const omar = childOf('أحمد', 'عمر')
const uid = n => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`
const kids = [
  { id: uid(1), name: 'سليم', gender: 'male' },
  { id: uid(2), name: 'ميار', gender: 'female' },
].map(k => ({ ...k, nickname: null, birth_date: null, bio: null, photo_url: null, mother_id: zainab.id, root_id: ROOT,
  is_shortcut: false, original_person_id: null, canvas_x: 0, canvas_y: 0, created_at: t, updated_at: t }))
seed.people.push(...kids)
seed.partnerships.push({ id: uid(10), person_a_id: zainab.id, person_b_id: omar.id, created_at: t })
// Linked to both parents, the mother's link first.
kids.forEach((k, i) => seed.parent_child.push(
  { id: uid(20 + i), parent_id: zainab.id, child_id: k.id, created_at: t },
  { id: uid(30 + i), parent_id: omar.id, child_id: k.id, created_at: t }))

const { check, finish } = checker()
const shots = process.env.E2E_SHOTS

const { app, stop } = await startApp({ seed })
const browser = await chromium.launch()
try {
  for (const [label, viewport] of [['desktop', { width: 1280, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    console.log(`── ${label}`)
    const ctx = await browser.newContext({ viewport })
    ctx.setDefaultTimeout(60_000)
    await ctx.addInitScript(() => localStorage.setItem('family-tree:view', 'tree'))
    const page = await ctx.newPage()
    await page.goto(`${app}/view?root=${ROOT}`)
    await page.locator(`#person-${omar.id}`).waitFor()

    const box = async sel => page.locator(sel).first().boundingBox()
    const omarBox = await box(`#person-${omar.id}`), zainabBox = await box(`#person-${zainab.id}`)
    const kidBoxes = await Promise.all(kids.map(k => box(`#person-${k.id}`)))
    check(kidBoxes.every(Boolean), 'both children are drawn')
    const mid = b => b.x + b.width / 2
    check(kidBoxes.every(k => k.y > omarBox.y && Math.abs(mid(k) - mid(omarBox)) < Math.abs(mid(k) - mid(zainabBox))),
      'the children are under their father عمر, not under زينب')
    check(await page.locator(`#person-${kids[0].id}`).count() === 1, 'each child is drawn once')

    // Her side: the note under her husband's reference card.
    const note = page.getByTestId('children-elsewhere')
    check(await note.count() === 1, 'one note, on her side')
    check((await note.getAttribute('aria-label')) === 'ابنان — عند والدهما عمر', `the note: «${await note.getAttribute('aria-label')}»`)
    await note.scrollIntoViewIfNeeded()
    const noteBox = await note.boundingBox()
    const overlaps = await page.evaluate(({ x, y, width, height }) => [...document.querySelectorAll('.person-node')].some(el => {
      const r = el.getBoundingClientRect()
      return r.left < x + width && x < r.right && r.top < y + height && y < r.bottom
    }), noteBox)
    check(!overlaps, 'the note overlaps no card')
    const fontPx = Math.min(...await note.locator('span').evaluateAll(els => els.map(el => parseFloat(getComputedStyle(el).fontSize))))
    check(fontPx >= 14, `readable text (${fontPx}px)`)
    if (shots) {
      await page.screenshot({ path: `${shots}/children-note-${label}.png` })
    }

    // Tap it: centred on the father, highlighted.
    await note.click()
    const highlighted = await page.waitForSelector(`#person-${omar.id}.person-node--highlighted`, { timeout: 5000 }).then(() => true, () => false)
    await page.waitForTimeout(1200)
    const b = await box(`#person-${omar.id}`)
    const s = await page.evaluate(() => {
      const x = document.querySelector('.branch-scroll'), r = x.getBoundingClientRect()
      return { left: x.scrollLeft, top: x.scrollTop, maxLeft: x.scrollWidth - x.clientWidth, maxTop: x.scrollHeight - x.clientHeight, x: r.x, y: r.y, w: x.clientWidth, h: x.clientHeight }
    })
    const near = (c, m, span, pos, max) => Math.abs(c - m) < span / 4 || pos <= 0 || pos >= max - 1
    const centred = near(b.x + b.width / 2, s.x + s.w / 2, s.w, s.left, s.maxLeft) && near(b.y + b.height / 2, s.y + s.h / 2, s.h, s.top, s.maxTop)
    check(highlighted && centred, 'tapping it centres and highlights عمر')
    if (shots) await page.screenshot({ path: `${shots}/children-note-${label}-after-tap.png` })
    await ctx.close()
  }
} finally {
  await browser.close()
  await stop()
}
finish()
