// The model's colours: read off its pictures onto the new surface, gathered
// into a few filament colours, and tidied so no speck is too small to print.
import { pointTriangle } from './solid.js'

/** sRGB bytes to Lab, where distance goes by how different colours look. */
export function toLab(r, g, b) {
  const lin = (c) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  const R = lin(r), G = lin(g), B = lin(b)
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116)
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047)
  const y = f(0.2126 * R + 0.7152 * G + 0.0722 * B)
  const z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883)
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}

/** A picture with its halved copies, for reading an area's colour at once. */
export function makeTexture({ data, width, height }) {
  const levels = [{ data, width, height }]
  let l = levels[0]
  while (l.width > 1 && l.height > 1) {
    const w = l.width >> 1, h = l.height >> 1
    const d = new Uint8ClampedArray(w * h * 4)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        for (let k = 0; k < 4; k++) {
          const at = (y * 2 * l.width + x * 2) * 4 + k
          d[(y * w + x) * 4 + k] = (l.data[at] + l.data[at + 4] + l.data[at + l.width * 4] + l.data[at + l.width * 4 + 4]) / 4
        }
      }
    }
    levels.push((l = { data: d, width: w, height: h }))
  }
  return levels
}

/** The colour at (u, v), v running down the picture, repeating past its edges. */
export function sample(levels, u, v, level, out, at = 0) {
  const { data, width, height } = levels[Math.max(0, Math.min(levels.length - 1, level))]
  const x = (u - Math.floor(u)) * width - 0.5, y = (v - Math.floor(v)) * height - 0.5
  const x0 = Math.floor(x), y0 = Math.floor(y)
  const fx = x - x0, fy = y - y0
  const xa = (x0 + width) % width, xb = (x0 + 1) % width, ya = (y0 + height) % height, yb = (y0 + 1) % height
  for (let k = 0; k < 3; k++) {
    const top = data[(ya * width + xa) * 4 + k] * (1 - fx) + data[(ya * width + xb) * 4 + k] * fx
    const low = data[(yb * width + xa) * 4 + k] * (1 - fx) + data[(yb * width + xb) * 4 + k] * fx
    out[at + k] = Math.round(top * (1 - fy) + low * fy)
  }
}

/** Whether the pictures lie upside down against what the format says, as some
 *  game exports have them. Where the texture layout is cut, the colours on
 *  the two sides of the cut agree only the right way up. */
export function picturesFlipped(parts, textures) {
  const edges = new Map()
  let asWritten = 0, turned = 0, count = 0
  const a = [0, 0, 0], b = [0, 0, 0]
  for (const part of parts) {
    const tex = textures[part.material]
    if (!tex || !part.uv) continue
    const { pos, uv } = part
    const n = pos.length / 3
    for (let i = 0; i < n && edges.size < 400000; i++) {
      const j = i % 3 === 2 ? i - 2 : i + 1
      const p = `${pos[i * 3]},${pos[i * 3 + 1]},${pos[i * 3 + 2]}`, q = `${pos[j * 3]},${pos[j * 3 + 1]},${pos[j * 3 + 2]}`
      const key = p < q ? `${p}|${q}` : `${q}|${p}`
      const u = (uv[i * 2] + uv[j * 2]) / 2, v = (uv[i * 2 + 1] + uv[j * 2 + 1]) / 2
      const seen = edges.get(key)
      if (!seen) {
        edges.set(key, { u, v, tex })
        continue
      }
      if (seen.tex === tex && Math.hypot(seen.u - u, seen.v - v) < 0.004) continue
      const miss = (flip) => {
        sample(seen.tex, seen.u, flip ? seen.v : 1 - seen.v, 1, a)
        sample(tex, u, flip ? v : 1 - v, 1, b)
        return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
      }
      asWritten += miss(false)
      turned += miss(true)
      count++
    }
  }
  return count >= 12 && turned < 0.8 * asWritten
}

/** The colour of each triangle of the new surface, off the nearest of the
 *  model's own that faces the same way.
 *  @param source {tri, uv, part: Uint16Array, parts: [{texture, colour}]}, with
 *  `tint` a colour on each corner that the rest is multiplied by, and
 *  `turned` the triangles that face the other way than they are written */
export function readColours(positions, indices, source, step, progress = () => {}) {
  const { tri, uv, part, parts, tint = null, turned = null } = source
  const n = tri.length / 9
  const bin = Math.max(1, step * 3)
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < tri.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], tri[i])
    hi[i % 3] = Math.max(hi[i % 3], tri[i])
  }
  const dims = [0, 1, 2].map((k) => Math.floor((hi[k] - lo[k]) / bin) + 1)
  const normals = new Float32Array(n * 3)
  const level = new Uint8Array(n)
  const eachBin = (t, fn) => {
    const a = [0, 0, 0], b = [0, 0, 0]
    for (let k = 0; k < 3; k++) {
      a[k] = Math.floor((Math.min(tri[t * 9 + k], tri[t * 9 + 3 + k], tri[t * 9 + 6 + k]) - lo[k]) / bin)
      b[k] = Math.floor((Math.max(tri[t * 9 + k], tri[t * 9 + 3 + k], tri[t * 9 + 6 + k]) - lo[k]) / bin)
    }
    const nx = normals[t * 3], ny = normals[t * 3 + 1], nz = normals[t * 3 + 2]
    const r = (bin / 2) * (Math.abs(nx) + Math.abs(ny) + Math.abs(nz)) + 1e-4
    for (let z = a[2]; z <= b[2]; z++)
      for (let y = a[1]; y <= b[1]; y++)
        for (let x = a[0]; x <= b[0]; x++) {
          const d = nx * (lo[0] + (x + 0.5) * bin - tri[t * 9]) + ny * (lo[1] + (y + 0.5) * bin - tri[t * 9 + 1]) + nz * (lo[2] + (z + 0.5) * bin - tri[t * 9 + 2])
          if (Math.abs(d) <= r) fn(x + dims[0] * (y + dims[1] * z))
        }
  }
  const start = new Uint32Array(dims[0] * dims[1] * dims[2] + 1)
  for (let t = 0; t < n; t++) {
    const p = t * 9
    const ax = tri[p + 3] - tri[p], ay = tri[p + 4] - tri[p + 1], az = tri[p + 5] - tri[p + 2]
    const bx = tri[p + 6] - tri[p], by = tri[p + 7] - tri[p + 1], bz = tri[p + 8] - tri[p + 2]
    const x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx
    const l = (Math.hypot(x, y, z) || 1) * (turned?.[t] ? -1 : 1)
    normals.set([x / l, y / l, z / l], t * 3)
    const tex = parts[part[t]].texture
    if (tex) {
      const q = t * 6
      const texels = Math.abs((uv[q + 2] - uv[q]) * (uv[q + 5] - uv[q + 1]) - (uv[q + 3] - uv[q + 1]) * (uv[q + 4] - uv[q])) * tex[0].width * tex[0].height
      level[t] = Math.max(0, Math.min(tex.length - 1, Math.round(0.5 * Math.log2(Math.max(1e-9, (texels / Math.abs(l)) * step * step)))))
    }
    eachBin(t, (b) => start[b + 1]++)
  }
  for (let b = 0; b + 1 < start.length; b++) start[b + 1] += start[b]
  const fill = start.slice(0, -1)
  const held = new Uint32Array(start[start.length - 1])
  for (let t = 0; t < n; t++) eachBin(t, (b) => (held[fill[b]++] = t))

  const faces = indices.length / 3
  const colours = new Uint8Array(faces * 3)
  const weights = [0, 0]
  const stamp = new Uint32Array(n)
  const widest = Math.max(...dims)
  for (let f = 0; f < faces; f++) {
    if (f % 65536 === 0) progress(f / faces)
    const a = indices[f * 3] * 3, b = indices[f * 3 + 1] * 3, c = indices[f * 3 + 2] * 3
    const x = (positions[a] + positions[b] + positions[c]) / 3
    const y = (positions[a + 1] + positions[b + 1] + positions[c + 1]) / 3
    const z = (positions[a + 2] + positions[b + 2] + positions[c + 2]) / 3
    const ax = positions[b] - positions[a], ay = positions[b + 1] - positions[a + 1], az = positions[b + 2] - positions[a + 2]
    const bx = positions[c] - positions[a], by = positions[c + 1] - positions[a + 1], bz = positions[c + 2] - positions[a + 2]
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx
    const cx = Math.floor((x - lo[0]) / bin), cy = Math.floor((y - lo[1]) / bin), cz = Math.floor((z - lo[2]) / bin)
    let best = Infinity, hit = -1, hv = 0, hw = 0
    for (let ring = 0; ring <= widest + 2; ring++) {
      // Anything in this ring of boxes is at least so far away.
      if (hit >= 0 && best <= (Math.max(0, ring - 1) * bin) ** 2) break
      for (let k = cz - ring; k <= cz + ring; k++) {
        if (k < 0 || k >= dims[2]) continue
        for (let j = cy - ring; j <= cy + ring; j++) {
          if (j < 0 || j >= dims[1]) continue
          const edge = Math.abs(k - cz) === ring || Math.abs(j - cy) === ring
          for (let i = cx - ring; i <= cx + ring; i += edge || ring === 0 ? 1 : 2 * ring) {
            if (i < 0 || i >= dims[0]) continue
            const box = i + dims[0] * (j + dims[1] * k)
            for (let h = start[box]; h < start[box + 1]; h++) {
              const t = held[h]
              if (stamp[t] === f + 1) continue
              stamp[t] = f + 1
              let d = pointTriangle(tri, t * 9, x, y, z, weights)
              if (d < best && normals[t * 3] * nx + normals[t * 3 + 1] * ny + normals[t * 3 + 2] * nz < 0) d += step * step
              if (d < best) (best = d), (hit = t), (hv = weights[0]), (hw = weights[1])
            }
          }
        }
      }
    }
    const from = parts[part[hit]]
    if (from.texture) {
      const q = hit * 6, hu = 1 - hv - hw
      sample(from.texture, hu * uv[q] + hv * uv[q + 2] + hw * uv[q + 4], hu * uv[q + 1] + hv * uv[q + 3] + hw * uv[q + 5], level[hit], colours, f * 3)
    } else colours.set(from.colour, f * 3)
    if (tint) {
      const q = hit * 9
      for (let k = 0; k < 3; k++) colours[f * 3 + k] = Math.round((colours[f * 3 + k] * ((1 - hv - hw) * tint[q + k] + hv * tint[q + 3 + k] + hw * tint[q + 6 + k])) / 255)
    }
  }
  return colours
}

/** The `count` colours that stand best for all of them. A colour used on
 *  little of the model, an eye or a badge, counts for more than its share. */
export function findPalette(colours, count) {
  const bins = new Map()
  for (let i = 0; i < colours.length; i += 3) {
    const key = ((colours[i] >> 3) << 10) | ((colours[i + 1] >> 3) << 5) | (colours[i + 2] >> 3)
    let b = bins.get(key)
    if (!b) bins.set(key, (b = [0, 0, 0, 0]))
    b[0] += colours[i]
    b[1] += colours[i + 1]
    b[2] += colours[i + 2]
    b[3]++
  }
  const least = colours.length / 3 / 20000
  let points = [...bins.values()].filter((b) => b[3] >= least)
  if (points.length === 0) points = [...bins.values()]
  points = points.map((b) => ({ rgb: [b[0] / b[3], b[1] / b[3], b[2] / b[3]], lab: weighed(toLab(b[0] / b[3], b[1] / b[3], b[2] / b[3])), w: Math.sqrt(b[3]) }))
  const k = Math.min(count, points.length)
  const far = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2
  // Started from the commonest colour, then each time the one worst served.
  const centres = [points.reduce((a, b) => (b.w > a.w ? b : a)).lab]
  while (centres.length < k) {
    let worst = null, most = -1
    for (const p of points) {
      const d = Math.min(...centres.map((c) => far(p.lab, c))) * p.w
      if (d > most) (most = d), (worst = p)
    }
    centres.push(worst.lab)
  }
  const owner = new Int32Array(points.length)
  for (let round = 0; round < 40; round++) {
    let moved = false
    points.forEach((p, i) => {
      let o = 0
      for (let c = 1; c < k; c++) if (far(p.lab, centres[c]) < far(p.lab, centres[o])) o = c
      if (o !== owner[i]) (owner[i] = o), (moved = true)
    })
    for (let c = 0; c < k; c++) {
      const s = [0, 0, 0, 0]
      points.forEach((p, i) => {
        if (owner[i] !== c) return
        for (let e = 0; e < 3; e++) s[e] += p.lab[e] * p.w
        s[3] += p.w
      })
      if (s[3] > 0) centres[c] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]]
    }
    if (!moved && round > 0) break
  }
  return centres.map((_, c) => {
    const s = [0, 0, 0, 0]
    points.forEach((p, i) => {
      if (owner[i] !== c) return
      for (let e = 0; e < 3; e++) s[e] += p.rgb[e] * p.w
      s[3] += p.w
    })
    return s[3] > 0 ? [Math.round(s[0] / s[3]), Math.round(s[1] / s[3]), Math.round(s[2] / s[3])] : [128, 128, 128]
  })
}

/** Lightness counts for less than hue: painted-on shadow is not a colour. */
const weighed = (lab) => [lab[0] * 0.6, lab[1], lab[2]]

/** Which colour of the palette each triangle takes. */
export function assign(colours, palette) {
  const labs = palette.map((c) => weighed(toLab(...c)))
  const known = new Map()
  const out = new Uint8Array(colours.length / 3)
  for (let f = 0; f < out.length; f++) {
    const r = colours[f * 3], g = colours[f * 3 + 1], b = colours[f * 3 + 2]
    const key = (r << 16) | (g << 8) | b
    let best = known.get(key)
    if (best === undefined) {
      const lab = weighed(toLab(r, g, b))
      let least = Infinity
      labs.forEach((c, i) => {
        const d = (lab[0] - c[0]) ** 2 + (lab[1] - c[1]) ** 2 + (lab[2] - c[2]) ** 2
        if (d < least) (least = d), (best = i)
      })
      known.set(key, best)
    }
    out[f] = best
  }
  return out
}

/** Give every patch smaller than `least` mm² the colour it borders most. */
export function dropSpecks(labels, positions, indices, across, least) {
  const n = labels.length
  if (least <= 0) return labels
  const area = new Float32Array(n)
  for (let f = 0; f < n; f++) {
    const a = indices[f * 3] * 3, b = indices[f * 3 + 1] * 3, c = indices[f * 3 + 2] * 3
    const ax = positions[b] - positions[a], ay = positions[b + 1] - positions[a + 1], az = positions[b + 2] - positions[a + 2]
    const bx = positions[c] - positions[a], by = positions[c + 1] - positions[a + 1], bz = positions[c + 2] - positions[a + 2]
    area[f] = Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx) / 2
  }
  const out = new Uint8Array(labels)
  const queue = new Uint32Array(n)
  // The smallest go first, so specks inside a small patch do not carry it off.
  for (const limit of [least / 8, least / 3, least, least]) {
    const seen = new Uint8Array(n)
    let changed = 0
    for (let s = 0; s < n; s++) {
      if (seen[s]) continue
      const label = out[s]
      let head = 0, tail = 0, size = 0
      queue[tail++] = s
      seen[s] = 1
      const border = new Map()
      while (head < tail) {
        const f = queue[head++]
        size += area[f]
        for (let e = 0; e < 3; e++) {
          const g = across[f * 3 + e]
          if (g < 0) continue
          if (out[g] !== label) border.set(out[g], (border.get(out[g]) ?? 0) + 1)
          else if (!seen[g]) (seen[g] = 1), (queue[tail++] = g)
        }
      }
      if (size >= limit || border.size === 0) continue
      const to = [...border].reduce((a, b) => (b[1] > a[1] ? b : a))[0]
      for (let i = 0; i < tail; i++) out[queue[i]] = to
      changed++
    }
    if (!changed && limit === least) break
  }
  return out
}
