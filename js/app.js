import { makeView } from './view.js'
import { librariesOf } from './obj.js'
import { pictureSets, wear } from './sets.js'

const $ = (id) => document.getElementById(id)
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
const waiting = new Map()
let nextJob = 1
let running = 0

/** Everything handed over so far, by its path in lower case. */
const files = new Map()
let model = null
let use = []
let turn = [1, 0, 0, 0, 1, 0, 0, 0, 1]
let solid = null
let stale = false
/** Whether the solid, in its present colours, is in a file. */
let saved = false
let baseName = 'model'
/** The folders of pictures that fit the model, best first, and the one worn. */
let sets = []
let worn = null

let view = null
try {
  view = makeView($('view'))
} catch {
  say('This browser cannot show 3D here: WebGL is switched off or missing.', 'bad')
}

// ---- The worker

worker.onmessage = ({ data }) => {
  const job = waiting.get(data.id)
  if (!job) return
  if (data.share !== undefined) {
    $('bar').value = data.share
    $('busy-text').textContent = `${data.what}…`
    return
  }
  waiting.delete(data.id)
  if (data.error !== undefined) job.reject(new Error(data.error))
  else job.resolve(data.result)
}
worker.onerror = (e) => {
  for (const job of waiting.values()) job.reject(new Error(e.message || 'The page’s worker could not start.'))
  waiting.clear()
}

/** Run a job, the controls held still meanwhile. Undefined if it failed. */
async function run(job, args, what) {
  running++
  document.body.classList.add('working')
  $('controls').inert = true
  $('bar').value = 0
  $('busy-text').textContent = `${what}…`
  try {
    return await new Promise((resolve, reject) => {
      const id = nextJob++
      waiting.set(id, { resolve, reject })
      worker.postMessage({ id, job, args })
    })
  } catch (e) {
    say(e.message, 'bad')
    return undefined
  } finally {
    if (--running === 0) {
      document.body.classList.remove('working')
      $('controls').inert = false
    }
  }
}

function say(text, kind = '') {
  $('message').textContent = text
  $('message').className = kind
  $('message').hidden = !text
}

// ---- Files in

/** A file and where it lay: { file, path }. */
const placed = (file, path) => ({ file, path: path.replace(/^\//, '') })
const isModel = (name) => /\.(dae|obj)$/i.test(name)
const isPicture = (name) => /\.(png|jpe?g|webp|bmp|gif)$/i.test(name)
const folderOf = (path) => path.slice(0, path.lastIndexOf('/') + 1)

async function* entriesOf(entry) {
  if (entry.isFile) yield placed(await new Promise((ok, no) => entry.file(ok, no)), entry.fullPath)
  else {
    const reader = entry.createReader()
    for (;;) {
      const some = await new Promise((ok, no) => reader.readEntries(ok, no))
      if (some.length === 0) break
      for (const e of some) yield* entriesOf(e)
    }
  }
}

async function take(list) {
  const useful = list.filter(({ file: { name } }) => isModel(name) || isPicture(name) || /\.mtl$/i.test(name))
  for (const f of useful) files.set(f.path.toLowerCase(), f)
  $('clear').hidden = files.size === 0
  // Large files first: small ones in a rip are mostly effects.
  const bySize = (a, b) => b.file.size - a.file.size
  const all = [...files.values()].filter((f) => isModel(f.path)).sort(bySize)
  if (all.length === 0) {
    say(useful.length ? 'Files taken. Now add the .dae or .obj file they belong to.' : 'There is no .dae or .obj file, or picture, among those.', useful.length ? '' : 'bad')
    return
  }
  const select = $('which')
  const fresh = useful.filter((f) => isModel(f.path)).sort(bySize)[0]
  const keep = fresh ? fresh.path : select.value
  const twice = (f) => all.filter((o) => o.file.name === f.file.name).length > 1
  select.replaceChildren(...all.map((f) => new Option(twice(f) ? f.path : f.file.name, f.path)))
  select.value = keep || all[0].path
  $('which-row').hidden = all.length < 2
  await open()
}

/** The files that pass, by lower-case name, for a model in `folder`: those
 *  in its own folder or below come before all others, then the largest, as a
 *  that is the likelier whole one. */
function beside(folder, passes) {
  const out = new Map()
  const near = (f) => f.path.toLowerCase().startsWith(folder)
  for (const f of files.values()) {
    if (!passes(f.file.name)) continue
    const name = f.file.name.toLowerCase()
    const had = out.get(name)
    if (!had || near(f) > near(had) || (near(f) === near(had) && f.file.size > had.file.size)) out.set(name, f)
  }
  return Object.fromEntries([...out].map(([name, f]) => [name, f.file]))
}

/** How many pixels a picture has; none if it cannot be read. */
async function pixelsOf(file) {
  try {
    const b = await createImageBitmap(file)
    const n = b.width * b.height
    b.close()
    return n
  } catch {
    return 0
  }
}

const picturesOf = (from, set) => Object.fromEntries([...wear(from, set)].map(([name, path]) => [name, files.get(path.toLowerCase()).file]))

/** Put on the pictures of another folder. The shape stays as it is. */
async function dress() {
  const set = sets[Number($('set').value)]
  const pictures = picturesOf(sets, set)
  const c = await run('dress', { pictures, count: number('count'), patch: number('patch') }, 'Changing the textures')
  if (!c) {
    $('set').value = sets.indexOf(worn)
    return
  }
  worn = set
  await view?.dress(model, pictures)
  if (!solid) return
  Object.assign(solid, c)
  saved = false
  view?.recolour(solid.labels, solid.palette)
  showPalette()
}

async function open() {
  const chosen = files.get($('which').value.toLowerCase())
  if (!chosen) return
  say('')
  const { file } = chosen
  const folder = folderOf(chosen.path.toLowerCase())
  const text = await file.text()
  const kind = /\.obj$/i.test(file.name) ? 'obj' : 'dae'
  const named = kind === 'obj' ? librariesOf(text) : []
  const mtls = beside(folder, (name) => /\.mtl$/i.test(name))
  const lost = named.filter((n) => !mtls[n.toLowerCase()])
  const libraries = await Promise.all(named.filter((n) => mtls[n.toLowerCase()]).map((n) => mtls[n.toLowerCase()].text()))
  const onHand = [...files.values()].filter((f) => isPicture(f.file.name))
  const asked = await run('read', { kind, text, libraries, names: onHand.map((f) => f.file.name.toLowerCase()) }, 'Reading the model')
  if (!asked) return
  const wanted = new Set(asked.images.map((n) => n.toLowerCase()))
  const fitting = onHand.filter((f) => wanted.has(f.file.name.toLowerCase()))
  const measured = await Promise.all(fitting.map(async (f) => ({ path: f.path, pixels: await pixelsOf(f.file) })))
  const found = pictureSets(measured, asked.images, chosen.path, [text, ...libraries].join('\n'))
  const pictures = picturesOf(found, found[0])
  const read = await run('open', { pictures }, 'Reading the pictures')
  if (!read) return
  sets = found
  worn = sets[0] ?? null
  $('set').replaceChildren(...sets.map((s, i) => new Option(s.label, i)))
  $('set-row').hidden = sets.length < 2
  model = read
  solid = null
  stale = false
  baseName = file.name.replace(/\.(dae|obj)$/i, '')
  turn = [1, 0, 0, 0, 1, 0, 0, 0, 1]
  // A lens, or the streak of a fast move, would print as a solid lump over
  // what is behind it.
  use = model.materials.map((m) => !(m.faint || /blur|glow|shadow/i.test(`${m.name} ${m.image ?? ''}`) || (!m.found && /len[sz]e?|glass/i.test(m.name))))
  if (!use.includes(true)) use.fill(true)
  $('empty').hidden = true
  $('controls').hidden = false
  $('views').hidden = false
  await view?.showModel(model, pictures)
  const natural = view?.place(turn, 100, use) ?? [100, 100, 100]
  const longest = Math.max(...natural)
  $('height').value = longest > 180 ? Math.max(1, Math.round((100 * 180) / longest)) : 100
  showMaterials()
  if (lost.length) say(`${lost.join(', ')} is missing: it says which picture goes where. Add it to get the colours.`, 'warn')
  refresh()
  look('model')
  frame()
}

function showMaterials() {
  $('materials').replaceChildren(
    ...model.materials.map((m, i) => {
      const row = document.createElement('li')
      const label = document.createElement('label')
      const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: use[i] })
      box.addEventListener('change', () => {
        use[i] = box.checked
        changed()
      })
      const text = document.createElement('span')
      text.className = 'name'
      text.textContent = m.name
      const note = document.createElement('span')
      note.className = m.image && !m.found ? 'note missing' : 'note'
      note.textContent = (m.found ? m.image : m.image ? `Missing picture: ${m.image}` : 'Plain colour, no picture') + (use[i] ? '' : ' (see-through, left out)')
      const words = document.createElement('span')
      words.className = 'words'
      words.append(text, note)
      label.append(box, words)
      row.append(label)
      return row
    }),
  )
  const missing = model.materials.filter((m) => m.image && !m.found)
  if (missing.length) say(`${missing.length === 1 ? 'A picture is' : `${missing.length} pictures are`} missing. Add ${missing.length === 1 ? 'it' : 'them'}, or go on with a plain colour there.`, 'warn')
  $('flip').hidden = !model.materials.some((m) => m.found)
}

// ---- The settings

const number = (id) => {
  const e = $(id)
  const v = e.valueAsNumber
  return Number.isFinite(v) ? Math.min(Number(e.max), Math.max(Number(e.min), v)) : Number(e.defaultValue)
}
const mm = (v) => (v >= 100 ? v.toFixed(0) : v.toFixed(1))
let size = [0, 0, 0]

function refresh() {
  size = view?.place(turn, number('height'), use) ?? size
  $('size').textContent = `${mm(size[0])} × ${mm(size[1])} × ${mm(size[2])} mm (width, depth, height)`
  $('result').hidden = !solid
  $('stale').hidden = !(solid && stale)
  $('save-3mf').disabled = $('save-stl').disabled = !solid || stale
  $('see-solid').disabled = !solid
  $('make').textContent = solid ? 'Make it again' : 'Make it printable'
  $('make').classList.toggle('primary', !solid || stale)
}

/** Something the solid is made from has changed. */
function changed() {
  if (solid) stale = true
  refresh()
  look('model')
}

function frame() {
  view?.frame(size)
}

function look(which) {
  if (which === 'solid' && !solid) which = 'model'
  view?.show(which)
  $('see-model').setAttribute('aria-pressed', which === 'model')
  $('see-solid').setAttribute('aria-pressed', which === 'solid')
}

async function make() {
  for (const id of ['height', 'step', 'wall', 'patch']) $(id).value = number(id)
  say('')
  const made = await run('solid', { turn, height: number('height'), step: number('step'), wall: number('wall'), use, count: number('count'), patch: number('patch') }, 'Starting')
  if (!made) return
  solid = made
  stale = saved = false
  view?.showSolid(solid)
  const s = solid.stats
  const facts = [
    [s.bad === 0 ? 'Sealed: every edge is closed' : `${s.bad} edges are not closed`, s.bad === 0 ? 'good' : 'bad'],
    [`${s.pieces === 1 ? '1 piece' : `${s.pieces} pieces`} made into ${s.loose + 1 === 1 ? 'one solid' : `${s.loose + 1} separate solids`}`, s.loose ? 'warn' : 'good'],
    [`${s.size.map(mm).join(' × ')} mm, ${(s.volume / 1000).toFixed(0)} cm³ if printed solid, ${s.triangles.toLocaleString('en')} triangles`, ''],
  ]
  if (s.loose) facts.push(['Parts that touch nothing else will come off the bed on their own.', 'warn'])
  if (s.removed) facts.push([`${s.removed} crumb${s.removed > 1 ? 's' : ''} too small to print left out`, ''])
  if (s.coarser) facts.push([`Detail held at ${s.step.toFixed(2)} mm, to fit in the browser’s memory`, 'warn'])
  $('facts').replaceChildren(...facts.map(([text, kind]) => Object.assign(document.createElement('li'), { textContent: text, className: kind })))
  showPalette()
  refresh()
  look('solid')
}

function showPalette() {
  $('palette').replaceChildren(
    ...solid.palette.map((c, i) => {
      const row = document.createElement('li')
      const input = Object.assign(document.createElement('input'), { type: 'color', value: '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('') })
      input.setAttribute('aria-label', `Colour ${i + 1}`)
      const share = document.createElement('span')
      const percent = solid.shares[i] * 100
      share.textContent = percent === 0 ? 'unused' : percent < 1 ? '<1%' : `${Math.round(percent)}%`
      input.addEventListener('change', () => {
        solid.palette[i] = [1, 3, 5].map((k) => parseInt(input.value.slice(k, k + 2), 16))
        saved = false
        view?.recolour(solid.labels, solid.palette)
        look('solid')
      })
      row.append(input, share)
      return row
    }),
  )
}

async function recolour() {
  $('count-shown').textContent = $('count').value
  if (!solid) return
  $('patch').value = number('patch')
  const c = await run('colour', { count: number('count'), patch: number('patch') }, 'Finding the colours')
  if (!c) return
  Object.assign(solid, c)
  saved = false
  view?.recolour(solid.labels, solid.palette)
  showPalette()
  if (!stale) look('solid')
}

async function save(format) {
  // Another set's file does not take the first one's name.
  const name = worn && worn !== sets[0] ? `${baseName}_${worn.label.replace(/,.*/, '').replace(/[^\p{L}\p{N}_-]+/gu, '-')}` : baseName
  const done = await run('save', { format, name, palette: solid.palette }, 'Writing the file')
  if (!done) return
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(done.blob), download: `${name}.${format}` })
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60000)
  saved = true
  say(`${name}.${format} saved, ${(done.blob.size / 1e6).toFixed(1)} MB.`, 'good')
}

/** Back to the empty page, for another model. Detail and the like stay set. */
async function clear() {
  if (running) return
  if (solid && !saved && !confirm('Clear this model? The printable version has not been saved.')) return
  await run('clear', {}, 'Clearing')
  files.clear()
  model = solid = worn = null
  sets = []
  stale = saved = false
  use = []
  size = [0, 0, 0]
  view?.clear()
  $('which').replaceChildren()
  for (const id of ['which-row', 'controls', 'views', 'result', 'clear']) $(id).hidden = true
  $('empty').hidden = false
  say('')
  document.querySelector('[data-pick]').focus()
}

// ---- Buttons

const TURNS = { x: [1, 0, 0, 0, 0, -1, 0, 1, 0], y: [0, 0, 1, 0, 1, 0, -1, 0, 0], z: [0, -1, 0, 1, 0, 0, 0, 0, 1] }
for (const axis of ['x', 'y', 'z']) {
  $(`turn-${axis}`).addEventListener('click', () => {
    const t = TURNS[axis]
    turn = turn.map((_, i) => [0, 1, 2].reduce((s, k) => s + t[Math.floor(i / 3) * 3 + k] * turn[k * 3 + (i % 3)], 0))
    changed()
    frame()
  })
}
$('flip').addEventListener('click', async () => {
  const done = await run('flip', {}, 'Turning the pictures')
  if (!done) return
  view?.setUvs(done.uvs)
  solid = null
  stale = false
  view?.dropSolid()
  refresh()
  look('model')
})
for (const id of ['height', 'step', 'wall']) $(id).addEventListener('change', () => ($(id).value = number(id), changed()))
$('height').addEventListener('change', frame)
$('count').addEventListener('input', () => ($('count-shown').textContent = $('count').value))
$('count').addEventListener('change', recolour)
$('patch').addEventListener('change', recolour)
$('clear').addEventListener('click', clear)
$('make').addEventListener('click', make)
$('save-3mf').addEventListener('click', () => save('3mf'))
$('save-stl').addEventListener('click', () => save('stl'))
$('see-model').addEventListener('click', () => look('model'))
$('see-solid').addEventListener('click', () => look('solid'))
$('which').addEventListener('change', open)
$('set').addEventListener('change', dress)
for (const id of ['pick-files', 'pick-folder']) {
  $(id).addEventListener('change', async (e) => {
    const list = [...e.target.files].map((f) => placed(f, f.webkitRelativePath || f.name))
    e.target.value = ''
    if (list.length) await take(list)
  })
}
for (const b of document.querySelectorAll('[data-pick]')) b.addEventListener('click', () => $(b.dataset.pick).click())

// Support me closes on a click elsewhere, on Escape, and once a link is taken.
const support = $('support')
addEventListener('pointerdown', (e) => {
  if (!support.contains(e.target)) support.open = false
}, true)
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !support.open) return
  support.open = false
  support.querySelector('summary').focus()
})
for (const a of support.querySelectorAll('a')) a.addEventListener('click', () => (support.open = false))

addEventListener('dragover', (e) => {
  e.preventDefault()
  document.body.classList.add('dropping')
})
addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) document.body.classList.remove('dropping')
})
addEventListener('drop', async (e) => {
  e.preventDefault()
  document.body.classList.remove('dropping')
  if (running) return
  const entries = [...e.dataTransfer.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean)
  const plain = [...e.dataTransfer.files].map((f) => placed(f, f.name))
  const list = []
  try {
    for (const entry of entries) for await (const f of entriesOf(entry)) list.push(f)
  } catch {
    say('Some of the files could not be read.', 'bad')
  }
  await take(list.length ? list : plain)
})
document.body.classList.add('ready')
