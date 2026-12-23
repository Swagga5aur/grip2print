// node --test
import test from 'node:test'
import assert from 'node:assert/strict'
import { inflateRawSync } from 'node:zlib'
import { readDae } from '../js/dae.js'
import { librariesOf, readObj } from '../js/obj.js'
import { pictureSets, wear } from '../js/sets.js'
import { makeSolid, neighbours, volumeOf } from '../js/solid.js'
import { assign, dropSpecks, findPalette, makeTexture, picturesFlipped, readColours } from '../js/colour.js'
import { write3mf, writeStl } from '../js/files.js'

const FACES = [[0, 2, 1, 3], [4, 5, 6, 7], [0, 1, 4, 5], [2, 6, 3, 7], [0, 4, 2, 6], [1, 3, 5, 7]]
/** A box as loose triangles; `skip` leaves faces out. */
function box(at, size, skip = []) {
  const p = (i) => [at[0] + (i & 1) * size[0], at[1] + ((i >> 1) & 1) * size[1], at[2] + (i >> 2) * size[2]]
  return FACES.flatMap(([a, b, c, d], f) => (skip.includes(f) ? [] : [a, b, c, c, b, d].flatMap(p)))
}
const solid = (soup, o = {}) => {
  const s = makeSolid(Float32Array.from(soup), { step: 0.25, wall: 0.8, ...o })
  return { ...s, ...neighbours(s.indices, s.positions.length / 3), volume: volumeOf(s.positions, s.indices) }
}
const near = (a, b, share) => assert.ok(Math.abs(a - b) <= share * Math.abs(b), `${a} is not near ${b}`)

test('a box comes out sealed and its own size', () => {
  const s = solid(box([0, 0, 0], [10, 10, 10]))
  assert.equal(s.bad, 0)
  near(s.volume, 1000, 0.02)
})

test('overlapping pieces become one', () => {
  const s = solid([...box([0, 0, 0], [10, 10, 10]), ...box([5, 3, 3], [10, 4, 4])])
  assert.equal(s.bad, 0)
  assert.equal(s.pieces, 2)
  assert.equal(s.loose, 0)
  near(s.volume, 1000 + 80, 0.02)
})

test('a piece with a face missing is closed', () => {
  const s = solid(box([0, 0, 0], [10, 10, 10], [1]))
  assert.equal(s.bad, 0)
  near(s.volume, 1000, 0.03)
})

test('a piece turned inside out counts as solid', () => {
  const b = box([5, 3, 3], [10, 4, 4])
  for (let t = 0; t < b.length; t += 9) b.splice(t + 3, 6, ...b.slice(t + 6, t + 9), ...b.slice(t + 3, t + 6))
  near(solid([...box([0, 0, 0], [10, 10, 10]), ...b]).volume, 1080, 0.02)
})

test('triangles facing every which way still make a solid', () => {
  const b = box([0, 0, 0], [10, 10, 10], [1])
  for (const t of [1, 4, 5, 8]) b.splice(t * 9 + 3, 6, ...b.slice(t * 9 + 6, t * 9 + 9), ...b.slice(t * 9 + 3, t * 9 + 6))
  const s = solid(b)
  assert.equal(s.bad, 0)
  near(s.volume, 1000, 0.03)
  assert.ok(s.turned.includes(1) && s.turned.includes(0))
})

test('a sheet with no inside is given a thickness', () => {
  const s = solid([0, 0, 0, 20, 0, 0, 20, 20, 0, 0, 0, 0, 20, 20, 0, 0, 20, 0])
  assert.equal(s.bad, 0)
  assert.equal(s.sheets, 2)
  near(s.volume, 20 * 20 * 0.8, 0.1)
})

test('an open bowl hung clear of the rest is filled, a cape is not', () => {
  const dome = (r, sweep, n = 24) => {
    const p = (i, j) => { const a = (i / n) * sweep, b = (j / n) * 2 * Math.PI; return [r * Math.sin(a) * Math.cos(b), r * Math.sin(a) * Math.sin(b), r * Math.cos(a)] }
    const out = []
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) out.push(...p(i, j), ...p(i + 1, j), ...p(i + 1, j + 1), ...(i ? [...p(i, j), ...p(i + 1, j + 1), ...p(i, j + 1)] : []))
    return out
  }
  const bowl = solid(dome(5, Math.PI / 2))
  assert.equal(bowl.bad, 0)
  near(bowl.volume, (2 / 3) * Math.PI * 125, 0.04)
  const shallow = solid(dome(12, Math.PI / 6))
  assert.equal(shallow.bad, 0)
  near(shallow.volume, 2 * Math.PI * 144 * (1 - Math.cos(Math.PI / 6)) * 0.8, 0.12)
})

test('a hollow inside is filled, a crumb goes, a loose part is counted', () => {
  const s = solid([...box([0, 0, 0], [10, 10, 10]), ...box([3, 3, 3], [4, 4, 4]), ...box([15, 0, 0], [3, 3, 3]), ...box([20, 0, 0], [0.6, 0.6, 0.6])])
  assert.equal(s.removed, 1)
  assert.equal(s.loose, 1)
  near(s.volume, 1027, 0.03)
})

test('parts that meet along an edge, or at a corner, still make a sound surface', () => {
  assert.equal(solid([...box([0, 0, 0], [5, 5, 5]), ...box([5, 5, 0], [5, 5, 5]), ...box([10, 10, 5], [5, 5, 5])]).bad, 0)
})

test('a tangle of slanted pieces is sealed', () => {
  let seed = 7
  const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const soup = []
  for (let i = 0; i < 60; i++) {
    const c = [r() * 20, r() * 20, r() * 20]
    const p = Array.from({ length: 4 }, () => c.map((v) => v + (r() - 0.5) * 12))
    for (const [a, b, d] of [[0, 1, 2], [0, 2, 3], [0, 3, 1], ...(i % 3 ? [[1, 3, 2]] : [])]) soup.push(...p[a], ...p[b], ...p[d])
  }
  assert.equal(solid(soup, { step: 0.4 }).bad, 0)
})

// --- Colours

const paint = (w, h, at) => {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set([...at(x / w, y / h), 255], (y * w + x) * 4)
  return makeTexture({ data, width: w, height: h })
}

test('colours land where the picture has them, and gather into the palette', () => {
  const tri = Float32Array.from(box([0, 0, 0], [10, 10, 10]))
  const uv = new Float32Array((tri.length / 3) * 2)
  for (let i = 0; i < tri.length / 3; i++) uv.set([0.1 + tri[i * 3] * 0.08, 0.5], i * 2)
  const texture = paint(64, 8, (x) => (x < 0.5 ? [200, 20, 20] : [20, 20, 200]))
  const s = solid(tri)
  const colours = readColours(s.positions, s.indices, { tri, uv, part: new Uint16Array(tri.length / 9), parts: [{ texture, colour: [0, 0, 0] }] }, s.step)
  const palette = findPalette(colours, 2)
  const labels = dropSpecks(assign(colours, palette), s.positions, s.indices, s.across, 1)
  const red = palette.findIndex((c) => c[0] > c[2])
  for (let f = 0; f < labels.length; f++) {
    const x = s.positions[s.indices[f * 3] * 3]
    if (Math.abs(x - 5) > 1) assert.equal(labels[f] === red, x < 5)
  }
})

test('specks go, patches large enough stay', () => {
  const s = solid(box([0, 0, 0], [10, 10, 10]))
  const labels = new Uint8Array(s.indices.length / 3)
  labels[100] = 1
  for (let f = 0; f < labels.length; f++) if (s.positions[s.indices[f * 3] * 3 + 2] > 9.9) labels[f] = 2
  const out = dropSpecks(labels, s.positions, s.indices, s.across, 2)
  assert.ok(!out.includes(1))
  assert.ok(out.includes(2))
})

test('pictures lying upside down are noticed, and those that do not are left', () => {
  // Strips side by side, each with a place of its own in the picture, whose
  // rows are coloured by the strip they belong to.
  const N = 40
  const make = (flip) => {
    const pos = [], uv = []
    for (let i = 0; i < N; i++) {
      const row = (i * 17) % N
      const v = (y) => (flip ? 1 - (row + y) / N : (row + y) / N)
      const c = [[i, 0], [i + 1, 0], [i + 1, 1], [i, 0], [i + 1, 1], [i, 1]]
      for (const [x, y] of c) {
        pos.push(x, y, 0)
        uv.push(y * 0.9, 1 - v(0.1 + 0.8 * (x - i)))
      }
    }
    return [{ material: 0, pos: Float32Array.from(pos), uv: Float32Array.from(uv) }]
  }
  // Along the rows every strip runs through the same colours; a picture read
  // upside down lands in another strip's row, whose colour is its own.
  const texture = paint(64, N * 8, (x, y) => {
    const row = Math.floor(y * N), i = Array.from({ length: N }, (_, k) => (k * 17) % N).indexOf(row), e = y * N - row
    return [Math.round(((i + e) / N) * 250), Math.round(128 + 120 * Math.sin((i + e) * 0.4)), Math.round(x * 100)]
  })
  assert.equal(picturesFlipped(make(false), [texture]), false)
  assert.equal(picturesFlipped(make(true), [texture]), true)
})

// --- Files

const DAE = `<?xml version="1.0"?>
<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
<asset><up_axis>Y_UP</up_axis></asset>
<library_images><image id="img"><init_from>file:///C:/rip/My%20Skin.png</init_from></image></library_images>
<library_effects><effect id="e"><profile_COMMON>
<newparam sid="s"><surface type="2D"><init_from>img</init_from></surface></newparam>
<newparam sid="t"><sampler2D><source>s</source></sampler2D></newparam>
<technique sid="common"><lambert><diffuse><texture texture="t" texcoord="uv"/></diffuse></lambert></technique></profile_COMMON></effect>
<effect id="e2"><profile_COMMON><technique sid="common"><lambert><diffuse><color>1 0 0.5 1</color></diffuse></lambert></technique></profile_COMMON></effect></library_effects>
<library_materials><material id="m" name="Skin"><instance_effect url="#e"/></material><material id="m2" name="Plain"><instance_effect url="#e2"/></material></library_materials>
<library_geometries><geometry id="g"><mesh>
<source id="p"><float_array count="12">0 0 0 1 0 0 1 1 0 0 1 0</float_array><technique_common><accessor source="#p-a" count="4" stride="3"/></technique_common></source>
<source id="u"><float_array count="8">0 0 1 0 1 1 0 1</float_array><technique_common><accessor source="#u-a" count="4" stride="2"/></technique_common></source>
<vertices id="v"><input semantic="POSITION" source="#p"/></vertices>
<polylist material="A" count="1"><input semantic="VERTEX" source="#v" offset="0"/><input semantic="TEXCOORD" source="#u" offset="1" set="0"/><vcount>4</vcount><p>0 0 1 1 2 2 3 3</p></polylist>
<triangles material="B" count="1"><input semantic="VERTEX" source="#v" offset="0"/><p>0 1 2</p></triangles>
</mesh></geometry></library_geometries>
<library_controllers><controller id="c"><skin source="#g">
<source id="j"><Name_array count="1">bone</Name_array></source>
<source id="ib"><float_array count="16">1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1</float_array></source>
<source id="w"><float_array count="1">1</float_array></source>
<joints><input semantic="JOINT" source="#j"/><input semantic="INV_BIND_MATRIX" source="#ib"/></joints>
<vertex_weights count="4"><input semantic="JOINT" source="#j" offset="0"/><input semantic="WEIGHT" source="#w" offset="1"/><vcount>1 1 1 1</vcount><v>0 0 0 0 0 0 0 0</v></vertex_weights>
</skin></controller></library_controllers>
<library_visual_scenes><visual_scene id="vs"><node id="n"><translate>5 0 0</translate>INSTANCE</node><node sid="bone"><translate>0 7 0</translate></node></visual_scene></library_visual_scenes>
<scene><instance_visual_scene url="#vs"/></scene></COLLADA>`
const BIND = '<bind_material><technique_common><instance_material symbol="A" target="#m"/><instance_material symbol="B" target="#m2"/></technique_common></bind_material>'

test('a dae is read: places, polygons, pictures and colours', () => {
  const { parts, materials } = readDae(DAE.replace('INSTANCE', `<instance_geometry url="#g">${BIND}</instance_geometry>`))
  assert.deepEqual(parts.map((p) => p.pos.length / 9), [2, 1])
  assert.equal(materials[parts[0].material].image, 'My Skin.png')
  assert.deepEqual(materials[parts[1].material].colour, [255, 0, 128])
  assert.deepEqual([...parts[0].pos.slice(6, 9)].map((v) => v + 0), [6, 0, 1]) // Y up turned to Z up
  assert.deepEqual([...parts[0].uv.slice(4, 6)], [1, 1])
})

test('a skeleton poses its skin', () => {
  const { parts } = readDae(DAE.replace('INSTANCE', `<instance_controller url="#c">${BIND}</instance_controller>`))
  assert.deepEqual([...parts[0].pos.slice(0, 3)].map((v) => v + 0), [0, 0, 7])
})

const OBJ = `# a comment
mtllib my skin.mtl
v 0 0 0 1 0.5 0
v 1 0 0 1 0.5 0
v 1 1 0 1 1 1
v 0 1 2 1 1 1
vt 0 0
vt 1 0
vt 1 1
usemtl Fur
f 1/1/1 2/2/1 3/3/1 4/1/1
usemtl Plain
f -4 -3 \\
-2
usemtl Fur
f 1//1 2//1 3//1
`

test('an obj is read: polygons, counting back, materials and point colours', () => {
  assert.deepEqual(librariesOf(OBJ), ['my skin.mtl'])
  const { parts, materials } = readObj(OBJ, ['newmtl Fur\nKd 0 0 0\nmap_Kd -bm 0.5 -s 1 1 1 tex\\\\my fur.png\n\nnewmtl Plain\n\tKd 1 0 0.5\n'])
  assert.deepEqual(parts.map((p) => p.pos.length / 9), [3, 1])
  assert.equal(materials[0].image, 'my fur.png')
  assert.deepEqual(materials[1].colour, [255, 0, 128])
  assert.equal(materials[1].image, null)
  assert.deepEqual([...parts[0].pos.slice(15, 18)].map((v) => v + 0), [0, -2, 1]) // Y up turned to Z up
  assert.deepEqual([...parts[0].uv.slice(2, 6)], [1, 0, 1, 1])
  assert.deepEqual([...parts[0].tint.slice(0, 3)], [255, 128, 0])
  assert.equal(parts[1].uv, null)
})

test('an obj without its library, or without colours, still opens', () => {
  const { parts, materials } = readObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n')
  assert.equal(parts[0].tint, null)
  assert.equal(materials[0].image, null)
  assert.throws(() => readObj('v 0 0 0\nf 1 2 3\n'), /point/)
  assert.throws(() => readObj('hello'), /no surfaces/)
})

test('a point colour tints what the picture gives', () => {
  const tri = Float32Array.from(box([0, 0, 0], [6, 6, 6]))
  const n = tri.length / 9
  const s = solid(tri)
  const tint = new Uint8Array(n * 9).fill(255)
  for (let i = 1; i < tint.length; i += 3) tint[i] = 128
  const c = readColours(s.positions, s.indices, { tri, uv: new Float32Array(n * 6), part: new Uint16Array(n), parts: [{ texture: null, colour: [200, 200, 100] }], tint, turned: s.turned }, s.step)
  assert.deepEqual([...c.slice(0, 3)], [200, 100, 100])
})

test('folders of the same pictures are sets, never mixed', () => {
  const at = (path, pixels) => ({ path, pixels })
  const names = ['Body.png', 'Eye.png']
  const shiny = pictureSets(
    [at('Rip/a_shiny/Body.png', 100), at('Rip/a_shiny/Eye.png', 50), at('Rip/images/Body.png', 100), at('Rip/images/Eye.png', 50), at('Rip/images/BodyNor.png', 900), at('Other/Body.png', 900)],
    names, 'Rip/model.dae', '<init_from>./images/Body.png</init_from>')
  assert.deepEqual(shiny.map((s) => s.label), ['images', 'a_shiny'])
  assert.deepEqual([...wear(shiny, shiny[1]).values()], ['Rip/a_shiny/Body.png', 'Rip/a_shiny/Eye.png'])
  // A sharper copy is taken first; what a set lacks comes from the other.
  const hd = pictureSets([at('Rip/Body.png', 64), at('Rip/Eye.png', 64), at('Rip/HD/Body.png', 256), at('Rip/HD/Eye.png', 256)], names, 'Rip/model.dae', 'Body.png')
  assert.deepEqual(hd.map((s) => s.label), ['HD, about 16 px', 'Beside the model, about 8 px'])
  const part = pictureSets([at('Rip/Body.png', 64), at('Rip/Eye.png', 64), at('Rip/alt/Body.png', 64)], names, 'Rip/model.dae', '')
  assert.deepEqual([...wear(part, part[1]).values()], ['Rip/alt/Body.png', 'Rip/Eye.png'])
  assert.deepEqual(pictureSets([], names, 'model.dae', ''), [])
})

test('something else is refused in words', () => assert.throws(() => readDae('<svg/>'), /COLLADA/))

test('the 3MF unpacks to every triangle with its colour', async () => {
  const s = solid(box([0, 0, 0], [4, 4, 4]))
  const labels = Uint8Array.from({ length: s.indices.length / 3 }, (_, i) => (i % 2) * 2)
  const bytes = Buffer.from(await (await write3mf({ ...s, labels, palette: [[255, 0, 0], [1, 2, 3], [0, 128, 255]] }, 'A & B')).arrayBuffer())
  let at = 0
  const files = {}
  while (bytes.readUInt32LE(at) === 0x04034b50) {
    const packed = bytes.readUInt32LE(at + 18), size = bytes.readUInt32LE(at + 22), nameLength = bytes.readUInt16LE(at + 26)
    const from = at + 30 + nameLength
    const data = inflateRawSync(bytes.subarray(from, from + packed))
    assert.equal(data.length, size)
    files[bytes.toString('utf8', at + 30, from)] = data.toString()
    at = from + packed
  }
  assert.equal(bytes.readUInt32LE(at), 0x02014b50)
  const model = files['3D/3dmodel.model']
  assert.equal(model.match(/<triangle /g).length, labels.length)
  assert.equal(model.match(/<vertex /g).length, s.positions.length / 3)
  assert.deepEqual(model.match(/#[0-9A-F]{8}/g), ['#FF0000FF', '#0080FFFF'])
  assert.match(model, /A &amp; B/)
  assert.equal(writeStl(s).size, 84 + 50 * labels.length)
})
