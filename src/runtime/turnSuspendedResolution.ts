import { writeFileSync } from 'node:fs'
import type { AskQuestion, RuntimeInbound, RuntimeOutbound } from '@shared/protocol'
import { editedPlanPath } from '@shared/planPaths'
import { ToolMessage, toolInvokeConfig } from './modelAdapter'
import type { BaseMessage, DynamicStructuredTool } from './modelAdapter'
import { offloadLargeToolOutput, type PendingSuspension } from './checkpoint'
import { formatAnswersForModel } from './tools/askUser'
import { PermissionRejectedError } from './turnInteraction'

/** 重启后恢复挂起回合：把审批/追问/审核/标注/标定的用户回复接回工具结果与历史。 */
export async function applySuspendedResolution(params: {
  post: (msg: RuntimeOutbound) => void
  requestId: string
  threadId: string
  rootDir: string
  history: BaseMessage[]
  pendingSuspension: PendingSuspension | undefined
  resolution: Extract<RuntimeInbound, { type: 'resume_suspended_turn' }>['resolution']
  allTools: DynamicStructuredTool[]
  mcpTools: DynamicStructuredTool[] | undefined
  signal: AbortSignal
  setCurrentActiveToolCallId: (id: string) => void
  setApprovedSuspendedCallId: (id: string | null) => void
  takeRecordedToolData: (id: string) => unknown
}): Promise<void> {
  const {
    post,
    requestId,
    threadId,
    rootDir,
    history,
    pendingSuspension,
    resolution,
    allTools,
    mcpTools,
    signal,
    setCurrentActiveToolCallId,
    setApprovedSuspendedCallId,
    takeRecordedToolData
  } = params

  if (!pendingSuspension) return

  if (resolution.kind === 'interrupt') {
    const decision = resolution.decision
    if (decision.type === 'reject') {
      const reason = decision.message || '用户拒绝了该操作'
      post({
        type: 'tool-result',
        requestId,
        threadId,
        id: pendingSuspension.toolCallId,
        name: pendingSuspension.toolName,
        ok: false,
        toolData: null
      })
      history.push(
        new ToolMessage({
          tool_call_id: pendingSuspension.toolCallId,
          name: pendingSuspension.toolName,
          content: reason,
          status: 'error'
        })
      )
      throw new PermissionRejectedError(reason)
    }

    let targetTool = allTools.find((t) => t.name === pendingSuspension.toolName)
    if (!targetTool && mcpTools) {
      const deferredMatch = mcpTools.find((t) => t.name === pendingSuspension.toolName)
      if (deferredMatch) {
        allTools.push(deferredMatch)
        targetTool = deferredMatch
      }
    }

    if (!targetTool) {
      post({
        type: 'tool-result',
        requestId,
        threadId,
        id: pendingSuspension.toolCallId,
        name: pendingSuspension.toolName,
        ok: false,
        toolData: null
      })
      history.push(
        new ToolMessage({
          tool_call_id: pendingSuspension.toolCallId,
          name: pendingSuspension.toolName,
          content: `恢复执行失败：未找到工具 "${pendingSuspension.toolName}"。`,
          status: 'error'
        })
      )
      return
    }

    setApprovedSuspendedCallId(pendingSuspension.toolCallId)
    setCurrentActiveToolCallId(pendingSuspension.toolCallId)
    try {
      const rawOutput = await targetTool.invoke(pendingSuspension.args, toolInvokeConfig(pendingSuspension.toolCallId, signal))
      const safeOutput = offloadLargeToolOutput({
        rootDir,
        toolCallId: pendingSuspension.toolCallId,
        toolName: pendingSuspension.toolName,
        output: rawOutput
      })
      const recorded = takeRecordedToolData(pendingSuspension.toolCallId)
      post({
        type: 'tool-result',
        requestId,
        threadId,
        id: pendingSuspension.toolCallId,
        name: pendingSuspension.toolName,
        ok: true,
        toolData: recorded ?? null
      })
      history.push(
        new ToolMessage({
          tool_call_id: pendingSuspension.toolCallId,
          name: pendingSuspension.toolName,
          content: typeof safeOutput === 'string' ? safeOutput : (safeOutput as never)
        })
      )
    } catch (err) {
      if (signal.aborted || err instanceof PermissionRejectedError) {
        post({
          type: 'tool-result',
          requestId,
          threadId,
          id: pendingSuspension.toolCallId,
          name: pendingSuspension.toolName,
          ok: false,
          toolData: null
        })
        throw err
      }
      const errMsg = err instanceof Error ? err.message : String(err)
      post({
        type: 'tool-result',
        requestId,
        threadId,
        id: pendingSuspension.toolCallId,
        name: pendingSuspension.toolName,
        ok: false,
        toolData: null
      })
      history.push(
        new ToolMessage({
          tool_call_id: pendingSuspension.toolCallId,
          name: pendingSuspension.toolName,
          content: `工具执行出错：${errMsg}`,
          status: 'error'
        })
      )
    } finally {
      setCurrentActiveToolCallId('')
      setApprovedSuspendedCallId(null)
    }
    return
  }

  if (resolution.kind === 'ask_user') {
    if (pendingSuspension.toolName === '__host_readiness__') return
    const questions = Array.isArray(pendingSuspension.args?.questions)
      ? (pendingSuspension.args.questions as AskQuestion[])
      : []
    post({
      type: 'tool-result',
      requestId,
      threadId,
      id: pendingSuspension.toolCallId,
      name: pendingSuspension.toolName,
      ok: true,
      toolData: {
        kind: 'ask_user',
        questions,
        answers: resolution.answers
      }
    })
    history.push(
      new ToolMessage({
        tool_call_id: pendingSuspension.toolCallId,
        name: pendingSuspension.toolName,
        content: formatAnswersForModel(resolution.answers)
      })
    )
    return
  }

  if (resolution.kind === 'ask_plan_review') {
    // 审核框挂起时应用被关掉了：工具函数已经不在了，这里只把结果交给模型，由它调 plan_revise / plan_extract 接着做
    const planPath = typeof pendingSuspension.args?.plan_path === 'string' ? pendingSuspension.args.plan_path : ''
    const ans = resolution.answer
    let content: string
    let result: 'confirmed' | 'cancelled' | 'reextract' = 'cancelled'
    if (ans.action === 'confirm' && planPath) {
      const edited = editedPlanPath(planPath)
      writeFileSync(edited, JSON.stringify(ans.plan, null, 1) + '\n', 'utf8')
      result = 'confirmed'
      content = `用户已在审核框里确认修改，编辑后的平面保存在 ${edited.replace(/\\/g, '/')}。请调用 plan_revise（plan=${planPath.replace(/\\/g, '/')}，edited=上述文件）合入修改，再按合入结果继续。`
    } else if (ans.action === 'reextract') {
      result = 'reextract'
      const listing = Object.entries(ans.layers)
        .filter(([, names]) => names.length > 0)
        .map(([role, names]) => `${role}=${names.join(',')}`)
        .join('；')
      content = `用户要求按新的图层用途重新识别：${listing || '（未指定）'}。请用 plan_extract 带上这些图层参数和 force=true 重新提取到同一路径，再调用 review_plan 让用户审核。`
    } else {
      content = '用户取消了平面审核，plan.json 未改动。请询问用户是按自动识别结果继续，还是先修改图纸。'
    }
    post({
      type: 'tool-result',
      requestId,
      threadId,
      id: pendingSuspension.toolCallId,
      name: pendingSuspension.toolName,
      ok: true,
      toolData: { kind: 'review_plan', planPath, result }
    })
    history.push(
      new ToolMessage({
        tool_call_id: pendingSuspension.toolCallId,
        name: pendingSuspension.toolName,
        content
      })
    )
    return
  }

  if (resolution.kind === 'ask_image_edit') {
    const hint = typeof pendingSuspension.args?.hint === 'string' ? pendingSuspension.args.hint : ''
    const rawPath =
      typeof pendingSuspension.args?.image_path === 'string' ? pendingSuspension.args.image_path : ''
    const ans = resolution.answer
    const editedPath = ans.action === 'confirm' ? ans.imagePath : undefined
    const maskPath = ans.action === 'confirm' ? ans.maskPath : undefined
    const confirmed = Boolean(editedPath)
    post({
      type: 'tool-result',
      requestId,
      threadId,
      id: pendingSuspension.toolCallId,
      name: pendingSuspension.toolName,
      ok: true,
      toolData: confirmed
        ? {
            kind: 'ask_image_edit',
            hint,
            sourcePath: rawPath,
            editedPath,
            ...(maskPath ? { maskPath } : {}),
            result: 'confirmed'
          }
        : {
            kind: 'ask_image_edit',
            hint,
            sourcePath: rawPath,
            result: 'cancelled'
          }
    })
    const maskNote = maskPath
      ? `；局部 mask（透明区=待编辑区）保存在：${maskPath.replace(/\\/g, '/')}`
      : ''
    history.push(
      new ToolMessage({
        tool_call_id: pendingSuspension.toolCallId,
        name: pendingSuspension.toolName,
        content: confirmed
          ? `用户已完成图片局部标注，标注预览保存在：${editedPath!.replace(/\\/g, '/')}（原图：${rawPath.replace(/\\/g, '/')}）${maskNote}。请调用 edit_image_with_ref：reference_image_path 用原图${maskPath ? '、mask_image_path 用该 mask' : ''}；可用 read_file 查看标注预览确认选区。`
          : '用户取消了本次图片标注操作，请询问用户是否改为文字描述或终止修改。'
      })
    )
  }

  if (resolution.kind === 'ask_perspective_calibration') {
    const hint = typeof pendingSuspension.args?.hint === 'string' ? pendingSuspension.args.hint : ''
    const rawPath =
      typeof pendingSuspension.args?.image_path === 'string' ? pendingSuspension.args.image_path : ''
    const ans = resolution.answer
    const confirmed = ans.action === 'confirm'
    post({
      type: 'tool-result',
      requestId,
      threadId,
      id: pendingSuspension.toolCallId,
      name: pendingSuspension.toolName,
      ok: true,
      toolData: confirmed
        ? {
            kind: 'ask_perspective_calibration',
            hint,
            imagePath: rawPath,
            result: 'confirmed',
            lines: ans.lines,
            knownMm: ans.knownMm,
            imageWidth: ans.imageWidth,
            imageHeight: ans.imageHeight
          }
        : { kind: 'ask_perspective_calibration', hint, imagePath: rawPath, result: 'cancelled' }
    })
    history.push(
      new ToolMessage({
        tool_call_id: pendingSuspension.toolCallId,
        name: pendingSuspension.toolName,
        content: confirmed
          ? `用户已完成四点透视标定，四条边界线（像素坐标，原图 ${ans.imageWidth}×${ans.imageHeight}）：${JSON.stringify(ans.lines)}。请把该结果交给 calibrate_perspective 换算消失点与比例，不要自行估算。`
          : '用户取消了透视标定，请改为询问关键尺寸或终止建模。'
      })
    )
  }
}
