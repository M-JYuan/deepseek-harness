/** Archive-sized transactions for one runtime shard. */
const encoder = new TextEncoder()

/** Maximum rows of one ingest transaction, matching the archive's batch limit. */
const MAX_BATCH_ROWS = 500

/** Maximum UTF-8 bytes of one ingest transaction, matching the archive's batch limit. */
const MAX_BATCH_BYTES = 512 * 1024

/**
 * Split shard lines into transactions the archive accepts.
 * @param lines - Non-empty JSONL rows of one shard.
 * @returns Batches of at most 500 rows and 512 KiB each.
 */
export function splitBatches(lines: readonly string[]): string[][] {
  const batches: string[][] = []
  let batch: string[] = []
  let bytes = 0
  for (const line of lines) {
    const size = encoder.encode(line).byteLength + 1
    if (batch.length >= MAX_BATCH_ROWS || bytes + size > MAX_BATCH_BYTES) {
      if (batch.length) batches.push(batch)
      batch = []
      bytes = 0
    }
    batch.push(line)
    bytes += size
  }
  if (batch.length) batches.push(batch)
  return batches
}
