// Reads a Wavefront OBJ (.obj) and its material library (.mtl): faces as loose
// triangles with texture coordinates and, where the file has them, a colour on
// each corner.
import { baseName } from './dae.js'

/** The material libraries an OBJ names. */
export function librariesOf(text) {
  return [...text.matchAll(/^[ \t]*mtllib[ \t]+(.+?)[ \t]*$/gm)].map((m) => baseName(m[1]))
}

/** The picture a map line names, past any options before it. */
function mapFile(rest) {
  const words = rest.trim().split(/\s+/)
  // How many values follow each option; -o, -s and -t take one to three.
  const takes = { '-blendu': 1, '-blendv': 1, '-boost': 1, '-mm': 2, '-texres': 1, '-clamp': 1, '-bm': 1, '-imfchan': 1, '-type': 1, '-cc': 1 }
  let at = 0
  while (at < words.length - 1 && words[at] in { ...takes, '-o': 0, '-s': 0, '-t': 0 }) {
    const option = words[at++]
    if (option in takes) at += takes[option]
    else for (let k = 0; k < 3 && at < words.length - 1 && Number.isFinite(Number(words[at])); k++) at++
  }
  // The name itself may have spaces in it.
  return baseName(words.slice(at).join(' '))
}

export function readMtl(text) {
  const out = new Map()
  let m = null
  for (const line of text.split(/\r?\n/)) {
    const [, key, rest] = /^\s*(\S+)\s+(.*?)\s*$/.exec(line) ?? []
    if (key === undefined) continue
    if (key.toLowerCase() === 'newmtl') out.set(rest, (m = { name: rest, image: null, colour: [204, 204, 204] }))
    else if (!m) continue
    else if (key.toLowerCase() === 'map_kd') m.image = mapFile(rest)
    else if (key === 'Kd') {
      const c = rest.split(/\s+/).map(Number)
      if (c.length >= 3 && c.slice(0, 3).every(Number.isFinite)) m.colour = c.slice(0, 3).map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255))
    }
  }
  return out
}

/** Read the file. Positions come Z up, OBJ files being Y up by custom.
 *  `libraries` holds the texts of the material libraries at hand. */
export function readObj(text, libraries = []) {
  const known = new Map(libraries.flatMap((l) => [...readMtl(l)]))
  const v = [], vt = [], vc = []
  let coloured = false
  const materials = []
  const parts = new Map()
  let part = null
  const wear = (name) => {
    part = parts.get(name)
    if (part) return
    const m = known.get(name) ?? { name: name || 'No material', image: null, colour: [204, 204, 204] }
    parts.set(name, (part = { material: materials.push({ ...m }) - 1, pos: [], uv: [], tint: [], textured: false }))
  }
  // A long line may be carried on with a backslash.
  for (const line of text.replace(/\\\r?\n/g, ' ').split(/\r?\n/)) {
    const w = line.trim().split(/\s+/)
    if (w[0] === 'v') {
      v.push(Number(w[1]), Number(w[2]), Number(w[3]))
      if (w.length >= 7) {
        coloured = true
        vc.push(Number(w[4]), Number(w[5]), Number(w[6]))
      } else vc.push(1, 1, 1)
    } else if (w[0] === 'vt') vt.push(Number(w[1]), Number(w[2] ?? 0))
    else if (w[0] === 'usemtl') wear(line.trim().slice(6).trim())
    else if (w[0] === 'f' || w[0] === 'fo') {
      if (!part) wear('')
      const corners = w.slice(1).map((c) => {
        const [a, b] = c.split('/').map(Number)
        // Counted from 1, or back from the last with a minus.
        const p = a < 0 ? v.length / 3 + a : a - 1
        const t = !b ? -1 : b < 0 ? vt.length / 2 + b : b - 1
        if (!(p >= 0 && p * 3 < v.length)) throw new Error('The file names a point it does not hold.')
        return [p, t * 2 < vt.length ? t : -1]
      })
      for (let i = 1; i + 1 < corners.length; i++) {
        for (const [p, t] of [corners[0], corners[i], corners[i + 1]]) {
          part.pos.push(v[p * 3], -v[p * 3 + 2], v[p * 3 + 1])
          part.tint.push(vc[p * 3], vc[p * 3 + 1], vc[p * 3 + 2])
          if (t >= 0) part.textured = true
          part.uv.push(t < 0 ? 0 : vt[t * 2], t < 0 ? 0 : vt[t * 2 + 1])
        }
      }
    }
  }
  const out = [...parts.values()].filter((p) => p.pos.length > 0)
  if (out.length === 0) throw new Error('This file holds no surfaces.')
  // Some writers count colours to 255 instead of 1.
  const top = coloured && vc.some((c) => c > 1.001) ? 1 : 255
  return {
    materials,
    parts: out.map((p) => ({
      material: p.material,
      pos: Float32Array.from(p.pos),
      uv: p.textured ? Float32Array.from(p.uv) : null,
      tint: coloured ? Uint8ClampedArray.from(p.tint, (c) => c * top) : null,
    })),
  }
}
