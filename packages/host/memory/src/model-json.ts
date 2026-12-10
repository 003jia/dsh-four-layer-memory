/** Parse completed model JSON without accepting an unfinished proposal. @module */
import { jsonrepair } from 'jsonrepair'

/**
 * Repair JSON punctuation only after the model supplied a complete outer array.
 * Callers must first reject interrupted or token-limited generations and then
 * validate every proposal field and its cited conversation evidence.
 * @param output - complete text returned by one successful model generation.
 * @returns untrusted JSON requiring proposal validation.
 * @throws when the array is unfinished or its syntax cannot be repaired.
 */
export function parseModelArray(output: string): unknown {
  const text = output.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, '$1').trim()
  if (!text.startsWith('[') || !text.endsWith(']')) {
    throw new Error('Memory summary must be a complete JSON array; no memories were saved. Retry the summary.')
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return JSON.parse(jsonrepair(text))
  }
}
