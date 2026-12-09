import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'

const python = join(process.cwd(), 'resources', 'runtime', 'python', 'python.exe')
const pptxHelper = join(
  process.cwd(),
  'resources',
  'skills',
  'pptx',
  'scripts',
  'office',
  'zip_ops.py'
)
const docxHelper = join(
  process.cwd(),
  'resources',
  'skills',
  'docx',
  'scripts',
  'office',
  'zip_ops.py'
)

const run = (script: string, args: string[]): string =>
  execFileSync(python, [script, ...args], { encoding: 'utf8', windowsHide: true })

/** 用标准库按目录内容打一个 zip，模拟真实 OOXML 包 */
const zipDir = (src: string, out: string): void => {
  execFileSync(
    python,
    [
      '-c',
      'import sys,zipfile,pathlib\nbase=pathlib.Path(sys.argv[1]);z=zipfile.ZipFile(sys.argv[2],"w")\nfor p in base.rglob("*"):\n    if p.is_file(): z.write(p,p.relative_to(base).as_posix())\nz.close()',
      src,
      out
    ],
    { windowsHide: true }
  )
}

describe.skipIf(!existsSync(python))('zip_ops.py（跨平台 OOXML 包操作）', () => {
  const dirs: string[] = []
  const tmp = (): string => {
    const d = mkdtempSync(join(tmpdir(), 'zipops-'))
    dirs.push(d)
    return d
  }

  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('unpack → 改文件 → pack 往返保留内容', () => {
    const root = tmp()
    const src = join(root, 'src')
    mkdirSync(join(src, 'ppt', 'slides'), { recursive: true })
    writeFileSync(join(src, 'ppt', 'slides', 'slide1.xml'), '<p:sld/>')
    const deck = join(root, 'deck.pptx')
    zipDir(src, deck)

    const unpacked = join(root, 'unpacked')
    run(pptxHelper, ['unpack', deck, unpacked])
    expect(readFileSync(join(unpacked, 'ppt', 'slides', 'slide1.xml'), 'utf8')).toBe('<p:sld/>')

    writeFileSync(join(unpacked, 'ppt', 'slides', 'slide1.xml'), '<p:sld><p:cSld/></p:sld>')
    const repacked = join(root, 'out.pptx')
    run(pptxHelper, ['pack', unpacked, repacked])

    const names = execFileSync(
      python,
      ['-c', 'import sys,zipfile;print("\\n".join(zipfile.ZipFile(sys.argv[1]).namelist()))', repacked],
      { encoding: 'utf8' }
    )
    expect(names).toContain('ppt/slides/slide1.xml')
    const content = execFileSync(
      python,
      [
        '-c',
        'import sys,zipfile;print(zipfile.ZipFile(sys.argv[1]).read("ppt/slides/slide1.xml").decode())',
        repacked
      ],
      { encoding: 'utf8' }
    )
    expect(content).toContain('p:cSld')
  })

  it('拒绝 ../ 越界条目（两份技能实现一致）', () => {
    const root = tmp()
    const evil = join(root, 'evil.zip')
    execFileSync(
      python,
      ['-c', 'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1],"w");z.writestr("../evil.txt","x");z.close()', evil],
      { windowsHide: true }
    )
    expect(() => run(docxHelper, ['unpack', evil, join(root, 'out')])).toThrow()
    expect(() => run(pptxHelper, ['unpack', evil, join(root, 'out2')])).toThrow()
  })

  it('search 按正则命中并带行号', () => {
    const root = tmp()
    const dump = join(root, 'dump.md')
    writeFileSync(dump, 'title\nlorem ipsum\nok\n')
    const out = run(docxHelper, ['search', 'lorem|TODO', dump])
    expect(out).toContain('dump.md:2:')
  })
})
