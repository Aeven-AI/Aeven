/**
 * Waiting for a transfer folder to hold what another device shared through it.
 * @module @aeven/workspace-git-sync/wait
 */
import type { Context } from '@deepseek-ai/cordis'
import type { FileSync, FileSyncFolderId } from '@aeven/file-sync'

/**
 * Whether a shared folder holds everything its peers have and `complete` agrees, checked once without waiting.
 * @param fileSync - the file transport.
 * @param folder - the transfer folder.
 * @param complete - checks that the expected content arrived, such as a file of the announced size.
 * @returns whether the folder is complete now.
 */
export async function folderComplete(
  fileSync: FileSync,
  folder: FileSyncFolderId,
  complete: () => Promise<boolean>,
): Promise<boolean> {
  const status = fileSync.status(folder)
  return status?.state === 'idle' && status.needFiles <= status.failedFiles && await complete()
}

/**
 * Resolve true once a shared folder holds everything its peers have and `complete` agrees, or false at the deadline,
 * when `signal` aborts, or, with `stallMs`, once the folder's status has not changed for that long: a transfer that
 * is under way keeps changing the status, so only a folder nothing is arriving in gives up early.
 * @param ctx - context whose `file-sync/folder` events report progress.
 * @param fileSync - the file transport.
 * @param folder - the transfer folder.
 * @param deadline - epoch milliseconds after which the wait gives up.
 * @param complete - checks that the expected content arrived, such as a file of the announced size.
 * @param signal - ends the wait early with false, such as the abort of the turn that waits.
 * @param stallMs - longest the folder's status may stay unchanged before the wait gives up; omitted, only the
 * deadline ends it.
 * @returns whether the folder completed in time.
 */
export function untilFolder(
  ctx: Context,
  fileSync: FileSync,
  folder: FileSyncFolderId,
  deadline: number,
  complete: () => Promise<boolean>,
  signal?: AbortSignal,
  stallMs?: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value: boolean): void => {
      if (settled) return
      settled = true
      dispose()
      clearTimeout(timer)
      clearTimeout(stall)
      signal?.removeEventListener('abort', abort)
      resolve(value)
    }
    const abort = (): void => { finish(false) }
    const check = async (): Promise<void> => {
      // A check that fails says nothing; the folder's next event checks again.
      if (await folderComplete(fileSync, folder, complete).catch(() => false)) finish(true)
    }
    let stall: NodeJS.Timeout | undefined
    let seen: string | undefined
    const progressed = (): void => {
      if (stallMs === undefined) return
      const now = JSON.stringify(fileSync.status(folder))
      if (stall !== undefined && now === seen) return
      seen = now
      clearTimeout(stall)
      stall = setTimeout(() => { finish(false) }, stallMs)
    }
    const dispose = ctx.on('file-sync/folder', (changed) => {
      if (changed !== folder) return
      progressed()
      void check()
    })
    const timer = setTimeout(() => { finish(false) }, Math.max(0, deadline - Date.now()))
    progressed()
    if (signal?.aborted === true) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    void check()
  })
}
