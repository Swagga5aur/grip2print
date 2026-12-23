// The heavy work, off the page's own thread. One message in, one answer out,
// with progress in between.
import { readDae } from './dae.js'
import { readObj } from './obj.js'
import { makeSolid, neighbours, volumeOf } from './solid.js'
import { assign, dropSpecks, findPalette, makeTexture, picturesFlipped, readColours } from './colour.js'
import { write3mf, writeStl } from './files.js'

let model = null
let solid = null
/** A model read, waiting for its pictures. */
let pending = null

const jobs = {
  /** Read the model. The names of the pictures it asks for, of `names` on hand. */
  read({ kind, text, libraries, names }) {
    pending = kind === 'obj' ? readObj(text, libraries) : readDae(text)
    const known = new Set(names)
    // With no word of a picture, one named as the material is it.
    for (const m of pending.materials) m.image ??= PICTURES.map((e) => `${m.name}.${e}`).find((f) => known.has(f.toLowerCase())) ?? null
    return { images: [...new Set(pending.materials.map((m) => m.image).filter(Boolean))] }
  },

  /** Take the model just read, in these pictures. */
  async open({ pictures }) {
    const { parts, materials } = pending
    pending = null
    const textures = await decodeAll(materials, pictures)
    const flipped = picturesFlipped(parts, textures)
    // From here on v runs down the picture, as its rows do.
    for (const p of parts) if (p.uv && !flipped) for (let i = 1; i < p.uv.length; i += 2) p.uv[i] = 1 - p.uv[i]
    model = { parts, materials, textures }
    solid = null
    return {
      flipped,
      materials: materials.map((m, i) => ({ ...m, found: textures[i] !== null, faint: textures[i] !== null && opacity(textures[i]) < 0.5, triangles: parts.reduce((n, p) => n + (p.material === i ? p.pos.length / 9 : 0), 0) })),
      parts: parts.map((p) => ({ material: p.material, pos: p.pos, uv: p.uv, tint: p.tint ?? null })),
    }
  },

  /** Put other pictures on the model, and on the solid if there is one. */
  async dress({ pictures, count, patch }, progress) {
    model.textures = await decodeAll(model.materials, pictures)
    if (!solid) return {}
    solid.source.parts.forEach((p) => (p.texture &&= model.textures[p.material]))
    solid.colours = readColours(solid.positions, solid.indices, solid.source, solid.step, (s) => progress(s * 0.9, 'Laying the colours on'))
    return jobs.colour({ count, patch }, progress)
  },

  /** Let go of everything. */
  clear() {
    model = solid = pending = null
    return {}
  },

  /** Turn the pictures upside down. */
  flip() {
    for (const p of model.parts) if (p.uv) for (let i = 1; i < p.uv.length; i += 2) p.uv[i] = 1 - p.uv[i]
    solid = null
    return { uvs: model.parts.map((p) => p.uv) }
  },

  /** One sealed solid, `height` mm tall, turned by `turn` (3×3, by rows). */
  solid({ turn, height, step, wall, use, count, patch }, progress) {
    const parts = model.parts.filter((p) => use[p.material])
    const n = parts.reduce((s, p) => s + p.pos.length / 9, 0)
    if (n === 0) throw new Error('No part of the model is switched on.')
    const tri = new Float32Array(n * 9)
    const uv = new Float32Array(n * 6)
    const tint = parts.some((p) => p.tint) ? new Uint8Array(n * 9).fill(255) : null
    const part = new Uint16Array(n)
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
    const faces = []
    let at = 0
    for (const p of parts) {
      const textured = p.uv && model.textures[p.material]
      part.fill(faces.length, at, at + p.pos.length / 9)
      faces.push({ material: p.material, texture: textured ? model.textures[p.material] : null, colour: model.materials[p.material].colour })
      if (p.uv) uv.set(p.uv, at * 6)
      if (p.tint) tint.set(p.tint, at * 9)
      for (let i = 0; i < p.pos.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          const v = turn[k * 3] * p.pos[i] + turn[k * 3 + 1] * p.pos[i + 1] + turn[k * 3 + 2] * p.pos[i + 2]
          tri[at * 9 + i + k] = v
          lo[k] = Math.min(lo[k], v)
          hi[k] = Math.max(hi[k], v)
        }
      }
      at += p.pos.length / 9
    }
    if (!(hi[2] > lo[2])) throw new Error('The model is flat: turn it so that it has a height.')
    const scale = height / (hi[2] - lo[2])
    const middle = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2]]
    for (let i = 0; i < tri.length; i++) tri[i] = (tri[i] - middle[i % 3]) * scale

    const made = makeSolid(tri, { step, wall, progress: (s, what) => progress(s * 0.7, what) })
    progress(0.6, 'Checking that it is sealed')
    const { across, bad } = neighbours(made.indices, made.positions.length / 3)
    const source = { tri, uv, part, parts: faces, tint, turned: made.turned }
    const colours = readColours(made.positions, made.indices, source, made.step, (s) => progress(0.7 + s * 0.25, 'Laying the colours on'))
    // Down onto the bed, and what the colours are read off with it.
    let floor = Infinity
    for (let i = 2; i < made.positions.length; i += 3) floor = Math.min(floor, made.positions[i])
    for (let i = 2; i < made.positions.length; i += 3) made.positions[i] -= floor
    for (let i = 2; i < tri.length; i += 3) tri[i] -= floor
    solid = { positions: made.positions, indices: made.indices, across, colours, source, step: made.step }
    const size = [0, 1, 2].map((k) => {
      let a = Infinity, b = -Infinity
      for (let i = k; i < made.positions.length; i += 3) (a = Math.min(a, made.positions[i])), (b = Math.max(b, made.positions[i]))
      return b - a
    })
    return {
      positions: made.positions,
      indices: made.indices,
      stats: { bad, size, volume: volumeOf(made.positions, made.indices), step: made.step, coarser: made.step > step * 1.001, pieces: made.pieces, removed: made.removed, loose: made.loose, triangles: made.indices.length / 3 },
      ...jobs.colour({ count, patch }, progress),
    }
  },

  /** Gather the colours anew into `count`. */
  colour({ count, patch }, progress) {
    progress(0.96, 'Finding the colours')
    const palette = findPalette(solid.colours, count)
    solid.labels = dropSpecks(assign(solid.colours, palette), solid.positions, solid.indices, solid.across, patch)
    const shares = new Array(palette.length).fill(0)
    for (const l of solid.labels) shares[l] += 1 / solid.labels.length
    return { palette, shares, labels: solid.labels }
  },

  async save({ format, name, palette }, progress) {
    progress(0.3, 'Writing the file')
    return { blob: format === 'stl' ? writeStl(solid) : await write3mf({ ...solid, palette }, name) }
  },
}

const PICTURES = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif']

/** How much of a picture can be seen, 0 to 1. */
function opacity(levels) {
  const { data } = levels[0]
  let sum = 0
  for (let i = 3; i < data.length; i += 4) sum += data[i]
  return sum / (data.length / 4) / 255
}

async function decodeAll(materials, pictures) {
  const out = []
  for (const m of materials) {
    const blob = m.image && pictures[m.image.toLowerCase()]
    out.push(blob ? await decode(blob, m.image) : null)
  }
  return out
}

async function decode(blob, name) {
  let bitmap
  try {
    bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
  } catch {
    throw new Error(`${name} could not be read as a picture.`)
  }
  const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d', { willReadFrequently: true })
  context.drawImage(bitmap, 0, 0)
  return makeTexture(context.getImageData(0, 0, bitmap.width, bitmap.height))
}

onmessage = async ({ data: { id, job, args } }) => {
  try {
    const result = await jobs[job](args, (share, what) => postMessage({ id, share, what }))
    postMessage({ id, result })
  } catch (e) {
    const memory = e instanceof RangeError
    postMessage({ id, error: memory ? 'The browser ran out of memory. Try a coarser detail or a smaller size.' : e.message })
  }
}
