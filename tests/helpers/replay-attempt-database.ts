import type { ReplayAttempt } from '../../apps/farm/app/utils/replay-attempt-store.ts'

// Controlled IDB transaction boundary. Writes become visible only at transaction commit.
export function replayAttemptDatabase() {
  let rows: unknown[] = []
  let abortAfterRequest = false
  let unavailable = false
  const factory = {
    open() {
      if (unavailable) throw new Error('closed')
      const request = {} as IDBOpenDBRequest
      const db = {
        close() {},
        transaction() {
          let draft = structuredClone(rows)
          let aborted = false
          const tx = {
            abort() {
              aborted = true
            },
            objectStore() {
              const key = (value: unknown) =>
                (value as ReplayAttemptRow).prepared.attempt.cmd_id
              return {
                getAll() {
                  const read = {} as IDBRequest
                  queueMicrotask(() => {
                    Object.assign(read, { result: structuredClone(rows) })
                    read.onsuccess?.({} as Event)
                    if (aborted || abortAfterRequest) tx.onabort?.()
                    else {
                      rows = draft
                      tx.oncomplete?.()
                    }
                  })
                  return read
                },
                add(value: unknown) {
                  draft.push(structuredClone(value))
                },
                put(value: unknown) {
                  draft = draft.map((old) =>
                    key(old) === key(value) ? structuredClone(value) : old,
                  )
                },
                delete(id: string) {
                  draft = draft.filter((old) => key(old) !== id)
                },
              }
            },
            onabort: undefined as undefined | (() => void),
            oncomplete: undefined as undefined | (() => void),
          }
          return tx
        },
      }
      queueMicrotask(() => {
        Object.assign(request, { result: db })
        request.onsuccess?.({} as Event)
      })
      return request
    },
  } as unknown as IDBFactory
  return {
    factory,
    corrupt: () => {
      rows = [{}]
    },
    seed: (value: unknown[]) => {
      rows = structuredClone(value)
    },
    abort: () => {
      abortAfterRequest = true
    },
    resume: () => {
      abortAfterRequest = false
    },
    unavailable: () => {
      unavailable = true
    },
  }
}
type ReplayAttemptRow = { prepared: ReplayAttempt }
