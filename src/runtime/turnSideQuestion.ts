import type { RuntimeInbound, RuntimeOutbound } from '@shared/protocol'
import { AIMessage, HumanMessage, SystemMessage } from './modelAdapter'
import type { BaseMessage } from './modelAdapter'
import { serializeContent } from './checkpoint'
import { createChatModel } from './modelFactory'

/** 旁问（斜杠菜单「旁问」）：一次性侧支问答，不走回合循环、不写主任务历史。 */
/**
 * 旁问（斜杠菜单「旁问」）：与主任务有关联的侧支问答。一次性模型调用，不走回合循环、
 * 不调用工具、不写主任务 history 与 turns。上下文由渲染层拼装成只读摘要随请求带来
 * （近期回合 + 待办进度 + 运行状态），让它答得上「为什么这么做」「X 进展如何」；
 * 追加要求是否进主任务由用户在面板点按钮决定，这里绝不代劳。
 */
export async function handleSideQuestion(
  msg: Extract<RuntimeInbound, { type: 'side_question' }>,
  post: (msg: RuntimeOutbound) => void
): Promise<void> {
  const { requestId, threadId } = msg
  try {
    const model = createChatModel(msg.modelProfile, { thinking: false, isSubagent: true })
    const messages: BaseMessage[] = [
      new SystemMessage(
        '你是一个建筑设计智能体工作台的「旁问」助手。用户在主任务进行期间（或间隙）向你提一个侧支问题。' +
          '下面会给出主会话的只读上下文摘要（近期回合、待办进度、运行状态）：请结合它简洁、直接地回答，' +
          '尤其是「为什么这么做」「某件事进展如何」这类问题，要落到摘要里的具体事实上；摘要里没有的就明说不清楚，不要编造。' +
          '你不能调用任何工具，也不要声称已经替用户执行了操作；用户若提出想追加给主任务的要求，只与他讨论清楚，是否追加由他在面板上点按钮决定。'
      )
    ]
    if (msg.contextDigest) {
      messages.push(new SystemMessage(`主会话只读上下文摘要：\n${msg.contextDigest}`))
    }
    for (const h of msg.history) {
      messages.push(h.role === 'user' ? new HumanMessage(h.text) : new AIMessage(h.text))
    }
    messages.push(new HumanMessage(msg.question))
    const res = await Promise.race([
      model.invoke(messages),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('旁问超时（30 秒）')), 30000))
    ])
    post({ type: 'side_answer', requestId, threadId, ok: true, text: serializeContent(res.content).trim() })
  } catch (err) {
    post({
      type: 'side_answer',
      requestId,
      threadId,
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    })
  }
}
