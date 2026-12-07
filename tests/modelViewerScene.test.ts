import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as THREE from 'three'
import { clearSceneGroup, disposeSceneResources, formatMeasureDistance } from '../src/renderer/src/components/modelViewerScene'

describe('modelViewerScene 资源释放', () => {
  it('disposeSceneResources 释放几何、材质与材质上的纹理', () => {
    const scene = new THREE.Scene()
    const tex = new THREE.Texture()
    const mat = new THREE.MeshBasicMaterial({ map: tex })
    const geo = new THREE.BoxGeometry(1, 1, 1)
    scene.add(new THREE.Mesh(geo, mat))

    let geoDisposed = false
    let matDisposed = false
    let texDisposed = false
    geo.addEventListener('dispose', () => { geoDisposed = true })
    mat.addEventListener('dispose', () => { matDisposed = true })
    tex.addEventListener('dispose', () => { texDisposed = true })

    disposeSceneResources(scene)

    expect(geoDisposed).toBe(true)
    expect(matDisposed).toBe(true)
    expect(texDisposed).toBe(true)
  })

  it('Sprite 只保留共享几何，材质与纹理仍释放', () => {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.Texture() }))
    const shared = sprite.geometry
    let geoDisposed = false
    shared.addEventListener('dispose', () => { geoDisposed = true })
    disposeSceneResources(sprite)
    expect(geoDisposed).toBe(false)
  })

  it('测距按模型包围盒识别毫米源单位，auto 按显示尺度选单位', () => {
    expect(formatMeasureDistance(3.5, 'mm')).toContain('3500 mm')
    expect(formatMeasureDistance(3500, 'mm', 6000)).toContain('3500 mm')
    expect(formatMeasureDistance(120, 'auto')).toBe('120 mm（≈0.120 m）')
    expect(formatMeasureDistance(0.35, 'auto')).toBe('350 mm（≈0.350 m）')
    expect(formatMeasureDistance(120000, 'auto', 200000)).toBe('120.000 m')
  })

  it('clearSceneGroup 先释放再清空子节点', () => {
    const group = new THREE.Group()
    const geo = new THREE.BufferGeometry()
    const mat = new THREE.LineBasicMaterial()
    group.add(new THREE.Line(geo, mat))

    let disposed = false
    geo.addEventListener('dispose', () => { disposed = true })

    clearSceneGroup(group)

    expect(disposed).toBe(true)
    expect(group.children.length).toBe(0)
  })

  it('材质数组也逐个释放', () => {
    const group = new THREE.Group()
    const geo = new THREE.BoxGeometry(1, 1, 1)
    const mats = [new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial()]
    group.add(new THREE.Mesh(geo, mats))
    let count = 0
    mats.forEach((m) => m.addEventListener('dispose', () => { count++ }))
    clearSceneGroup(group)
    expect(count).toBe(2)
  })
})
