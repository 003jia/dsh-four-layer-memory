/** Scoped, query-aware selection of saved memory for conversation context. @module */
import type { MemoryEntry } from './types.ts'

/** @returns normalized technical keywords and Chinese bigrams. */
export function terms(text: string): Set<string> {
  const result = new Set(text.toLowerCase().match(/[a-z0-9][a-z0-9_.-]+/g) ?? [])
  for (const segment of text.match(/[\p{Script=Han}]+/gu) ?? []) {
    const characters = Array.from(segment)
    for (let index = 0; index < characters.length - 1; index++) result.add(characters.slice(index, index + 2).join(''))
  }
  return result
}

/**
 * Identify explicit communication preferences in legacy unclassified entries.
 * @param entry - saved fact.
 * @returns whether the fact describes a response preference.
 */
export function isResponsePreference(entry: MemoryEntry): boolean {
  const styles = /沟通风格|反馈风格|回复风格|输出风格|回答风格|偏好.{0,12}(回复|回答|中文|英文|简洁|详细)/
  const language = /(?:回复|回答|答复|沟通|反馈).{0,12}(?:中文|英文|简洁|详细|简短)|(?:中文|英文|简洁|简短|详细).{0,8}(?:回复|回答|答复|沟通|反馈)/
  const english = /(?:response|communication|feedback) (?:style|preference)|prefers? (?:concise|detailed|chinese|english)/i
  return styles.test(entry.content) || language.test(entry.content) || english.test(entry.content)
}

/**
 * Recognize structured standing conventions produced by memory review.
 * @param entry - saved fact.
 * @returns whether its content uses the project-convention format.
 */
export function isProjectConvention(entry: MemoryEntry): boolean {
  return entry.content.startsWith('【项目规范】') || entry.content.startsWith('[Project convention] ')
}

/**
 * Rank matching workspace and shared facts by preferences, query overlap, and recency.
 * @param entries - durable facts from storage.
 * @param workspace - current session workspace identity.
 * @param query - most recent direct user input.
 * @returns ranked facts without crossing project scope.
 */
export function rankMemories(entries: readonly MemoryEntry[], workspace: string, query: string): MemoryEntry[] {
  const queryTerms = terms(query)
  const overlap = (entry: MemoryEntry): number => {
    const contentTerms = terms(entry.content)
    return [...queryTerms].filter(term => contentTerms.has(term)).length
  }
  return entries.filter(entry => entry.workspace === '' || entry.workspace === workspace)
    .map(entry => ({ entry, preference: isResponsePreference(entry), convention: isProjectConvention(entry), overlap: overlap(entry) }))
    .sort((a, b) => Number(b.preference) - Number(a.preference) || Number(b.convention) - Number(a.convention)
      || b.overlap - a.overlap || b.entry.updatedAt - a.entry.updatedAt)
    .map(item => item.entry)
}

/**
 * Render bounded, dated reference facts, including the entire wrapper in the budget.
 * @param entries - durable facts from storage.
 * @param workspace - current session workspace identity.
 * @param query - most recent direct user input.
 * @param maxCharacters - complete recalled context budget.
 * @returns reference context, or an empty string when no complete fact fits.
 */
export function recallText(entries: readonly MemoryEntry[], workspace: string, query: string, maxCharacters: number): string {
  return renderMemories(rankMemories(entries, workspace, query), maxCharacters)
}

/**
 * Render complete facts in the supplied retrieval order within the full context budget.
 * @param entries - scoped facts ordered by the selected retrieval engine.
 * @param maxCharacters - limit including the wrapper and fact lines.
 * @returns bounded reference context, or empty when no fact fits.
 */
export function renderMemories(entries: readonly MemoryEntry[], maxCharacters: number): string {
  const header = 'Saved memory (project conventions and response preferences; current user instructions take precedence). '
    + 'Apply relevant requirements; check code-dependent details against current files before editing. '
    + 'Dates indicate when facts were saved, not fresh verification. This block supersedes earlier saved-memory blocks:\n'
  let text = header
  for (const entry of entries) {
    const date = new Date(entry.updatedAt).toISOString().slice(0, 10)
    const line = `- [${date}; ${entry.workspace === '' ? 'shared' : 'project'}] ${entry.content}\n`
    if (text.length + line.length <= maxCharacters) text += line
  }
  return text === header ? '' : text
}
