# Queue cancellation transfer research

## Reviewed target: Qyu

Qyu is an independently maintained TypeScript job queue (`qyu` 2.1.3, MIT). Pin: [`bb808810baa516a3b89bc62844d7611f0dc2c98e`](https://github.com/shtaif/Qyu/tree/bb808810baa516a3b89bc62844d7611f0dc2c98e).

**Decision: affirmative equivalent for queued per-job abort settlement.** A queued job accepts its own `AbortSignal`. At the pinned [`QyuBase.add` implementation](https://github.com/shtaif/Qyu/blob/bb808810baa516a3b89bc62844d7611f0dc2c98e/src/QyuBase.ts#L125-L174), an already-aborted signal rejects that job's promise with `signal.reason`; a later abort removes that job's promise from the queue and rejects it with the same reason. The [`upstream tests`](https://github.com/shtaif/Qyu/blob/bb808810baa516a3b89bc62844d7611f0dc2c98e/src/qyu.spec.ts#L321-L375) cover both pre-aborted and queued-then-aborted cases and assert that the job callback is not called.

The positive control in the queued-abort test occupies concurrency 1 with a delayed job, queues the cancellable job, aborts it before the slot opens, and awaits the first job. The tests were run against the pinned checkout with Node `v26.8.2` and npm `12.2.3`; all 39 tests in `src/qyu.spec.ts` passed. Reproduce from the Qyu repository at the pin:

```sh
npm install --include=dev --ignore-scripts --no-package-lock --no-audit --no-fund
npx ts-mocha -p ./tsconfig-tests.json src/qyu.spec.ts
```

The source commit is pinned; the test run used npm's resolution of the declared development dependency ranges, without generating a package lock.

**Scope:** this establishes queued-job cancellation and promise settlement only. It does not establish that arbitrary running work is forcibly stopped; Qyu documents running cancellation as cooperative. Qyu's signal listener behavior after a job starts was not qualified here.

## Non-applicable controls

| Candidate and pin | Source-backed behavior | Decision |
| --- | --- | --- |
| [Bottleneck](https://github.com/SGrondin/bottleneck/tree/b83528333ba4d27cf70b81cc2be12e09d7ff692f) | [`stop({dropWaitingJobs: true})`](https://github.com/SGrondin/bottleneck/blob/b83528333ba4d27cf70b81cc2be12e09d7ff692f/src/Bottleneck.coffee#L196-L216) drops all waiting/scheduled work and stops admission. The reviewed source exposes no per-job `AbortSignal` path. | Non-applicable: limiter-wide shutdown is not independent cancellation of one queued job. |
| [async-mutex](https://github.com/DirtyHairy/async-mutex/tree/b0bb4c5aa0e42eb5ffc8d9342e56bb6de1b95554) | [`Semaphore.cancel()`](https://github.com/DirtyHairy/async-mutex/blob/b0bb4c5aa0e42eb5ffc8d9342e56bb6de1b95554/src/Semaphore.ts#L82-L85) rejects every queued acquisition and clears the queue; `acquire()` accepts no signal or task handle. | Non-applicable: cancellation is shared across pending waiters and is a lock primitive, not per-task queue cancellation. |
| [async.queue](https://github.com/caolan/async/tree/3921e54bd0704157dbea238fdfcc0c3619abde1a) | [`remove(testFn)`](https://github.com/caolan/async/blob/3921e54bd0704157dbea238fdfcc0c3619abde1a/lib/internal/queue.js#L197-L199) removes matching queued nodes without settling their callbacks. With a blocked first worker, removing a second task left its `pushAsync()` promise pending at the next `setImmediate` turn in an ordinary local reproduction. | Not a positive transfer: it has selective removal, but no abort-signal contract or rejection/settlement for the removed task. The observed pending promise is a related failure mode, not proof of equivalent cancellation semantics. |
| p-map abort control | The previously reviewed abort behavior is map-wide. | Non-applicable control only: aborting the mapping does not prove cancellation and settlement for one queued task. |

No other event-driven queue was promoted: the reviewed `async.queue` removal API is event/callback-oriented, and the source does not define per-task cancellation settlement. This record covers the named controls above and is not an exhaustive survey of every JavaScript queue package.
