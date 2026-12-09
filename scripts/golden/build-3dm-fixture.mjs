// 生成黄金样例用的最小 .3dm：一个含 Z 轴顶点的四面体，用来验证 Rhino Z-up → GLB Y-up。
// 运行：node scripts/golden/build-3dm-fixture.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const OUT = join(process.cwd(), 'tests', 'golden', 'cases', 'model3dm-yup', 'input.3dm')

const mod = await import('rhino3dm')
const rhino = await (mod.default ?? mod)()

const doc = new rhino.File3dm()
const mesh = new rhino.Mesh()
mesh.vertices().add(0, 0, 0)
mesh.vertices().add(1, 0, 0)
mesh.vertices().add(0, 1, 0)
mesh.vertices().add(0, 0, 1)
mesh.faces().addTriFace(0, 1, 2)
mesh.faces().addTriFace(0, 2, 3)
doc.objects().addMesh(mesh, new rhino.ObjectAttributes())

const buf = Buffer.from(doc.toByteArray())
mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, buf)
console.log(`wrote ${OUT} (${buf.length} bytes)`)
