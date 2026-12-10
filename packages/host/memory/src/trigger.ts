/** Completed human turns and direct requests that warrant a memory review. @module */
import type { SessionEvent } from '@deepseek-ai/dsh-session'

/**
 * Count unprocessed completed human turns and detect explicit remember instructions.
 * @param events - loaded session history through the current completed turn.
 * @param cursor - sequence already reviewed by the memory model.
 * @returns completed human turn count and whether an explicit remember instruction occurred.
 */
export function reviewSignal(events: readonly SessionEvent[], cursor: number): { turns: number; requested: boolean } {
  let turns = 0
  let texts: string[] = []
  let requested = false
  for (const event of events) {
    if (event.seq <= cursor) continue
    if (event.type === 'turn/start') texts = []
    if (event.type === 'user/message' && event.data.source.kind === 'user') {
      const text = event.data.content.filter(block => block.type === 'text').map(block => block.text).join('\n').trim()
      if (text !== '') texts.push(text)
    }
    if (event.type !== 'turn/end') continue
    if (event.data.reason.kind === 'completed' && texts.length > 0) {
      turns++
      requested ||= texts.some(explicitRememberRequest)
    }
    texts = []
  }
  return { turns, requested }
}

/**
 * Decide whether unprocessed completed human turns warrant a summary request.
 * @param events - loaded session history through the current completed turn.
 * @param cursor - sequence already reviewed by the memory model.
 * @param everyTurns - completed human turns required for a batch review.
 * @returns whether the batch is ready or a direct remember request is present.
 */
export function shouldSummarize(events: readonly SessionEvent[], cursor: number, everyTurns: number): boolean {
  const { turns, requested } = reviewSignal(events, cursor)
  return requested || turns >= everyTurns
}

/** Match direct remember instructions, excluding quoted examples and code blocks. */
function explicitRememberRequest(text: string): boolean {
  const prose = text.replace(/```[^]*?(?:```|$)/g, '').split('\n')
    .filter(line => !/^\s*>/.test(line)).join('\n')
  const start = '(?:^|[。！？.!?\\n])\\s*(?:(?:请|帮我|麻烦你?|务必)\\s*)?'
  const chinese = '记住(?!了吗|什么|吗)|记下来|把[^。！？\\n]{1,60}(?:记住|记下来|保存到记忆)|以后(?:都|一直)按(?:这个|这样)'
  const english = 'remember\\s+(?:this|that)|please\\s+remember\\b|save\\s+this\\s+(?:to|in)\\s+memory\\b'
  return new RegExp(`${start}(?:${chinese}|${english})`, 'i').test(prose)
}
