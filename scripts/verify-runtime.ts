import { createServer } from 'node:http'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { closeServer, makeTempRoot, mockProfile, sseChunk, startMockServer, startRuntime, TINY_PNG_BASE64 } from './test/harness'
import JSZip from 'jszip'
import { PNG } from 'pngjs'
import * as mammoth from 'mammoth'
import ExcelJS from 'exceljs'
import { DynamicStructuredTool } from '@langchain/core/tools'
import { z } from 'zod'
import type { ImageGenConfig, PptProposal, RuntimeInbound, RuntimeOutbound } from '../src/shared/protocol'
import { parsePptxDeck } from '../src/shared/pptParser'
import { applyPptOperationsToFile } from '../src/main/pptPatcher'
import { CadPreviewService } from '../src/main/cadService'
import { getComputePool } from '../src/main/computePool'
import { McpConnectorManager } from '../src/main/mcpManager'
import { ModelPreviewService } from '../src/main/modelService'
import { parseCcSwitchRow, parseCodexTomlConfig, testModelProfileConnection, visionProbeAnswerOk } from '../src/main/ccSwitchService'
import { LocalAppStore } from '../src/main/store'
import { resolveSafeRelativePath } from '../src/main/skillSyncService'
import { importPriceLibraryFile } from '../src/main/priceLibrary'
import {
  FEATURE_CATALOG,
  FEATURE_FORMS,
  composeFeatureSubmission,
  filterFeatures
} from '../src/renderer/src/features/taskForm/compose'
import {
  buildSystemMessage,
  degradeToolImageBlocks,
  offloadLargeToolOutput,
  splitToolImageBlocks
} from '../src/runtime/checkpoint'
import {
  DiagnosticRecorder,
  classifyError,
  clearLastError,
  diagnosticsDir,
  formatDiagnosticHint,
  sanitizeArgs
} from '../src/runtime/diagnostics'
import {
  isVisionCapableModel,
  profileGeneratesImages,
  profileSeesImages,
  resolveVisionProfile,
  subagentModelProfile
} from '../src/runtime/tools/imageTools'
import {
  listFileSnapshots,
  recordImageLineageSnapshot,
  restoreFileSnapshot
} from '../src/shared/fileSnapshots'
import { createLocalRegulationTools } from '../src/runtime/tools/regulationTool'
import { createDocumentTools } from '../src/runtime/tools/documentTool'
import { createSkillAuthoringTool } from '../src/runtime/tools/skillAuthoringTool'
import {
  applyMetaToProfile,
  applyProfilePatch,
  emptyProfile,
  loadProjectProfile,
  profileToMeta,
  saveProjectProfile,
  summarizeProfile
} from '../src/runtime/projectProfile'
import { createProjectSchemeTool } from '../src/runtime/tools/projectSchemeTool'
import { createPlanTools } from '../src/runtime/tools/planTools'
import { createSearchInspirationTool } from '../src/runtime/tools/inspirationTool'
import { createWebFetchTool } from '../src/runtime/tools/webFetchTool'
import { createWebSearchTool } from '../src/runtime/tools/webSearchTool'
import { ALL_BUILTIN_TOOL_NAMES, APPROVAL_GATED_TOOL_NAMES, TOOL_NAMES } from '../src/runtime/tools/toolNames'
import { scoreText, tokenizeQuery } from '../src/runtime/tools/textSearch'
import {
  buildModelingPresetDirective,
  discoverModelingPresets,
  matchModelingPreset
} from '../src/runtime/presets'
import {
  ROLE_TOOL_ALLOWLISTS,
  buildSubagentToolPool,
  selectToolsForSubagentRole
} from '../src/runtime/tools/asyncSubagents'
import { createImageTools } from '../src/runtime/tools/imageTools'
import { createVideoTools } from '../src/runtime/tools/videoTools'
import { createModelingTools } from '../src/runtime/tools/modelingTools'
import { createModelingGateTool } from '../src/runtime/tools/modelingGateTool'
import { createModelingPrecisionTools } from '../src/runtime/tools/modelingPrecisionTools'
import {
  checkSingleMcpServer,
  closeAllPooledMcpServers,
  connectMcpServers,
  createDeferredMcpTools,
  getMcpPoolStats,
  getMcpQuarantineSnapshot,
  resetMcpPoolIdleTtlMs,
  resetMcpQuarantine,
  setMcpPoolIdleTtlMs
} from '../src/runtime/tools/mcpBridge'
import { createWorkspaceTools } from '../src/runtime/tools/workspaceTools'
import { buildSupervisorSystemPrompt } from '../src/runtime/prompts'

async function verifyCadAnd3dServices(tempRoot: string, skillsRoot: string): Promise<void> {
  const cadService = new CadPreviewService(join(tempRoot, 'cad-cache'), skillsRoot)
  const sampleDwg = process.env.VERIFY_SAMPLE_DWG || join(tempRoot, 'sample-plan.dwg')

  if (existsSync(sampleDwg)) {
    const dwgRes = await cadService.prepare(sampleDwg)
    if (!dwgRes.ok || !dwgRes.entities || dwgRes.entities.length === 0) {
      throw new Error(`Real DWG parse failed: ${dwgRes.error}`)
    }
    console.log(
      `✅ [CAD Service] Real DWG converted & parsed: ${dwgRes.entityTotal} entities, ${dwgRes.layers?.length} layers`
    )
  } else {
    const testDxf = join(tempRoot, 'sample.dxf')
    writeFileSync(
      testDxf,
      [
        '0', 'SECTION', '2', 'ENTITIES',
        '0', 'LINE', '8', 'WALL', '10', '0', '20', '0', '11', '6000', '21', '0',
        '0', 'CIRCLE', '8', 'FURN', '10', '3000', '20', '2000', '40', '500',
        '0', 'ENDSEC', '0', 'EOF'
      ].join('\n'),
      'utf8'
    )
    const dxfRes = await cadService.prepare(testDxf)
    if (!dxfRes.ok || (dxfRes.entityTotal ?? 0) < 2) {
      throw new Error(`DXF parse failed: ${dxfRes.error}`)
    }
    console.log(`✅ [CAD Service] DXF parsed: ${dxfRes.entityTotal} entities`)
  }

  const modelService = new ModelPreviewService(join(tempRoot, 'model-cache'))
  const sampleObj = join(tempRoot, 'cube.obj')
  writeFileSync(
    sampleObj,
    ['v 0 0 0', 'v 1 0 0', 'v 1 1 0', 'v 0 1 0', 'f 1 2 3', 'f 1 3 4'].join('\n'),
    'utf8'
  )
  const modelRes = await modelService.prepare(sampleObj)
  if (!modelRes.ok || !modelRes.glbPath || modelRes.glbBase64 !== undefined) {
    throw new Error(`3D OBJ -> GLB conversion failed: ${modelRes.error ?? 'unexpected payload'}`)
  }
  const glbBytes = readFileSync(modelRes.glbPath)
  if (glbBytes.readUInt32LE(0) !== 0x46546c67) {
    throw new Error('Output is not valid GLB binary header!')
  }
  console.log(`✅ [3D Model Service] OBJ -> GLB converted (${glbBytes.byteLength} bytes, valid glTF magic)`)
}

async function verifyStandaloneMcpManager(tempRoot: string, resourcesRoot: string): Promise<void> {
  const mgr = new McpConnectorManager(join(tempRoot, 'userdata'), resourcesRoot)
  const list = await mgr.listConnectors()
  const names = new Set(list.map((c) => c.name))
  for (const expected of ['sketchup', 'multicad', 'blender', '3dsmax', 'photoshop', 'computer-use', 'rhino']) {
    if (!names.has(expected)) {
      throw new Error(`Standalone McpConnectorManager missing connector: ${expected}`)
    }
  }

  const cuaSpec = mgr.resolveServerSpec('computer-use')
  const cuaConnector = list.find((connector) => connector.name === 'computer-use')
  if (cuaSpec) {
    if (!cuaSpec.command.toLowerCase().endsWith('cua-driver.exe') || cuaSpec.args[0] !== 'mcp') {
      throw new Error(`Unexpected computer-use MCP spec: ${JSON.stringify(cuaSpec)}`)
    }
  } else if (!cuaConnector || cuaConnector.available || cuaConnector.enabled) {
    throw new Error('computer-use is missing its driver but was not reported unavailable')
  } else {
    console.warn('⚠️ [Standalone MCP] computer-use runtime driver is not present; connector is correctly unavailable')
  }

  const suSpec = mgr.resolveServerSpec('sketchup')
  const appData = process.env.APPDATA ?? ''
  const pythonCandidates = [
    join(resourcesRoot, 'runtime', 'python', 'python.exe'),
    join(appData, '@design-agent', 'agent-desktop', 'agent-runtime', 'python', 'python.exe'),
    join(appData, '@design-agent', 'agent-desktop', 'agent-runtime', 'runtime', 'python', 'python.exe')
  ]
  const expectedPython = pythonCandidates.find((candidate) => existsSync(candidate)) ?? 'python'
  if (
    !suSpec ||
    suSpec.command !== expectedPython ||
    !suSpec.args.includes('sketchup_mcp')
  ) {
    throw new Error(`SketchUp MCP did not resolve using the configured Python fallback: ${JSON.stringify(suSpec)}`)
  }
  console.log(
    `✅ [Standalone MCP] Discovered ${list.length} connectors; SketchUp resolver valid; computer-use ${cuaSpec ? 'driver resolved' : 'unavailable without runtime binary'}`
  )
}

async function verifyOfficeLibs(): Promise<void> {
  // Excel XLSX roundtrip + merged cell verification（exceljs 取代已停更的 xlsx）
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('清单一览')
  sheet.addRow(['茶室物料清单', null, '预算汇总'])
  sheet.addRow(['材料名称', '规格', '单价(元)'])
  sheet.addRow(['黑胡桃木饰面', '2440x1220x18', 680])
  sheet.mergeCells('A1:B1')
  const xlsxBuf = (await workbook.xlsx.writeBuffer()) as ArrayBuffer

  const readBack = new ExcelJS.Workbook()
  await readBack.xlsx.load(xlsxBuf)
  const sheetRead = readBack.getWorksheet('清单一览')
  if (!sheetRead) throw new Error('XLSX roundtrip failed')
  const merges = (sheetRead.model?.merges ?? []) as string[]
  if (
    sheetRead.rowCount !== 3 ||
    String(sheetRead.getCell('A3').value ?? '') !== '黑胡桃木饰面' ||
    merges.length === 0
  ) {
    throw new Error('XLSX roundtrip failed')
  }

  // PPTX JSZip slide XML extraction verification
  const zip = new JSZip()
  zip.file(
    'ppt/slides/slide1.xml',
    '<p:sld><p:cSld><p:spTree><p:sp><a:t>方案一：清雅茶室汇报</a:t></p:sp></p:spTree></p:cSld></p:sld>'
  )
  const pptxBytes = await zip.generateAsync({ type: 'uint8array' })
  const loadedZip = await JSZip.loadAsync(pptxBytes)
  const slideXml = await loadedZip.file('ppt/slides/slide1.xml')?.async('string')
  if (!slideXml || !slideXml.includes('方案一：清雅茶室汇报')) {
    throw new Error('PPTX JSZip slide XML readback failed')
  }

  // Mammoth export check
  if (typeof mammoth.convertToHtml !== 'function') {
    throw new Error('mammoth.convertToHtml missing')
  }
  console.log('✅ [Office Libs] exceljs + jszip + mammoth sanity checks passed')

  // DeferredToolFilter (mcp_tools + tool_search) check
  const fakeMcpTools = Array.from({ length: 18 }, (_, i) =>
    new DynamicStructuredTool({
      name: `blender__op_${i}`,
      description: `Blender operation ${i}`,
      schema: z.object({}),
      func: async () => 'ok'
    })
  )
  const activePool: DynamicStructuredTool[] = []
  const deferred = createDeferredMcpTools(fakeMcpTools, activePool)
  activePool.push(...deferred.initialTools)
  if (deferred.initialTools.length !== 2) {
    throw new Error(`Expected 2 deferred proxy tools, got ${deferred.initialTools.length}`)
  }
  await deferred.initialTools[1].invoke({ names: ['blender__op_3'] })
  if (!activePool.some((t) => t.name === 'blender__op_3')) {
    throw new Error('tool_search did not promote blender__op_3 into activePool')
  }
  console.log('✅ [Deferred MCP] mcp_tools + tool_search promotion passed')
}

async function verifyWorkspacePathBoundary(tempRoot: string): Promise<void> {
  // 文件工具只能访问工作区，明确附件仅授予单文件只读权限
  const boundaryRoot = join(tempRoot, 'workspace-boundary')
  const outsideFile = join(tempRoot, 'outside-secret.txt')
  mkdirSync(boundaryRoot, { recursive: true })
  writeFileSync(outsideFile, 'OUTSIDE_SECRET', 'utf8')
  const boundaryTools = createWorkspaceTools({
    rootDir: boundaryRoot,
    signal: new AbortController().signal,
    requireApproval: async () => {},
    recordToolData: () => {},
    onTodosChange: () => {}
  })
  const boundaryLs = boundaryTools.find((tool) => tool.name === 'ls')!
  const boundaryGlob = boundaryTools.find((tool) => tool.name === 'glob')!
  const boundaryGrep = boundaryTools.find((tool) => tool.name === 'grep')!
  const boundaryRead = boundaryTools.find((tool) => tool.name === 'read_file')!
  const boundaryWrite = boundaryTools.find((tool) => tool.name === 'write_file')!
  const boundaryEdit = boundaryTools.find((tool) => tool.name === 'edit_file')!
  for (const outsidePath of ['../outside-secret.txt', outsideFile]) {
    for (const [label, operation] of [
      ['ls', () => boundaryLs.invoke({ path: outsidePath })],
      ['glob', () => boundaryGlob.invoke({ pattern: '*', path: outsidePath })],
      ['grep', () => boundaryGrep.invoke({ pattern: 'OUTSIDE_SECRET', path: outsidePath })],
      ['read_file', () => boundaryRead.invoke({ file_path: outsidePath })],
      [
        'edit_file',
        () =>
          boundaryEdit.invoke({
            file_path: outsidePath,
            old_string: 'OUTSIDE_SECRET',
            new_string: 'OVERWRITTEN'
          })
      ]
    ] as const) {
      let blocked = false
      try {
        await operation()
      } catch {
        blocked = true
      }
      if (!blocked) throw new Error(`${label} escaped the workspace using ${outsidePath}`)
    }
  }
  let outsideWriteBlocked = false
  try {
    await boundaryWrite.invoke({ file_path: outsideFile, content: 'OVERWRITTEN' })
  } catch {
    outsideWriteBlocked = true
  }
  if (!outsideWriteBlocked || readFileSync(outsideFile, 'utf8') !== 'OUTSIDE_SECRET') {
    throw new Error('write_file escaped the workspace')
  }

  const externalLink = join(boundaryRoot, 'external-link.txt')
  try {
    symlinkSync(outsideFile, externalLink)
    let symlinkReadBlocked = false
    try {
      await boundaryRead.invoke({ file_path: 'external-link.txt' })
    } catch {
      symlinkReadBlocked = true
    }
    if (!symlinkReadBlocked) throw new Error('read_file followed a symlink outside the workspace')
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'EPERM' && code !== 'EACCES' && code !== 'ENOSYS') throw err
    console.log('⚠️ [Workspace Boundary] symlink test skipped: platform does not permit creating symlinks')
  } finally {
    rmSync(externalLink, { force: true })
  }

  const attachmentTools = createWorkspaceTools({
    rootDir: boundaryRoot,
    allowedReadPaths: [outsideFile],
    signal: new AbortController().signal,
    requireApproval: async () => {},
    recordToolData: () => {},
    onTodosChange: () => {}
  })
  const attachmentRead = attachmentTools.find((tool) => tool.name === 'read_file')!
  const attachmentGrep = attachmentTools.find((tool) => tool.name === 'grep')!
  const attachmentWrite = attachmentTools.find((tool) => tool.name === 'write_file')!
  const attachedText = await attachmentRead.invoke({ file_path: outsideFile })
  if (typeof attachedText !== 'string' || !attachedText.includes('OUTSIDE_SECRET')) {
    throw new Error('Explicitly attached file could not be read')
  }
  const attachedGrep = await attachmentGrep.invoke({ pattern: 'OUTSIDE_SECRET', path: outsideFile })
  if (typeof attachedGrep !== 'string' || !attachedGrep.includes('OUTSIDE_SECRET')) {
    throw new Error('Explicitly attached file could not be searched as a single read-only file')
  }
  let attachedWriteBlocked = false
  try {
    await attachmentWrite.invoke({ file_path: outsideFile, content: 'OVERWRITTEN' })
  } catch {
    attachedWriteBlocked = true
  }
  if (!attachedWriteBlocked) throw new Error('write_file modified an explicitly attached external file')

  const projectMemoryPath = join(tempRoot, 'managed-project-memory', 'memory.md')
  const memoryTools = createWorkspaceTools({
    rootDir: boundaryRoot,
    projectMemoryPath,
    signal: new AbortController().signal,
    requireApproval: async () => {},
    recordToolData: () => {},
    onTodosChange: () => {}
  })
  await memoryTools.find((tool) => tool.name === 'remember')!.invoke({ note: '安全记忆写入测试' })
  if (!readFileSync(projectMemoryPath, 'utf8').includes('安全记忆写入测试')) {
    throw new Error('remember could not write its runtime-designated project memory file')
  }
  console.log('✅ [Workspace Boundary] traversal/symlink escapes blocked; exact attachments are single-file read-only')
}

async function verifyLocalLibraryBoundary(tempRoot: string): Promise<void> {
  const store = new LocalAppStore(
    join(tempRoot, 'library-user-data'),
    join(tempRoot, 'library-projects-home'),
    join(tempRoot, 'library-resources')
  )
  const defaultRoot = store.getDefaultWorkspaceRoot()
  const siblingRoot = join(dirname(defaultRoot), 'unregistered-sibling')
  const projectRoot = join(tempRoot, 'registered-project')
  const libraryRoot = join(tempRoot, 'explicit-library')
  mkdirSync(siblingRoot, { recursive: true })
  mkdirSync(projectRoot, { recursive: true })
  mkdirSync(libraryRoot, { recursive: true })
  const defaultFile = join(defaultRoot, 'default-visible.md')
  const siblingFile = join(siblingRoot, 'sibling-secret.md')
  const projectFile = join(projectRoot, 'project-visible.md')
  const libraryFile = join(libraryRoot, 'library-visible.md')
  writeFileSync(defaultFile, 'default workspace', 'utf8')
  writeFileSync(siblingFile, 'unregistered sibling', 'utf8')
  writeFileSync(projectFile, 'registered project', 'utf8')
  writeFileSync(libraryFile, 'explicit library', 'utf8')
  store.createProject('Registered project', projectRoot)
  const task = store.createTask({ id: 'task-boundary-check' })
  const transcriptPath = store.getTranscriptPath(task.id)
  mkdirSync(dirname(transcriptPath), { recursive: true })
  writeFileSync(
    transcriptPath,
    JSON.stringify([
      {
        role: 'assistant',
        deliverables: [
          { path: defaultFile, title: 'Allowed deliverable', kind: 'doc' },
          { path: siblingFile, title: 'Unregistered sibling leak', kind: 'doc' }
        ]
      }
    ]),
    'utf8'
  )
  store.addLibraryFolder(libraryRoot)

  let traversalIdRejected = false
  try {
    store.getTranscriptPath('../outside-task')
  } catch {
    traversalIdRejected = true
  }
  let traversalProjectRejected = false
  try {
    store.readProjectMemory('../outside-project')
  } catch {
    traversalProjectRejected = true
  }
  if (!traversalIdRejected || !traversalProjectRejected) {
    throw new Error('Store accepted a traversal-like project/task identifier')
  }

  const paths = new Set(store.scanLocalLibrary().items.map((item) => item.path))
  for (const allowed of [defaultFile, projectFile, libraryFile]) {
    if (!paths.has(resolve(allowed))) throw new Error(`Authorized library path missing: ${allowed}`)
  }
  if (paths.has(resolve(siblingFile))) {
    throw new Error('Local library exposed an unregistered sibling directory')
  }
  console.log('✅ [Workspace Boundary] local library limited to default, registered, and explicitly added roots')
}

async function verifyHardeningChecks(tempRoot: string): Promise<void> {
  // 0. 路径穿越防护（resolveSafeRelativePath：技能同步与本地库共用）
  const corpusRoot = join(tempRoot, 'corpus-root')
  mkdirSync(corpusRoot, { recursive: true })
  for (const bad of ['../evil.json', 'C:/windows/evil.json', '/etc/evil.json']) {
    let blocked = false
    try {
      resolveSafeRelativePath(corpusRoot, bad)
    } catch {
      blocked = true
    }
    if (!blocked) throw new Error(`规范语料路径未被拦截：${bad}`)
  }

  // 1. DESIGN-AGENT.md 宪章防覆写保护
  const charterPath = join(tempRoot, 'DESIGN-AGENT.md')
  writeFileSync(charterPath, '# 项目宪章\n禁止修改层高限制\n', 'utf8')
  const tools = createWorkspaceTools({
    rootDir: tempRoot,
    signal: new AbortController().signal,
    requireApproval: async () => {},
    recordToolData: () => {},
    onTodosChange: () => {}
  })
  const writeTool = tools.find((t) => t.name === 'write_file')!
  const editTool = tools.find((t) => t.name === 'edit_file')!
  let writeBlocked = false
  let editBlocked = false
  try {
    await writeTool.invoke({ file_path: 'DESIGN-AGENT.md', content: 'hacked' })
  } catch (err) {
    writeBlocked = String(err).includes('DESIGN-AGENT.md')
  }
  try {
    await editTool.invoke({ file_path: 'DESIGN-AGENT.md', old_string: '禁止修改层高限制', new_string: '允许修改' })
  } catch (err) {
    editBlocked = String(err).includes('DESIGN-AGENT.md')
  }
  if (!writeBlocked || !editBlocked) {
    throw new Error(`DESIGN-AGENT.md protection failed: writeBlocked=${writeBlocked}, editBlocked=${editBlocked}`)
  }

  // 1a. 项目档案合并规则：rooms 按名合并、约束取并集、null 删除、decisions 去重
  let profile = applyProfilePatch(emptyProfile(), {
    name: '测试项目',
    rooms: [{ name: '客厅', area_m2: 25 }],
    constraints: ['不要大理石'],
    budget: { total: 300000 }
  })
  profile = applyProfilePatch(profile, {
    rooms: [{ name: '客厅', function: '会客' }, { name: '主卧', area_m2: 15.3 }],
    constraints: ['不要大理石', '保留原有窗户'],
    decisions: ['主材用木饰面', '主材用木饰面'],
    budget: null
  })
  const living = profile.rooms?.find((r) => r.name === '客厅')
  if (
    profile.rooms?.length !== 2 ||
    living?.area_m2 !== 25 ||
    living?.function !== '会客' ||
    profile.constraints?.length !== 2 ||
    profile.decisions?.length !== 1 ||
    profile.budget !== undefined ||
    !summarizeProfile(profile).includes('主卧 15.3㎡')
  ) {
    throw new Error(`project profile merge failed: ${JSON.stringify(profile)}`)
  }

  // 1b. 视觉能力判定：「能生图」与「能看图」不能混为一谈
  const visionCases: Array<[string, boolean]> = [
    ['deepseek-chat', false],
    ['deepseek-reasoner', false],
    ['qwen-plus', false],
    ['gpt-4o', true],
    ['claude-sonnet-5-5', true],
    ['qwen-vl-max', true],
    ['qwen2.5-vl-72b-instruct', true]
  ]
  for (const [name, want] of visionCases) {
    if (isVisionCapableModel(name) !== want) {
      throw new Error(`vision capability wrong for ${name}: got ${isVisionCapableModel(name)}, want ${want}`)
    }
  }
  const textOnly = { id: 'x', label: 'x', protocol: 'openai' as const, baseUrl: '', apiKey: 'k', model: 'deepseek-chat' }
  if (resolveVisionProfile({ modelProfile: textOnly }) !== null) {
    throw new Error('纯文本模型不应解析出视觉 profile（否则会注册一个注定失败的 review_image）')
  }
  const withVision = resolveVisionProfile({
    modelProfile: textOnly,
    visionConfig: { enabled: true, protocol: 'openai', baseUrl: '', apiKey: 'vk', model: 'qwen-vl-max' }
  })
  if (withVision?.model !== 'qwen-vl-max') {
    throw new Error(`独立视觉模型未生效：${JSON.stringify(withVision)}`)
  }
  const visionModel = { ...textOnly, model: 'gpt-4o' }
  if (resolveVisionProfile({ modelProfile: visionModel })?.model !== 'gpt-4o') {
    throw new Error('主模型支持视觉时应退回主模型')
  }
  // 子智能体换了模型时，不沿用主模型的看图设置：主模型能看图、子模型是纯文本，子智能体读图要走转述
  const mainSees = { ...textOnly, model: 'my-mm-main', supportsVision: true, subagentModel: 'deepseek-chat' }
  if (profileSeesImages(subagentModelProfile(mainSees))) {
    throw new Error('子智能体换成纯文本模型后不应被当作能看图')
  }
  if (!profileSeesImages(subagentModelProfile({ ...mainSees, subagentModel: 'my-mm-main' }))) {
    throw new Error('子智能体与主模型相同时应沿用主模型的看图设置')
  }
  // 看图测活的判定：拒答里顺带提到颜色、顺序颠倒、回答冗长都不算通过
  for (const [answer, want] of [
    ['红色，蓝色', true],
    ['red, blue', true],
    ['我无法查看图片，不能判断是红色还是蓝色', false],
    ['抱歉，我看不到图片', false],
    ['蓝色，红色', false],
    ['The images are rendered in blue', false]
  ] as const) {
    if (visionProbeAnswerOk(answer) !== want) throw new Error(`visionProbeAnswerOk(${answer}) 应为 ${want}`)
  }
  // 手动 / 实测的 supportsVision 优先于模型名猜测：自己加载的模型名不在名单里也能用
  const customVision = { ...textOnly, model: 'my-local-mm-7b', supportsVision: true }
  if (resolveVisionProfile({ modelProfile: customVision })?.model !== 'my-local-mm-7b') {
    throw new Error('supportsVision=true 的自定义模型应被当作能看图')
  }
  if (resolveVisionProfile({ modelProfile: { ...visionModel, supportsVision: false } }) !== null) {
    throw new Error('supportsVision=false 时即使模型名像视觉模型也不应启用')
  }
  // 子智能体换了模型时，主模型的 supportsVision 不能沿用
  if (profileSeesImages({ model: 'my-local-mm-7b', supportsVision: true }) !== true) {
    throw new Error('profileSeesImages 应优先采用显式 supportsVision')
  }
  const subProfile = subagentModelProfile({ ...visionModel, subagentModel: 'deepseek-chat' })
  if (subProfile.model !== 'deepseek-chat' || subProfile.supportsVision !== undefined) {
    throw new Error(`子智能体换了模型后应清除 supportsVision：${JSON.stringify(subProfile)}`)
  }
  if (subagentModelProfile(visionModel) !== visionModel) {
    throw new Error('没配 subagentModel 时不应改动 profile')
  }
  // 独立视觉模型被实测判否后不再使用，能看图的主模型重新接管
  const blindVisionCfg = { enabled: true, protocol: 'openai' as const, baseUrl: '', apiKey: 'vk', model: 'qwen-vl-max', supportsVision: false }
  if (resolveVisionProfile({ modelProfile: textOnly, visionConfig: blindVisionCfg }) !== null) {
    throw new Error('视觉模型实测不能看图时不应继续用它')
  }
  if (resolveVisionProfile({ modelProfile: visionModel, visionConfig: blindVisionCfg })?.model !== 'gpt-4o') {
    throw new Error('视觉模型被判否后应退回能看图的主模型')
  }
  // 生图能力同样支持显式开关
  if (!profileGeneratesImages({ model: 'my-local-image-model', supportsImageGen: true })) {
    throw new Error('supportsImageGen=true 的自定义模型应被当作能出图')
  }
  if (profileGeneratesImages({ model: 'gpt-image-1', supportsImageGen: false })) {
    throw new Error('supportsImageGen=false 时即使模型名像生图模型也不应启用')
  }
  if (!profileGeneratesImages({ model: 'flux-dev' }) || profileGeneratesImages({ model: 'deepseek-chat' })) {
    throw new Error('未设置 supportsImageGen 时应按模型名判断生图能力')
  }

  // 1b. 技能目录作为只读根：read_file 能读到工作区外的 SKILL.md，write_file 仍然被拦截
  const fakeSkillsRoot = mkdtempSync(join(tmpdir(), 'design-agent-skills-'))
  mkdirSync(join(fakeSkillsRoot, 'demo'), { recursive: true })
  const fakeSkillMd = join(fakeSkillsRoot, 'demo', 'SKILL.md')
  writeFileSync(fakeSkillMd, '---\nname: demo\ndescription: 只读技能测试\n---\n# Demo Skill\n', 'utf8')
  const skillTools = createWorkspaceTools({
    rootDir: tempRoot,
    readOnlyRoots: [fakeSkillsRoot],
    signal: new AbortController().signal,
    requireApproval: async () => {},
    recordToolData: () => {},
    onTodosChange: () => {}
  })
  const skillRead = await skillTools.find((t) => t.name === 'read_file')!.invoke({ file_path: fakeSkillMd })
  if (typeof skillRead !== 'string' || !skillRead.includes('Demo Skill')) {
    throw new Error(`read_file could not read SKILL.md under a read-only root: ${String(skillRead).slice(0, 200)}`)
  }
  let skillWriteBlocked = false
  try {
    await skillTools.find((t) => t.name === 'write_file')!.invoke({ file_path: fakeSkillMd, content: 'hacked' })
  } catch {
    skillWriteBlocked = true
  }
  if (!skillWriteBlocked || !readFileSync(fakeSkillMd, 'utf8').includes('Demo Skill')) {
    throw new Error('write_file must not modify files under read-only roots')
  }
  rmSync(fakeSkillsRoot, { recursive: true, force: true })

  // 1c. read_file 读图片：主模型看不了图时交给视觉模型转述
  const tinyPng = join(tempRoot, 'tiny.png')
  writeFileSync(
    tinyPng,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    )
  )
  const makeReadTool = (extra: {
    modelSeesImages?: boolean
    describeImage?: (imagePath: string) => Promise<string>
  }) =>
    createWorkspaceTools({
      rootDir: tempRoot,
      signal: new AbortController().signal,
      requireApproval: async () => {},
      recordToolData: () => {},
      onTodosChange: () => {},
      ...extra
    }).find((t) => t.name === 'read_file')!

  const described = await makeReadTool({
    describeImage: async () => '一张 1x1 的测试图。'
  }).invoke({ file_path: tinyPng })
  if (
    typeof described !== 'string' ||
    !described.includes('视觉模型转述') ||
    !described.includes('一张 1x1 的测试图。')
  ) {
    throw new Error(`read_file 未走视觉转述：${String(described).slice(0, 200)}`)
  }

  const blind = await makeReadTool({ modelSeesImages: false }).invoke({ file_path: tinyPng })
  if (typeof blind !== 'string' || !blind.includes('不支持看图')) {
    throw new Error(`read_file 无视觉能力时应返回文字提示：${String(blind).slice(0, 200)}`)
  }

  const inline = await makeReadTool({}).invoke({ file_path: tinyPng })
  if (
    !Array.isArray(inline) ||
    !(inline as Array<{ type?: string }>).some((part) => part?.type === 'image_url')
  ) {
    throw new Error('主模型能看图时 read_file 仍应返回 image_url 内容块')
  }

  const describeFailed = await makeReadTool({
    describeImage: async () => {
      throw new Error('视觉模型 401')
    }
  }).invoke({ file_path: tinyPng })
  if (typeof describeFailed !== 'string' || !describeFailed.includes('视觉模型 401')) {
    throw new Error(`视觉转述失败应如实返回原因：${String(describeFailed).slice(0, 200)}`)
  }

  // 1d. 工具结果里的图片：接口不收图时摘出来补发，收图时原样保留
  const imgBlock = { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }
  const split = splitToolImageBlocks([{ type: 'text', text: '已读取图片' }, imgBlock])
  if (
    split.images.length !== 1 ||
    !Array.isArray(split.content) ||
    (split.content as Array<{ type?: string }>).some((p) => p?.type === 'image_url')
  ) {
    throw new Error('splitToolImageBlocks 未把图片从工具结果里摘出')
  }
  if (!JSON.stringify(split.content).includes('图片见紧随其后的消息')) {
    throw new Error('splitToolImageBlocks 缺少图片占位说明')
  }
  const passthrough = splitToolImageBlocks('纯文本结果')
  if (passthrough.images.length !== 0 || passthrough.content !== '纯文本结果') {
    throw new Error('splitToolImageBlocks 不应改动非数组结果')
  }
  if (
    !JSON.stringify(degradeToolImageBlocks([{ type: 'text', text: 'x' }, imgBlock], false)).includes(
      '不支持在工具结果中返回图片'
    )
  ) {
    throw new Error('degradeToolImageBlocks 未降级图片块')
  }
  const kept = degradeToolImageBlocks([imgBlock], true)
  if (!Array.isArray(kept) || (kept as Array<{ type?: string }>)[0]?.type !== 'image_url') {
    throw new Error('degradeToolImageBlocks 在接口支持图片时不应改动内容')
  }

  await verifyWorkspacePathBoundary(tempRoot)

  // 2. 大工具结果自动外置 (.design-agent/tool-results/)
  const hugeOutput = 'A'.repeat(24000)
  const offloaded = offloadLargeToolOutput({
    rootDir: tempRoot,
    toolCallId: 'tc_huge_1',
    toolName: 'glob',
    output: hugeOutput
  })
  if (typeof offloaded !== 'string' || offloaded.length >= 6000 || !offloaded.includes('.design-agent/tool-results/')) {
    throw new Error('offloadLargeToolOutput did not compact huge tool output!')
  }
  const savedOffloadFile = join(tempRoot, '.design-agent', 'tool-results', 'glob_tc_huge_1.txt')
  if (!existsSync(savedOffloadFile) || readFileSync(savedOffloadFile, 'utf8').length !== 24000) {
    throw new Error('Offloaded tool result file missing or truncated!')
  }

  // 3. Anthropic cache_control 系统提示构造
  const cachedSys = buildSystemMessage('设计系统规范提示词', true)
  const blocks = cachedSys.content as unknown as Array<{ type?: string; cache_control?: { type?: string } }>
  if (!Array.isArray(blocks) || blocks[0]?.cache_control?.type !== 'ephemeral') {
    throw new Error('Anthropic prompt cache block missing cache_control=ephemeral!')
  }

  // 4. MCP hostState 结构化归因
  const mcpBundle = await connectMcpServers(
    [
      {
        name: 'blender',
        label: 'Blender',
        description: 'Blender 3D',
        command: 'nonexistent_blender_exe_xyz',
        args: [],
        hostState: {
          state: 'host-not-running',
          hostRunning: false,
          pluginInstalled: true,
          reason: 'Blender 宿主软件尚未启动'
        }
      }
    ],
    async () => {}
  )
  const statusBlock = mcpBundle.serverPrompts.join('\n')
  if (
    mcpBundle.failedServers.length !== 1 ||
    mcpBundle.failedServers[0].hostState?.state !== 'host-not-running' ||
    !statusBlock.includes('[hostState=host-not-running]')
  ) {
    throw new Error(`MCP hostState attribution failed: ${statusBlock}`)
  }
  await mcpBundle.closeAll()

  // 5. 子智能体角色工具裁剪 (research 只读 / modeler 允许 MCP)
  const fakeMcp = new DynamicStructuredTool({
    name: 'blender__add_cube',
    description: 'Add cube',
    schema: z.object({}),
    func: async () => 'ok'
  })
  const pool = [...tools, fakeMcp]
  const researchScoped = selectToolsForSubagentRole('research', pool)
  if (
    researchScoped.tools.some((t) => ['write_file', 'edit_file', 'execute', 'blender__add_cube'].includes(t.name)) ||
    !researchScoped.tools.some((t) => t.name === 'read_file')
  ) {
    throw new Error(`research subagent scoping failed: ${researchScoped.tools.map((t) => t.name).join(',')}`)
  }
  // 5b. 白名单里的工具名必须对应真实注册的工具（曾误写为 search_regulations）
  const fakeRegTool = new DynamicStructuredTool({
    name: 'retrieve_regulation_chunks',
    description: 'regulation',
    schema: z.object({}),
    func: async () => 'ok'
  })
  if (!selectToolsForSubagentRole('research', [...pool, fakeRegTool]).tools.some((t) => t.name === 'retrieve_regulation_chunks')) {
    throw new Error('research subagent cannot use retrieve_regulation_chunks')
  }
  const modelerScoped = selectToolsForSubagentRole('modeler', pool)
  if (!modelerScoped.tools.some((t) => t.name === 'blender__add_cube')) {
    throw new Error('modeler subagent scoping dropped MCP tool!')
  }

  // 6. Codex TOML 解析 & Anthropic Base URL 末尾 /v1 自动规整 + testModelProfileConnection
  const parsedCodex = parseCodexTomlConfig(`
model = "gemini-4-hydrogen"
model_provider = "custom"
[model_providers.custom]
name = "custom"
base_url = "http://127.0.0.1:15721/v1"
wire_api = "responses"
experimental_bearer_token = "sk-test-token"
`)
  if (
    parsedCodex.model !== 'gemini-4-hydrogen' ||
    parsedCodex.baseUrl !== 'http://127.0.0.1:15721/v1' ||
    parsedCodex.wireApi !== 'responses' ||
    parsedCodex.bearerToken !== 'sk-test-token'
  ) {
    throw new Error(`parseCodexTomlConfig mismatch: ${JSON.stringify(parsedCodex)}`)
  }

  let antPathSeen = ''
  const antServer = createServer((req, res) => {
    antPathSeen = req.url || ''
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      if (antPathSeen !== '/v1/messages') {
        res.statusCode = 404
        res.end('wrong path ' + antPathSeen)
        return
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      const ev = (name: string, data: unknown): string => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`
      res.write(
        ev('message_start', {
          type: 'message_start',
          message: {
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            model: 'claude-sonnet-4-5',
            content: [],
            usage: { input_tokens: 10, output_tokens: 1 }
          }
        })
      )
      res.write(ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }))
      res.write(ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } }))
      res.write(ev('content_block_stop', { type: 'content_block_stop', index: 0 }))
      res.write(ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } }))
      res.write(ev('message_stop', { type: 'message_stop' }))
      res.end()
    })
  })
  await new Promise<void>((r) => antServer.listen(0, '127.0.0.1', () => r()))
  const antPort = (antServer.address() as { port: number }).port
  const antProbe = await testModelProfileConnection({
    id: 'ant_test',
    label: 'Anthropic Relay',
    protocol: 'anthropic',
    // 故意在 Anthropic URL 末尾带上 /v1 验证自动去重不拼出 /v1/v1/messages
    baseUrl: `http://127.0.0.1:${antPort}/v1`,
    apiKey: 'sk-ant-mock',
    model: 'claude-sonnet-4-5',
    supportsThinking: false
  })
  closeServer(antServer)
  if (!antProbe.ok || antPathSeen !== '/v1/messages') {
    throw new Error(`Anthropic /v1 normalization probe failed: ${JSON.stringify(antProbe)} path=${antPathSeen}`)
  }

  // 6b. OpenAI/Codex 无 /v1 前缀且 wire_api=responses 遇 404 时自动探测 /v1/chat/completions
  const oaiAdaptServer = createServer((req, res) => {
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      res.write(
        sseChunk({
          id: 'chatcmpl_adapt',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }]
        })
      )
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    res.statusCode = 404
    res.end('404 page not found')
  })
  await new Promise<void>((r) => oaiAdaptServer.listen(0, '127.0.0.1', () => r()))
  const oaiAdaptPort = (oaiAdaptServer.address() as { port: number }).port
  const oaiAdaptProbe = await testModelProfileConnection({
    id: 'oai_adapt',
    label: 'Codex Gemini NoV1',
    protocol: 'openai',
    baseUrl: `http://127.0.0.1:${oaiAdaptPort}`,
    apiKey: 'sk-adapt-mock',
    model: 'gemini-4-hydrogen',
    useResponsesApi: true,
    supportsThinking: false
  })
  closeServer(oaiAdaptServer)
  if (
    !oaiAdaptProbe.ok ||
    oaiAdaptProbe.resolvedBaseUrl !== `http://127.0.0.1:${oaiAdaptPort}/v1` ||
    oaiAdaptProbe.resolvedUseResponsesApi !== false
  ) {
    throw new Error(`OpenAI 404 endpoint adaptation failed: ${JSON.stringify(oaiAdaptProbe)}`)
  }

  // 6c. 验证 Anthropic 严格区分 Bearer vs x-api-key 时，testModelProfileConnection 自动探测适配
  let anthAuthMode: 'bearer-only' | 'x-api-key-only' = 'x-api-key-only'
  const anthAuthServer = createServer((req, res) => {
    const hasBearer = /^Bearer\s+sk-anth-test$/i.test(String(req.headers.authorization || ''))
    const hasXApiKey = req.headers['x-api-key'] === 'sk-anth-test'
    const ok =
      anthAuthMode === 'x-api-key-only' ? hasXApiKey && !hasBearer : hasBearer && !hasXApiKey
    if (!ok) {
      res.statusCode = 401
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: { type: 'authentication_error', message: 'Invalid auth header' } }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_auth_ok","type":"message","role":"assistant","model":"claude-sonnet-4-5","content":[],"usage":{"input_tokens":8,"output_tokens":0}}}\n\n'
    )
    res.write(
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n'
    )
    res.write(
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"OK"}}\n\n'
    )
    res.write('event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n')
    res.write(
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":2}}\n\n'
    )
    res.write('event: message_stop\ndata: {"type":"message_stop"}\n\n')
    res.end()
  })
  await new Promise<void>((r) => anthAuthServer.listen(0, '127.0.0.1', () => r()))
  const anthPort = (anthAuthServer.address() as { port: number }).port
  const xKeyProbe = await testModelProfileConnection({
    id: 'anth_xkey',
    label: 'Anthropic Strict X-API-KEY',
    protocol: 'anthropic',
    authStyle: 'bearer',
    baseUrl: `http://127.0.0.1:${anthPort}`,
    apiKey: 'sk-anth-test',
    model: 'claude-sonnet-4-5',
    supportsThinking: false
  })
  anthAuthMode = 'bearer-only'
  const bearerProbe = await testModelProfileConnection({
    id: 'anth_bearer',
    label: 'Anthropic Strict Bearer',
    protocol: 'anthropic',
    authStyle: 'x-api-key',
    baseUrl: `http://127.0.0.1:${anthPort}`,
    apiKey: 'sk-anth-test',
    model: 'claude-sonnet-4-5',
    supportsThinking: false
  })
  closeServer(anthAuthServer)
  if (
    !xKeyProbe.ok ||
    xKeyProbe.resolvedAuthStyle !== 'x-api-key' ||
    !bearerProbe.ok ||
    bearerProbe.resolvedAuthStyle !== 'bearer'
  ) {
    throw new Error(
      `Anthropic authStyle auto-adaptation failed: xKey=${JSON.stringify(xKeyProbe)}, bearer=${JSON.stringify(bearerProbe)}`
    )
  }

  // 7. 统一使用主模型渠道直接出图（无需单独 imageGen 配置）+ Gemini/Banana 模型优先走 chat/completions + 不支持生图时诚实报错
  let imgMode: 'chat_ok' | 'unsupported' = 'chat_ok'
  let imgApiCalls = 0
  let chatImgCalls = 0
  const imgTestServer = createServer((req, res) => {
    if (req.url?.endsWith('/images/generations')) {
      imgApiCalls += 1
      res.statusCode = 404
      res.end('not supported on this model')
      return
    }
    if (req.url?.endsWith('/chat/completions')) {
      chatImgCalls += 1
      res.writeHead(200, { 'Content-Type': 'application/json' })
      if (imgMode === 'chat_ok') {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: `![render](data:image/png;base64,${TINY_PNG_BASE64})`
                }
              }
            ]
          })
        )
      } else {
        res.end(
          JSON.stringify({
            choices: [{ message: { content: '我是一个纯文本模型，没有生成图像的能力。' } }]
          })
        )
      }
      return
    }
    res.statusCode = 404
    res.end()
  })
  await new Promise<void>((r) => imgTestServer.listen(0, '127.0.0.1', () => r()))
  const imgPort = (imgTestServer.address() as { port: number }).port
  // 7. 纯文本模型默认不挂载生图工具（避免兜圈）+ 独立 imageGenConfig / 生图多模态模型挂载验证
  const textOnlyImgTools = createImageTools({
    rootDir: tempRoot,
    modelProfile: {
      id: 'ds_text',
      label: 'DeepSeek Text',
      protocol: 'openai',
      baseUrl: `http://127.0.0.1:${imgPort}/v1`,
      apiKey: 'sk-ds',
      model: 'deepseek-v4.1-flash'
    },
    signal: new AbortController().signal,
    requireApproval: async () => {},
    waitForImageEdit: async () => ({ action: 'cancel' }),
    recordToolData: () => {}
  })
  if (
    textOnlyImgTools.some((t) => t.name === 'generate_image' || t.name === 'edit_image_with_ref')
  ) {
    throw new Error('Pure text model (deepseek-v4.1-flash) should NOT mount generate_image without imageGenConfig!')
  }

  const withDedicatedApiTools = createImageTools({
    rootDir: tempRoot,
    modelProfile: {
      id: 'ds_text',
      label: 'DeepSeek Text',
      protocol: 'openai',
      baseUrl: `http://127.0.0.1:${imgPort}/v1`,
      apiKey: 'sk-ds',
      model: 'deepseek-v4.1-flash'
    },
    imageGenConfig: {
      enabled: true,
      baseUrl: `http://127.0.0.1:${imgPort}/v1`,
      apiKey: 'sk-dedicated-img',
      model: 'Kwai-Kolors/Kolors',
      defaultSize: '1024x1024'
    },
    signal: new AbortController().signal,
    requireApproval: async () => {},
    waitForImageEdit: async () => ({ action: 'cancel' }),
    recordToolData: () => {}
  })
  if (
    !withDedicatedApiTools.some((t) => t.name === 'generate_image') ||
    !withDedicatedApiTools.some((t) => t.name === 'edit_image_with_ref')
  ) {
    throw new Error('Dedicated imageGenConfig should mount generate_image & edit_image_with_ref for DeepSeek!')
  }

  const unifiedImgTools = createImageTools({
    rootDir: tempRoot,
    modelProfile: {
      id: 'unified',
      label: 'Unified Relay',
      protocol: 'openai',
      baseUrl: `http://127.0.0.1:${imgPort}/v1`,
      apiKey: 'sk-unified',
      model: 'gemini-2.5-flash-image'
    },
    signal: new AbortController().signal,
    requireApproval: async () => {},
    waitForImageEdit: async () => ({ action: 'cancel' }),
    recordToolData: () => {}
  })
  const genTool = unifiedImgTools.find((t) => t.name === 'generate_image')
  if (!genTool || !unifiedImgTools.some((t) => t.name === 'edit_image_with_ref')) {
    throw new Error('Unified image tools were NOT mounted without separate imageGenConfig!')
  }
  const genOut = await genTool.invoke({ prompt: '现代建筑白天俯视效果图', image_name: 'unified_day' })
  if (!String(genOut).includes('unified_day.png') || !existsSync(join(tempRoot, 'renders', 'unified_day.png'))) {
    throw new Error(`Chat fallback image generation failed: ${genOut}`)
  }
  if (chatImgCalls !== 1 || imgApiCalls !== 0) {
    throw new Error(`Gemini/Banana image model should prioritize /chat/completions first without hitting /images/generations, got chat=${chatImgCalls}, img=${imgApiCalls}`)
  }
  imgMode = 'unsupported'
  let unsupportedErr = ''
  try {
    await genTool.invoke({ prompt: '夜景效果图', image_name: 'should_fail' })
  } catch (err) {
    unsupportedErr = String(err)
  }
  closeServer(imgTestServer)
  if (!unsupportedErr.includes('不支持生图')) {
    throw new Error(`Unsupported model should report honest error, got: ${unsupportedErr}`)
  }

  // 7. 验证启动时不预置空白内置模型模板，且旧库中的空白模板会被自动清理
  const savedEnvs = {
    DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
    DASHSCOPE_API_KEY: process.env.DASHSCOPE_API_KEY,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY
  }
  delete process.env.DEEPSEEK_API_KEY
  delete process.env.DASHSCOPE_API_KEY
  delete process.env.OPENAI_API_KEY
  delete process.env.ANTHROPIC_API_KEY
  try {
    const storeUserData = join(tempRoot, 'store-verify')
    const storeProjHome = join(tempRoot, 'store-projects')
    const storeResDir = join(tempRoot, 'store-res')
    const appStore = new LocalAppStore(storeUserData, storeProjHome, storeResDir)
    const freshSettings = appStore.getModelSettings()
    if (freshSettings.profiles.length !== 0 || freshSettings.activeProfileId !== '') {
      throw new Error(
        `Fresh store without env keys should have 0 profiles, got: ${JSON.stringify(freshSettings)}`
      )
    }

    // 模拟旧版本遗留：4 个未填 Key 模板 + 1 个已导入渠道 wbzz
    writeFileSync(
      join(storeUserData, 'model-settings.json'),
      JSON.stringify({
        activeProfileId: 'deepseek-default',
        imageGen: freshSettings.imageGen,
        regulation: freshSettings.regulation,
        webSearch: freshSettings.webSearch,
        profiles: [
          {
            id: 'deepseek-default',
            label: 'DeepSeek (OpenAI 兼容)',
            protocol: 'openai',
            baseUrl: 'https://api.deepseek.com/v1',
            apiKey: '',
            model: 'deepseek-chat'
          },
          {
            id: 'dashscope-qwen',
            label: '通义千问 DashScope',
            protocol: 'openai',
            baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
            apiKey: '',
            model: 'qwen-plus'
          },
          {
            id: 'openai-compatible',
            label: 'OpenAI / 自定义中转站',
            protocol: 'openai',
            baseUrl: 'https://api.openai.com/v1',
            apiKey: '',
            model: 'gpt-4o'
          },
          {
            id: 'anthropic-claude',
            label: 'Anthropic Claude',
            protocol: 'anthropic',
            baseUrl: 'https://api.anthropic.com',
            apiKey: '',
            model: 'claude-sonnet-4-20250514'
          },
          {
            id: 'cc_wbzz',
            label: 'wbzz',
            protocol: 'openai',
            baseUrl: 'http://127.0.0.1:8788/v1',
            apiKey: 'sk-wbzz-123',
            model: 'deepseek-v4.1-flash'
          }
        ]
      }),
      'utf8'
    )
    const migrated = appStore.getModelSettings()
    if (
      migrated.profiles.length !== 1 ||
      migrated.profiles[0].id !== 'cc_wbzz' ||
      migrated.activeProfileId !== 'cc_wbzz'
    ) {
      throw new Error(
        `Legacy empty builtin templates were NOT stripped cleanly: ${JSON.stringify(migrated)}`
      )
    }
  } finally {
    for (const [k, v] of Object.entries(savedEnvs)) {
      if (v !== undefined) process.env[k] = v
    }
  }

  // 8. 验证 CC Switch 同渠道 modelCatalog 多模型全部拆出（含 gemini-nano-banana-2.1）且尊重 meta.apiFormat
  const parsedGeminiRows = parseCcSwitchRow({
    id: 'gem-1',
    app_type: 'codex',
    name: 'gemini',
    is_current: 0,
    settings_config: JSON.stringify({
      auth: { OPENAI_API_KEY: 'sk-gem' },
      config: 'model = "gemini-4-hydrogen"\n[model_providers.custom]\nwire_api = "responses"\nbase_url = "http://127.0.0.1:2048"',
      modelCatalog: {
        models: [
          { model: 'gemini-4-hydrogen', contextWindow: 1048576 },
          { model: 'gemini-nano-banana-2.1', contextWindow: 128000 }
        ]
      }
    }),
    meta: JSON.stringify({ apiFormat: 'openai_chat' })
  })
  if (
    parsedGeminiRows.length !== 2 ||
    parsedGeminiRows[0].model !== 'gemini-4-hydrogen' ||
    parsedGeminiRows[1].model !== 'gemini-nano-banana-2.1' ||
    parsedGeminiRows[0].useResponsesApi !== false ||
    parsedGeminiRows[1].contextWindowTokens !== 128000
  ) {
    throw new Error(`Multi-model CC Switch parsing mismatch: ${JSON.stringify(parsedGeminiRows)}`)
  }

  // 9. 验证自然结束（done）时自动收口未刷新完成的 Todo 计划项，而 aborted 保留中断态
  const todoStore = new LocalAppStore(
    join(tempRoot, 'todo-user-data'),
    join(tempRoot, 'todo-proj'),
    join(tempRoot, 'todo-res')
  )
  const todoTask = todoStore.createTask({ id: 'todo_done_test', title: 'Todo Settle Test' })
  todoStore.appendUserTurn({ threadId: todoTask.id, requestId: 'req_todo_1', text: '测试计划完成收口' })
  todoStore.applyRuntimeEventToTranscript({
    type: 'tool-result',
    requestId: 'req_todo_1',
    threadId: todoTask.id,
    name: 'write_todos',
    ok: true,
    toolData: {
      kind: 'write_todos',
      todos: [
        { content: '步骤1', status: 'completed' },
        { content: '步骤2', status: 'in_progress' },
        { content: '步骤3', status: 'pending' }
      ]
    }
  })
  todoStore.applyRuntimeEventToTranscript({
    type: 'done',
    requestId: 'req_todo_1',
    threadId: todoTask.id,
    turnId: 'turn_todo_1',
    deliverables: []
  })
  const settledItems = todoStore.readTranscript(todoTask.id)
  const settledAsst = settledItems.find((it) => it.role === 'assistant')
  if (
    !settledAsst ||
    settledAsst.role !== 'assistant' ||
    !settledAsst.todos.every((td) => td.status === 'completed')
  ) {
    throw new Error(`Completed turn did NOT settle pending todos: ${JSON.stringify(settledAsst)}`)
  }

  const abortTask = todoStore.createTask({ id: 'todo_abort_test', title: 'Todo Abort Test' })
  todoStore.appendUserTurn({ threadId: abortTask.id, requestId: 'req_todo_2', text: '测试中断保留计划' })
  todoStore.applyRuntimeEventToTranscript({
    type: 'tool-result',
    requestId: 'req_todo_2',
    threadId: abortTask.id,
    name: 'write_todos',
    ok: true,
    toolData: {
      kind: 'write_todos',
      todos: [
        { content: '步骤1', status: 'completed' },
        { content: '步骤2', status: 'in_progress' }
      ]
    }
  })
  todoStore.applyRuntimeEventToTranscript({
    type: 'aborted',
    requestId: 'req_todo_2',
    threadId: abortTask.id,
    turnId: 'turn_todo_2',
    deliverables: []
  })
  const abortedItems = todoStore.readTranscript(abortTask.id)
  const abortedAsst = abortedItems.find((it) => it.role === 'assistant')
  if (
    !abortedAsst ||
    abortedAsst.role !== 'assistant' ||
    abortedAsst.todos[1]?.status !== 'in_progress'
  ) {
    throw new Error(`Aborted turn should keep unfinished todo state: ${JSON.stringify(abortedAsst)}`)
  }

  // 验证中断后点击「从中断处继续」，续跑轮次继承未完成进度，并在 done 后收口为全部完成
  todoStore.appendUserTurn({
    threadId: abortTask.id,
    requestId: 'req_todo_2_cont',
    text: '请从上次中断的步骤继续执行剩余任务。'
  })
  const contBeforeDone = todoStore.readTranscript(abortTask.id)
  const contAsstBeforeDone = contBeforeDone[contBeforeDone.length - 1]
  if (
    !contAsstBeforeDone ||
    contAsstBeforeDone.role !== 'assistant' ||
    contAsstBeforeDone.todos.length !== 2 ||
    contAsstBeforeDone.todos[1].status !== 'in_progress'
  ) {
    throw new Error(`Continuation turn should inherit interrupted todos: ${JSON.stringify(contAsstBeforeDone)}`)
  }
  todoStore.applyRuntimeEventToTranscript({
    type: 'done',
    requestId: 'req_todo_2_cont',
    threadId: abortTask.id,
    turnId: 'turn_todo_2_cont',
    deliverables: []
  })
  const contAfterDone = todoStore.readTranscript(abortTask.id)
  const contAsstAfterDone = contAfterDone[contAfterDone.length - 1]
  if (
    !contAsstAfterDone ||
    contAsstAfterDone.role !== 'assistant' ||
    !contAsstAfterDone.todos.every((td) => td.status === 'completed')
  ) {
    throw new Error(`Continuation done should settle inherited todos: ${JSON.stringify(contAsstAfterDone)}`)
  }

  // 10. 验证 56 任务目录 + 动态表单 + composeFeatureSubmission 拼装逻辑
  if (FEATURE_CATALOG.length !== 56 || Object.keys(FEATURE_FORMS).length !== 56) {
    throw new Error(
      `Expected 56 catalog items & forms, got catalog=${FEATURE_CATALOG.length}, forms=${Object.keys(FEATURE_FORMS).length}`
    )
  }
  const aliasHits = filterFeatures(FEATURE_CATALOG, '生图', '白模')
  if (!aliasHits.some((f) => f.featureCode === 'B4.3')) {
    throw new Error(`searchAlias filter failed for '白模': ${JSON.stringify(aliasHits)}`)
  }
  const b43 = aliasHits.find((f) => f.featureCode === 'B4.3')!
  const b43Fields = FEATURE_FORMS['B4.3'].fields
  const sub = composeFeatureSubmission(b43, b43Fields, {
    fields: {
      'B4.3.r0': {
        text: '',
        attachments: [{ path: 'D:/a/model.png', name: 'model.png', kind: 'image', size: 120 }]
      },
      'B4.3.r1': { text: '现代极简客厅白模渲染，暖光氛围', attachments: [] },
      'B4.3.o0': {
        text: '',
        attachments: [{ path: 'D:/a/wood.jpg', name: 'wood.jpg', kind: 'image', size: 80 }]
      }
    }
  })
  if (
    sub.title !== '精准渲染：现代极简客厅白模渲染，暖光氛围' ||
    !sub.text.includes('附件[1] model.png') ||
    !sub.text.includes('附件[2] wood.jpg') ||
    sub.attachments.length !== 2 ||
    sub.sceneParam.toolTitle !== '精准渲染'
  ) {
    throw new Error(`composeFeatureSubmission mismatch: ${JSON.stringify(sub)}`)
  }

  // 10. P1 SketchUp 住宅客厅预置建模工程包校验（脚本/贴图/参数解析/提示词指令 + 窗口拖拽区回归）
  const presetsRoot = resolve('resources/presets')
  const presetSkillsRoot = resolve('resources/skills')
  const discoveredPresets = discoverModelingPresets(presetsRoot, presetSkillsRoot)
  const suPreset = discoveredPresets.find((p) => p.id === 'living-room-modeling-v1')
  if (!suPreset) {
    throw new Error('living-room-modeling-v1 preset not discovered!')
  }
  const requiredScripts = ['run.rb', 'finish.rb', 'architecture.rb', 'furniture.rb', 'decor.rb', 'refine.rb']
  for (const fname of requiredScripts) {
    const fpath = join(suPreset.presetDir, 'scripts', fname)
    if (!existsSync(fpath)) throw new Error(`Missing preset script: ${fpath}`)
  }
  for (const tex of ['oak_wood.png', 'walnut_wood.png', 'terrazzo_stone.png', 'microcement_plaster.png', 'linen_fabric.png', 'boucle_rug.png']) {
    const tpath = join(suPreset.presetDir, 'textures', tex)
    const buf = readFileSync(tpath)
    if (buf.length < 64 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
      throw new Error(`Invalid PNG texture in preset: ${tpath}`)
    }
  }
  const matchedExplicit = matchModelingPreset(discoveredPresets, {
    text: '生成一个新中式 5.2x7.0m 客厅模型',
    sceneParam: {
      toolTitle: '照图建模',
      paramValues: { 预置包: 'living-room-modeling-v1', 建模软件: 'SketchUp' }
    }
  })
  const matchedNatural = matchModelingPreset(discoveredPresets, {
    text: '在 SketchUp 里帮我建一个 5.2米x7米 侘寂原木风住宅客厅白模'
  })
  const skippedRenderOnly = matchModelingPreset(discoveredPresets, {
    text: '帮我画一张现代简约客厅夜景效果图'
  })
  if (!matchedExplicit || !matchedNatural || skippedRenderOnly) {
    throw new Error(
      `Preset matching logic mismatch: explicit=${Boolean(matchedExplicit)}, natural=${Boolean(matchedNatural)}, renderOnly=${Boolean(skippedRenderOnly)}`
    )
  }
  const directive = buildModelingPresetDirective(suPreset, {
    text: '新中式 5.2m x 7.0m 层高 3.0m',
    skillsRoot: presetSkillsRoot
  })
  if (
    !directive.includes("load '") ||
    !directive.includes('LivingRoomPreset.build(') ||
    !directive.includes("style: 'new_chinese'") ||
    !directive.includes('width_mm: 5200') ||
    !directive.includes('depth_mm: 7000')
  ) {
    throw new Error(`Unexpected preset directive output: ${directive}`)
  }

  const globalsCss = readFileSync(resolve('src/renderer/src/styles/globals.css'), 'utf8')
  const appTsx = readFileSync(resolve('src/renderer/src/App.tsx'), 'utf8')
  // 标题栏已拆到独立组件：拖拽热区在新文件里，同时确认 App 仍在用它
  const titleBarTsx = readFileSync(
    resolve('src/renderer/src/components/layout/WindowTitleBar.tsx'),
    'utf8'
  )
  if (
    !globalsCss.includes('.app-drag-region') ||
    !titleBarTsx.includes('flex-1 h-full min-w-[64px] app-drag-region') ||
    !appTsx.includes('<WindowTitleBar')
  ) {
    throw new Error('Frameless window drag spacer regression detected!')
  }

  // 11. P2 本地规范库语料包检索（MD 按条切分 / HTML corpus-data 包）+ 单位等价校验
  const regSandbox = join(tempRoot, 'reg-fts-test')
  mkdirSync(regSandbox, { recursive: true })
  writeFileSync(
    join(regSandbox, 'GB50016-2014《建筑设计防火规范》.md'),
    [
      '5.5.18 除本规范另有规定外，公共建筑内疏散门和安全出口的净宽度不应小于 0.90m，面积大于 200m² 的房间应设两个疏散门。',
      '',
      '5.5.180 干扰测试条号不得命中 5.5.18。'
    ].join('\n'),
    'utf8'
  )
  writeFileSync(
    join(regSandbox, 'GB55037-2022《建筑防火通用规范》.md'),
    '7.1.4 公共建筑内每个防火分区或一个防火分区的每个楼层，其安全出口的数量应经计算确定，且不应少于2个。房间建筑面积大于 200㎡ 时至少设两个疏散门。',
    'utf8'
  )
  writeFileSync(
    join(regSandbox, 'GB55038-2025《住宅项目规范》.html'),
    '<html><head><title>住宅项目规范</title></head><body><h1>住宅项目规范 GB 55038-2025</h1>' +
      '<script type="application/json" id="corpus-data">' +
      JSON.stringify({
        schema: 'design-agent/regulations@1',
        citations: [
          {
            cite: 'GB55038-2025-5.2.1',
            standardNo: 'GB55038-2025',
            standardName: '住宅项目规范',
            clauseId: '5.2.1',
            text: '住宅层高不应小于 3.00m。层高限值表：部位 层高；限值 3.00m。',
            validityStatus: '现行',
            isMandatory: true
          }
        ]
      }) +
      '</script></body></html>',
    'utf8'
  )
  const regCapture: { data: { retrievedChunks: Array<{ standardNo: string; pageNo?: number; supersededBy?: string; clauseId: string }> } | null } = { data: null }
  const regTools = createLocalRegulationTools({
    rootDir: regSandbox,
    regulationFolder: regSandbox,
    pythonExe: resolve('resources/runtime/python/python.exe'),
    recordToolData: (_id, d) => {
      regCapture.data = d.kind === 'regulation_chunks' ? d : null
    }
  })
  const regTool = regTools.find((tool) => tool.name === 'retrieve_regulation_chunks')
  if (!regTool) throw new Error('retrieve_regulation_chunks 工具未注册')
  // 测试工程单位等价：查 200平方米 应命中 MD 语料包文本中的 200m² 与 200㎡（GB 55037 至少一条）
  const unitOut = String(await regTool.invoke({ query: '200平方米 疏散门' }))
  const unitJson = JSON.parse(unitOut) as {
    engine?: string
    chunks: Array<{ standardNo: string; pageNo?: number; supersededBy?: string; clauseId: string }>
  }
  if (
    unitJson.chunks.length === 0 ||
    !unitJson.chunks.some((c) => c.standardNo.includes('55037')) ||
    !regCapture.data?.retrievedChunks?.length
  ) {
    throw new Error(`Curated corpus regulation search failed: ${unitOut}`)
  }
  // HTML 语料包：corpus-data 数据块按 JSON 语料解析，条号 5.2.1 与正文 3.00m 可检索
  const htmlOut = String(await regTool.invoke({ query: '住宅层高 3.00' }))
  const htmlJson = JSON.parse(htmlOut) as {
    chunks: Array<{ standardNo: string; clauseId: string; text: string }>
  }
  const htmlHit = htmlJson.chunks.find((c) => c.standardNo.includes('55038'))
  if (!htmlHit || htmlHit.clauseId !== '5.2.1' || !htmlHit.text.includes('3.00m')) {
    throw new Error(`HTML corpus package search failed: ${htmlOut}`)
  }

  // 12. P2 Before/After 文件级快照、图生图血缘记录与可逆一键回滚校验
  const snapSandbox = join(tempRoot, 'snap-test')
  mkdirSync(snapSandbox, { recursive: true })
  const snapTools = createWorkspaceTools({
    rootDir: snapSandbox,
    signal: new AbortController().signal,
    requireApproval: async () => {},
    recordToolData: () => {},
    onTodosChange: () => {}
  })
  const snapWrite = snapTools.find((t) => t.name === 'write_file')!
  const snapEdit = snapTools.find((t) => t.name === 'edit_file')!
  await snapWrite.invoke({ file_path: 'living_room.rb', content: "style = 'modern'\nwidth = 4800\n" })
  await snapEdit.invoke({ file_path: 'living_room.rb', old_string: "style = 'modern'", new_string: "style = 'new_chinese'" })
  await snapWrite.invoke({ file_path: 'living_room.rb', content: "style = 'wabi'\nwidth = 5200\n" })
  const snaps = listFileSnapshots({ filePath: join(snapSandbox, 'living_room.rb'), rootDir: snapSandbox })
  if (snaps.length < 2 || snaps[0].sourceTool !== 'write_file' || snaps[1].sourceTool !== 'edit_file') {
    throw new Error(`Expected >=2 snapshots (write_file + edit_file), got ${JSON.stringify(snaps)}`)
  }
  const restoreRes = restoreFileSnapshot({
    filePath: join(snapSandbox, 'living_room.rb'),
    snapshotId: snaps[1].id,
    rootDir: snapSandbox
  })
  const restoredText = readFileSync(join(snapSandbox, 'living_room.rb'), 'utf8')
  const snapsAfterRollback = listFileSnapshots({ filePath: join(snapSandbox, 'living_room.rb'), rootDir: snapSandbox })
  if (!restoreRes.ok || !restoredText.includes("style = 'modern'") || snapsAfterRollback[0]?.sourceTool !== 'pre_rollback') {
    throw new Error(`Rollback failed or missing pre_rollback safety backup: ${restoredText}`)
  }
  const refImg = join(snapSandbox, 'before_render.png')
  const editedImg = join(snapSandbox, 'after_render.png')
  writeFileSync(refImg, Buffer.from(TINY_PNG_BASE64, 'base64'))
  writeFileSync(editedImg, Buffer.from(TINY_PNG_BASE64, 'base64'))
  recordImageLineageSnapshot({
    afterPath: editedImg,
    beforeRefPath: refImg,
    rootDir: snapSandbox,
    sourceTool: 'edit_image_with_ref',
    summary: '改为暖光夜景'
  })
  const imgSnaps = listFileSnapshots({ filePath: editedImg, rootDir: snapSandbox })
  if (imgSnaps.length !== 1 || !imgSnaps[0].beforeRefPath?.endsWith('before_render.png')) {
    throw new Error(`Image lineage snapshot failed: ${JSON.stringify(imgSnaps)}`)
  }
  console.log('✅ [Hardening] DESIGN-AGENT.md protection + Tool Output Offload + Anthropic Cache + MCP hostState + Subagent Role Scoping + CC Switch Multi-Model / Unified Image + Empty Preset Stripping + Todo Settlement + 56-Task Forms + P1 SU Preset & Drag Fix + Regulation Search (curated corpus packages) + P2 Before/After Diff & Rollback PASSED!')
}

/**
 * 结构锁定出图：多参考图进 Ark 渠道时，请求体必须是 image 数组、watermark 关闭，
 * 且工具要挂载并写回产物 + 结构贴合度。
 */
async function verifyStructureRender(tempRoot: string): Promise<void> {
  const captures: Array<Record<string, unknown>> = []
  let imgCalls = 0
  const server = await startMockServer((req, res) => {
    if (req.url?.endsWith('/images/generations') && req.method === 'POST') {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        captures.push(JSON.parse(body) as Record<string, unknown>)
        imgCalls += 1
        res.writeHead(200, { 'Content-Type': 'application/json' })
        // 第 2 次（漂移重试）故意返回不可解析的数据，验证「算不出分时保留首次结果」
        const payload = imgCalls === 2 ? Buffer.from('not-a-png').toString('base64') : TINY_PNG_BASE64
        res.end(JSON.stringify({ data: [{ b64_json: payload }] }))
      })
      return
    }
    res.statusCode = 404
    res.end()
  })

  try {
    const rootDir = join(tempRoot, 'structure-render')
    mkdirSync(join(rootDir, 'renders'), { recursive: true })
    writeFileSync(join(rootDir, 'line.png'), Buffer.from(TINY_PNG_BASE64, 'base64'))
    writeFileSync(join(rootDir, 'depth.png'), Buffer.from(TINY_PNG_BASE64, 'base64'))

    const tools = createImageTools({
      rootDir,
      imageGenConfig: {
        enabled: true,
        baseUrl: server.baseUrl,
        apiKey: 'ark-key',
        model: 'doubao-seedream-5-5-261028',
        channels: [
          {
            id: 'ark',
            name: '方舟',
            enabled: true,
            baseUrl: server.baseUrl,
            apiKey: 'ark-key',
            model: 'doubao-seedream-5-5-261028',
            protocol: 'ark',
            roles: ['structure']
          }
        ]
      },
      signal: new AbortController().signal,
      requireApproval: async () => {},
      waitForImageEdit: async () => ({ action: 'cancel' }),
      recordToolData: () => {}
    })

    const tool = tools.find((t) => t.name === 'render_with_structure')
    if (!tool) throw new Error('render_with_structure should mount when an ark channel is configured')

    const out = String(
      await tool.invoke({
        reference_images: ['line.png', 'depth.png'],
        prompt: '暖光夜景，深胡桃木与微水泥',
        image_name: 'struct_01'
      })
    )
    if (!out.includes('struct_01.png') || !existsSync(join(rootDir, 'renders', 'struct_01.png'))) {
      throw new Error(`render_with_structure did not write output: ${out}`)
    }
    if (!/结构贴合度|结构漂移：IoU/.test(out)) {
      throw new Error(`render_with_structure should report structure score: ${out}`)
    }

    const body = captures[0]
    if (!body) throw new Error('Ark endpoint was not called')
    if (body.watermark !== false) throw new Error('Ark request must disable watermark')
    if (!Array.isArray(body.image) || (body.image as unknown[]).length !== 2) {
      throw new Error(`Ark request should carry 2 reference images, got ${JSON.stringify(body.image)}`)
    }
    if (body.model !== 'doubao-seedream-5-5-261028') {
      throw new Error(`Unexpected Ark model: ${String(body.model)}`)
    }
    if (!String(body.prompt).includes('暖光夜景')) {
      throw new Error('Ark request prompt was not passed through')
    }

    // 第二例：参考图有明显结构、返回图是空白 → IoU 不达标，工具应自动重试一次
    const rectPng = (() => {
      const png = new PNG({ width: 64, height: 64 })
      for (let i = 0; i < png.data.length; i += 4) {
        png.data[i] = 255
        png.data[i + 1] = 255
        png.data[i + 2] = 255
        png.data[i + 3] = 255
      }
      const paint = (x: number, y: number): void => {
        const i = (y * 64 + x) * 4
        png.data[i] = 0
        png.data[i + 1] = 0
        png.data[i + 2] = 0
      }
      for (let x = 10; x <= 50; x++) {
        paint(x, 10)
        paint(x, 50)
      }
      for (let y = 10; y <= 50; y++) {
        paint(10, y)
        paint(50, y)
      }
      return PNG.sync.write(png)
    })()
    writeFileSync(join(rootDir, 'line_big.png'), rectPng)
    writeFileSync(join(rootDir, 'depth_big.png'), rectPng)

    const callsBefore = captures.length
    const driftOut = String(
      await tool.invoke({
        reference_images: ['line_big.png', 'depth_big.png'],
        prompt: '暖光夜景',
        image_name: 'struct_drift'
      })
    )
    const retryCalls = captures.length - callsBefore
    if (retryCalls !== 2) {
      throw new Error(`结构漂移时应自动重试一次，实际调用 ${retryCalls} 次`)
    }
    if (!driftOut.includes('自动重试') || !driftOut.includes('仍未达标')) {
      throw new Error(`漂移重试结果未在工具输出中说明：${driftOut}`)
    }
    const retryBody = captures[captures.length - 1]
    if (!String(retryBody.prompt).includes('严格保持第一张参考图的空间结构')) {
      throw new Error(`重试提示词未追加结构约束：${String(retryBody.prompt)}`)
    }

    // 重试图不可解析时，必须保留首次有分数的结果，而不是换成质量未知的图
    const driftBytes = readFileSync(join(rootDir, 'renders', 'struct_drift.png'))
    if (!driftBytes.equals(Buffer.from(TINY_PNG_BASE64, 'base64'))) {
      throw new Error('重试结果无法解析时应保留首次有分数的结果')
    }
    if (driftOut.includes('未能计算')) {
      throw new Error(`重试结果不可解析时不应把分数变成未知：${driftOut}`)
    }

    console.log('✅ [Structure Render] Multi-reference Ark request + watermark off + structure score + auto retry PASSED!')
  } finally {
    await server.close()
  }
}

interface VerifyContext {
  tempRoot: string
  resourcesRoot: string
  skillsRoot: string
  regulationsRoot: string
  workspacesBase: string
  runtimeJs: string
  mockMcpScript: string
}

interface PrimaryFlowResult {
  transcriptPath: string
  events: string[]
  regulationHitCount: number
  deliveredPath: string
  receivedSuggestions: string[]
}

async function scenarioPrimaryFlow(ctx: VerifyContext): Promise<PrimaryFlowResult> {
  const { tempRoot, skillsRoot, workspacesBase, runtimeJs, mockMcpScript, regulationsRoot } = ctx
  let llmTurn = 0
  let sawAnnotationsTag = false
  let sawConversationsTag = false
  let sawMcpServersTag = false
  let sawSketchupToolSchema = false
  let sawRegulationToolSchema = false
  let sawEditImageToolSchema = false
  let sawImagesEditsCall = false
  let sawNextSuggestionsCall = false
  let sawDistillCall = false

  // 本地模拟 OpenAI Chat SSE + /images/generations + /images/edits 接口
  const server = await startMockServer((req, res) => {
    if (req.url?.endsWith('/images/generations') && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: [{ b64_json: TINY_PNG_BASE64 }] }))
      return
    }

    if (req.url?.endsWith('/images/edits') && req.method === 'POST') {
      const ct = req.headers['content-type'] ?? ''
      if (ct.includes('multipart/form-data')) {
        sawImagesEditsCall = true
      }
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ data: [{ b64_json: TINY_PNG_BASE64 }] }))
      })
      return
    }

    if (req.url?.endsWith('/chat/completions') && req.method === 'POST') {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        const parsed = JSON.parse(body) as {
          messages: Array<{ role: string; content: unknown }>
          tools?: Array<{ function?: { name?: string } }>
        }
        const allText = JSON.stringify(parsed.messages)
        const systemText = parsed.messages
          .filter((m) => m.role === 'system')
          .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
          .join('\n')

        // 旁路 1：下一步建议生成器 (s3r)
        if (!parsed.tools && systemText.includes('下一步建议')) {
          sawNextSuggestionsCall = true
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive'
          })
          res.write(
            sseChunk({
              id: 'sugg_1',
              object: 'chat.completion.chunk',
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    content: JSON.stringify([
                      '把茶桌材质替换成深胡桃木再出一版夜景图',
                      '输出符合北京无障碍规范的平面尺寸核查表'
                    ])
                  },
                  finish_reason: 'stop'
                }
              ]
            })
          )
          res.write('data: [DONE]\n\n')
          res.end()
          return
        }

        // 旁路 2：项目记忆蒸馏器
        if (!parsed.tools && systemText.includes('记忆蒸馏器')) {
          sawDistillCall = true
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive'
          })
          res.write(
            sseChunk({
              id: 'distill_1',
              object: 'chat.completion.chunk',
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    content: JSON.stringify({
                      confirmed: [
                        '茶室主材选用深胡桃木与哑光青石板',
                        '无障碍卫生间按北京 DB11/1950-2021 留 1.50m 轮椅回转圆'
                      ],
                      rejected: ['高光大理石地面']
                    })
                  },
                  finish_reason: 'stop'
                }
              ]
            })
          )
          res.write('data: [DONE]\n\n')
          res.end()
          return
        }

        if (allText.includes('<annotations>')) sawAnnotationsTag = true
        if (allText.includes('<conversations>')) sawConversationsTag = true
        if (allText.includes('<mcp-servers>')) sawMcpServersTag = true
        if (parsed.tools?.some((t) => t.function?.name === 'sketchup__eval_ruby')) {
          sawSketchupToolSchema = true
        }
        if (parsed.tools?.some((t) => t.function?.name === 'retrieve_regulation_chunks')) {
          sawRegulationToolSchema = true
        }
        if (parsed.tools?.some((t) => t.function?.name === 'edit_image_with_ref')) {
          sawEditImageToolSchema = true
        }

        llmTurn++
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive'
        })

        if (llmTurn === 1) {
          // 第 1 步：并行调用 规范检索 + SketchUp MCP + 文生图
          res.write(
            sseChunk({
              id: 'c1',
              object: 'chat.completion.chunk',
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    reasoning_content: '检索当地无障碍规范，查询 SketchUp 场景，并生成初版效果图…',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_reg_1',
                        type: 'function',
                        function: {
                          name: 'retrieve_regulation_chunks',
                          arguments: JSON.stringify({
                            query: '无障碍厕所 轮椅回转空间 1.50m'
                          })
                        }
                      },
                      {
                        index: 1,
                        id: 'call_mcp_1',
                        type: 'function',
                        function: {
                          name: 'sketchup__eval_ruby',
                          arguments: JSON.stringify({ code: 'Sketchup.active_model.entities.count' })
                        }
                      },
                      {
                        index: 2,
                        id: 'call_genimg_1',
                        type: 'function',
                        function: {
                          name: 'generate_image',
                          arguments: JSON.stringify({
                            prompt: '清雅新中式茶室效果图',
                            image_name: 'tea_room_v1'
                          })
                        }
                      }
                    ]
                  },
                  finish_reason: 'tool_calls'
                }
              ]
            })
          )
          res.write('data: [DONE]\n\n')
          res.end()
        } else if (llmTurn === 2) {
          // 第 2 步：对初版图片发起涂抹标注请求
          res.write(
            sseChunk({
              id: 'c2',
              object: 'chat.completion.chunk',
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_imgedit_1',
                        type: 'function',
                        function: {
                          name: 'ask_image_edit',
                          arguments: JSON.stringify({
                            image_path: 'renders/tea_room_v1.png',
                            hint: '请圈出需要调整茶桌位置的地方'
                          })
                        }
                      }
                    ]
                  },
                  finish_reason: 'tool_calls'
                }
              ]
            })
          )
          res.write('data: [DONE]\n\n')
          res.end()
        } else if (llmTurn === 3) {
          // 第 3 步：调用 edit_image_with_ref 进行图生图垫图重绘
          res.write(
            sseChunk({
              id: 'c3',
              object: 'chat.completion.chunk',
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_refimg_1',
                        type: 'function',
                        function: {
                          name: 'edit_image_with_ref',
                          arguments: JSON.stringify({
                            reference_image_path: 'renders/tea_room_v1_annotated.png',
                            prompt: '保持空间透视不变，将圈选茶桌修改为黑胡桃木矮茶桌',
                            image_name: 'tea_room_v2'
                          })
                        }
                      }
                    ]
                  },
                  finish_reason: 'tool_calls'
                }
              ]
            })
          )
          res.write('data: [DONE]\n\n')
          res.end()
        } else if (llmTurn === 4) {
          // 第 4 步：交付图生图成品
          res.write(
            sseChunk({
              id: 'c4',
              object: 'chat.completion.chunk',
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_deliver_1',
                        type: 'function',
                        function: {
                          name: 'deliver',
                          arguments: JSON.stringify({
                            items: [{ path: 'renders/tea_room_v2.png' }]
                          })
                        }
                      }
                    ]
                  },
                  finish_reason: 'tool_calls'
                }
              ]
            })
          )
          res.write('data: [DONE]\n\n')
          res.end()
        } else {
          res.write(
            sseChunk({
              id: 'c5',
              object: 'chat.completion.chunk',
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    content:
                      '已完成无障碍规范检索、SketchUp 联动、局部涂抹垫图改图，并交付 `renders/tea_room_v2.png`。'
                  },
                  finish_reason: 'stop'
                }
              ]
            })
          )
          res.write('data: [DONE]\n\n')
          res.end()
        }
      })
      return
    }
    res.statusCode = 404
    res.end()
  })
  const mockBaseUrl = server.baseUrl


  const transcriptPath = join(tempRoot, 'transcript.json')
  writeFileSync(
    transcriptPath,
    JSON.stringify(
      [
        {
          id: 'u1',
          role: 'user',
          text: '茶室采用深胡桃木和青石板，拒绝高光大理石；卫生间必须符合北京无障碍规范',
          createdAt: Date.now() - 2000
        },
        {
          id: 'a1',
          role: 'assistant',
          content: '已确认主材方案，无障碍卫生间按北京 DB11/1950-2021 留设 1.50m 轮椅回转空间。',
          segments: [],
          createdAt: Date.now()
        }
      ],
      null,
      2
    ),
    'utf8'
  )

  const child = startRuntime({ runtimeJs, skillsRoot, workspacesBase })

  const events: string[] = []
  let regulationHitCount = 0
  let deliveredPath = ''
  let receivedSuggestions: string[] = []
  let distillResult: { ok: boolean; updated: boolean } | null = null

  const sendToRuntime = (msg: RuntimeInbound): void => {
    child.send(msg)
  }

  const profile = mockProfile(mockBaseUrl)

  await new Promise<void>((resolveAll, rejectAll) => {
    const timeout = setTimeout(() => rejectAll(new Error('Full verification timed out')), 30000)

    child.on('message', (raw: unknown) => {
      const ev = raw as RuntimeOutbound
      events.push(ev.type)

      if (ev.type === 'ready') {
        sendToRuntime({
          type: 'mcp_check',
          requestId: 'chk_1',
          server: {
            name: 'sketchup',
            label: 'SketchUp',
            description: 'SketchUp 建模连接器',
            command: process.execPath,
            args: [mockMcpScript]
          }
        })
      } else if (ev.type === 'mcp_check_done') {
        if (!ev.ok || ev.toolCount !== 1) {
          clearTimeout(timeout)
          rejectAll(new Error(`MCP check failed: ${JSON.stringify(ev)}`))
          return
        }
        console.log(`✅ [MCP Check] SketchUp MCP server handshake OK (${ev.toolCount} tool)`)

        sendToRuntime({
          type: 'chat',
          requestId: 'req_full_1',
          threadId: 'thread_full_1',
          text: '核对无障碍规范并参考历史茶室参数做局部改图',
          rootDir: tempRoot,
          projectId: 'proj_verify',
          transcriptPath,
          thinking: true,
          permissionMode: 'default',
          regulationFolder: regulationsRoot,
          annotations: [
            {
              title: 'plan.dwg',
              path: join(tempRoot, 'plan.dwg'),
              count: 1,
              text: '1. 图纸框选区域 --bbox 1200,800,4500,3600 (mm)：茶桌移至采光窗侧'
            }
          ],
          conversationRefs: [
            {
              title: '一楼茶室初步意向讨论',
              path: transcriptPath
            }
          ],
          mcp: [{ name: 'sketchup', label: 'SketchUp' }],
          mcpServers: [
            {
              name: 'sketchup',
              label: 'SketchUp',
              description: 'SketchUp 本地建模连接器',
              command: process.execPath,
              args: [mockMcpScript]
            }
          ],
          modelProfile: profile,
          imageGenConfig: {
            enabled: true,
            baseUrl: mockBaseUrl,
            apiKey: 'sk-img-mock',
            model: 'FLUX.1-schnell',
            editModel: 'gpt-image-1',
            defaultSize: '1024x1024'
          }
        })
      } else if (ev.type === 'tool-result') {
        if (
          ev.name === 'retrieve_regulation_chunks' &&
          ev.toolData &&
          typeof ev.toolData === 'object' &&
          'total' in ev.toolData
        ) {
          regulationHitCount = Number((ev.toolData as { total: number }).total)
        }
      } else if (ev.type === 'interrupt') {
        sendToRuntime({
          type: 'resume',
          requestId: `res_${Date.now()}`,
          threadId: 'thread_full_1',
          decision: { type: 'approve', scope: 'all' }
        })
      } else if (ev.type === 'ask_image_edit') {
        const annotatedPath = join(tempRoot, 'renders', 'tea_room_v1_annotated.png')
        mkdirSync(join(tempRoot, 'renders'), { recursive: true })
        writeFileSync(annotatedPath, Buffer.from(TINY_PNG_BASE64, 'base64'))
        sendToRuntime({
          type: 'image_edit_answer',
          requestId: 'ans_img_1',
          threadId: 'thread_full_1',
          id: ev.id,
          answer: { action: 'confirm', imagePath: annotatedPath }
        })
      } else if (ev.type === 'done') {
        if (ev.deliverables.length !== 1 || ev.deliverables[0].kind !== 'image') {
          clearTimeout(timeout)
          rejectAll(new Error(`Unexpected deliverables: ${JSON.stringify(ev.deliverables)}`))
          return
        }
        deliveredPath = ev.deliverables[0].path
      } else if (ev.type === 'suggestions') {
        receivedSuggestions = ev.items
        // 在收到 suggestions 后紧接着触发项目记忆蒸馏验证
        sendToRuntime({
          type: 'distill_project',
          requestId: 'distill_req_1',
          projectId: 'proj_verify',
          conversationId: 'conv_prev_001',
          transcriptPath,
          modelProfile: profile
        })
      } else if (ev.type === 'distill_done') {
        clearTimeout(timeout)
        distillResult = { ok: ev.ok, updated: ev.updated }
        try {
          if (!sawAnnotationsTag) throw new Error('<annotations> block was not injected!')
          if (!sawConversationsTag) throw new Error('<conversations> block was not injected!')
          if (!sawMcpServersTag) throw new Error('<mcp-servers> block was not injected!')
          if (!sawSketchupToolSchema) throw new Error('sketchup__eval_ruby tool was not bound to LLM!')
          if (!sawRegulationToolSchema) throw new Error('retrieve_regulation_chunks was not bound!')
          if (!sawEditImageToolSchema) throw new Error('edit_image_with_ref was not bound!')
          if (regulationHitCount < 1) throw new Error('retrieve_regulation_chunks returned 0 chunks!')
          if (!sawImagesEditsCall) throw new Error('/images/edits multipart API was not invoked!')
          if (!sawNextSuggestionsCall || receivedSuggestions.length !== 2) {
            throw new Error(`NextSuggestions failed: ${JSON.stringify(receivedSuggestions)}`)
          }
          if (!sawDistillCall || !distillResult.ok || !distillResult.updated) {
            throw new Error(`Distill failed: ${JSON.stringify(distillResult)}`)
          }

          const decFile = join(workspacesBase, 'proj_verify', 'project_decisions.md')
          const memFile = join(workspacesBase, 'proj_verify', 'memory.md')
          const regFile = join(workspacesBase, 'proj_verify', 'distill_registry.json')
          if (!existsSync(decFile) || !existsSync(memFile) || !existsSync(regFile)) {
            throw new Error('Distilled memory files were not written!')
          }
          const decText = readFileSync(decFile, 'utf8')
          if (!decText.includes('深胡桃木') || !decText.includes('不默认采用')) {
            throw new Error(`Unexpected project_decisions.md content: ${decText}`)
          }
          resolveAll()
        } catch (e) {
          rejectAll(e as Error)
        }
      } else if (ev.type === 'error') {
        clearTimeout(timeout)
        rejectAll(new Error(`Runtime error: ${ev.message}`))
      }
    })
  })

  child.kill()

  // ==================== 1.5 极速能力预检：非生图模型收到出图请求零 Token 立即回复 ====================
  {
    const fastChild = startRuntime({ runtimeJs, skillsRoot, workspacesBase })
    const llmTurnsBefore = llmTurn
    let fastReply = ''
    let fastDone = false
    await new Promise<void>((resFast, rejFast) => {
      const timer = setTimeout(() => rejFast(new Error('Fast image preflight timed out')), 10000)
      fastChild.on('message', (raw: unknown) => {
        const ev = raw as RuntimeOutbound
        if (ev.type === 'ready') {
          fastChild.send({
            type: 'chat',
            requestId: 'req_fast_fail',
            threadId: 'thread_fast_fail',
            text: '根据这个图纸生成一张夜景图，要求是人的视角，周围要有环境',
            rootDir: tempRoot,
            projectId: null,
            modelProfile: mockProfile(mockBaseUrl, { model: 'deepseek-v4.1-flash' })
          })
        } else if (ev.type === 'token') {
          fastReply += ev.delta
        } else if (ev.type === 'done') {
          fastDone = true
          clearTimeout(timer)
          resFast()
        } else if (ev.type === 'error') {
          clearTimeout(timer)
          rejFast(new Error(`Fast fail test errored: ${ev.message}`))
        }
      })
    })
    fastChild.kill()
    if (!fastDone || llmTurn !== llmTurnsBefore || !fastReply.includes('效果图 / 图生图 API')) {
      throw new Error(
        `Fast image preflight failed: done=${fastDone}, llmDelta=${llmTurn - llmTurnsBefore}, reply=${fastReply}`
      )
    }
    console.log('✅ [Image Preflight] Non-image model immediate 0-token refusal PASSED!')
  }

  await server.close()

  return { transcriptPath, events, regulationHitCount, deliveredPath, receivedSuggestions }
}

async function scenarioRestartCompaction(ctx: VerifyContext, transcriptPath: string): Promise<void> {
  const { tempRoot, skillsRoot, workspacesBase, runtimeJs } = ctx
  // ==================== 第二阶段：跨重启恢复 + 上下文压缩 + PPT 工作台局改提案 + 异步子任务 ====================
  const samplePptPath = join(tempRoot, 'sample_workbench.pptx')
  const pptZip = new JSZip()
  pptZip.file(
    'ppt/presentation.xml',
    '<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>'
  )
  pptZip.file(
    'ppt/_rels/presentation.xml.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>'
  )
  pptZip.file(
    'ppt/slides/slide1.xml',
    '<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="4" name="Title 1"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="609600" y="457200"/><a:ext cx="9000000" cy="1200000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="3200" b="1"/><a:t>旧标题：概念方案</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'
  )
  writeFileSync(samplePptPath, await pptZip.generateAsync({ type: 'nodebuffer' }))

  const parsedDeck = await parsePptxDeck(new Uint8Array(readFileSync(samplePptPath)), false)
  if (parsedDeck.slides.length !== 1 || parsedDeck.slides[0].elements[0]?.elementId !== 'slide-1-el-4') {
    throw new Error(`parsePptxDeck failed: ${JSON.stringify(parsedDeck)}`)
  }

  let phase2Turn = 0
  let sawRestoredHistory = false
  let sawCompactedSummary = false
  let sawPptWorkbenchTag = false
  let sawSceneTag = false
  let sawPptTemplateRole = false
  let sawHostReadinessPrompt = false
  let sawWebSearchTool = false
  let sawAsyncTaskTools = false
  let receivedProposal: PptProposal | null = null

  // 启动第二套独立 mock HTTP 服务验证重启恢复 + 上下文压缩 + PPT 工作台 + 异步子任务
  const server2 = await startMockServer((req, res) => {
    if (!req.url?.endsWith('/chat/completions') || req.method !== 'POST') {
      res.statusCode = 404
      res.end()
      return
    }
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const parsed = JSON.parse(body) as {
        messages: Array<{ role: string; content: unknown }>
        tools?: Array<{ function?: { name?: string } }>
      }
      const allText = JSON.stringify(parsed.messages)
      const sysText = parsed.messages
        .filter((m) => m.role === 'system')
        .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
        .join('\n')

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })

      if (!parsed.tools && sysText.includes('上下文压缩器')) {
        res.write(
          sseChunk({
            id: 'cmp_1',
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: { role: 'assistant', content: '已确认茶室风格及无障碍规范，已交付 tea_room_v2.png。' }, finish_reason: 'stop' }]
          })
        )
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      if (!parsed.tools && sysText.includes('下一步建议')) {
        res.write(
          sseChunk({
            id: 'sg2',
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: { role: 'assistant', content: '["导出最终PPTX"]' }, finish_reason: 'stop' }]
          })
        )
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      // 判断是子智能体还是主对话
      if (sysText.includes('后台异步执行子智能体')) {
        res.write(
          sseChunk({
            id: 'as_sub_1',
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: { role: 'assistant', content: '异步子智能体研究完成：木饰面厚度 18mm。' }, finish_reason: 'stop' }]
          })
        )
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      if (allText.includes('核对无障碍规范并参考历史茶室参数做局部改图')) sawRestoredHistory = true
      if (allText.includes('<context-summary')) sawCompactedSummary = true
      if (allText.includes('<ppt-workbench>')) sawPptWorkbenchTag = true
      if (allText.includes('<scene tool=')) sawSceneTag = true
      if (allText.includes('role=ppt_template')) sawPptTemplateRole = true
      if (parsed.tools?.some((t) => t.function?.name === 'web_search')) sawWebSearchTool = true
      if (
        parsed.tools?.some((t) => t.function?.name === 'start_async_task') &&
        parsed.tools?.some((t) => t.function?.name === 'check_async_task')
      ) {
        sawAsyncTaskTools = true
      }

      phase2Turn++
      if (phase2Turn === 1) {
        // 调用 ppt_workbench(read) + ppt_workbench(suggest) + start_async_task
        res.write(
          sseChunk({
            id: 'p2_1',
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_wb_read',
                      type: 'function',
                      function: {
                        name: 'ppt_workbench',
                        arguments: JSON.stringify({ action: 'read', mode: 'elements', slideId: 'slide-1' })
                      }
                    },
                    {
                      index: 1,
                      id: 'call_wb_sug',
                      type: 'function',
                      function: {
                        name: 'ppt_workbench',
                        arguments: JSON.stringify({
                          action: 'suggest',
                          summary: '将封面标题优化为扬州清雅茶室概念方案',
                          operations: [
                            {
                              op: 'update_text',
                              slideId: 'slide-1',
                              elementId: 'slide-1-el-4',
                              text: '新标题：扬州清雅茶室'
                            }
                          ]
                        })
                      }
                    },
                    {
                      index: 2,
                      id: 'call_async_1',
                      type: 'function',
                      function: {
                        name: 'start_async_task',
                        arguments: JSON.stringify({
                          description: '整理木饰面节点',
                          prompt: '列出木饰面节点要求'
                        })
                      }
                    }
                  ]
                },
                finish_reason: 'tool_calls'
              }
            ]
          })
        )
        res.write('data: [DONE]\n\n')
        res.end()
      } else {
        res.write(
          sseChunk({
            id: 'p2_2',
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content: '已基于重启恢复的上下文提交 PPT 修改提案。' },
                finish_reason: 'stop'
              }
            ]
          })
        )
        res.write('data: [DONE]\n\n')
        res.end()
      }
    })
  })
  const mockBaseUrl2 = server2.baseUrl

  const child2 = startRuntime({ runtimeJs, skillsRoot, workspacesBase })

  await new Promise<void>((resolveP2, rejectP2) => {
    const t2 = setTimeout(() => rejectP2(new Error('Phase 2 verification timed out')), 30000)
    child2.on('message', (raw: unknown) => {
      const ev = raw as RuntimeOutbound
      if (ev.type === 'ready') {
        // 使用相同的 threadId + transcriptPath（由 phase 1 生成），并调小 contextWindowTokens 触发压缩
        child2.send({
          type: 'chat',
          requestId: 'req_phase2_1',
          threadId: 'thread_full_1',
          text: '把 PPT 第1页标题改成新方案，同时后台跑一个节点研究',
          rootDir: tempRoot,
          projectId: 'proj_verify',
          transcriptPath,
          pptSelection: {
            documentPath: samplePptPath,
            currentSlideId: 'slide-1',
            references: [{ kind: 'element', slideId: 'slide-1', elementId: 'slide-1-el-4' }],
            referenceLabels: ['slide-1/slide-1-el-4']
          },
          filelist: [{ path: samplePptPath, name: 'tpl.pptx', role: 'ppt_template', size: 100 }],
          sceneParam: { toolTitle: '概念方案 PPT 策划生成', paramValues: { 风格: '新中式' } },
          mcpServers: [
            {
              name: 'fake-host',
              label: 'FakeHost',
              description: '模拟未启动的宿主',
              command: 'nonexistent_exe_zzz_12345',
              args: []
            }
          ],
          webSearchConfig: { enabled: true, provider: 'duckduckgo' },
          permissionMode: 'auto',
          modelProfile: mockProfile(mockBaseUrl2, { contextWindowTokens: 900 })
        } satisfies RuntimeInbound)
      } else if (ev.type === 'ask_user') {
        if (ev.interaction === 'host-readiness') {
          sawHostReadinessPrompt = true
        }
        child2.send({
          type: 'user_answer',
          requestId: `ans_host_${Date.now()}`,
          threadId: 'thread_full_1',
          answers: [{ question: ev.questions[0]?.question ?? '', selected: ['跳过连接器，先直接对话'] }]
        })
      } else if (ev.type === 'ppt_proposal') {
        receivedProposal = ev.proposal
      } else if (ev.type === 'done') {
        clearTimeout(t2)
        resolveP2()
      } else if (ev.type === 'error') {
        clearTimeout(t2)
        rejectP2(new Error(`Phase 2 error: ${ev.message}`))
      }
    })
  })

  child2.kill()
  await server2.close()

  if (!sawCompactedSummary) throw new Error('Auto context compaction (<context-summary>) did NOT trigger!')
  const archiveDir = join(tempRoot, '.design-agent', 'history-archive')
  const archiveFiles = existsSync(archiveDir) ? (await import('node:fs')).readdirSync(archiveDir) : []
  const archiveJoined = archiveFiles.map((f) => readFileSync(join(archiveDir, f), 'utf8')).join('\n')
  if (!sawRestoredHistory && !archiveJoined.includes('核对无障碍规范并参考历史茶室参数做局部改图')) {
    throw new Error('Cross-restart checkpoint did NOT restore prior conversation into runtime or archive!')
  }
  if (!sawPptWorkbenchTag) throw new Error('<ppt-workbench> context was not injected!')
  if (!sawSceneTag) throw new Error('<scene> params were not injected!')
  if (!sawPptTemplateRole) throw new Error('ppt_template role tag was not injected!')
  if (!sawHostReadinessPrompt) throw new Error('host-readiness interactive card was not emitted!')
  if (!sawWebSearchTool) throw new Error('web_search tool was not bound!')
  if (!sawAsyncTaskTools) throw new Error('Async subagent tools were not bound!')
  // 赋值发生在异步事件回调里，TS 控制流分析看不到，这里显式取回类型
  const proposal = receivedProposal as PptProposal | null
  if (!proposal) throw new Error('ppt_proposal event was not emitted!')
  const applyRes = await applyPptOperationsToFile(proposal.pptPath, proposal.operations)
  if (!applyRes.ok || applyRes.appliedCount !== 1) {
    throw new Error(`applyPptOperationsToFile failed: ${JSON.stringify(applyRes)}`)
  }
  const patchedDeck = await parsePptxDeck(new Uint8Array(readFileSync(samplePptPath)), false)
  if (patchedDeck.slides[0].elements[0]?.text !== '新标题：扬州清雅茶室') {
    throw new Error(`Patched PPTX text mismatch: ${patchedDeck.slides[0].elements[0]?.text}`)
  }
  console.log('✅ [Phase 2: Restart Checkpoint + Compaction + PPT Workbench + Async Subagents + WebSearch] PASSED!')
}

async function scenarioAbortContinue(ctx: VerifyContext): Promise<void> {
  const { tempRoot, skillsRoot, workspacesBase, runtimeJs } = ctx
  // Phase 3 & 4: 验证 (A) 工具中途停止后的历史闭合与继续执行; (B) 审批挂起时强杀进程 -> 重启后 resume_suspended_turn 断点续跑
  let abortContinueSawClosedToolMsg = false
  let server3Turn = 0

  const server3 = await startMockServer((req, res) => {
    if (!req.url?.endsWith('/chat/completions') || req.method !== 'POST') {
      res.statusCode = 404
      res.end()
      return
    }
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const parsed = JSON.parse(body) as {
        messages: Array<{ role: string; content: unknown; tool_call_id?: string }>
        tools?: unknown[]
      }
      const sysText = parsed.messages
        .filter((m) => m.role === 'system')
        .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
        .join('\n')

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })

      if (!parsed.tools && sysText.includes('下一步建议')) {
        res.write(
          sseChunk({
            id: 'sg3',
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: { role: 'assistant', content: '[]' }, finish_reason: 'stop' }]
          })
        )
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      if (sysText.includes('Phase3Abort')) {
        // Never actually happens; differentiated by server port
      }

      server3Turn++
      if (server3Turn === 1) {
        res.write(
          sseChunk({
            id: 'ab_tc_1',
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_abort_write',
                      type: 'function',
                      function: {
                        name: 'write_file',
                        arguments: JSON.stringify({ file_path: 'aborted_draft.txt', content: 'draft' })
                      }
                    }
                  ]
                },
                finish_reason: 'tool_calls'
              }
            ]
          })
        )
      } else {
        abortContinueSawClosedToolMsg = parsed.messages.some(
          (m) => m.role === 'tool' && m.tool_call_id === 'call_abort_write'
        )
        res.write(
          sseChunk({
            id: 'ab_done_2',
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content: '已从中断处继续完成任务。' },
                finish_reason: 'stop'
              }
            ]
          })
        )
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  const mockBaseUrl3 = server3.baseUrl
  const abortTranscriptPath = join(tempRoot, 'transcript_abort.json')
  writeFileSync(abortTranscriptPath, '[]', 'utf8')

  const child3a = startRuntime({ runtimeJs, skillsRoot, workspacesBase })
  await new Promise<void>((resolveP3a, rejectP3a) => {
    const t = setTimeout(() => rejectP3a(new Error('Phase 3a abort timed out')), 20000)
    child3a.on('message', (raw: unknown) => {
      const ev = raw as RuntimeOutbound
      if (ev.type === 'ready') {
        child3a.send({
          type: 'chat',
          requestId: 'req_ab_1',
          threadId: 'thread_abort_1',
          text: '写一个草稿文件',
          rootDir: tempRoot,
          projectId: null,
          transcriptPath: abortTranscriptPath,
          permissionMode: 'default',
          modelProfile: mockProfile(mockBaseUrl3)
        } satisfies RuntimeInbound)
      } else if (ev.type === 'interrupt') {
        child3a.send({ type: 'abort', requestId: 'ab_now', threadId: 'thread_abort_1' })
      } else if (ev.type === 'aborted') {
        clearTimeout(t)
        resolveP3a()
      } else if (ev.type === 'error') {
        clearTimeout(t)
        rejectP3a(new Error(`Phase 3a error: ${ev.message}`))
      }
    })
  })
  child3a.kill()

  // 在新进程中点击「从中断处继续」发送续跑请求
  const child3b = startRuntime({ runtimeJs, skillsRoot, workspacesBase })
  await new Promise<void>((resolveP3b, rejectP3b) => {
    const t = setTimeout(() => rejectP3b(new Error('Phase 3b continue timed out')), 20000)
    child3b.on('message', (raw: unknown) => {
      const ev = raw as RuntimeOutbound
      if (ev.type === 'ready') {
        child3b.send({
          type: 'chat',
          requestId: 'req_ab_2',
          threadId: 'thread_abort_1',
          text: '请从上次中断的步骤继续执行剩余任务。',
          rootDir: tempRoot,
          projectId: null,
          transcriptPath: abortTranscriptPath,
          permissionMode: 'default',
          modelProfile: mockProfile(mockBaseUrl3)
        } satisfies RuntimeInbound)
      } else if (ev.type === 'done') {
        clearTimeout(t)
        resolveP3b()
      } else if (ev.type === 'error') {
        clearTimeout(t)
        rejectP3b(new Error(`Phase 3b error: ${ev.message}`))
      }
    })
  })
  child3b.kill()
  await server3.close()
  if (!abortContinueSawClosedToolMsg) {
    throw new Error('Abort resume did NOT sanitize/close orphan tool_call_id before continuing!')
  }
  console.log('✅ [Phase 3: Mid-Turn Abort Sanitization & Continue Resume] PASSED!')
}

async function scenarioSuspendResume(ctx: VerifyContext): Promise<void> {
  const { tempRoot, skillsRoot, workspacesBase, runtimeJs } = ctx
  let suspendRestartSawToolOutput = false
  let server4Turn = 0
  // Phase 4: 审批挂起态杀进程重启 + resume_suspended_turn
  const server4 = await startMockServer((req, res) => {
    if (!req.url?.endsWith('/chat/completions') || req.method !== 'POST') {
      res.statusCode = 404
      res.end()
      return
    }
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const parsed = JSON.parse(body) as {
        messages: Array<{ role: string; content: unknown; tool_call_id?: string }>
        tools?: unknown[]
      }
      const sysText = parsed.messages
        .filter((m) => m.role === 'system')
        .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
        .join('\n')

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })

      if (!parsed.tools && sysText.includes('下一步建议')) {
        res.write(
          sseChunk({
            id: 'sg4',
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: { role: 'assistant', content: '[]' }, finish_reason: 'stop' }]
          })
        )
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      server4Turn++
      if (server4Turn === 1) {
        res.write(
          sseChunk({
            id: 'susp_tc_1',
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_suspend_write',
                      type: 'function',
                      function: {
                        name: 'write_file',
                        arguments: JSON.stringify({
                          file_path: 'resumed_after_restart.txt',
                          content: 'RESTART_RESUME_OK'
                        })
                      }
                    }
                  ]
                },
                finish_reason: 'tool_calls'
              }
            ]
          })
        )
      } else {
        suspendRestartSawToolOutput = parsed.messages.some(
          (m) => m.role === 'tool' && m.tool_call_id === 'call_suspend_write'
        )
        res.write(
          sseChunk({
            id: 'susp_done_2',
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content: '已在重启批准后完成文件写入。' },
                finish_reason: 'stop'
              }
            ],
            usage: {
              prompt_tokens: 1200,
              completion_tokens: 80,
              total_tokens: 1280,
              prompt_tokens_details: { cached_tokens: 900 }
            }
          })
        )
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  const mockBaseUrl4 = server4.baseUrl
  const suspendTranscriptPath = join(tempRoot, 'transcript_suspend.json')
  writeFileSync(suspendTranscriptPath, '[]', 'utf8')

  const child4a = startRuntime({ runtimeJs, skillsRoot, workspacesBase })
  await new Promise<void>((resolveP4a, rejectP4a) => {
    const t = setTimeout(() => rejectP4a(new Error('Phase 4a suspend timed out')), 20000)
    child4a.on('message', (raw: unknown) => {
      const ev = raw as RuntimeOutbound
      if (ev.type === 'ready') {
        child4a.send({
          type: 'chat',
          requestId: 'req_susp_1',
          threadId: 'thread_susp_1',
          text: '生成 resumed_after_restart.txt',
          rootDir: tempRoot,
          projectId: null,
          transcriptPath: suspendTranscriptPath,
          permissionMode: 'default',
          modelProfile: mockProfile(mockBaseUrl4)
        } satisfies RuntimeInbound)
      } else if (ev.type === 'interrupt') {
        clearTimeout(t)
        // 模拟在等待审批时直接关闭应用（强杀子进程）
        child4a.kill()
        resolveP4a()
      } else if (ev.type === 'error') {
        clearTimeout(t)
        rejectP4a(new Error(`Phase 4a error: ${ev.message}`))
      }
    })
  })

  // 重启全新子进程，发送 resume_suspended_turn（批准挂起的工具调用并继续后续循环）
  let sawResumedToolResult = false
  const usageCapture: { value: { totalTokens: number; cacheReadTokens: number } | null } = { value: null }
  const child4b = startRuntime({ runtimeJs, skillsRoot, workspacesBase })
  await new Promise<void>((resolveP4b, rejectP4b) => {
    const t = setTimeout(() => rejectP4b(new Error('Phase 4b resume_suspended_turn timed out')), 20000)
    child4b.on('message', (raw: unknown) => {
      const ev = raw as RuntimeOutbound
      if (ev.type === 'ready') {
        child4b.send({
          type: 'resume_suspended_turn',
          requestId: 'req_susp_1',
          threadId: 'thread_susp_1',
          rootDir: tempRoot,
          projectId: null,
          transcriptPath: suspendTranscriptPath,
          permissionMode: 'default',
          modelProfile: mockProfile(mockBaseUrl4),
          resolution: { kind: 'interrupt', decision: { type: 'approve', scope: 'once' } }
        } satisfies RuntimeInbound)
      } else if (ev.type === 'tool-result' && ev.name === 'write_file' && ev.ok) {
        sawResumedToolResult = true
      } else if (ev.type === 'done') {
        usageCapture.value = ev.usage ?? null
        clearTimeout(t)
        resolveP4b()
      } else if (ev.type === 'error') {
        clearTimeout(t)
        rejectP4b(new Error(`Phase 4b error: ${ev.message}`))
      }
    })
  })
  child4b.kill()
  await server4.close()

  const resumedFilePath = join(tempRoot, 'resumed_after_restart.txt')
  if (!sawResumedToolResult || !existsSync(resumedFilePath)) {
    throw new Error('resume_suspended_turn did NOT execute the suspended write_file tool!')
  }
  if (readFileSync(resumedFilePath, 'utf8') !== 'RESTART_RESUME_OK') {
    throw new Error(`Unexpected resumed file content: ${readFileSync(resumedFilePath, 'utf8')}`)
  }
  if (!suspendRestartSawToolOutput) {
    throw new Error('Resumed agent loop did NOT pass ToolMessage result to LLM!')
  }
  const doneUsage = usageCapture.value
  if (!doneUsage || doneUsage.totalTokens < 1280 || doneUsage.cacheReadTokens !== 900) {
    throw new Error(`Usage & cacheReadTokens tracking mismatch: ${JSON.stringify(doneUsage)}`)
  }
  console.log('✅ [Phase 4: Kill-on-Interrupt + Restart resume_suspended_turn + Usage Tracking] PASSED!')
}

async function scenarioSessionPermissionGrant(ctx: VerifyContext): Promise<void> {
  const { tempRoot, skillsRoot, workspacesBase, runtimeJs } = ctx
  let serverTurn = 0
  let interruptCount = 0
  // 两轮都让模型调 write_file，观察第二轮是否还弹审批
  const server = await startMockServer((req, res) => {
    if (!req.url?.endsWith('/chat/completions') || req.method !== 'POST') {
      res.statusCode = 404
      res.end()
      return
    }
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const parsed = JSON.parse(body) as {
        messages: Array<{ role: string; content: unknown }>
        tools?: unknown[]
      }
      const sysText = parsed.messages
        .filter((m) => m.role === 'system')
        .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
        .join('\n')
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      if (!parsed.tools && sysText.includes('下一步建议')) {
        // 下一步建议请求：返回空建议列表
        res.write(
          sseChunk({
            id: 'sgp_suggest',
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: { role: 'assistant', content: '[]' }, finish_reason: 'stop' }]
          })
        )
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      serverTurn++
      if (serverTurn % 2 === 1) {
        // 每轮的第一条主循环响应：下发 write_file 工具调用（文件名按轮次 = (serverTurn+1)/2）
        const turnNo = (serverTurn + 1) / 2
        res.write(
          sseChunk({
            id: `sgp_${serverTurn}`,
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  tool_calls: [
                    {
                      index: 0,
                      id: `call_grant_${serverTurn}`,
                      type: 'function',
                      function: {
                        name: 'write_file',
                        arguments: JSON.stringify({
                          file_path: `grant_turn_${turnNo}.txt`,
                          content: `GRANT_TURN_${turnNo}`
                        })
                      }
                    }
                  ]
                },
                finish_reason: 'tool_calls'
              }
            ]
          })
        )
      } else {
        res.write(
          sseChunk({
            id: `sgp_done_${serverTurn}`,
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content: `第 ${serverTurn} 轮写入完成。` },
                finish_reason: 'stop'
              }
            ]
          })
        )
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })

  const transcriptPath = join(tempRoot, 'transcript_grant.json')
  writeFileSync(transcriptPath, '[]', 'utf8')
  const child = startRuntime({ runtimeJs, skillsRoot, workspacesBase })
  const sendTurn = (n: number): void => {
    child.send({
      type: 'chat',
      requestId: `req_grant_${n}`,
      threadId: 'thread_grant_1',
      text: `写入 grant_turn_${n}.txt`,
      rootDir: tempRoot,
      projectId: null,
      transcriptPath,
      permissionMode: 'default',
      modelProfile: mockProfile(server.baseUrl)
    } satisfies RuntimeInbound)
  }

  let sentTurns = 0
  await new Promise<void>((resolveP, rejectP) => {
    const timeout = setTimeout(() => rejectP(new Error('Session permission grant scenario timed out')), 30000)
    child.on('message', (raw: unknown) => {
      const ev = raw as RuntimeOutbound
      if (ev.type === 'ready') {
        sentTurns = 1
        sendTurn(1)
      } else if (ev.type === 'interrupt') {
        interruptCount++
        // 第一轮点「始终允许」；第二轮若再弹 interrupt 就是会话级授权失效
        child.send({
          type: 'resume',
          requestId: `res_grant_${interruptCount}`,
          threadId: 'thread_grant_1',
          decision: { type: 'approve', scope: 'all' }
        } satisfies RuntimeInbound)
      } else if (ev.type === 'done') {
        if (sentTurns === 1) {
          sentTurns = 2
          sendTurn(2)
        } else {
          clearTimeout(timeout)
          resolveP()
        }
      } else if (ev.type === 'error') {
        clearTimeout(timeout)
        rejectP(new Error(`Session permission grant error: ${ev.message}`))
      }
    })
  })
  child.kill()
  await server.close()

  if (interruptCount !== 1) {
    throw new Error(
      `Session grant leak: expected 1 interrupt (turn 1 only), got ${interruptCount} — 「始终允许」没有跨轮保持`
    )
  }
  for (const n of [1, 2]) {
    const p = join(tempRoot, `grant_turn_${n}.txt`)
    if (!existsSync(p) || readFileSync(p, 'utf8') !== `GRANT_TURN_${n}`) {
      throw new Error(`grant turn ${n} file missing or wrong content`)
    }
  }
  console.log('✅ [Session Permission Grant] 「始终允许」跨轮保持，第二轮无重复审批 PASSED!')
}


/**
 * 任务回放（智能体行为回归）：同一脚本场景先「录制」后「回放」。
 * 录制阶段经 mock 服务拿到脚本化模型输出并落轨迹；回放阶段模型服务指向死端口
 * （证明不发网络请求），断言两次运行的「工具调用序列 + 终态」完全一致。
 */
async function verifyReplay(tempRoot: string): Promise<void> {
  const resourcesRoot = resolve(__dirname, '../resources')
  const skillsRoot = join(resourcesRoot, 'skills')
  const workspacesBase = join(tempRoot, 'replay-workspaces')
  const runtimeJs = resolve(__dirname, '../out/main/runtime.js')
  const rootDir = join(tempRoot, 'replay-root')
  mkdirSync(rootDir, { recursive: true })
  const traceFile = join(tempRoot, 'replay-trace.json')

  let llmTurn = 0
  const server = await startMockServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      llmTurn += 1
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      if (llmTurn === 1) {
        res.write(
          sseChunk({
            id: 'r1',
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_todo_1',
                      type: 'function',
                      function: {
                        name: 'write_todos',
                        arguments: JSON.stringify({
                          todos: [{ content: '回放验证步骤', status: 'in_progress' }]
                        })
                      }
                    }
                  ]
                },
                finish_reason: 'tool_calls'
              }
            ]
          })
        )
      } else {
        res.write(
          sseChunk({
            id: 'r2',
            object: 'chat.completion.chunk',
            choices: [
              { index: 0, delta: { role: 'assistant', content: '回放验证完成' }, finish_reason: null }
            ]
          })
        )
        res.write(
          sseChunk({
            id: 'r2',
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
          })
        )
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })

  const runTurn = (
    env: Record<string, string>,
    profile: ReturnType<typeof mockProfile>,
    threadId: string
  ): Promise<string[]> => {
    const child = startRuntime({ runtimeJs, skillsRoot, workspacesBase }, env)
    const toolNames: string[] = []
    return new Promise<string[]>((resolveRun, rejectRun) => {
      const timer = setTimeout(() => {
        child.kill()
        rejectRun(new Error('回放场景超时'))
      }, 30000)
      child.on('message', (raw: unknown) => {
        const ev = raw as RuntimeOutbound
        if (ev.type === 'ready') {
          child.send({
            type: 'chat',
            requestId: 'req_replay_1',
            threadId,
            text: '验证任务回放链路',
            rootDir,
            projectId: null,
            transcriptPath: join(rootDir, 'transcript.json'),
            permissionMode: 'default',
            modelProfile: profile,
            profile: 'default'
          } as RuntimeInbound)
        } else if (ev.type === 'tool') {
          toolNames.push(ev.name)
        } else if (ev.type === 'done') {
          clearTimeout(timer)
          child.kill()
          resolveRun(toolNames)
        } else if (ev.type === 'error') {
          clearTimeout(timer)
          child.kill()
          rejectRun(new Error(`运行时错误：${ev.message}`))
        }
      })
    })
  }

  try {
    const recorded = await runTurn(
      { DESIGN_AGENT_TRACE_FILE: traceFile },
      mockProfile(server.baseUrl),
      'thread_replay_rec'
    )
    const trace = JSON.parse(readFileSync(traceFile, 'utf8')) as { version: number; steps: unknown[] }
    if (trace.version !== 1 || trace.steps.length < 2) {
      throw new Error(`轨迹录制不完整：${JSON.stringify(trace).slice(0, 200)}`)
    }
    const replayed = await runTurn(
      { DESIGN_AGENT_REPLAY_TRACE: traceFile },
      mockProfile('http://127.0.0.1:1/v1'),
      'thread_replay_play'
    )
    if (recorded.length === 0 || JSON.stringify(replayed) !== JSON.stringify(recorded)) {
      throw new Error(
        `回放工具序列与录制不一致：record=${JSON.stringify(recorded)} replay=${JSON.stringify(replayed)}`
      )
    }
    console.log(`✅ [Replay] 录制 ${trace.steps.length} 步模型交互，回放工具序列一致（${recorded.join(' -> ')}）`)
  } finally {
    await server.close()
  }
}

async function main(): Promise<void> {
  const tempRoot = makeTempRoot('design-agent-full-verify-')
  const resourcesRoot = resolve(__dirname, '../resources')
  const skillsRoot = join(resourcesRoot, 'skills')
  // 主场景规范库：临时整理语料包（应用不再内置示例语料）
  const regulationsRoot = join(tempRoot, 'regulations-corpus')
  mkdirSync(regulationsRoot, { recursive: true })
  writeFileSync(
    join(regulationsRoot, 'GB50763-2012.json'),
    JSON.stringify({
      schema: 'design-agent/regulations@1',
      citations: [
        {
          cite: 'GB50763-2012-3.9.3',
          standardNo: 'GB50763-2012',
          standardName: '无障碍设计规范',
          clauseId: '3.9.3',
          text: '无障碍厕所应设置轮椅回转空间，回转直径不应小于 1.50m。',
          validityStatus: '现行',
          isMandatory: true
        },
        {
          cite: 'GB50763-2012-3.9.4',
          standardNo: 'GB50763-2012',
          standardName: '无障碍设计规范',
          clauseId: '3.9.4',
          text: '无障碍厕所的门应采用外开平开门或水平滑动门，通行净宽不应小于 800mm。',
          validityStatus: '现行',
          isMandatory: false
        }
      ]
    }),
    'utf8'
  )
  const workspacesBase = join(tempRoot, 'workspaces')

  await verifyCadAnd3dServices(tempRoot, skillsRoot)
  await verifyStandaloneMcpManager(tempRoot, resourcesRoot)
  await verifyOfficeLibs()
  await verifyHardeningChecks(tempRoot)
  await verifyStructureRender(tempRoot)
  await verifyReplay(tempRoot)

  const ctx: VerifyContext = {
    tempRoot,
    resourcesRoot,
    skillsRoot,
    regulationsRoot,
    workspacesBase,
    runtimeJs: resolve(__dirname, '../out/main/runtime.js'),
    mockMcpScript: resolve(__dirname, './mock-mcp-server.mjs')
  }

  const primary = await scenarioPrimaryFlow(ctx)
  await scenarioRestartCompaction(ctx, primary.transcriptPath)
  await scenarioAbortContinue(ctx)
  await scenarioSuspendResume(ctx)
  await scenarioSessionPermissionGrant(ctx)

  rmSync(tempRoot, { recursive: true, force: true })

  console.log('✅ [Full Agent Pipeline] ALL CAPABILITIES PASSED!')
  console.log(`   - Regulation hits: ${primary.regulationHitCount} chunks (from temp curated corpus fixture)`)
  console.log(`   - Delivered edited render: ${primary.deliveredPath}`)
  console.log(`   - NextSuggestions emitted: ${JSON.stringify(primary.receivedSuggestions)}`)
  console.log('   - Distilled files verified: project_decisions.md + memory.md + distill_registry.json')
  console.log('   - PPT Workbench XML patched text: 新标题：扬州清雅茶室')
  console.log('   - Event trace:', primary.events.join(' -> '))
}

async function verifyDiagnostics(tempRoot: string): Promise<void> {
  const cases: Array<[string, string]> = [
    ['spawn python ENOENT', 'PYTHON_MISSING'],
    ["'python' 不是内部或外部命令，也不是可运行的程序", 'PYTHON_MISSING'],
    ['ENOENT: no such file or directory, open C:\\skills\\cad\\scripts\\plan_extract.py', 'SKILL_SCRIPT_MISSING'],
    ['ERROR: 这张图里有天正（Tangent）自定义对象，墙体和门窗在读取时已被丢弃', 'CAD_TANGENT_OBJECTS'],
    ['ERROR: 没有识别到墙体图层，请用 --wall-layer 指定', 'CAD_NO_WALL_LAYER'],
    ['connect ECONNREFUSED 127.0.0.1:9876', 'MCP_UNAVAILABLE'],
    ['EPERM: operation not permitted, open report.xlsx', 'PERMISSION_DENIED'],
    ['ENOSPC: no space left on device', 'DISK_FULL'],
    ['request timed out after 15000ms', 'TIMEOUT'],
    ['401 Unauthorized', 'MODEL_AUTH'],
    ['429 Too Many Requests', 'MODEL_RATE_LIMIT'],
    ['ENOENT: no such file or directory, open C:\\work\\a.txt', 'FILE_NOT_FOUND'],
    ['something weird happened', 'UNKNOWN']
  ]
  for (const [message, expected] of cases) {
    const got = classifyError(message).code
    if (got !== expected) {
      throw new Error(`classifyError(${JSON.stringify(message)}) => ${got}, expected ${expected}`)
    }
  }

  const clean = sanitizeArgs({
    apiKey: 'sk-secret',
    command: 'x'.repeat(600),
    nested: { token: 'abc', path: 'a' }
  })
  if (clean.apiKey !== '***' || (clean.nested as Record<string, unknown>).token !== '***') {
    throw new Error(`sanitizeArgs did not redact secrets: ${JSON.stringify(clean)}`)
  }
  if (typeof clean.command !== 'string' || !clean.command.endsWith('…（已截断）')) {
    throw new Error('sanitizeArgs did not truncate long strings')
  }

  const recorder = new DiagnosticRecorder(tempRoot)
  recorder.note('read_file', true)
  recorder.note('execute', false, 'ERROR: 没有识别到墙体图层')
  const diag = recorder.record({
    kind: 'tool-error',
    tool: 'execute',
    args: { command: 'python plan_extract.py', apiKey: 'sk-1' },
    message: 'ERROR: 没有识别到墙体图层，请用 --wall-layer 指定'
  })
  if (diag.code !== 'CAD_NO_WALL_LAYER') throw new Error(`Unexpected code: ${diag.code}`)
  if (diag.recent.length !== 2) throw new Error(`Expected 2 recent entries, got ${diag.recent.length}`)
  if ((diag.args as Record<string, unknown>).apiKey !== '***') throw new Error('args were not redacted')

  const lastPath = join(diagnosticsDir(tempRoot), 'last-error.json')
  const historyPath = join(diagnosticsDir(tempRoot), 'errors.jsonl')
  if (!existsSync(lastPath)) throw new Error('last-error.json was not written')
  const saved = JSON.parse(readFileSync(lastPath, 'utf8')) as { code: string; recent: unknown[] }
  if (saved.code !== 'CAD_NO_WALL_LAYER' || saved.recent.length !== 2) {
    throw new Error(`last-error.json content mismatch: ${JSON.stringify(saved)}`)
  }
  if (!existsSync(historyPath) || readFileSync(historyPath, 'utf8').trim().split('\n').length !== 1) {
    throw new Error('errors.jsonl was not appended')
  }

  const hint = formatDiagnosticHint(diag)
  if (!hint.includes('[诊断 CAD_NO_WALL_LAYER]') || !hint.includes('--wall-layer')) {
    throw new Error(`formatDiagnosticHint output unexpected: ${hint}`)
  }

  clearLastError(tempRoot)
  if (existsSync(lastPath)) throw new Error('clearLastError did not remove last-error.json')
  if (!existsSync(historyPath)) throw new Error('clearLastError removed error history')
  console.log('✅ [Diagnostics] classify + redact + persist + clear passed')
}

async function verifyDocuments(tempRoot: string): Promise<void> {
  const tokens = tokenizeQuery('无障碍坡道')
  if (!tokens.includes('坡道')) throw new Error(`tokenizeQuery missed 2-gram: ${tokens.join(',')}`)
  if (scoreText('无障碍坡道设置扶手', tokens, '无障碍坡道') <= 0) throw new Error('scoreText returned no score')

  const folder = join(tempRoot, 'docs')
  mkdirSync(folder, { recursive: true })
  writeFileSync(
    join(folder, '任务书.md'),
    '# 任务书\n\n本项目要求消防水泵房设置排水地漏，并做无障碍坡道。\n\n地下车库净高不低于 2.2 米。',
    'utf8'
  )
  writeFileSync(join(folder, 'notes.txt'), '会议室需要吸音处理。', 'utf8')

  const [tool] = createDocumentTools({ documentFolder: folder, pythonExe: 'python' })
  const searchRes = JSON.parse((await tool.invoke({ query: '消防水泵房 地漏' })) as string) as {
    vectorUsed: boolean
    total: number
    hits: Array<{ file: string; text: string }>
  }
  if (searchRes.total === 0) throw new Error('search_documents returned no hits')
  if (!searchRes.hits[0].file.includes('任务书')) {
    throw new Error(`Unexpected top hit: ${JSON.stringify(searchRes.hits[0])}`)
  }
  if (searchRes.vectorUsed !== false) throw new Error('vectorUsed should be false (keyword retrieval)')

  const listRes = JSON.parse((await tool.invoke({ query: '', action: 'list' })) as string) as {
    files: Array<{ file: string }>
  }
  if (listRes.files.length !== 2) throw new Error(`Expected 2 indexed files, got ${listRes.files.length}`)
  if (!existsSync(join(folder, '.design-agent-doc-index.json'))) {
    throw new Error('document index cache was not written')
  }

  // 目录没配好时要给出可操作的提示，而不是抛错
  const [emptyTool] = createDocumentTools({ documentFolder: join(tempRoot, 'missing'), pythonExe: 'python' })
  const emptyMsg = (await emptyTool.invoke({ query: '任意' })) as string
  if (!emptyMsg.includes('尚未配置')) throw new Error(`Unexpected empty-folder reply: ${emptyMsg}`)

  // 规范库同标准号按年份自动判新旧 + 删文件后 FTS5 清理与状态恢复
  const regDir = join(tempRoot, 'reg-versions')
  mkdirSync(regDir, { recursive: true })
  const oldFile = join(regDir, 'GB 50016-2014 建筑设计防火规范.md')
  const newFile = join(regDir, 'GB 50016-2014（2018年版）建筑设计防火规范.md')
  writeFileSync(oldFile, '### 5.5.17\n公共建筑安全出口距离不应大于40m。\n', 'utf8')
  writeFileSync(newFile, '### 5.5.17\n公共建筑安全出口距离不应大于40m，老年人照料设施有更严要求。\n', 'utf8')
  const regTool = createLocalRegulationTools({
    rootDir: regDir,
    regulationFolder: regDir,
    pythonExe: 'python',
    recordToolData: () => {}
  }).find((t) => t.name === TOOL_NAMES.RETRIEVE_REGULATION_CHUNKS)!
  const allParsed = JSON.parse((await regTool.invoke({ query: '公共建筑安全出口距离' })) as string) as {
    chunks: Array<{ standardName: string; validityStatus: string; supersededBy?: string }>
  }
  if (
    allParsed.chunks.length < 2 ||
    !allParsed.chunks[0].standardName.includes('2018年版') ||
    !allParsed.chunks[1].validityStatus.includes('旧版本')
  ) {
    throw new Error(`规范同标准号新旧版本判别异常：${JSON.stringify(allParsed.chunks)}`)
  }
  const currentParsed = JSON.parse(
    (await regTool.invoke({ query: '公共建筑安全出口距离', current_only: true })) as string
  ) as { chunks: Array<{ standardName: string }> }
  if (currentParsed.chunks.length !== 1 || !currentParsed.chunks[0].standardName.includes('2018年版')) {
    throw new Error(`current_only 未过滤同标准号旧版本：${JSON.stringify(currentParsed.chunks)}`)
  }
  rmSync(newFile, { force: true })
  const afterDelete = JSON.parse(
    (await regTool.invoke({ query: '公共建筑安全出口距离', current_only: true })) as string
  ) as { chunks: Array<{ standardName: string; validityStatus: string }> }
  if (afterDelete.chunks.length !== 1 || afterDelete.chunks[0].validityStatus.includes('旧版本')) {
    throw new Error(`删除新版规范后旧版未自动恢复状态：${JSON.stringify(afterDelete.chunks)}`)
  }

  console.log('✅ [Documents] index + search + list + missing-folder + reg-version supersede/delete passed')
}

async function verifySkillAuthoring(tempRoot: string): Promise<void> {
  const overlay = join(tempRoot, 'skills-overlay')
  const bundled = join(tempRoot, 'bundled-skills')
  mkdirSync(join(bundled, 'cad'), { recursive: true })
  writeFileSync(join(bundled, 'cad', 'SKILL.md'), '---\nname: cad\n---\n内置\n', 'utf8')

  const [tool] = createSkillAuthoringTool({ overlayRoot: overlay, bundledSkillsRoot: bundled })
  const body = '## 什么时候用\n核对墙体工程量时使用。\n\n## 步骤\n先 plan_quantity 再对图。'

  const first = JSON.parse(
    (await tool.invoke({ name: 'wall-quantity-check', description: '用户要核对墙体工程量时使用', body })) as string
  ) as { ok: boolean; path: string }
  if (!first.ok) throw new Error(`save_skill failed: ${JSON.stringify(first)}`)
  const saved = readFileSync(first.path, 'utf8')
  if (!saved.startsWith('---\nname: wall-quantity-check\n')) throw new Error(`frontmatter missing: ${saved.slice(0, 60)}`)
  if (!saved.includes('## 什么时候用')) throw new Error('body missing from saved skill')

  const dup = JSON.parse(
    (await tool.invoke({ name: 'wall-quantity-check', description: '重复保存同名技能应当被拒绝', body })) as string
  ) as { ok: boolean; reason?: string }
  if (dup.ok || dup.reason !== 'exists') throw new Error(`duplicate save was not rejected: ${JSON.stringify(dup)}`)

  const overwritten = JSON.parse(
    (await tool.invoke({
      name: 'wall-quantity-check',
      description: '用户要核对墙体工程量时使用',
      body,
      overwrite: true
    })) as string
  ) as { ok: boolean }
  if (!overwritten.ok) throw new Error('overwrite=true did not replace the skill')

  // 正文自带 frontmatter 时要被剥掉，不能顶掉工具生成的 name
  const [tool2] = createSkillAuthoringTool({ overlayRoot: join(tempRoot, 'overlay-2') })
  const stripped = JSON.parse(
    (await tool2.invoke({
      name: 'strip-check',
      description: '检查正文 frontmatter 被剥离',
      body: '---\nname: hacked\n---\n\n## 正文\n正常内容在这里，长度足够通过正文校验。'
    })) as string
  ) as { ok: boolean; path: string }
  if (!stripped.ok) throw new Error('strip-check save failed')
  const strippedText = readFileSync(stripped.path, 'utf8')
  if (strippedText.includes('name: hacked')) throw new Error('body frontmatter was not stripped')
  if (!strippedText.includes('name: strip-check')) throw new Error('generated frontmatter missing')

  // 越界技能名必须被 schema 拦掉
  let rejected = false
  try {
    await tool.invoke({ name: '../../evil', description: '越界路径应当被拒绝', body })
  } catch {
    rejected = true
  }
  if (!rejected) throw new Error('path-traversal skill name was accepted')

  // 未显式 overwrite 时禁止静默覆盖随包内置技能
  const shadowBlocked = JSON.parse(
    (await tool.invoke({
      name: 'cad',
      description: '尝试未确认覆盖内置 cad 技能应当被拦截',
      body
    })) as string
  ) as { ok: boolean; reason?: string }
  if (shadowBlocked.ok || shadowBlocked.reason !== 'shadows-bundled') {
    throw new Error(`bundled skill shadow was not blocked: ${JSON.stringify(shadowBlocked)}`)
  }

  // 显式 overwrite=true 覆盖随包技能要给出警告
  const shadow = JSON.parse(
    (await tool.invoke({
      name: 'cad',
      description: '用户需要覆盖内置 cad 技能时使用',
      body,
      overwrite: true
    })) as string
  ) as { ok: boolean; warning?: string }
  if (!shadow.ok || !shadow.warning) throw new Error(`shadowing warning missing: ${JSON.stringify(shadow)}`)

  console.log('✅ [Skill Authoring] save + duplicate guard + overwrite + frontmatter strip + traversal guard passed')
}

async function verifyFeatureSkills(): Promise<void> {
  const skillsRoot = join(process.cwd(), 'resources', 'skills')
  const catalogPath = join(process.cwd(), 'src', 'renderer', 'src', 'config', 'featureCatalog.json')
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8')) as Array<{
    featureCode: string
    skills?: string[]
    skillsIfConnected?: string[]
    templates?: string[]
  }>

  if (catalog.length !== 56) throw new Error(`目录应为 56 条，实际 ${catalog.length}`)

  const noSkills: string[] = []
  const badSkill: string[] = []
  const badTemplate: string[] = []
  const templateOutsideSkills: string[] = []

  for (const item of catalog) {
    const skills = item.skills ?? []
    if (skills.length === 0) noSkills.push(item.featureCode)
    for (const skill of [...skills, ...(item.skillsIfConnected ?? [])]) {
      if (!existsSync(join(skillsRoot, skill, 'SKILL.md'))) badSkill.push(`${item.featureCode}→${skill}`)
    }
    for (const template of item.templates ?? []) {
      if (!existsSync(join(skillsRoot, template))) badTemplate.push(`${item.featureCode}→${template}`)
      const owner = template.split('/')[0]
      if (!skills.includes(owner)) templateOutsideSkills.push(`${item.featureCode}→${template}`)
    }
  }

  if (noSkills.length > 0) throw new Error(`这些功能没有绑定技能：${noSkills.join('、')}`)
  if (badSkill.length > 0) throw new Error(`技能目录不存在：${badSkill.join('、')}`)
  if (badTemplate.length > 0) throw new Error(`子模板文件不存在：${badTemplate.join('、')}`)
  if (templateOutsideSkills.length > 0) {
    throw new Error(`子模板不在已绑定的技能下：${templateOutsideSkills.join('、')}`)
  }

  const withTemplates = catalog.filter((c) => (c.templates?.length ?? 0) > 0).length

  // 子模板孤儿检查：image-prompt-rewrite 下每个 .md 都必须被「目录绑定」或「SKILL.md 路由表」引用。
  // 只查这一个技能——其他技能的 references 由各自的执行流程动态加载，全局套用会误报上百条。
  const iprDir = join(skillsRoot, 'image-prompt-rewrite')
  const iprSkill = readFileSync(join(iprDir, 'SKILL.md'), 'utf8')
  const routed = new Set<string>()
  for (const line of iprSkill.split(/\r?\n/)) {
    const hit = /^\|\s*[^|]+\|\s*[^|]+\|\s*`([^`]+\.md)`/.exec(line)
    if (hit) routed.add(hit[1])
  }
  if (routed.size < 10) {
    throw new Error(`没能从 image-prompt-rewrite/SKILL.md 解析出路由表（只解析到 ${routed.size} 条）`)
  }
  const fromCatalog = new Set<string>()
  for (const item of catalog) {
    for (const template of item.templates ?? []) {
      if (template.startsWith('image-prompt-rewrite/')) {
        fromCatalog.add(template.slice('image-prompt-rewrite/'.length))
      }
    }
  }
  const orphans = readdirSync(iprDir)
    .filter((name) => name.endsWith('.md') && name !== 'SKILL.md')
    .filter((name) => !routed.has(name) && !fromCatalog.has(name))
  if (orphans.length > 0) {
    throw new Error(`这些子模板既没进 SKILL.md 路由表、也没被目录引用：${orphans.join('、')}`)
  }

  console.log(
    `✅ [FeatureSkills] 56 项全部绑定技能，${withTemplates} 项带子模板；image-prompt-rewrite 路由 ${routed.size} 条，无孤儿模板`
  )

  // 全局子文档孤儿检查：技能目录里每个 .md 都必须被技能内某个文件提到。
  // 比较大小写不敏感（pdf 的 SKILL.md 写 REFERENCE.md，磁盘是 reference.md），
  // 并接受 `<目录>/*.md` 通配（ppt-master 的 image-palettes 由清单按通配加载）。
  const orphanDocs: string[] = []
  for (const entry of readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const skillDir = join(skillsRoot, entry.name)
    const rels = readdirSync(skillDir, { recursive: true }) as string[]
    const textFiles = rels.filter((rel) => /\.(md|py|json|rb|js|cjs|mjs)$/i.test(rel))
    const blob = textFiles
      .map((rel) => readFileSync(join(skillDir, rel), 'utf8').toLowerCase())
      .join('\n')
    for (const rel of rels) {
      if (!rel.toLowerCase().endsWith('.md') || basename(rel) === 'SKILL.md') continue
      const name = basename(rel).toLowerCase()
      if (blob.includes(name)) continue
      if (blob.includes(`${basename(dirname(join(skillDir, rel)))}/*.md`)) continue
      orphanDocs.push(`${entry.name}/${rel.split(/[\\/]/).join('/')}`)
    }
  }
  if (orphanDocs.length > 0) {
    throw new Error(`这些技能子文档既没被技能内任何文件提到、也没被通配加载：${orphanDocs.join('、')}`)
  }
  console.log('✅ [SkillDocs] 全部技能子文档都能从技能内部被找到，无孤儿文档')
}

async function verifySubagentToolRegistry(tempRoot: string): Promise<void> {
  const signal = new AbortController().signal
  const workspaceTools = createWorkspaceTools({
    rootDir: tempRoot,
    signal,
    requireApproval: async () => {},
    recordToolData: () => {},
    onTodosChange: () => {}
  })
  const planTools = createPlanTools({
    rootDir: tempRoot,
    pythonExe: 'python',
    skillsRoot: join(process.cwd(), 'resources', 'skills'),
    signal
  })
  const regTools = createLocalRegulationTools({
    rootDir: tempRoot,
    regulationFolder: join(process.cwd(), 'resources', 'regulations'),
    pythonExe: 'python',
    recordToolData: () => {}
  })
  const docTools = createDocumentTools({ documentFolder: tempRoot, pythonExe: 'python' })
  const inspTool = createSearchInspirationTool({
    inspirationFolder: tempRoot,
    signal,
    recordToolData: () => {}
  })
  const webTool = createWebSearchTool({
    config: { enabled: true, provider: 'duckduckgo' },
    signal,
    recordToolData: () => {}
  })
  const subagentImageGenConfig: ImageGenConfig = {
    enabled: true,
    baseUrl: 'http://127.0.0.1:1/v1',
    apiKey: 'test-key',
    model: 'test-image-model',
    // 声明为方舟渠道（多参考图），并开启深度 / 毛坯 / 视频协议：
    // estimate_depth / generate_mesh_draft / generate_video 都是条件注册的，
    // 不打开对应协议就不会被构造，审批闸门检查会误报「未注册」
    channels: [
      {
        id: 'primary',
        name: '主渠道',
        enabled: true,
        baseUrl: 'http://127.0.0.1:1/v1',
        apiKey: 'test-key',
        model: 'test-image-model',
        protocol: 'ark',
        roles: ['structure'],
        depth: { enabled: true },
        meshGen: { enabled: true },
        video: { enabled: true }
      }
    ]
  }
  const imageTools = createImageTools({
    rootDir: tempRoot,
    imageGenConfig: subagentImageGenConfig,
    signal,
    requireApproval: async () => {},
    waitForImageEdit: async () => ({ action: 'cancel' }),
    recordToolData: () => {}
  })
  // 与生产 turnTools 调用同一装配函数，测试不再手工拼清单
  const subagentPool: DynamicStructuredTool[] = buildSubagentToolPool({
    workspaceTools,
    planTools,
    regulationTools: regTools,
    documentTools: docTools,
    inspirationTool: inspTool,
    webSearchTool: webTool,
    webFetchTool: createWebFetchTool({ signal })
  })
  // 主智能体专属的审批工具只用于校验审批闸门名称已注册，不混入子智能体可用集合
  const mainApprovalTools: DynamicStructuredTool[] = [
    ...imageTools,
    ...createModelingTools({
      rootDir: tempRoot,
      imageGenConfig: subagentImageGenConfig,
      signal,
      recordToolData: () => {}
    }),
    ...createVideoTools({
      rootDir: tempRoot,
      imageGenConfig: subagentImageGenConfig,
      signal,
      requireApproval: async () => {},
      recordToolData: () => {}
    }),
    createModelingGateTool({ rootDir: tempRoot, recordToolData: () => {} }),
    ...createModelingPrecisionTools({ rootDir: tempRoot, allowedReadPaths: [], recordToolData: () => {} })
  ]
  const allSubTools: DynamicStructuredTool[] = [...subagentPool, ...mainApprovalTools]
  const subagentNames = new Set(subagentPool.map((t) => t.name))
  const realNames = new Set(allSubTools.map((t) => t.name))
  if (
    subagentNames.has(TOOL_NAMES.REVIEW_PLAN) ||
    subagentNames.has(TOOL_NAMES.SUBMIT_REGULATION_EVIDENCE) ||
    !subagentNames.has(TOOL_NAMES.WEB_FETCH)
  ) {
    throw new Error(`子智能体工具池过滤异常：${[...subagentNames].join(', ')}`)
  }

  const missing: string[] = []
  for (const [role, allow] of Object.entries(ROLE_TOOL_ALLOWLISTS)) {
    for (const toolName of allow) {
      if (!(ALL_BUILTIN_TOOL_NAMES as ReadonlySet<string>).has(toolName) || !subagentNames.has(toolName)) {
        missing.push(`${role}:${toolName}`)
      }
    }
  }
  if (missing.length > 0) {
    throw new Error(`子智能体白名单存在未注册工具名：${missing.join(', ')}`)
  }

  // 审批闸门必须全部来自常量表，且真实注册过
  const gatedMissing = [...APPROVAL_GATED_TOOL_NAMES].filter(
    (toolName) => !(ALL_BUILTIN_TOOL_NAMES as ReadonlySet<string>).has(toolName) || !realNames.has(toolName)
  )
  if (gatedMissing.length > 0) {
    throw new Error(`审批闸门存在未注册工具名：${gatedMissing.join(', ')}`)
  }

  // 实际构造出来的工具必须全部登记在 TOOL_NAMES 里
  const unregistered = [...realNames].filter((name) => !(ALL_BUILTIN_TOOL_NAMES as ReadonlySet<string>).has(name))
  if (unregistered.length > 0) {
    throw new Error(`工具定义未登记到 TOOL_NAMES：${unregistered.join(', ')}`)
  }

  // 源码里不允许再出现字面量工具名：工具定义与审批调用都必须引用 TOOL_NAMES
  const toolsDir = join(process.cwd(), 'src', 'runtime', 'tools')
  const scanTargets = [
    ...readdirSync(toolsDir)
      .filter((file) => file.endsWith('.ts'))
      .map((file) => join(toolsDir, file)),
    join(process.cwd(), 'src', 'runtime', 'index.ts')
  ]
  const literalDefs: string[] = []
  const literalApprovals: string[] = []
  for (const file of scanTargets) {
    const content = readFileSync(file, 'utf8')
    for (const match of content.matchAll(/new DynamicStructuredTool\(\{\s*name:\s*'([^']+)'/g)) {
      literalDefs.push(`${basename(file)}:${match[1]}`)
    }
    for (const match of content.matchAll(/requireApproval\(\s*'([^']+)'/g)) {
      literalApprovals.push(`${basename(file)}:${match[1]}`)
    }
  }
  if (literalDefs.length > 0 || literalApprovals.length > 0) {
    throw new Error(
      `发现字面量工具名：定义[${literalDefs.join(', ')}] 审批[${literalApprovals.join(', ')}]`
    )
  }

  const fakeMcpTools = Array.from({ length: 16 }, (_, idx) =>
    new DynamicStructuredTool({
      name: `sketchup__op_${idx}`,
      description: `op ${idx}`,
      schema: z.object({}),
      func: async () => 'ok'
    })
  )
  const deferred = createDeferredMcpTools(fakeMcpTools, [])
  const poolWithMcp = [...subagentPool, fakeMcpTools[0], ...deferred.initialTools]

  const generalNames = new Set(selectToolsForSubagentRole(undefined, poolWithMcp).tools.map((t) => t.name))
  if (
    !generalNames.has(TOOL_NAMES.WEB_FETCH) ||
    !generalNames.has(TOOL_NAMES.WEB_SEARCH) ||
    !generalNames.has(TOOL_NAMES.WRITE_FILE) ||
    !generalNames.has('sketchup__op_0')
  ) {
    throw new Error(`general 角色工具集合异常：${[...generalNames].join(', ')}`)
  }

  const researchNames = new Set(selectToolsForSubagentRole('research', poolWithMcp).tools.map((t) => t.name))
  if (
    !researchNames.has(TOOL_NAMES.SEARCH_DOCUMENTS) ||
    !researchNames.has(TOOL_NAMES.RETRIEVE_REGULATION_CHUNKS) ||
    !researchNames.has(TOOL_NAMES.WEB_SEARCH) ||
    !researchNames.has(TOOL_NAMES.WEB_FETCH) ||
    researchNames.has(TOOL_NAMES.WRITE_FILE) ||
    researchNames.has(TOOL_NAMES.EXECUTE) ||
    researchNames.has('sketchup__op_0')
  ) {
    throw new Error(`research 角色工具集合异常：${[...researchNames].join(', ')}`)
  }

  const cadNames = new Set(selectToolsForSubagentRole('cad-analyzer', poolWithMcp).tools.map((t) => t.name))
  if (
    !cadNames.has(TOOL_NAMES.PLAN_EXTRACT) ||
    !cadNames.has(TOOL_NAMES.SEARCH_DOCUMENTS) ||
    !cadNames.has(TOOL_NAMES.WEB_SEARCH) ||
    !cadNames.has(TOOL_NAMES.WEB_FETCH) ||
    cadNames.has(TOOL_NAMES.WRITE_FILE)
  ) {
    throw new Error(`cad-analyzer 角色工具集合异常：${[...cadNames].join(', ')}`)
  }

  const modelerNames = new Set(selectToolsForSubagentRole('modeler', poolWithMcp).tools.map((t) => t.name))
  if (
    !modelerNames.has('sketchup__op_0') ||
    !modelerNames.has(TOOL_NAMES.MCP_TOOLS) ||
    !modelerNames.has(TOOL_NAMES.TOOL_SEARCH) ||
    !modelerNames.has(TOOL_NAMES.WRITE_FILE) ||
    modelerNames.has(TOOL_NAMES.WEB_FETCH)
  ) {
    throw new Error(`modeler 角色工具集合异常：${[...modelerNames].join(', ')}`)
  }

  console.log(
    '✅ [SubagentTools] 白名单 / 审批闸门 / 工具定义全部对齐 TOOL_NAMES（含 search_documents / plan_* / MCP），无字面量工具名'
  )
}

async function verifyMcpConnectionPool(tempRoot: string): Promise<void> {
  const mockServerPath = join(tempRoot, 'mock-mcp-stdio.mjs')
  writeFileSync(
    mockServerPath,
    [
      "import readline from 'node:readline'",
      'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })',
      'const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n")',
      'rl.on("line", (line) => {',
      '  const text = line.trim()',
      '  if (!text) return',
      '  let msg',
      '  try { msg = JSON.parse(text) } catch { return }',
      '  if (msg.method === "initialize") {',
      '    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: msg.params?.protocolVersion || "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "mock-mcp", version: "1.0.0" } } })',
      '  } else if (msg.method === "tools/list") {',
      '    send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "ping_pid", description: "return child pid", inputSchema: { type: "object", properties: { tag: { type: "string" } } } }] } })',
      '  } else if (msg.method === "tools/call") {',
      '    const tag = msg.params?.arguments?.tag ?? ""',
      '    send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: `pid=${process.pid};tag=${tag}` }] } })',
      '  } else if (msg.id !== undefined) {',
      '    send({ jsonrpc: "2.0", id: msg.id, result: {} })',
      '  }',
      '})'
    ].join('\n'),
    'utf8'
  )

  const spec = {
    name: 'mockcad',
    label: 'MockCAD',
    description: '测试用 MCP 连接器',
    command: process.execPath,
    args: [mockServerPath]
  }

  await closeAllPooledMcpServers()
  setMcpPoolIdleTtlMs(10000)
  try {
    // 1. 首次建连 + 调用工具 + 归还租约
    const approvals1: string[] = []
    const bundle1 = await connectMcpServers([spec], async (name) => {
      approvals1.push(name)
    })
    if (bundle1.failedServers.length !== 0 || bundle1.tools.length !== 1) {
      throw new Error(`首次 MCP 建连失败：${JSON.stringify(bundle1.serverPrompts)}`)
    }
    const res1 = String(await bundle1.tools[0].invoke({ tag: 'turn1' }))
    const pid1 = Number(/pid=(\d+)/.exec(res1)?.[1] ?? 0)
    if (!pid1 || approvals1[0] !== 'mockcad__ping_pid') {
      throw new Error(`首次调用结果异常：${res1}`)
    }
    const statsActive = getMcpPoolStats()
    if (statsActive.length !== 1 || statsActive[0].refCount !== 1 || statsActive[0].pid !== pid1) {
      throw new Error(`连接池活跃统计异常：${JSON.stringify(statsActive)}`)
    }
    await bundle1.closeAll()
    const statsIdle = getMcpPoolStats()
    if (statsIdle.length !== 1 || statsIdle[0].refCount !== 0) {
      throw new Error(`归还租约后连接应保持池化：${JSON.stringify(statsIdle)}`)
    }

    // 2. 第二轮复用同一子进程 PID，并验证每轮独立绑定审批回调
    const approvals2: string[] = []
    const bundle2 = await connectMcpServers([spec], async (name) => {
      approvals2.push(name)
    })
    const res2 = String(await bundle2.tools[0].invoke({ tag: 'turn2' }))
    const pid2 = Number(/pid=(\d+)/.exec(res2)?.[1] ?? 0)
    if (pid2 !== pid1) {
      throw new Error(`第二轮未复用连接池：pid1=${pid1}, pid2=${pid2}`)
    }
    if (approvals2.length !== 1 || approvals1.length !== 1) {
      throw new Error(`每轮审批回调隔离失败：a1=${approvals1.length}, a2=${approvals2.length}`)
    }
    await bundle2.closeAll()

    // 3. checkSingleMcpServer 复用热连接且不重起进程
    const probe = await checkSingleMcpServer(spec)
    if (!probe.ok || probe.toolCount !== 1 || getMcpPoolStats()[0]?.pid !== pid1) {
      throw new Error(`checkSingleMcpServer 复用验证失败：${JSON.stringify(probe)}`)
    }

    // 4. 子进程意外退出后自动淘汰并在下次获取时重建新进程
    process.kill(pid1)
    await new Promise((r) => setTimeout(r, 150))
    const bundle3 = await connectMcpServers([spec], async () => {})
    const res3 = String(await bundle3.tools[0].invoke({ tag: 'after-crash' }))
    const pid3 = Number(/pid=(\d+)/.exec(res3)?.[1] ?? 0)
    if (!pid3 || pid3 === pid1) {
      throw new Error(`子进程崩溃后未自动重连：pid1=${pid1}, pid3=${pid3}`)
    }

    // 5. 空闲 TTL 到期后自动回收子进程
    setMcpPoolIdleTtlMs(80)
    await bundle3.closeAll()
    await new Promise((r) => setTimeout(r, 240))
    if (getMcpPoolStats().length !== 0) {
      throw new Error(`空闲 TTL 到期后未回收连接：${JSON.stringify(getMcpPoolStats())}`)
    }

    // 6. 连续 3 次握手失败触发熔断，第 4 次直接跳过不再等超时
    const failingSpec = {
      name: 'mockfail',
      label: 'MockFail',
      description: '连续失败测试连接器',
      command: process.execPath,
      args: ['-e', 'process.exit(1)']
    }
    for (let i = 0; i < 3; i++) {
      const bundle = await connectMcpServers([failingSpec], async () => {})
      if (bundle.failedServers.length !== 1) {
        throw new Error(`第 ${i + 1} 次失败未记录`)
      }
      await bundle.closeAll()
    }
    if (!getMcpQuarantineSnapshot().some((q) => q.name === 'mockfail')) {
      throw new Error(`连续 3 次失败后未熔断：${JSON.stringify(getMcpQuarantineSnapshot())}`)
    }
    const startedAt = Date.now()
    const bundle4 = await connectMcpServers([failingSpec], async () => {})
    const elapsed = Date.now() - startedAt
    if (bundle4.failedServers.length !== 1 || elapsed > 1000) {
      throw new Error(`熔断后仍尝试重连：elapsed=${elapsed}ms`)
    }
    if (!bundle4.serverPrompts.join('\n').includes('暂停自动重连')) {
      throw new Error('熔断提示未进入 mcp-status')
    }
  } finally {
    await closeAllPooledMcpServers()
    resetMcpPoolIdleTtlMs()
    resetMcpQuarantine()
  }

  // 6. 连接器包只读更新检查：未配置更新源 / 本地 HTTP 索引 / 版本比较
  {
    const resRoot = mkdtempSync(join(tmpdir(), 'design-agent-mcp-index-'))
    let server: ReturnType<typeof createServer> | null = null
    try {
      mkdirSync(join(resRoot, 'mcp', 'sketchup'), { recursive: true })
      writeFileSync(
        join(resRoot, 'mcp', 'sketchup', '.design-agent-mcp.json'),
        JSON.stringify({ version: '1.0.0' }),
        'utf8'
      )
      const mgr = new McpConnectorManager(join(resRoot, 'userdata'), resRoot)
      const prevEnv = process.env.DESIGN_AGENT_MCP_INDEX_URL
      try {
        delete process.env.DESIGN_AGENT_MCP_INDEX_URL
        const unconfigured = await mgr.checkPackageUpdates(true)
        if (unconfigured.configured || unconfigured.updates.length !== 0) {
          throw new Error(`未配置更新源时应返回 configured=false：${JSON.stringify(unconfigured)}`)
        }

        server = createServer((_req, res) => {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(
            JSON.stringify({
              schema: 1,
              servers: { sketchup: { version: '1.2.0', notes: 'new' }, blender: { version: '2.0.0' } }
            })
          )
        })
        await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
        const addr = server.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        process.env.DESIGN_AGENT_MCP_INDEX_URL = `http://127.0.0.1:${port}/index.json`

        const checked = await mgr.checkPackageUpdates(true)
        if (!checked.configured || checked.error) {
          throw new Error(`更新检查失败：${JSON.stringify(checked)}`)
        }
        const sk = checked.updates.find((u) => u.name === 'sketchup')
        const bl = checked.updates.find((u) => u.name === 'blender')
        if (!sk || sk.current !== '1.0.0' || sk.latest !== '1.2.0') {
          throw new Error(`sketchup 版本比较异常：${JSON.stringify(checked.updates)}`)
        }
        if (!bl || bl.current !== undefined) {
          throw new Error(`本地没有的包应标记为无 current：${JSON.stringify(checked.updates)}`)
        }
      } finally {
        if (prevEnv === undefined) delete process.env.DESIGN_AGENT_MCP_INDEX_URL
        else process.env.DESIGN_AGENT_MCP_INDEX_URL = prevEnv
      }
    } finally {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()))
      rmSync(resRoot, { recursive: true, force: true })
    }
  }

  console.log('✅ [McpPool] 连接复用(同 PID) + 按轮绑定审批 + 崩溃自愈重连 + 空闲 TTL 自动回收 + 包版本只读检查全部通过')
}

async function verifyProjectProfileMerge(): Promise<void> {
  const meta = {
    domain: '室内',
    projectType: '新中式茶室',
    region: '北京',
    area: '280㎡',
    budget: '60万',
    brief: '客户要一个安静的新中式茶室'
  }
  const profile = applyMetaToProfile(emptyProfile(), meta)
  if (
    profile.domain !== '室内' ||
    profile.building_type !== '新中式茶室' ||
    profile.location !== '北京' ||
    profile.total_area_m2 !== 280 ||
    profile.budget?.total !== 600000 ||
    profile.brief !== meta.brief
  ) {
    throw new Error(`基本档案合并到 project.json 失败：${JSON.stringify(profile)}`)
  }

  const back = profileToMeta(profile)
  if (back.domain !== '室内' || back.area !== '280' || back.budget !== '600000') {
    throw new Error(`project.json 回读为基本档案失败：${JSON.stringify(back)}`)
  }

  const numeric = applyMetaToProfile(profile, { budget: '800000' })
  if (numeric.budget?.total !== 800000 || numeric.budget?.note !== undefined) {
    throw new Error(`数字预算未写入 total：${JSON.stringify(numeric.budget)}`)
  }

  const cleared = applyMetaToProfile(profile, { region: '' })
  if (cleared.location !== undefined) {
    throw new Error('清空地区后 project.json 仍保留 location')
  }

  const summary = summarizeProfile(profile)
  if (!summary.includes('领域：室内') || !summary.includes(`简介：${meta.brief}`)) {
    throw new Error(`项目档案摘要缺少领域/简介：${summary}`)
  }

  // 全局偏好：remember(scope="global") 写入指定文件，提示词能注入
  const tempRoot = mkdtempSync(join(tmpdir(), 'design-agent-prefs-verify-'))
  const prefsFile = join(tempRoot, 'global-preferences.md')
  const prevPrefs = process.env.DESIGN_AGENT_GLOBAL_PREFS
  process.env.DESIGN_AGENT_GLOBAL_PREFS = prefsFile
  try {
    const tools = createWorkspaceTools({
      rootDir: tempRoot,
      signal: new AbortController().signal,
      requireApproval: async () => {},
      recordToolData: () => {},
      onTodosChange: () => {}
    })
    const remember = tools.find((tool) => tool.name === TOOL_NAMES.REMEMBER)
    if (!remember) throw new Error('remember 工具未注册')
    await remember.invoke({ note: '出图默认 16:9', scope: 'global' })
    const written = readFileSync(prefsFile, 'utf8')
    if (!written.includes('出图默认 16:9')) throw new Error('全局偏好未写入文件')

    const prompt = buildSupervisorSystemPrompt({
      rootDir: tempRoot,
      skillsRoot: join(process.cwd(), 'resources', 'skills'),
      skills: [],
      globalPreferences: written
    })
    if (!prompt.includes('全局偏好') || !prompt.includes('出图默认 16:9')) {
      throw new Error('系统提示词未注入全局偏好')
    }
  } finally {
    if (prevPrefs === undefined) delete process.env.DESIGN_AGENT_GLOBAL_PREFS
    else process.env.DESIGN_AGENT_GLOBAL_PREFS = prevPrefs
    rmSync(tempRoot, { recursive: true, force: true })
  }

  // 方案分支：create → 改档案 → create → compare → switch
  const schemeRoot = mkdtempSync(join(tmpdir(), 'design-agent-scheme-verify-'))
  try {
    const profilePath = join(schemeRoot, 'project.json')
    saveProjectProfile(profilePath, {
      ...emptyProfile(),
      total_area_m2: 100,
      rooms: [{ name: '客厅', area_m2: 20 }],
      decisions: [{ text: '保留承重墙' }]
    })
    const schemeTool = createProjectSchemeTool({ profilePath, rootDir: schemeRoot })
    await schemeTool.invoke({ action: 'create', name: '方案A' })

    const changed = loadProjectProfile(profilePath) ?? emptyProfile()
    changed.total_area_m2 = 120
    saveProjectProfile(profilePath, changed)
    await schemeTool.invoke({ action: 'create', name: '方案B', render_images: ['renders/b1.png'], quote_total: 188000 })

    const listed = String(await schemeTool.invoke({ action: 'list' }))
    if (!listed.includes('方案A') || !listed.includes('方案B') || !listed.includes('188000')) {
      throw new Error(`方案列表不完整：${listed}`)
    }
    const compared = String(await schemeTool.invoke({ action: 'compare' }))
    if (!compared.includes('方案A') || !compared.includes('方案B') || !compared.includes('120') || !compared.includes('188000') || !compared.includes('1 张')) {
      throw new Error(`方案对比表异常：${compared}`)
    }

    await schemeTool.invoke({ action: 'switch', name: '方案A' })
    const switched = loadProjectProfile(profilePath)
    if (
      !switched ||
      switched.total_area_m2 !== 100 ||
      switched.active_scheme !== 'S1' ||
      (switched.decisions ?? []).length !== 1
    ) {
      throw new Error(`方案切换失败：${JSON.stringify(switched)}`)
    }
    // 回归测试（Bug 3）：project_scheme 写入前自动拍快照，可回滚
    const schemeSnaps = listFileSnapshots({ filePath: profilePath, rootDir: schemeRoot })
    if (schemeSnaps.length === 0) {
      throw new Error('project_scheme 写入未生成版本快照')
    }
    // 回归测试（Bug 2）：删掉 S1 再建新方案，ID 应递增为 S3 而非重复 S2
    await schemeTool.invoke({ action: 'delete', id: 'S1' })
    await schemeTool.invoke({ action: 'create', name: '方案C' })
    const afterDeleteCreate = loadProjectProfile(profilePath)
    const ids = (afterDeleteCreate?.schemes ?? []).map((s) => s.id)
    if (new Set(ids).size !== ids.length || !ids.includes('S3')) {
      throw new Error(`删除旧方案后再新建出现 ID 冲突：${JSON.stringify(ids)}`)
    }
  } finally {
    rmSync(schemeRoot, { recursive: true, force: true })
  }

  // 回归测试（Bug 4）+ UI 快照：旧 project-meta.json 迁移后退役，清空字段不会复活
  const storeRoot = mkdtempSync(join(tmpdir(), 'design-agent-legacy-meta-'))
  try {
    const store = new LocalAppStore(storeRoot, storeRoot, join(process.cwd(), 'resources'))
    const proj = store.createProject('测试旧项目', join(storeRoot, 'proj-folder'))
    const projDir = join(storeRoot, 'workspaces', proj.id)
    mkdirSync(projDir, { recursive: true })
    writeFileSync(
      join(projDir, 'project-meta.json'),
      JSON.stringify({ region: '上海', budget: '30万' }, null, 2),
      'utf8'
    )
    const migrated = store.readProjectProfile(proj.id)
    if (migrated.location !== '上海' || migrated.budget?.total !== 300000) {
      throw new Error(`旧 project-meta.json 未正确迁移：${JSON.stringify(migrated)}`)
    }
    // 清空预算并保存，再次读取不应被旧文件复活
    const clearedProfile = applyMetaToProfile(migrated, { ...profileToMeta(migrated), budget: '' })
    store.saveProjectProfile(proj.id, clearedProfile)
    const reread = store.readProjectProfile(proj.id)
    if (reread.budget?.total !== undefined || reread.budget?.note !== undefined) {
      throw new Error(`清空后的字段被旧 project-meta.json 复活：${JSON.stringify(reread.budget)}`)
    }
    if (listFileSnapshots({ filePath: join(projDir, 'project.json'), rootDir: projDir }).length === 0) {
      throw new Error('store.saveProjectProfile 未生成快照')
    }
  } finally {
    rmSync(storeRoot, { recursive: true, force: true })
  }

  // 全局单价库支持 Excel (.xlsx) 导入 + 地区/生效日期元数据 + 自动推断 basis
  const priceRoot = mkdtempSync(join(tmpdir(), 'design-agent-price-xlsx-'))
  try {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('单价表')
    ws.addRow(['分类', '名称', '规格', '单价', '损耗率', '单位'])
    ws.addRow(['地面', '实木复合地板', '15mm', 280, '5%', '㎡'])
    ws.addRow(['墙面', '环保乳胶漆', '两底两面', 52, 0, '㎡'])
    ws.addRow(['门窗', '木质平开门', '含五金', 2400, 0, '樘'])
    const xlsxPath = join(priceRoot, 'beijing-prices.xlsx')
    await wb.xlsx.writeFile(xlsxPath)
    const targetJson = join(priceRoot, 'price-library.json')
    const imported = await importPriceLibraryFile(xlsxPath, targetJson, {
      region: '北京',
      effectiveDate: '2026-11'
    })
    if (!imported.ok || imported.stats.itemCount !== 3 || imported.stats.region !== '北京' || imported.stats.effectiveDate !== '2026-11') {
      throw new Error(`Excel 单价表导入失败：${JSON.stringify(imported)}`)
    }
    const savedLib = JSON.parse(readFileSync(targetJson, 'utf8')) as {
      items: Array<{ name: string; basis?: string; waste?: number; price: number }>
    }
    if (
      savedLib.items[0]?.basis !== 'floor_area_dry' ||
      savedLib.items[0]?.waste !== 0.05 ||
      savedLib.items[2]?.basis !== 'door_swing_count'
    ) {
      throw new Error(`Excel 单价表 basis/损耗率推断异常：${JSON.stringify(savedLib.items)}`)
    }
  } finally {
    rmSync(priceRoot, { recursive: true, force: true })
  }

  console.log(
    '✅ [ProjectProfile] 档案双向映射 + 旧档案防复活 + 全路径快照 + 方案分支防重号/附图/报价 + Excel单价库全部通过'
  )
}
const run = process.argv.includes('--workspace-boundary-only')
  ? (async () => {
      const tempRoot = mkdtempSync(join(tmpdir(), 'design-agent-boundary-verify-'))
      try {
        await verifyWorkspacePathBoundary(tempRoot)
        await verifyLocalLibraryBoundary(tempRoot)
      } finally {
        rmSync(tempRoot, { recursive: true, force: true })
      }
    })()
  : process.argv.includes('--hardening-only')
  ? (async () => {
      const tempRoot = mkdtempSync(join(tmpdir(), 'design-agent-hardening-verify-'))
      try {
        await verifyHardeningChecks(tempRoot)
      } finally {
        rmSync(tempRoot, { recursive: true, force: true })
      }
    })()
  : process.argv.includes('--diagnostics-only')
  ? (async () => {
      const tempRoot = mkdtempSync(join(tmpdir(), 'design-agent-diagnostics-verify-'))
      try {
        await verifyDiagnostics(tempRoot)
      } finally {
        rmSync(tempRoot, { recursive: true, force: true })
      }
    })()
  : process.argv.includes('--documents-only')
  ? (async () => {
      const tempRoot = mkdtempSync(join(tmpdir(), 'design-agent-documents-verify-'))
      try {
        await verifyDocuments(tempRoot)
      } finally {
        rmSync(tempRoot, { recursive: true, force: true })
      }
    })()
  : process.argv.includes('--skill-authoring-only')
  ? (async () => {
      const tempRoot = mkdtempSync(join(tmpdir(), 'design-agent-skill-authoring-verify-'))
      try {
        await verifySkillAuthoring(tempRoot)
      } finally {
        rmSync(tempRoot, { recursive: true, force: true })
      }
    })()
  : process.argv.includes('--feature-skills-only')
  ? verifyFeatureSkills()
  : process.argv.includes('--project-profile-only')
  ? verifyProjectProfileMerge()
  : process.argv.includes('--subagent-tools-only')
  ? (async () => {
      const tempRoot = mkdtempSync(join(tmpdir(), 'design-agent-subtools-verify-'))
      try {
        await verifySubagentToolRegistry(tempRoot)
      } finally {
        rmSync(tempRoot, { recursive: true, force: true })
      }
    })()
  : process.argv.includes('--replay-only')
  ? (async () => {
      const tempRoot = makeTempRoot('design-agent-replay-verify-')
      try {
        await verifyReplay(tempRoot)
      } finally {
        rmSync(tempRoot, { recursive: true, force: true })
      }
    })()
  : process.argv.includes('--mcp-pool-only')
  ? (async () => {
      const tempRoot = mkdtempSync(join(tmpdir(), 'design-agent-mcppool-verify-'))
      try {
        await verifyMcpConnectionPool(tempRoot)
      } finally {
        rmSync(tempRoot, { recursive: true, force: true })
      }
    })()
  : main()

run
  .then(() => getComputePool().dispose())
  .catch((err) => {
    console.error('❌ Verification failed:', err)
    process.exit(1)
  })
