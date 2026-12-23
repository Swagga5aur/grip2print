// The files handed over: a 3MF with a colour to each triangle, by the 3MF
// Consortium's materials extension, and a plain binary STL.

const escapeXml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const hex = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()

const TYPES =
  '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>\n'
const RELS =
  '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>\n'

function* modelXml({ positions, indices, labels, palette }, name) {
  yield '<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US"' +
    ' xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02">\n' +
    `<metadata name="Title">${escapeXml(name)}</metadata>\n<metadata name="Application">grip2print</metadata>\n<resources>\n<m:colorgroup id="1">\n`
  // Only the colours in use, so a slicer asks for no filament it won't need.
  const used = new Uint8Array(palette.length)
  for (const l of labels) used[l] = 1
  const entry = new Uint8Array(palette.length)
  let count = 0
  let text = ''
  palette.forEach((c, i) => {
    if (!used[i]) return
    entry[i] = count++
    text += `<m:color color="${hex(c)}FF"/>\n`
  })
  text += `</m:colorgroup>\n<object id="2" type="model" name="${escapeXml(name)}" pid="1" pindex="0">\n<mesh>\n<vertices>\n`
  const num = (v) => String(Math.round(v * 1e4) / 1e4)
  for (let i = 0; i < positions.length; i += 3) {
    text += `<vertex x="${num(positions[i])}" y="${num(positions[i + 1])}" z="${num(positions[i + 2])}"/>\n`
    if (text.length > 1 << 20) {
      yield text
      text = ''
    }
  }
  text += '</vertices>\n<triangles>\n'
  for (let f = 0; f < labels.length; f++) {
    const c = entry[labels[f]]
    text += `<triangle v1="${indices[f * 3]}" v2="${indices[f * 3 + 1]}" v3="${indices[f * 3 + 2]}" pid="1" p1="${c}"/>\n`
    if (text.length > 1 << 20) {
      yield text
      text = ''
    }
  }
  yield text + '</triangles>\n</mesh>\n</object>\n</resources>\n<build>\n<item objectid="2"/>\n</build>\n</model>\n'
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1
  return n
})

/** A zip of the files given, each as a run of texts, packed as they come. */
async function zip(files) {
  const encoder = new TextEncoder()
  const out = []
  const directory = []
  let offset = 0
  for (const [name, texts] of files) {
    const packer = new CompressionStream('deflate-raw')
    const packed = new Response(packer.readable).blob()
    const writer = packer.writable.getWriter()
    let crc = 0xffffffff
    let size = 0
    for (const t of texts) {
      if (!t) continue
      const bytes = encoder.encode(t)
      for (let i = 0; i < bytes.length; i++) crc = CRC[(crc ^ bytes[i]) & 255] ^ (crc >>> 8)
      size += bytes.length
      await writer.write(bytes)
    }
    await writer.close()
    const data = await packed
    const path = encoder.encode(name)
    const fields = (view, at) => {
      view.setUint16(at, 20, true) // version needed
      view.setUint16(at + 2, 0x0800, true) // names in UTF-8
      view.setUint16(at + 4, 8, true) // deflated
      view.setUint16(at + 8, 0x21, true) // 1 January 1980
      view.setUint32(at + 10, (crc ^ 0xffffffff) >>> 0, true)
      view.setUint32(at + 14, data.size, true)
      view.setUint32(at + 18, size, true)
      view.setUint16(at + 22, path.length, true)
    }
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    fields(local, 4)
    const central = new DataView(new ArrayBuffer(46))
    central.setUint32(0, 0x02014b50, true)
    central.setUint16(4, 20, true)
    fields(central, 6)
    central.setUint32(42, offset, true)
    directory.push(central.buffer, path)
    out.push(local.buffer, path, data)
    offset += 30 + path.length + data.size
  }
  const length = directory.reduce((n, d) => n + d.byteLength, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, files.length, true)
  end.setUint16(10, files.length, true)
  end.setUint32(12, length, true)
  end.setUint32(16, offset, true)
  return new Blob([...out, ...directory, end.buffer], { type: 'model/3mf' })
}

export const write3mf = (model, name) => zip([['[Content_Types].xml', [TYPES]], ['_rels/.rels', [RELS]], ['3D/3dmodel.model', modelXml(model, name)]])

export function writeStl({ positions, indices }) {
  const n = indices.length / 3
  const view = new DataView(new ArrayBuffer(84 + n * 50))
  view.setUint32(80, n, true)
  for (let f = 0; f < n; f++) {
    const p = [0, 1, 2].map((k) => indices[f * 3 + k] * 3)
    const e = (a, k) => positions[p[a] + k] - positions[p[0] + k]
    const normal = [e(1, 1) * e(2, 2) - e(1, 2) * e(2, 1), e(1, 2) * e(2, 0) - e(1, 0) * e(2, 2), e(1, 0) * e(2, 1) - e(1, 1) * e(2, 0)]
    const l = Math.hypot(...normal) || 1
    for (let k = 0; k < 3; k++) {
      view.setFloat32(84 + f * 50 + k * 4, normal[k] / l, true)
      for (let a = 0; a < 3; a++) view.setFloat32(84 + f * 50 + 12 + a * 12 + k * 4, positions[p[a] + k], true)
    }
  }
  return new Blob([view.buffer], { type: 'model/stl' })
}
