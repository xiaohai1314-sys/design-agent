import { describe, expect, it as test } from 'vitest'
import { normalizeImageGenConfig, sanitizeMeshGenProtocol } from '../src/shared/imageChannels'
import {
  buildMeshPollUrl,
  buildMeshSubmitBody,
  meshExtFromUrl,
  meshMagicExt,
  parseMeshPoll,
  parseMeshTaskId,
  resolveMeshGenProtocol,
  runMeshGeneration
} from '../src/runtime/tools/meshChannelExec'
import { assertSafeResultUrl } from '../src/runtime/tools/resultDownloadGuard'

describe('meshGen 协议清洗（imageChannels）', () => {
  test('enabled 必须显式 true，字段清洗', () => {
    const out = sanitizeMeshGenProtocol({ enabled: true, resultField: ' data.url ', junk: 2 })
    expect(out?.enabled).toBe(true)
    expect(out?.resultField).toBe('data.url')
    expect(sanitizeMeshGenProtocol({ enabled: 'yes' })?.enabled).toBe(false)
    expect(sanitizeMeshGenProtocol(undefined)).toBeUndefined()
  })

  test('normalizeImageGenConfig 保留 meshGen 子协议', () => {
    const config = normalizeImageGenConfig({
      channels: [
        {
          id: 'c1',
          name: '主渠道',
          enabled: true,
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'k',
          model: 'm',
          meshGen: { enabled: true, submitPath: '/mesh' }
        }
      ]
    } as never)
    expect(config.channels?.[0].meshGen?.enabled).toBe(true)
    expect(config.channels?.[0].meshGen?.submitPath).toBe('/mesh')
  })
})

describe('meshChannelExec resolve / body / parse', () => {
  const proto = resolveMeshGenProtocol({ enabled: true }, 'chan-model')!

  test('未启用返回 null，启用给默认值', () => {
    expect(resolveMeshGenProtocol(undefined, 'm')).toBeNull()
    expect(resolveMeshGenProtocol({ enabled: false }, 'm')).toBeNull()
    expect(proto).toEqual({
      model: 'chan-model',
      submitPath: '/mesh-generations',
      pollPath: '/mesh-generations/{taskId}',
      taskIdField: 'id',
      statusField: 'status',
      resultField: 'model_url',
      imageField: 'image'
    })
  })

  test('请求体与轮询 URL', () => {
    expect(buildMeshSubmitBody({ proto, imageDataUrl: 'data:,' })).toEqual({
      model: 'chan-model',
      image: 'data:,'
    })
    expect(buildMeshPollUrl('https://api.example.com/v1', proto, 't 1')).toBe(
      'https://api.example.com/v1/mesh-generations/t%201'
    )
  })

  test('任务 id 与轮询状态解析', () => {
    expect(parseMeshTaskId({ id: 'abc' }, proto)).toBe('abc')
    expect(parseMeshTaskId({ id: 42 }, proto)).toBe('42')
    expect(parseMeshTaskId({}, proto)).toBeNull()
    expect(parseMeshPoll({ status: 'processing' }, proto).state).toBe('pending')
    expect(parseMeshPoll({ status: 'succeeded', model_url: 'https://x/m.glb' }, proto)).toEqual({
      state: 'success',
      url: 'https://x/m.glb'
    })
    expect(parseMeshPoll({ status: 'failed', message: 'bad image' }, proto)).toEqual({
      state: 'failed',
      message: 'bad image'
    })
    expect(parseMeshPoll({ status: 'succeeded' }, proto).state).toBe('failed')
    expect(parseMeshPoll({ status: 'queued', model_url: 'https://x/stale.glb' }, proto).state).toBe('pending')
  })

  test('网格扩展名从 URL 取', () => {
    expect(meshExtFromUrl('https://x/m.glb?sig=1')).toBe('glb')
    expect(meshExtFromUrl('https://x/m.OBJ')).toBe('obj')
    expect(meshExtFromUrl('https://x/download')).toBe('glb')
  })

  test('魔数识别拒绝 JSON 错误页、接受合法 glTF（含 >64KB）', () => {
    expect(meshMagicExt(Buffer.from('glTF' + '0'.repeat(8)))).toBe('glb')
    expect(meshMagicExt(Buffer.from('{"error":"bad"}'))).toBeNull()
    expect(meshMagicExt(Buffer.from(JSON.stringify({ asset: { version: '2.0' } })))).toBe('gltf')
    const large = JSON.stringify({
      asset: { version: '2.0' },
      buffers: [{ uri: 'x'.repeat(80 * 1024) }]
    })
    expect(meshMagicExt(Buffer.from(large))).toBe('gltf')
  })

  test('baseUrl 与端点版本前缀去重', () => {
    expect(buildMeshPollUrl('https://api.example.com/v2/openapi', { ...proto, pollPath: '/v2/openapi/task' }, 't')).toBe(
      'https://api.example.com/v2/openapi/task/t'
    )
  })

  test('Tripo / Meshy / Hunyuan3D 厂商预设与白名单清洗', async () => {
    expect(sanitizeMeshGenProtocol({ enabled: true, preset: 'tripo' })?.preset).toBe('tripo')
    expect(sanitizeMeshGenProtocol({ enabled: true, preset: 'bad' })?.preset).toBeUndefined()

    // Tripo: 先 upload 拿 file_token 再提交
    const tripoProto = resolveMeshGenProtocol({ enabled: true, preset: 'tripo' }, 'v2.5')!
    const tripoCalls: string[] = []
    const tripoOut = await runMeshGeneration({
      baseUrl: '',
      apiKey: 'tk',
      proto: tripoProto,
      imageDataUrl: 'data:image/png;base64,AA==',
      deps: {
        sleep: async () => {},
        fetchFn: (async (url: string, init?: { body?: unknown }) => {
          const u = String(url)
          tripoCalls.push(u)
          if (u.endsWith('/v2/openapi/upload')) {
            return new Response(JSON.stringify({ data: { image_token: 'tok-9' } }), { status: 200 })
          }
          if (u.endsWith('/v2/openapi/task')) {
            const body = JSON.parse(String(init?.body ?? '{}'))
            expect(body.type).toBe('image_to_model')
            expect(body.file.file_token).toBe('tok-9')
            return new Response(JSON.stringify({ data: { task_id: 'tp-1' } }), { status: 200 })
          }
          if (u.endsWith('/v2/openapi/task/tp-1')) {
            return new Response(
              JSON.stringify({ data: { status: 'success', output: { pbr_model: 'https://cdn.example.com/a.glb' } } }),
              { status: 200 }
            )
          }
          return new Response(new Uint8Array([1, 2, 3]), { status: 200 })
        }) as unknown as typeof fetch
      }
    })
    expect(tripoCalls[0]).toBe('https://api.tripo3d.ai/v2/openapi/upload')
    expect(tripoOut.buf.byteLength).toBe(3)

    // Hunyuan3D: 纯 base64 + POST 轮询
    const hyProto = resolveMeshGenProtocol({ enabled: true, preset: 'hunyuan3d' }, '')!
    expect(hyProto.pollMethod).toBe('POST')
    const hyBody = buildMeshSubmitBody({ proto: hyProto, imageDataUrl: 'data:image/jpeg;base64,XYZ', prompt: 'chair' })
    expect(hyBody.ImageBase64).toBe('XYZ')
    expect(hyBody.Prompt).toBe('chair')
  })
})

describe('meshChannelExec run（注入 fetch/sleep）', () => {
  const proto = resolveMeshGenProtocol({ enabled: true }, 'm')!
  const noSleep = async () => {}

  test('提交 → 轮询两次 → 下载成功', async () => {
    let polls = 0
    const fetchFn = (async (url: string, init?: { method?: string }) => {
      const u = String(url)
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 'task-1' }), {
          headers: { 'Content-Type': 'application/json' }
        })
      }
      if (u.includes('/mesh-generations/task-1')) {
        polls += 1
        return new Response(
          JSON.stringify(
            polls < 2
              ? { status: 'processing' }
              : { status: 'succeeded', model_url: 'https://cdn.example.com/m.glb' }
          ),
          { headers: { 'Content-Type': 'application/json' } }
        )
      }
      return new Response(new Uint8Array([7, 7, 7]))
    }) as unknown as typeof fetch
    const out = await runMeshGeneration({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'k',
      proto,
      imageDataUrl: 'data:,',
      deps: { fetchFn, sleep: noSleep, pollIntervalMs: 1 }
    })
    expect(Array.from(out.buf)).toEqual([7, 7, 7])
    expect(out.resultUrl).toBe('https://cdn.example.com/m.glb')
    expect(polls).toBe(2)
  })

  test('同源下载带鉴权头，跨源不带', async () => {
    const downloads: Array<{ url: string; auth?: string }> = []
    const fetchFn = (async (url: string, init?: { method?: string; headers?: Record<string, string> }) => {
      const u = String(url)
      if (init?.method === 'POST') return new Response(JSON.stringify({ id: 't3' }))
      if (u.includes('/mesh-generations/t3')) {
        return new Response(JSON.stringify({ status: 'succeeded', model_url: 'https://api.example.com/v1/files/m.glb' }))
      }
      downloads.push({ url: u, auth: init?.headers?.Authorization })
      return new Response(new Uint8Array([9]))
    }) as unknown as typeof fetch
    await runMeshGeneration({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'secret',
      proto,
      imageDataUrl: 'data:,',
      deps: { fetchFn, sleep: noSleep, pollIntervalMs: 1 }
    })
    expect(downloads).toHaveLength(1)
    expect(downloads[0].auth).toBe('Bearer secret')
  })

  test('拒绝内网 / 本机结果地址', async () => {
    expect(() => parseMeshPoll({ status: 'succeeded', model_url: 'https://x/m.glb' }, proto)).not.toThrow()
    expect(() => assertSafeResultUrl('http://169.254.169.254/latest/meta-data')).toThrow(/内网/)
    expect(() => assertSafeResultUrl('http://127.0.0.1:8080/m.glb')).toThrow(/内网/)
    expect(() => assertSafeResultUrl('file:///C:/temp/m.glb')).toThrow(/协议/)
  })

  test('任务失败如实抛错', async () => {
    const fetchFn = (async (_url: string, init?: { method?: string }) => {
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 't2' }), {
          headers: { 'Content-Type': 'application/json' }
        })
      }
      return new Response(JSON.stringify({ status: 'failed', message: 'unsupported image' }), {
        headers: { 'Content-Type': 'application/json' }
      })
    }) as unknown as typeof fetch
    await expect(
      runMeshGeneration({
        baseUrl: 'https://api.example.com',
        apiKey: '',
        proto,
        deps: { fetchFn, sleep: noSleep, pollIntervalMs: 1 }
      })
    ).rejects.toThrow(/unsupported image/)
  })
})
