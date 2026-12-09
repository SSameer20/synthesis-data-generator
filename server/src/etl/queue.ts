/** A unit of work for the load queue. */
export interface Job<T> {
  id: string;
  payload: T;
  attempts: number;
  error?: string;
}

export interface QueueResult<T> {
  done: Job<T>[];
  failed: Job<T>[];
}

interface Options<T> {
  concurrency: number;
  /** Tries per job in this run, with a short growing pause between tries. */
  tries?: number;
  onStart?: (job: Job<T>) => void;
  onDone?: (job: Job<T>, durationMs: number) => void;
  onFailed?: (job: Job<T>, error: string) => void;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs jobs with a fixed number of workers. A failed job never stops the others. */
export async function runQueue<T>(jobs: Job<T>[], work: (payload: T) => Promise<void>, { concurrency, tries = 1, onStart, onDone, onFailed }: Options<T>): Promise<QueueResult<T>> {
  const waiting = [...jobs];
  const result: QueueResult<T> = { done: [], failed: [] };
  async function worker() {
    for (let job = waiting.shift(); job; job = waiting.shift()) {
      for (let attempt = 1; ; attempt++) {
        const started = Date.now();
        job.attempts++;
        onStart?.(job);
        try {
          await work(job.payload);
          job.error = undefined;
          result.done.push(job);
          onDone?.(job, Date.now() - started);
          break;
        } catch (error) {
          job.error = errorText(error);
          if (attempt >= tries) {
            result.failed.push(job);
            onFailed?.(job, job.error);
            break;
          }
          await pause(250 * 2 ** (attempt - 1));
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
  return result;
}
