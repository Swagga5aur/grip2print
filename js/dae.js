// Reads a COLLADA (.dae) file: every mesh the scene places, posed by its
// skeleton, as loose triangles with texture coordinates. No DOM, so it runs
// in a worker and in Node.

/** A small XML reader: elements with their attributes, children and text.
 *  Prefixes ("ns:mesh") are dropped. */
export function parseXml(text) {
  const root = { name: '', attrs: {}, children: [], text: '' }
  const stack = [root]
  let at = 0
  for (;;) {
    const open = text.indexOf('<', at)
    if (open < 0) break
    if (open > at) stack[stack.length - 1].text += text.slice(at, open)
    if (text.startsWith('<!--', open)) {
      const end = text.indexOf('-->', open)
      if (end < 0) break
      at = end + 3
      continue
    }
    if (text.startsWith('<![CDATA[', open)) {
      const end = text.indexOf(']]>', open)
      if (end < 0) break
      stack[stack.length - 1].text += text.slice(open + 9, end)
      at = end + 3
      continue
    }
    const close = text.indexOf('>', open)
    if (close < 0) break
    at = close + 1
    const c = text[open + 1]
    if (c === '?' || c === '!') continue
    if (c === '/') {
      if (stack.length > 1) stack.pop()
      continue
    }
    const self = text[close - 1] === '/'
    const tag = text.slice(open + 1, self ? close - 1 : close)
    const name = /^[^\s/]+/.exec(tag)?.[0] ?? ''
    const attrs = {}
    for (const m of tag.slice(name.length).matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[m[1]] = unescapeXml(m[2] ?? m[3])
    const node = { name: name.replace(/^.*:/, ''), attrs, children: [], text: '' }
    stack[stack.length - 1].children.push(node)
    if (!self) stack.push(node)
  }
  return root
}

const unescapeXml = (s) =>
  s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e] ?? all
  })

const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : [])
const kid = (n, name) => (n ? n.children.find((c) => c.name === name) : undefined)
function* walk(n) {
  for (const c of n.children) {
    yield c
    yield* walk(c)
  }
}
const find = (n, name) => {
  if (n) for (const c of walk(n)) if (c.name === name) return c
  return undefined
}
const words = (s) => {
  const t = s.trim()
  return t ? t.split(/\s+/) : []
}
const numbers = (n) => (n ? Float64Array.from(words(n.text), Number) : new Float64Array(0))
const ref = (s) => (s ?? '').replace(/^#/, '')

// 4×4 matrices, by rows as COLLADA writes them.
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const multiply = (a, b) => {
  const out = new Array(16).fill(0)
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) out[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c]
  return out
}
const isIdentity = (m, tol) => m.every((v, i) => Math.abs(v - IDENTITY[i]) < tol)
const determinant = (m) => m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8])

function rotation([x, y, z, degrees]) {
  const l = Math.hypot(x, y, z) || 1
  const a = (degrees * Math.PI) / 180
  const c = Math.cos(a), s = Math.sin(a), t = 1 - c
  x /= l
  y /= l
  z /= l
  return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, 0, t * x * y + s * z, t * y * y + c, t * y * z - s * x, 0, t * x * z - s * y, t * y * z + s * x, t * z * z + c, 0, 0, 0, 0, 1]
}

function nodeMatrix(node) {
  let m = IDENTITY
  for (const c of node.children) {
    if (c.name === 'matrix') m = multiply(m, [...numbers(c)])
    else if (c.name === 'translate') {
      const [x, y, z] = numbers(c)
      m = multiply(m, [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1])
    } else if (c.name === 'scale') {
      const [x, y, z] = numbers(c)
      m = multiply(m, [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1])
    } else if (c.name === 'rotate') m = multiply(m, rotation(numbers(c)))
  }
  return m
}

/** The file name a path or URL ends in. */
export function baseName(path) {
  let p = path.trim()
  try {
    p = decodeURIComponent(p)
  } catch {
    // A stray % is part of the name.
  }
  return p.split(/[\\/]/).pop()
}

/** What the file says of a material: its picture's file name, or its colour. */
function readMaterials(doc) {
  const byId = new Map()
  for (const n of walk(doc)) if (n.attrs.id !== undefined) byId.set(n.attrs.id, n)
  const imageName = (id) => {
    const img = byId.get(id)
    if (!img || img.name !== 'image') return null
    const from = find(img, 'init_from')
    const path = (from && (kid(from, 'ref')?.text ?? from.text).trim()) || ''
    return path ? baseName(path) : null
  }
  const out = new Map()
  for (const m of walk(doc)) {
    if (m.name !== 'material' || m.attrs.id === undefined) continue
    const effect = byId.get(ref(kid(m, 'instance_effect')?.attrs.url))
    let image = null
    let colour = [204, 204, 204]
    const diffuse = find(effect, 'diffuse')
    const texture = kid(diffuse, 'texture')
    if (texture) {
      // Texture → sampler → surface → image; some writers name the image at once.
      const params = new Map([...walk(effect)].filter((n) => n.name === 'newparam').map((n) => [n.attrs.sid, n]))
      let id = texture.attrs.texture
      const sampler = find(params.get(id), 'sampler2D')
      if (sampler) {
        const direct = kid(sampler, 'instance_image')
        if (direct) id = ref(direct.attrs.url)
        else {
          const surface = find(params.get(kid(sampler, 'source')?.text.trim()), 'surface')
          id = kid(surface, 'init_from')?.text.trim() ?? id
        }
      }
      image = imageName(id) ?? baseName(id)
    } else {
      const c = numbers(kid(diffuse, 'color'))
      if (c.length >= 3) colour = [c[0], c[1], c[2]].map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255))
    }
    out.set(m.attrs.id, { name: m.attrs.name ?? m.attrs.id, image, colour })
  }
  return { byId, materials: out }
}

/** A <source>'s numbers or names, and how many go to an element. */
function readSource(byId, id) {
  const s = byId.get(ref(id))
  if (!s) throw new Error(`The file names “${ref(id)}”, which it does not hold.`)
  const accessor = find(s, 'accessor')
  const stride = Number(accessor?.attrs.stride ?? 1)
  const names = kid(s, 'Name_array') ?? kid(s, 'IDREF_array')
  if (names) return { names: words(names.text), stride }
  return { data: numbers(kid(s, 'float_array')), stride }
}

const readInputs = (n) =>
  kids(n, 'input').map((i) => ({ semantic: i.attrs.semantic, source: i.attrs.source, offset: Number(i.attrs.offset ?? 0), set: Number(i.attrs.set ?? 0) }))

/** Read the file. Positions come Z up, in the file's own units; `parts` has
 *  one entry for each material a mesh wears. */
export function readDae(text) {
  const doc = parseXml(text)
  const collada = kid(doc, 'COLLADA')
  if (!collada) throw new Error('This is not a COLLADA (.dae) file.')
  const { byId, materials } = readMaterials(collada)
  const upAxis = find(kid(collada, 'asset'), 'up_axis')?.text.trim() ?? 'Y_UP'

  // Where every node stands, and which meshes it holds.
  const joints = new Map()
  const placed = []
  const visit = (node, parent, depth) => {
    if (depth > 200) throw new Error('The file’s nodes hold each other in a ring.')
    const world = multiply(parent, nodeMatrix(node))
    for (const key of [node.attrs.sid, node.attrs.id, node.attrs.name]) if (key !== undefined && !joints.has(key)) joints.set(key, world)
    for (const c of node.children) {
      if (c.name === 'node') visit(c, world, depth + 1)
      else if (c.name === 'instance_node') {
        const target = byId.get(ref(c.attrs.url))
        if (target) visit(target, world, depth + 1)
      } else if (c.name === 'instance_geometry' || c.name === 'instance_controller') placed.push({ node: c, world })
    }
  }
  const sceneUrl = ref(find(kid(collada, 'scene'), 'instance_visual_scene')?.attrs.url)
  const scene = byId.get(sceneUrl) ?? find(collada, 'visual_scene')
  if (scene) for (const n of kids(scene, 'node')) visit(n, IDENTITY, 0)
  // A file of meshes and no scene to place them.
  if (placed.length === 0) for (const g of walk(collada)) if (g.name === 'geometry') placed.push({ node: { attrs: { url: g.attrs.id }, children: [] }, world: IDENTITY })

  const list = []
  const listed = new Map()
  const materialIndex = (id, symbol) => {
    const key = id ?? symbol ?? ''
    if (!listed.has(key)) {
      const byName = [...materials.values()].find((m) => m.name === symbol)
      listed.set(key, list.push(materials.get(id) ?? materials.get(symbol) ?? byName ?? { name: symbol || 'No material', image: null, colour: [204, 204, 204] }) - 1)
    }
    return listed.get(key)
  }

  const parts = []
  for (const { node, world } of placed) {
    let target = byId.get(ref(node.attrs.url))
    let skin = null
    if (target?.name === 'controller') {
      skin = kid(target, 'skin')
      const morph = kid(target, 'morph')
      target = byId.get(ref((skin ?? morph)?.attrs.source))
      // A skin over a morph over a mesh.
      if (target?.name === 'controller') target = byId.get(ref(kid(target, 'morph')?.attrs.source))
    }
    const mesh = kid(target, 'mesh')
    if (!mesh) continue
    const bound = new Map([...walk(node)].filter((n) => n.name === 'instance_material').map((n) => [n.attrs.symbol, ref(n.attrs.target)]))
    const place = skin ? skinned(byId, joints, skin, world) : () => world
    const vertices = kid(mesh, 'vertices')
    const vertexInputs = readInputs(vertices)
    const position = readSource(byId, vertexInputs.find((i) => i.semantic === 'POSITION')?.source)

    const xyz = new Float64Array((position.data.length / position.stride) * 3)
    const mirrored = determinant(world) < 0 && !skin
    for (let v = 0; v * 3 < xyz.length; v++) {
      const m = place(v)
      const x = position.data[v * position.stride], y = position.data[v * position.stride + 1], z = position.data[v * position.stride + 2]
      const px = m[0] * x + m[1] * y + m[2] * z + m[3]
      const py = m[4] * x + m[5] * y + m[6] * z + m[7]
      const pz = m[8] * x + m[9] * y + m[10] * z + m[11]
      if (upAxis === 'Y_UP') xyz.set([px, -pz, py], v * 3)
      else if (upAxis === 'X_UP') xyz.set([-pz, py, px], v * 3)
      else xyz.set([px, py, pz], v * 3)
    }

    for (const prim of mesh.children) {
      if (!['triangles', 'polylist', 'polygons', 'tristrips', 'trifans'].includes(prim.name)) continue
      const inputs = readInputs(prim)
      const step = Math.max(...inputs.map((i) => i.offset)) + 1
      const vertexAt = inputs.find((i) => i.semantic === 'VERTEX')?.offset ?? 0
      const uvInput = inputs.filter((i) => i.semantic === 'TEXCOORD').sort((a, b) => a.set - b.set)[0] ?? vertexInputs.find((i) => i.semantic === 'TEXCOORD')
      const uvs = uvInput ? readSource(byId, uvInput.source) : null
      const uvAt = inputs.includes(uvInput) ? uvInput.offset : vertexAt
      const pos = []
      const uv = []
      const emit = (p, a, b, c) => {
        for (const corner of mirrored ? [a, c, b] : [a, b, c]) {
          const v = p[corner * step + vertexAt]
          pos.push(xyz[v * 3], xyz[v * 3 + 1], xyz[v * 3 + 2])
          if (uvs) {
            const t = p[corner * step + uvAt] * uvs.stride
            uv.push(uvs.data[t] ?? 0, uvs.data[t + 1] ?? 0)
          }
        }
      }
      const counts = prim.name === 'polylist' ? numbers(kid(prim, 'vcount')) : null
      for (const pn of [...kids(prim, 'p'), ...kids(prim, 'ph').map((h) => kid(h, 'p'))]) {
        const p = numbers(pn)
        const corners = p.length / step
        if (prim.name === 'triangles') for (let i = 0; i + 2 < corners; i += 3) emit(p, i, i + 1, i + 2)
        else if (prim.name === 'tristrips') for (let i = 0; i + 2 < corners; i++) emit(p, i, i + 1 + (i % 2), i + 2 - (i % 2))
        else if (counts) {
          let at = 0
          for (const n of counts) {
            for (let k = 1; k + 1 < n; k++) emit(p, at, at + k, at + k + 1)
            at += n
          }
        } else for (let i = 1; i + 1 < corners; i++) emit(p, 0, i, i + 1)
      }
      if (pos.length === 0) continue
      const symbol = prim.attrs.material
      parts.push({ material: materialIndex(bound.get(symbol), symbol), pos: Float32Array.from(pos), uv: uvs ? Float32Array.from(uv) : null })
    }
  }
  if (parts.length === 0) throw new Error('This file holds no surfaces.')
  return { parts, materials: list }
}

/** Each vertex's place in the skeleton's pose. */
function skinned(byId, joints, skin, world) {
  const bindShape = kid(skin, 'bind_shape_matrix') ? [...numbers(kid(skin, 'bind_shape_matrix'))] : IDENTITY
  const jointInputs = readInputs(kid(skin, 'joints'))
  const names = readSource(byId, jointInputs.find((i) => i.semantic === 'JOINT')?.source).names ?? []
  const inverse = readSource(byId, jointInputs.find((i) => i.semantic === 'INV_BIND_MATRIX')?.source).data
  const still = multiply(world, bindShape)
  const pose = names.map((n, i) => (joints.has(n) ? multiply(multiply(joints.get(n), [...inverse.slice(i * 16, i * 16 + 16)]), bindShape) : still))
  // Blender writes the skeleton's own turn into its node and leaves it out of
  // the bind pose, so in the rest pose the skin alone would lie on its side.
  if (pose.every((m) => isIdentity(m, 1e-3))) return () => world

  const vw = kid(skin, 'vertex_weights')
  const inputs = readInputs(vw)
  const step = Math.max(...inputs.map((i) => i.offset)) + 1
  const jointAt = inputs.find((i) => i.semantic === 'JOINT').offset
  const weightInput = inputs.find((i) => i.semantic === 'WEIGHT')
  const weights = readSource(byId, weightInput.source).data
  const counts = numbers(kid(vw, 'vcount'))
  const v = numbers(kid(vw, 'v'))
  const matrices = []
  let at = 0
  for (const n of counts) {
    const m = new Array(16).fill(0)
    let sum = 0
    for (let k = 0; k < n; k++, at += step) {
      const w = weights[v[at + weightInput.offset]]
      const j = v[at + jointAt]
      const from = j < 0 ? bindShape : pose[j]
      sum += w
      for (let e = 0; e < 16; e++) m[e] += w * from[e]
    }
    matrices.push(sum > 0 ? m.map((e) => e / sum) : still)
  }
  return (i) => matrices[i] ?? still
}
