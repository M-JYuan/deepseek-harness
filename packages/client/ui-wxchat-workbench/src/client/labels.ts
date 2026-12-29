/** Shared locale-key mapping for digest action kinds. */
import type { ActionItem } from './types.ts'

/**
 * Locale key of one action-item kind.
 * @param kind - Candidate kind.
 * @returns Dictionary key under the `digest.` group.
 */
export function kindLabelKey(kind: ActionItem['kind']): 'digest.kindMention' | 'digest.kindTodo' | 'digest.kindQuestion' | 'digest.kindUnreplied' {
  if (kind === 'mention') return 'digest.kindMention'
  if (kind === 'todo') return 'digest.kindTodo'
  if (kind === 'question') return 'digest.kindQuestion'
  return 'digest.kindUnreplied'
}
