import * as THREE from 'three'

/** 释放场景里所有几何/材质/纹理，避免切换模型时显存泄漏 */
export function disposeSceneResources(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const node = obj as THREE.Mesh & THREE.Line & THREE.Points
    node.geometry?.dispose?.()
    const material = node.material
    const materials = Array.isArray(material) ? material : material ? [material] : []
    for (const m of materials) {
      for (const value of Object.values(m as unknown as Record<string, unknown>)) {
        const tex = value as THREE.Texture | null
        if (tex && typeof tex === 'object' && tex.isTexture) tex.dispose()
      }
      m.dispose()
    }
  })
}

/** 清空一个分组前先释放子节点的几何/材质，避免反复重绘时显存只增不减 */
export function clearSceneGroup(group: THREE.Object3D): void {
  disposeSceneResources(group)
  group.clear()
}
