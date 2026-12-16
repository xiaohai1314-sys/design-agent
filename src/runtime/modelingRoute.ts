import type { ComposerMode, SceneParam } from '@shared/protocol'

export function isModelArtifact(path: string): boolean {
  return /\.(?:glb|gltf|skp|blend|3dm|rvt|max|obj|fbx|stl|ply|dae|3ds)$/i.test(path.trim())
}

/** A failed optional connector must not force a modal before a connector-free white model build. */
export function canUseAutomaticPlanRoute(input: {
  mode?: ComposerMode; text: string; sceneParam?: SceneParam; filelist?: { path?: string; name?: string }[]
}): boolean {
  const details = [input.text, input.sceneParam?.toolTitle ?? '',
    ...Object.values(input.sceneParam?.paramValues ?? {})].join(' ')
  const nativeRequired = /(?:sketchup|blender|rhino|revit|3ds\s*max|\bSU\b|原生|可编辑|\.?(?:skp|blend|3dm|rvt|max)\b)/i.test(details)
  const hasPlan = input.filelist?.some(f => /\.(?:dwg|dxf|(?:plan|building)\.json)$/i.test(f.path || f.name || ''))
    || /(?:平面图|图纸|户型图|\b(?:cad|dwg|dxf|plan\.json|building\.json)\b)/i.test(details)
  const whiteModel = /(?:三维白模|结构白模)/.test(details)
  const modelingIntent = input.mode === 'modeling' || /(?:建模|白模)/.test(input.text)
  return modelingIntent && !!(hasPlan || whiteModel) && !nativeRequired
    && !/(?:照片|实景还原|当前场景|当前模型|已有模型)/.test(details)
}
