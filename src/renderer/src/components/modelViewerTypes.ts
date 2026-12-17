export interface ModelPointAnnotation {
  id: string
  objectName: string
  point: [number, number, number]
  note: string
}

export interface TreeNodeItem {
  uuid: string
  name: string
  layer: string
  visible: boolean
}
