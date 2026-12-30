// The limits of the reply fields, checked by the server and repeated by the runner so the agent gets the error itself.
import { z } from 'zod'

export const REPLY_LIMITS = { title: 80, question: 300, summary: 160, label: 60, note: 140, agent: 40, model: 100 }

const line = (max: number, what: string) => {
  const rule = `${what} is one line of 1 to ${max} characters.`
  return z
    .string()
    .trim()
    .min(1, rule)
    .max(max, rule)
    .regex(/^[^\r\n\u2028\u2029]*$/, rule)
}

export const OPTIONS_RULE = '2 to 4 options with different labels, at most one of them recommended.'

export const replyOptions = z
  .array(
    z.object({
      label: line(REPLY_LIMITS.label, "An option's label"),
      note: line(REPLY_LIMITS.note, "An option's note").optional(),
      recommended: z.boolean().optional(),
    }),
  )
  .min(2, OPTIONS_RULE)
  .max(4, OPTIONS_RULE)
  .refine((o) => new Set(o.map((x) => x.label)).size === o.length && o.filter((x) => x.recommended).length <= 1, OPTIONS_RULE)

export const replyFields = {
  title: line(REPLY_LIMITS.title, 'The title').optional(),
  summary: line(REPLY_LIMITS.summary, 'The summary').optional(),
  question: line(REPLY_LIMITS.question, 'The question').optional(),
  options: replyOptions.optional(),
}

export const agentFields = {
  agent: line(REPLY_LIMITS.agent, "The agent's name").optional(),
  model: line(REPLY_LIMITS.model, "The model's name").optional(),
}

export const OPTIONS_NEED_QUESTION = 'Options need a question: pass question too.'
