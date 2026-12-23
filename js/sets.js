// Which pictures a model wears. A rip may hold the same pictures more than once,
// a folder each: sharper copies, or another colouring. Each folder is a set,
// worn whole, never mixed picture by picture.

const folderOf = (path) => path.slice(0, path.lastIndexOf('/') + 1)
const nameOf = (path) => path.slice(path.lastIndexOf('/') + 1)

/** The folders that hold pictures the model asks for, best first: the most
 *  complete, then the sharpest, then the one the model itself points to.
 *  @param {{path: string, pixels: number}[]} pictures those on hand
 *  @param {string[]} names the pictures asked for
 *  @param {string} modelPath
 *  @param {string} text the model's (and its libraries') own words */
export function pictureSets(pictures, names, modelPath, text) {
  const home = folderOf(modelPath).toLowerCase()
  const wanted = new Set(names.map((n) => n.toLowerCase()))
  let fits = pictures.filter((p) => wanted.has(nameOf(p.path).toLowerCase()))
  // Those lying with the model come before another model's of the same name.
  const near = fits.filter((p) => p.path.toLowerCase().startsWith(home))
  if (near.length) fits = near
  const words = text.toLowerCase().replaceAll('\\', '/')
  const sets = new Map()
  for (const p of fits) {
    const folder = folderOf(p.path)
    const key = folder.toLowerCase()
    if (!sets.has(key)) sets.set(key, { folder, held: new Map(), pixels: 0, named: false })
    const set = sets.get(key)
    set.held.set(nameOf(p.path).toLowerCase(), p.path)
    set.pixels += p.pixels
    const inside = key.startsWith(home) ? key.slice(home.length) : ''
    if (inside && words.includes(inside + nameOf(p.path).toLowerCase())) set.named = true
  }
  const out = [...sets.values()].sort(
    (a, b) => b.held.size - a.held.size || b.pixels - a.pixels || b.named - a.named || a.folder.length - b.folder.length || (a.folder < b.folder ? -1 : 1),
  )
  const mixed = new Set(out.map((s) => s.pixels / s.held.size)).size > 1
  return out.map((s) => {
    const inside = s.folder.toLowerCase().startsWith(home) ? s.folder.slice(home.length) : s.folder
    const side = Math.round(Math.sqrt(s.pixels / s.held.size))
    return { folder: s.folder, label: (inside.replace(/\/$/, '') || 'Beside the model') + (mixed ? `, about ${side} px` : ''), held: s.held }
  })
}

/** The picture for each name with `chosen` worn; what it lacks comes from the
 *  next best. */
export function wear(sets, chosen) {
  const out = new Map()
  for (const set of [chosen, ...sets]) for (const [name, path] of set?.held ?? []) if (!out.has(name)) out.set(name, path)
  return out
}
