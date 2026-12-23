// Turns loose triangles — overlapping pieces, open edges, single sheets — into
// one sealed surface a slicer takes.
//
// Each connected piece is closed first: its holes, where it sat against another
// piece and nobody would see, are capped. A piece more open than closed, a cape
// or a fin, is a sheet: it has no inside, and is given a thickness instead.
//
// The model is then laid in a grid. Whether a grid point is inside any piece is
// put to a vote of six straight lines through it, one each way along X, Y and
// Z, each counting the surfaces it crosses, so a fault the caps did not mend
// misleads some and is outvoted by the others. How far the point is from the
// nearest surface is measured exactly, so the new surface follows the old one
// much closer than the grid is wide.

const BAND = 2.4 // how far from the surface distances are kept, in grid steps
const UNIT = 50 // distances are held as whole numbers, this many to a step
const FAR = Math.round(BAND * UNIT)

export const MAX_CELLS = 90e6

/** The grid step a model of this size gets: the one asked for, or the finest
 *  that keeps the grid in memory. */
export function gridStep(size, asked) {
  const cells = (h) => size.reduce((n, s) => n * (Math.ceil(s / h) + 10), 1)
  let h = asked
  while (cells(h) > MAX_CELLS) h *= 1.02
  return h
}

/** How large a share of a piece's own surface the caps over its holes may be
 *  before it is taken for a sheet. A ball cut in half is 0.5. */
const OPEN = 0.75

/** Sort the triangles into connected pieces, close each, and turn it the
 *  right way out. `tri` holds the model's own triangles and then the caps;
 *  `closed` those that bound an inside. */
export function closePieces(soup) {
  const n = soup.length / 9
  const ids = new Map()
  const vertex = new Int32Array(n * 3)
  const at = []
  for (let i = 0; i < n * 3; i++) {
    // To a thousandth of a millimetre: seams of a posed model rarely meet better.
    const key = `${Math.round(soup[i * 3] * 1e3)},${Math.round(soup[i * 3 + 1] * 1e3)},${Math.round(soup[i * 3 + 2] * 1e3)}`
    let id = ids.get(key)
    if (id === undefined) {
      ids.set(key, (id = ids.size))
      at.push([soup[i * 3], soup[i * 3 + 1], soup[i * 3 + 2]])
    }
    vertex[i] = id
  }
  const sets = () => {
    const parent = Int32Array.from({ length: at.length }, (_, i) => i)
    const find = (a) => {
      while (parent[a] !== a) a = parent[a] = parent[parent[a]]
      return a
    }
    return { find, join: (a, b) => (parent[find(a)] = find(b)) }
  }
  const turned = faceOneWay(vertex, at.length)
  const joined = sets()
  // Each side of a triangle, less the side of another that runs back along it.
  const sides = new Map()
  for (let t = 0; t < n; t++) {
    for (let e = 0; e < 3; e++) {
      const a = vertex[t * 3 + e], b = vertex[t * 3 + ((e + 1) % 3)]
      if (a === b) continue
      joined.join(a, b)
      const key = a < b ? a * at.length + b : b * at.length + a
      sides.set(key, (sides.get(key) ?? 0) + (a < b ? 1 : -1))
    }
  }
  const pieces = new Map()
  const area = (p, q, r) => {
    const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], v = [r[0] - p[0], r[1] - p[1], r[2] - p[2]]
    return Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2
  }
  const volume = (p, q, r) => p[0] * (q[1] * r[2] - q[2] * r[1]) - p[1] * (q[0] * r[2] - q[2] * r[0]) + p[2] * (q[0] * r[1] - q[1] * r[0])
  const pieceOf = Array.from({ length: n }, (_, t) => {
    const root = joined.find(vertex[t * 3])
    let piece = pieces.get(root)
    if (!piece) pieces.set(root, (piece = { area: 0, volume: 0, capArea: 0, caps: [] }))
    const [a, b, c] = [0, 1, 2].map((e) => at[vertex[t * 3 + e]])
    piece.area += area(a, b, c)
    piece.volume += volume(a, b, c)
    return piece
  })
  // The sides left over run round the holes: each hole is a fan to its middle.
  const rims = sets()
  const left = []
  for (const [key, times] of sides) {
    if (times === 0) continue
    const a = Math.floor(key / at.length), b = key % at.length
    rims.join(a, b)
    for (let k = Math.abs(times); k > 0; k--) left.push(times > 0 ? [a, b] : [b, a])
  }
  const holes = new Map()
  for (const side of left) {
    const root = rims.find(side[0])
    if (!holes.has(root)) holes.set(root, [])
    holes.get(root).push(side)
  }
  for (const rim of holes.values()) {
    const middle = [0, 1, 2].map((k) => rim.reduce((sum, [a, b]) => sum + at[a][k] + at[b][k], 0) / (2 * rim.length))
    const piece = pieces.get(joined.find(rim[0][0]))
    for (const [a, b] of rim) {
      piece.caps.push([at[b], at[a], middle])
      piece.capArea += area(at[b], at[a], middle)
      piece.volume += volume(at[b], at[a], middle)
    }
  }

  for (let t = 0; t < n; t++) if (pieceOf[t].volume < 0) turned[t] ^= 1
  const out = []
  const closed = []
  const add = (piece, a, b, c) => {
    out.push(...a, ...(piece.volume < 0 ? [...c, ...b] : [...b, ...c]))
    closed.push(piece.capArea <= OPEN * piece.area ? 1 : 0)
  }
  for (let t = 0; t < n; t++) add(pieceOf[t], ...[0, 1, 2].map((e) => at[vertex[t * 3 + e]]))
  for (const piece of pieces.values()) if (piece.capArea <= OPEN * piece.area) for (const cap of piece.caps) add(piece, ...cap)
  return { tri: Float32Array.from(out), closed: Uint8Array.from(closed), own: n, turned, pieces: pieces.size }
}

/** Turn triangles about until neighbours face the same way, as those of an old
 *  console's triangle strips may not. Marks the ones turned. */
function faceOneWay(vertex, points) {
  const n = vertex.length / 3
  const turned = new Uint8Array(n)
  const across = new Map()
  const sideOf = (t, e) => {
    const a = vertex[t * 3 + e], b = vertex[t * 3 + ((e + 1) % 3)]
    return a < b ? a * points + b : b * points + a
  }
  for (let t = 0; t < n; t++) {
    for (let e = 0; e < 3; e++) {
      const key = sideOf(t, e)
      const list = across.get(key)
      if (list) list.push(t * 3 + e)
      else across.set(key, [t * 3 + e])
    }
  }
  const seen = new Uint8Array(n)
  for (let s = 0; s < n; s++) {
    if (seen[s]) continue
    seen[s] = 1
    const stack = [s]
    while (stack.length) {
      const t = stack.pop()
      for (let e = 0; e < 3; e++) {
        const pair = across.get(sideOf(t, e))
        if (pair.length !== 2) continue
        const other = pair[0] === t * 3 + e ? pair[1] : pair[0]
        const u = Math.floor(other / 3)
        if (seen[u]) continue
        seen[u] = 1
        // Two that agree run opposite ways along the side they share.
        const same = vertex[t * 3 + e] === vertex[other]
        turned[u] = turned[t] ^ (same ? 1 : 0)
        stack.push(u)
      }
    }
  }
  for (let t = 0; t < n; t++) if (turned[t]) [vertex[t * 3 + 1], vertex[t * 3 + 2]] = [vertex[t * 3 + 2], vertex[t * 3 + 1]]
  return turned
}

/** @param {Float32Array} soup nine numbers a triangle, mm
 *  @param {{step: number, wall: number, progress?: (share: number, what: string) => void}} o
 *  @returns {{positions: Float32Array, indices: Uint32Array, step: number, turned: Uint8Array, pieces: number, removed: number, loose: number, sheets: number}} */
export function makeSolid(soup, { step, wall, progress = () => {} }) {
  progress(0, 'Sorting the pieces')
  const { tri, closed, own, turned, pieces } = closePieces(soup)
  const n = tri.length / 9
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < tri.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], tri[i])
    hi[i % 3] = Math.max(hi[i % 3], tri[i])
  }
  const h = gridStep([0, 1, 2].map((k) => hi[k] - lo[k] + wall), step)
  const pad = 3 + Math.ceil(wall / 2 / h)
  // Off the round numbers models are full of, so no line runs along an edge.
  const origin = [lo[0] - (pad + 0.1237) * h, lo[1] - (pad + 0.2791) * h, lo[2] - (pad + 0.3463) * h]
  const dims = [0, 1, 2].map((k) => Math.ceil((hi[k] - origin[k]) / h) + pad + 1)
  const [nx, ny, nz] = dims
  const stride = [1, nx, nx * ny]
  const total = nx * ny * nz

  // --- Inside or outside, by vote.
  const votes = new Int8Array(total)
  {
    const delta = new Int8Array(total)
    for (let axis = 0; axis < 3; axis++) {
      progress(0.05 + axis * 0.1, 'Finding the inside')
      if (axis > 0) delta.fill(0)
      const sums = crossings(tri, n, closed, axis, origin, h, dims, stride, delta)
      const run = new Int16Array(sums.length)
      let i = 0
      for (let z = 0; z < nz; z++) {
        for (let y = 0; y < ny; y++) {
          for (let x = 0; x < nx; x++, i++) {
            const c = axis === 0 ? y + ny * z : axis === 1 ? z + nz * x : x + nx * y
            const w = (run[c] += delta[i])
            if (w !== 0) votes[i]++
            if (w !== sums[c]) votes[i]++
          }
        }
      }
    }
  }

  // --- Distance to the surface, negative inside.
  const field = new Int8Array(total).fill(FAR)
  spread(tri, n, null, origin, h, dims, 0, field, (s) => progress(0.35 + 0.2 * s, 'Measuring the surface'))
  for (let i = 0; i < total; i++) if (votes[i] > 3) field[i] = -Math.max(1, field[i])
    else if (field[i] === 0) field[i] = 1

  // Sheets: triangles with outside on both sides of them.
  progress(0.56, 'Thickening thin sheets')
  const sheet = findSheets(tri, own, field, origin, h, dims)
  let sheets = 0
  for (const s of sheet) sheets += s
  if (sheets > 0 && wall > 0) spread(tri, own, sheet, origin, h, dims, wall / 2, field, () => {})

  // --- Made sound: no two parts touching only along an edge or at a corner,
  // no hollows, no crumbs.
  progress(0.65, 'Sealing')
  untangle(field, dims)
  fillHollows(field, dims)
  const { removed, loose } = dropCrumbs(field, dims, h)

  progress(0.8, 'Building the new surface')
  const { positions, indices } = surface(field, dims, origin, h)
  if (indices.length === 0) throw new Error('Nothing solid was left of the model. Try a finer detail or a larger size.')
  return { positions, indices, step: h, turned, pieces, removed, loose, sheets }
}

/** Where every grid line along `axis` crosses a triangle: +1 or −1 at the
 *  first grid point past it, and the sum over each line. */
function crossings(tri, n, closed, axis, origin, h, dims, stride, delta) {
  const u = (axis + 1) % 3, v = (axis + 2) % 3
  const nu = dims[u], nv = dims[v], na = dims[axis]
  const sums = new Int16Array(nu * nv)
  // The side of the line a→b a point is on, worked out the same whichever way
  // round the two triangles that share the edge have it.
  const side = (ax, ay, bx, by, px, py) =>
    ax < bx || (ax === bx && ay < by) ? (bx - ax) * (py - ay) - (by - ay) * (px - ax) : -((ax - bx) * (py - by) - (ay - by) * (px - bx))
  for (let t = 0; t < n; t++) {
    if (!closed[t]) continue
    const p = t * 9
    const au = (tri[p + u] - origin[u]) / h, av = (tri[p + v] - origin[v]) / h, aw = (tri[p + axis] - origin[axis]) / h
    const bu = (tri[p + 3 + u] - origin[u]) / h, bv = (tri[p + 3 + v] - origin[v]) / h, bw = (tri[p + 3 + axis] - origin[axis]) / h
    const cu = (tri[p + 6 + u] - origin[u]) / h, cv = (tri[p + 6 + v] - origin[v]) / h, cw = (tri[p + 6 + axis] - origin[axis]) / h
    const area = (bu - au) * (cv - av) - (bv - av) * (cu - au)
    if (area === 0) continue
    const sign = area > 0 ? 1 : -1
    const u0 = Math.max(0, Math.ceil(Math.min(au, bu, cu))), u1 = Math.min(nu - 1, Math.floor(Math.max(au, bu, cu)))
    const v0 = Math.max(0, Math.ceil(Math.min(av, bv, cv))), v1 = Math.min(nv - 1, Math.floor(Math.max(av, bv, cv)))
    for (let j = v0; j <= v1; j++) {
      for (let i = u0; i <= u1; i++) {
        const wa = side(bu, bv, cu, cv, i, j) * sign
        if (wa <= 0) continue
        const wb = side(cu, cv, au, av, i, j) * sign
        if (wb <= 0) continue
        const wc = side(au, av, bu, bv, i, j) * sign
        if (wc <= 0) continue
        const w = (wa * aw + wb * bw + wc * cw) / (wa + wb + wc)
        const k = Math.min(na - 1, Math.max(0, Math.ceil(w)))
        delta[i * stride[u] + j * stride[v] + k * stride[axis]] += sign
        sums[i + nu * j] += sign
      }
    }
  }
  return sums
}

/** The squared distance from p to the triangle at `t`, and the nearest
 *  point's weights in `out` (of the corners b and c). */
export function pointTriangle(tri, t, px, py, pz, out) {
  const ax = tri[t], ay = tri[t + 1], az = tri[t + 2]
  const abx = tri[t + 3] - ax, aby = tri[t + 4] - ay, abz = tri[t + 5] - az
  const acx = tri[t + 6] - ax, acy = tri[t + 7] - ay, acz = tri[t + 8] - az
  const apx = px - ax, apy = py - ay, apz = pz - az
  const d1 = abx * apx + aby * apy + abz * apz
  const d2 = acx * apx + acy * apy + acz * apz
  const bb = abx * abx + aby * aby + abz * abz
  const cc = acx * acx + acy * acy + acz * acz
  const bc = abx * acx + aby * acy + abz * acz
  let v, w
  const d3 = d1 - bb, d4 = d2 - bc, d5 = d1 - bc, d6 = d2 - cc
  const va = d3 * d6 - d5 * d4, vb = d5 * d2 - d1 * d6, vc = d1 * d4 - d3 * d2
  if (d1 <= 0 && d2 <= 0) v = w = 0
  else if (d3 >= 0 && d4 <= d3) (v = 1), (w = 0)
  else if (vc <= 0 && d1 >= 0 && d3 <= 0) (v = d1 / (d1 - d3)), (w = 0)
  else if (d6 >= 0 && d5 <= d6) (v = 0), (w = 1)
  else if (vb <= 0 && d2 >= 0 && d6 <= 0) (v = 0), (w = d2 / (d2 - d6))
  else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) (w = (d4 - d3) / (d4 - d3 + (d5 - d6))), (v = 1 - w)
  else {
    const s = va + vb + vc
    if (s > 0) (v = vb / s), (w = vc / s)
    else v = w = 0
  }
  out[0] = v
  out[1] = w
  const dx = apx - v * abx - w * acx, dy = apy - v * aby - w * acy, dz = apz - v * abz - w * acz
  return dx * dx + dy * dy + dz * dz
}

/** Lower the field to each triangle's distance less `thick`, near it. */
function spread(tri, n, only, origin, h, dims, thick, field, progress) {
  const [nx, ny, nz] = dims
  const reach = BAND * h + thick
  const out = [0, 0]
  for (let t = 0; t < n; t++) {
    if (t % 4096 === 0) progress(t / n)
    if (only && !only[t]) continue
    const p = t * 9
    const from = [0, 0, 0], to = [0, 0, 0]
    for (let k = 0; k < 3; k++) {
      from[k] = Math.max(0, Math.ceil((Math.min(tri[p + k], tri[p + 3 + k], tri[p + 6 + k]) - reach - origin[k]) / h))
      to[k] = Math.min(dims[k] - 1, Math.floor((Math.max(tri[p + k], tri[p + 3 + k], tri[p + 6 + k]) + reach - origin[k]) / h))
    }
    const e = [tri[p + 3] - tri[p], tri[p + 4] - tri[p + 1], tri[p + 5] - tri[p + 2], tri[p + 6] - tri[p], tri[p + 7] - tri[p + 1], tri[p + 8] - tri[p + 2]]
    let a = e[1] * e[5] - e[2] * e[4], b = e[2] * e[3] - e[0] * e[5], c = e[0] * e[4] - e[1] * e[3]
    const l = Math.hypot(a, b, c)
    const flat = l > 1e-12
    if (flat) {
      a /= l
      b /= l
      c /= l
    }
    for (let z = from[2]; z <= to[2]; z++) {
      const pz = origin[2] + z * h
      for (let y = from[1]; y <= to[1]; y++) {
        const py = origin[1] + y * h
        let x0 = from[0], x1 = to[0]
        if (flat) {
          // Along the row, only what lies near the triangle's plane.
          const rest = b * (py - tri[p + 1]) + c * (pz - tri[p + 2])
          if (Math.abs(a) > 1e-6) {
            const m = tri[p] - rest / a, r = reach / Math.abs(a)
            x0 = Math.max(x0, Math.ceil((m - r - origin[0]) / h))
            x1 = Math.min(x1, Math.floor((m + r - origin[0]) / h))
          } else if (Math.abs(rest) > reach) continue
        }
        let i = x0 + nx * (y + ny * z)
        for (let x = x0; x <= x1; x++, i++) {
          const d2 = pointTriangle(tri, p, origin[0] + x * h, py, pz, out)
          if (d2 >= reach * reach) continue
          let q = Math.round(((Math.sqrt(d2) - thick) / h) * UNIT)
          if (q < -FAR) q = -FAR
          if (thick > 0 && q === 0) q = -1
          if (q < field[i]) field[i] = q
        }
      }
    }
  }
}

function findSheets(tri, n, field, origin, h, dims) {
  const [nx, ny, nz] = dims
  const inside = (x, y, z) => {
    const i = Math.round((x - origin[0]) / h), j = Math.round((y - origin[1]) / h), k = Math.round((z - origin[2]) / h)
    return i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz && field[i + nx * (j + ny * k)] < 0
  }
  const out = new Uint8Array(n)
  for (let t = 0; t < n; t++) {
    const p = t * 9
    const abx = tri[p + 3] - tri[p], aby = tri[p + 4] - tri[p + 1], abz = tri[p + 5] - tri[p + 2]
    const acx = tri[p + 6] - tri[p], acy = tri[p + 7] - tri[p + 1], acz = tri[p + 8] - tri[p + 2]
    let a = aby * acz - abz * acy, b = abz * acx - abx * acz, c = abx * acy - aby * acx
    const l = Math.hypot(a, b, c)
    if (l < 1e-12) continue
    a *= (1.1 * h) / l
    b *= (1.1 * h) / l
    c *= (1.1 * h) / l
    const m = Math.min(8, Math.max(1, Math.ceil(Math.sqrt(l) / (2 * h))))
    let bare = 0, tried = 0
    for (let i = 0; i < m; i++) {
      for (let j = 0; i + j < m; j++) {
        const v = (i + 1 / 3) / m, w = (j + 1 / 3) / m
        const x = tri[p] + v * abx + w * acx, y = tri[p + 1] + v * aby + w * acy, z = tri[p + 2] + v * abz + w * acz
        tried++
        if (!inside(x + a, y + b, z + c) && !inside(x - a, y - b, z - c)) bare++
      }
    }
    if (bare * 2 > tried) out[t] = 1
  }
  return out
}

/** Fill points until no two parts of the solid, or of the space round it,
 *  meet only along an edge or at a corner: the surface between them would
 *  touch itself there, which slicers and solid modellers reject. */
function untangle(field, dims) {
  const [nx, ny, nz] = dims
  const sy = nx, sz = nx * ny
  const fill = (i) => {
    field[i] = -4
  }
  for (let pass = 0; pass < 50; pass++) {
    let changed = 0
    for (let z = 0; z + 1 < nz; z++) {
      for (let y = 0; y + 1 < ny; y++) {
        let i = nx * (y + ny * z)
        for (let x = 0; x + 1 < nx; x++, i++) {
          const a = field[i] < 0
          const b = field[i + 1] < 0
          const c = field[i + sy] < 0
          const d = field[i + sy + 1] < 0
          const e = field[i + sz] < 0
          const f = field[i + sz + 1] < 0
          const g = field[i + sz + sy] < 0
          const k = field[i + sz + sy + 1] < 0
          const count = a + b + c + d + e + f + g + k
          if (count === 0 || count === 8) continue
          let fix = -1
          if (a === d && b === c && a !== b) fix = a ? i + 1 : i
          else if (a === f && b === e && a !== b) fix = a ? i + 1 : i
          else if (a === g && c === e && a !== c) fix = a ? i + sy : i
          else if (e === k && f === g && e !== f) fix = e ? i + sz + 1 : i + sz
          else if (c === k && d === g && c !== d) fix = c ? i + sy + 1 : i + sy
          else if (b === k && d === f && b !== d) fix = b ? i + sy + 1 : i + 1
          else if (count === 2 && ((a && k) || (b && g) || (c && f) || (d && e))) fix = a ? i + 1 : b || c ? i : i + 1
          else if (count === 6 && ((!a && !k) || (!b && !g) || (!c && !f) || (!d && !e))) fix = !a ? i : !b ? i + 1 : !c ? i + sy : i + sy + 1
          if (fix >= 0) {
            fill(fix)
            changed++
          }
        }
      }
    }
    if (changed === 0) return
  }
}

/** Every point joined to `seed` on the same side of the surface, marked. */
function flood(field, seen, dims, seed, inside, visit) {
  const [nx, ny, nz] = dims
  const sy = nx, sz = nx * ny
  let stack = new Int32Array(1 << 16)
  let top = 0
  let count = 0
  const open = (i) => seen[i] === 0 && field[i] < 0 === inside
  const push = (i) => {
    if (top === stack.length) {
      const more = new Int32Array(stack.length * 2)
      more.set(stack)
      stack = more
    }
    stack[top++] = i
  }
  push(seed)
  while (top > 0) {
    const i = stack[--top]
    if (!open(i)) continue
    const row = i - (i % nx)
    let a = i, b = i
    while (a > row && open(a - 1)) a--
    while (b < row + nx - 1 && open(b + 1)) b++
    const y = (row / nx) % ny, z = Math.floor(row / sz)
    for (let k = a; k <= b; k++) {
      seen[k] = 1
      if (visit) visit(k)
    }
    count += b - a + 1
    for (const [ok, d] of [[y > 0, -sy], [y < ny - 1, sy], [z > 0, -sz], [z < nz - 1, sz]]) {
      if (!ok) continue
      let on = false
      for (let k = a + d; k <= b + d; k++) {
        const o = open(k)
        if (o && !on) push(k)
        on = o
      }
    }
  }
  return count
}

function fillHollows(field, dims) {
  const seen = new Uint8Array(field.length)
  flood(field, seen, dims, 0, false)
  for (let i = 0; i < field.length; i++) if (field[i] >= 0 && !seen[i]) field[i] = -FAR
}

/** Take out bits too small to print. How many went, and how many parts of
 *  what is left do not touch the largest. */
function dropCrumbs(field, dims, h) {
  const seen = new Uint8Array(field.length)
  const found = []
  for (let i = 0; i < field.length; i++) if (field[i] < 0 && !seen[i]) found.push({ seed: i, count: flood(field, seen, dims, i, true) })
  if (found.length < 2) return { removed: 0, loose: 0 }
  const largest = Math.max(...found.map((f) => f.count))
  const least = Math.min(largest, Math.max(1 / h ** 3, largest * 2e-4))
  seen.fill(0)
  let removed = 0
  for (const f of found) {
    if (f.count >= least) continue
    removed++
    const all = []
    flood(field, seen, dims, f.seed, true, (k) => all.push(k))
    for (const k of all) field[k] = FAR
  }
  return { removed, loose: found.length - removed - 1 }
}

/** The surface where the field changes sign: a corner in every grid cell it
 *  passes through, a square across every grid edge it crosses. */
function surface(field, dims, origin, h) {
  const [nx, ny, nz] = dims
  const sy = nx, sz = nx * ny
  let pos = new Float32Array(1 << 20), np = 0
  let idx = new Uint32Array(1 << 21), ni = 0
  let below = new Int32Array(sz), here = new Int32Array(sz)
  const CORNER = [0, 1, sy, sy + 1, sz, sz + 1, sz + sy, sz + sy + 1]
  const EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]]
  const value = new Float64Array(8)
  const quad = (a, b, c, d, turn) => {
    if (ni + 6 > idx.length) {
      const more = new Uint32Array(idx.length * 2)
      more.set(idx)
      idx = more
    }
    if (turn) [b, d] = [d, b]
    const far = (p, q) => (pos[p * 3] - pos[q * 3]) ** 2 + (pos[p * 3 + 1] - pos[q * 3 + 1]) ** 2 + (pos[p * 3 + 2] - pos[q * 3 + 2]) ** 2
    if (far(a, c) <= far(b, d)) idx.set([a, b, c, a, c, d], ni)
    else idx.set([a, b, d, b, c, d], ni)
    ni += 6
  }
  for (let z = 0; z + 1 < nz; z++) {
    for (let y = 0; y + 1 < ny; y++) {
      let i = nx * (y + ny * z)
      let c = nx * y
      for (let x = 0; x + 1 < nx; x++, i++, c++) {
        let count = 0
        for (let k = 0; k < 8; k++) if (field[i + CORNER[k]] < 0) count++
        if (count === 0 || count === 8) continue
        let sx = 0, syy = 0, szz = 0, m = 0
        for (let k = 0; k < 8; k++) value[k] = field[i + CORNER[k]]
        for (const [p, q] of EDGES) {
          if (value[p] < 0 === value[q] < 0) continue
          const t = value[p] / (value[p] - value[q])
          sx += (p & 1) + t * ((q & 1) - (p & 1))
          syy += ((p >> 1) & 1) + t * (((q >> 1) & 1) - ((p >> 1) & 1))
          szz += (p >> 2) + t * ((q >> 2) - (p >> 2))
          m++
        }
        if (np + 3 > pos.length) {
          const more = new Float32Array(pos.length * 2)
          more.set(pos)
          pos = more
        }
        here[c] = np / 3
        pos[np++] = origin[0] + (x + sx / m) * h
        pos[np++] = origin[1] + (y + syy / m) * h
        pos[np++] = origin[2] + (z + szz / m) * h
        const a = field[i] < 0
        if (y > 0 && z > 0 && a !== field[i + 1] < 0) quad(below[c - sy], below[c], here[c], here[c - sy], !a)
        if (x > 0 && z > 0 && a !== field[i + sy] < 0) quad(below[c - 1], here[c - 1], here[c], below[c], !a)
        if (x > 0 && y > 0 && a !== field[i + sz] < 0) quad(here[c - 1 - sy], here[c - sy], here[c], here[c - 1], !a)
      }
    }
    ;[below, here] = [here, below]
  }
  return { positions: pos.slice(0, np), indices: idx.slice(0, ni) }
}

/** The triangle across each side of each triangle. `bad` counts the sides not
 *  shared by exactly two triangles running opposite ways: 0 is sealed. */
export function neighbours(indices, vertexCount) {
  const m = indices.length
  const start = new Uint32Array(vertexCount + 1)
  const next = (e) => (e % 3 === 2 ? e - 2 : e + 1)
  for (let e = 0; e < m; e++) start[Math.min(indices[e], indices[next(e)]) + 1]++
  for (let v = 0; v < vertexCount; v++) start[v + 1] += start[v]
  const fill = start.slice(0, vertexCount)
  const edges = new Uint32Array(m)
  for (let e = 0; e < m; e++) edges[fill[Math.min(indices[e], indices[next(e)])]++] = e
  const across = new Int32Array(m).fill(-1)
  let bad = 0
  for (let v = 0; v < vertexCount; v++) {
    for (let i = start[v]; i < start[v + 1]; i++) {
      const e = edges[i]
      const a = indices[e], b = indices[next(e)]
      let same = 0, back = -1, backs = 0
      for (let j = start[v]; j < start[v + 1]; j++) {
        const f = edges[j]
        if (indices[f] === a && indices[next(f)] === b) same++
        else if (indices[f] === b && indices[next(f)] === a) {
          back = f
          backs++
        }
      }
      if (same !== 1 || backs !== 1) bad++
      if (back >= 0) across[e] = Math.floor(back / 3)
    }
  }
  return { across, bad }
}

export function volumeOf(positions, indices) {
  let v = 0
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3
    v +=
      positions[a] * (positions[b + 1] * positions[c + 2] - positions[b + 2] * positions[c + 1]) -
      positions[a + 1] * (positions[b] * positions[c + 2] - positions[b + 2] * positions[c]) +
      positions[a + 2] * (positions[b] * positions[c + 1] - positions[b + 1] * positions[c])
  }
  return v / 6
}
