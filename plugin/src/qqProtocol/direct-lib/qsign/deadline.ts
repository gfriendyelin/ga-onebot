import { SigningError } from '../signing/types'

export const monotonicNow = () => performance.now()

export function bounded<T>(operation: (signal: AbortSignal) => Promise<T>, deadlineAt: number, signals: readonly AbortSignal[] = [], now = monotonicNow): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const controller = new AbortController()
    let done = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (error: unknown, value?: T) => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer)
      for (const signal of signals) signal.removeEventListener('abort', abort)
      if (error) {
        controller.abort()
        reject(error)
      } else resolve(value as T)
    }
    const abort = () => finish(new SigningError('STALE_CONTEXT', 'QSign operation was cancelled', 'new-attempt'))
    if (signals.some(signal => signal.aborted)) return abort()
    const remaining = deadlineAt - now()
    if (!Number.isFinite(remaining) || remaining <= 0) return finish(new SigningError('DEADLINE_EXCEEDED', 'QSign deadline exceeded', 'safe-before-dispatch'))
    for (const signal of signals) signal.addEventListener('abort', abort, { once: true })
    timer = setTimeout(() => finish(new SigningError('DEADLINE_EXCEEDED', 'QSign deadline exceeded', 'safe-before-dispatch')), remaining)
    Promise.resolve().then(() => {
      if (done) throw new SigningError('STALE_CONTEXT', 'QSign operation was cancelled', 'new-attempt')
      return operation(controller.signal)
    }).then(value => finish(null, value), error => finish(error))
  })
}
