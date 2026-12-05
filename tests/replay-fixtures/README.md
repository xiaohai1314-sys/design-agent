# 回放基线库

每条 `.json` 是一段**真实（或脚本化）的模型交互轨迹** + 期望断言，由
`npm run test:replay` 零网络回放验证。改提示词、工具或技能后跑一遍，
就能发现「工具调用序列 / 最终文本 / 产出文件」是否发生漂移。

## 基线格式

```json
{
  "name": "基线名称",
  "description": "场景说明",
  "userText": "录制时发送的用户消息（回放原样重放）",
  "attachments": [{ "path": "参考图.png", "kind": "image" }],
  "trace": { "version": 1, "createdAt": 0, "steps": [] },
  "expect": {
    "toolNames": ["write_todos", "generate_image"],
    "finalTextContains": "完成",
    "files": ["renders/出图.png"]
  }
}
```

- `attachments` 可省略；路径相对回放根目录或绝对路径。
- `files` 校验的是**回放运行根目录**下的产出文件（相对路径）。

## 录制真实轨迹

1. 启动应用（或任意运行时入口）时带上环境变量：
   `DESIGN_AGENT_TRACE_FILE=<轨迹文件路径>`
2. 正常完成一次任务（模型每次调用的输出块会按序写入轨迹文件）。
3. 把轨迹文件的 `steps` 内容贴进基线的 `trace` 字段，并补上 `userText` 与 `expect`
   （工具序列可从回放时打印的日志抄，产出文件按实际交付物填）。
4. 跑 `npm run test:replay` 确认基线通过后提交。

> 轨迹只记录模型输出（content / tool_call_chunks / usage 等），不记录请求正文；
> 回放时工具真实执行、模型零网络调用（模型服务指向死端口）。
