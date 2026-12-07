import { describe, expect, it as test } from 'vitest'
import { jsonSchemaToZodObject } from '../src/runtime/tools/mcpSchema'

describe('jsonSchemaToZodObject（MCP Schema → Zod）', () => {
  test('enum 保留为字面量约束', () => {
    const schema = jsonSchemaToZodObject({
      type: 'object',
      properties: { mode: { type: 'string', enum: ['a', 'b'] } },
      required: ['mode']
    })
    expect(schema.safeParse({ mode: 'a' }).success).toBe(true)
    expect(schema.safeParse({ mode: 'c' }).success).toBe(false)
  })

  test('嵌套 object 保留结构约束', () => {
    const schema = jsonSchemaToZodObject({
      type: 'object',
      properties: {
        opts: {
          type: 'object',
          properties: { depth: { type: 'number' } },
          required: ['depth']
        }
      }
    })
    expect(schema.safeParse({ opts: { depth: 3 } }).success).toBe(true)
    expect(schema.safeParse({ opts: { depth: 'x' } }).success).toBe(false)
  })

  test('array items 类型约束', () => {
    const schema = jsonSchemaToZodObject({
      type: 'object',
      properties: { ids: { type: 'array', items: { type: 'number' } } }
    })
    expect(schema.safeParse({ ids: [1, 2] }).success).toBe(true)
    expect(schema.safeParse({ ids: ['x'] }).success).toBe(false)
  })

  test('非字符串 enum 退化为字面量联合', () => {
    const schema = jsonSchemaToZodObject({
      type: 'object',
      properties: { level: { type: 'number', enum: [1, 2, 3] } }
    })
    expect(schema.safeParse({ level: 2 }).success).toBe(true)
    expect(schema.safeParse({ level: 4 }).success).toBe(false)
  })

  test('type 数组（可空）保留基础类型并允许 null', () => {
    const schema = jsonSchemaToZodObject({
      type: 'object',
      properties: { note: { type: ['string', 'null'] } }
    })
    expect(schema.safeParse({ note: 'x' }).success).toBe(true)
    expect(schema.safeParse({ note: null }).success).toBe(true)
    expect(schema.safeParse({ note: 1 }).success).toBe(false)
  })
})
