import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as THREE from 'three'
import { clearSceneGroup, disposeSceneResources } from '../src/renderer/src/components/modelViewerScene'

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
