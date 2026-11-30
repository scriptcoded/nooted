// Comment bodies are plain text. `[imgN]` tokens refer to the comment's N-th attachment (1-based).

export type CommentPart = { text: string } | { img: number }

/**
 * Splits a comment body into text and `[imgN]` references, in order. Tokens whose N has no attachment
 * (N is not in 1..attachmentCount) stay literal text. Adjacent text is merged; empty text is omitted.
 */
export function splitComment(body: string, attachmentCount: number): CommentPart[] {
  const parts: CommentPart[] = []
  let text = ''
  let last = 0
  for (const match of body.matchAll(/\[img(\d+)\]/g)) {
    const n = Number(match[1])
    if (!Number.isInteger(n) || n < 1 || n > attachmentCount) continue
    text += body.slice(last, match.index)
    last = match.index + match[0].length
    if (text !== '') parts.push({ text })
    text = ''
    parts.push({ img: n })
  }
  text += body.slice(last)
  if (text !== '') parts.push({ text })
  return parts
}
