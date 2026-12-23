// The 3D view: the model as it came, or the solid in its filament colours.
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'

export function makeView(host) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
  renderer.setPixelRatio(Math.min(2, devicePixelRatio))
  host.append(renderer.domElement)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 10000)
  camera.up.set(0, 0, 1)
  scene.add(new THREE.HemisphereLight(0xffffff, 0x777788, 2.2))
  const lamp = new THREE.DirectionalLight(0xffffff, 1.6)
  camera.add(lamp)
  lamp.position.set(1, 2, 1)
  scene.add(camera)
  const controls = new OrbitControls(camera, renderer.domElement)
  const draw = () => renderer.render(scene, camera)
  controls.addEventListener('change', draw)

  const before = new THREE.Group()
  const after = new THREE.Group()
  scene.add(before, after)
  let bed = null

  const empty = (group) => {
    group.traverse((o) => {
      o.geometry?.dispose()
      o.material?.map?.dispose()
      o.material?.dispose()
    })
    group.clear()
  }

  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = host
    if (!w || !h) return
    renderer.setSize(w, h)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    draw()
  }).observe(host)

  const paint = (attribute, labels, palette) => {
    const c = palette.map((p) => new THREE.Color().setRGB(p[0] / 255, p[1] / 255, p[2] / 255, THREE.SRGBColorSpace)).map((q) => [q.r * 255, q.g * 255, q.b * 255])
    const a = attribute.array
    for (let f = 0; f < labels.length; f++) for (let k = 0; k < 9; k++) a[f * 9 + k] = c[labels[f]][k % 3]
    attribute.needsUpdate = true
  }

  const mapsOf = (model, pictures) =>
    Promise.all(
        model.materials.map(async (m) => {
          if (!m.found) return null
          const map = new THREE.Texture(await createImageBitmap(pictures[m.image.toLowerCase()]))
          map.flipY = false
          map.colorSpace = THREE.SRGBColorSpace
          map.wrapS = map.wrapT = THREE.RepeatWrapping
          map.needsUpdate = true
          return map
        }),
      )

  return {
    async showModel(model, pictures) {
      const maps = await mapsOf(model, pictures)
      empty(before)
      empty(after)
      for (const p of model.parts) {
        const g = new THREE.BufferGeometry()
        g.setAttribute('position', new THREE.BufferAttribute(p.pos, 3))
        if (p.uv) g.setAttribute('uv', new THREE.BufferAttribute(p.uv, 2))
        if (p.tint) {
          const c = new THREE.Color()
          const lit = new Float32Array(p.tint.length)
          for (let i = 0; i < lit.length; i += 3) c.setRGB(p.tint[i] / 255, p.tint[i + 1] / 255, p.tint[i + 2] / 255, THREE.SRGBColorSpace).toArray(lit, i)
          g.setAttribute('color', new THREE.BufferAttribute(lit, 3))
        }
        g.computeVertexNormals()
        const map = p.uv ? maps[p.material] : null
        const colour = map ? 0xffffff : new THREE.Color().setRGB(...model.materials[p.material].colour.map((v) => v / 255), THREE.SRGBColorSpace)
        const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map, color: colour, vertexColors: !!p.tint, roughness: 0.85, side: THREE.DoubleSide }))
        mesh.userData.material = p.material
        before.add(mesh)
      }
      draw()
    },
    /** Other pictures on the same model. */
    async dress(model, pictures) {
      const maps = await mapsOf(model, pictures)
      for (const { material, userData } of before.children) {
        if (!material.map) continue
        material.map.dispose()
        material.map = maps[userData.material]
      }
      draw()
    },
    clear() {
      empty(before)
      empty(after)
      if (bed) scene.remove(bed)
      draw()
    },
    setUvs(uvs) {
      before.children.forEach((m, i) => {
        if (uvs[i]) m.geometry.setAttribute('uv', new THREE.BufferAttribute(uvs[i], 2))
      })
      draw()
    },
    /** Stand the model on the bed, `height` tall, turned; its size in mm. */
    place(turn, height, use) {
      before.children.forEach((m) => (m.visible = use[m.userData.material]))
      const m = new THREE.Matrix4().set(turn[0], turn[1], turn[2], 0, turn[3], turn[4], turn[5], 0, turn[6], turn[7], turn[8], 0, 0, 0, 0, 1)
      const box = new THREE.Box3()
      const v = new THREE.Vector3()
      for (const mesh of before.children) {
        if (!mesh.visible) continue
        const p = mesh.geometry.attributes.position
        for (let i = 0; i < p.count; i++) box.expandByPoint(v.fromBufferAttribute(p, i).applyMatrix4(m))
      }
      if (box.isEmpty()) return [0, 0, 0]
      const size = box.getSize(new THREE.Vector3())
      const s = size.z > 0 && height > 0 ? height / size.z : 1
      const middle = box.getCenter(new THREE.Vector3())
      before.matrixAutoUpdate = false
      before.matrix.copy(new THREE.Matrix4().makeScale(s, s, s).multiply(new THREE.Matrix4().makeTranslation(-middle.x, -middle.y, -box.min.z)).multiply(m))
      before.matrixWorldNeedsUpdate = true
      draw()
      return [size.x * s, size.y * s, size.z * s]
    },
    showSolid({ positions, indices, labels, palette }) {
      empty(after)
      const n = indices.length
      const xyz = new Float32Array(n * 3)
      for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) xyz[i * 3 + k] = positions[indices[i] * 3 + k]
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(xyz, 3))
      g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(n * 3), 3, true))
      paint(g.attributes.color, labels, palette)
      after.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, flatShading: true })))
      draw()
    },
    recolour(labels, palette) {
      if (!after.children[0]) return
      paint(after.children[0].geometry.attributes.color, labels, palette)
      draw()
    },
    dropSolid() {
      empty(after)
      draw()
    },
    show(which) {
      before.visible = which === 'model'
      after.visible = which === 'solid'
      draw()
    },
    /** Look at all of it, from the front and a little above. */
    frame(size) {
      const r = Math.hypot(...size) / 2
      const d = (r / Math.sin((camera.fov * Math.PI) / 360)) * (camera.aspect < 1 ? 1 / camera.aspect : 1) * 1.02
      controls.target.set(0, 0, size[2] / 2)
      camera.position.set(d * 0.5, -d * 0.8, size[2] / 2 + d * 0.33)
      camera.near = d / 100
      camera.far = d * 20
      camera.updateProjectionMatrix()
      if (bed) {
        scene.remove(bed)
        bed.geometry.dispose()
        bed.material.dispose()
      }
      const cells = Math.max(4, Math.ceil((Math.max(size[0], size[1]) * 1.3) / 20) * 2)
      bed = new THREE.GridHelper(cells * 10, cells, 0x8a93a3, 0x8a93a3)
      bed.material.transparent = true
      bed.material.opacity = 0.3
      bed.rotation.x = Math.PI / 2
      bed.position.z = -0.05
      scene.add(bed)
      controls.update()
      draw()
    },
  }
}
