import { z } from 'zod'

/**
 * 将 MCP JSON Schema 动态映射为宽松透传的 Zod Object：
 * 保留 enum 的字面量约束、嵌套对象结构与每个属性的描述，避免一律退化为 z.any()
 * 导致大模型传错宿主软件参数。
 */

type JsonSchemaSpec = {
  type?: string | string[]
  description?: string
  enum?: unknown[]
  properties?: Record<string, JsonSchemaSpec>
  required?: string[]
  items?: JsonSchemaSpec
}

export function jsonSchemaToZodObject(inputSchema?: Record<string, unknown>): z.ZodObject<any> {
  const spec = (inputSchema ?? {}) as JsonSchemaSpec
  return objectFromSpec({ ...spec, type: 'object' }) as z.ZodObject<any>
}

function jsonSchemaToZod(spec?: JsonSchemaSpec): z.ZodTypeAny {
  if (!spec || typeof spec !== 'object') return z.any()

  if (Array.isArray(spec.enum) && spec.enum.length > 0) {
    const vals = spec.enum
    if (vals.every((v): v is string => typeof v === 'string')) {
      return z.enum(vals as [string, ...string[]])
    }
    const literals = vals
      .filter((v) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
      .map((v) => z.literal(v as string | number | boolean))
    if (literals.length === 0 || literals.length !== vals.length) return z.any()
    if (literals.length === 1) return literals[0]
    return z.union([literals[0], literals[1], ...literals.slice(2)])
  }

  // MCP / Pydantic 常见的 type: ['string', 'null']：拆出可空标记，保留基础类型约束
  if (Array.isArray(spec.type)) {
    const nonNull = spec.type.filter((t) => t !== 'null')
    const nullable = nonNull.length !== spec.type.length
    let base: z.ZodTypeAny
    if (nonNull.length === 0) {
      base = z.any()
    } else if (nonNull.length === 1) {
      base = jsonSchemaToZod({ ...spec, type: nonNull[0] })
    } else {
      const variants = nonNull.map((t) => jsonSchemaToZod({ ...spec, type: t }))
      base = z.union([variants[0], variants[1], ...variants.slice(2)])
    }
    return nullable ? base.nullable() : base
  }

  switch (spec.type) {
    case 'string':
      return z.string()
    case 'number':
    case 'integer':
      return z.number()
    case 'boolean':
      return z.boolean()
    case 'array':
      return z.array(spec.items ? jsonSchemaToZod(spec.items) : z.any())
    case 'object':
      return objectFromSpec(spec)
    default:
      // 无显式 type 但带 properties 的松散 schema 按对象处理
      return spec.properties ? objectFromSpec(spec) : z.any()
  }
}

function objectFromSpec(spec: JsonSchemaSpec): z.ZodTypeAny {
  const props = spec.properties ?? {}
  const required = new Set<string>(Array.isArray(spec.required) ? spec.required : [])
  const shape: Record<string, z.ZodTypeAny> = {}
  for (const [key, child] of Object.entries(props)) {
    let field = jsonSchemaToZod(child)
    if (child?.description) field = field.describe(child.description)
    if (!required.has(key)) field = field.optional()
    shape[key] = field
  }
  return z.object(shape).passthrough()
}
