# Best effort LND shutdown on Android and iOS

Status: agreed scope; implementation pending. Recorded 2026-11-23.

Attempt graceful LND shutdown when the user closes the mobile app and the OS
provides a usable lifecycle callback. The goal is to improve on making no attempt,
even though mobile operating systems cannot guarantee that cleanup runs or finishes.
Use the desktop sequence as the model: request `stopDaemon()`, then check
`getStatus() === 0` for actual completion.

## Scope

- Android: swiping Blixt away from Recents with Persistent Mode disabled.
- iOS: termination events delivered through `applicationWillTerminate`.
- Keep ordinary backgrounding, screen locking, and app switching unchanged.
- Preserve Android Persistent Mode behavior: removing the UI must not trigger
  this nonpersistent shutdown path while the node is intended to keep running.
- Do not add an explicit Stop button, shutdown on every background transition,
  or an iOS background shutdown and resume redesign as part of this work.
- Startup and locked-wallet shutdown remain out of scope. Only attempt the
  `stopDaemon` RPC when LND is RPC-ready.

## Native shutdown sequence

1. Track RPC readiness in native code while the app is running, following the
   desktop approach. Do not depend on JavaScript executing during termination.
2. When an applicable lifecycle event arrives, check `getStatus()`. If it is
   already `0`, no stop request is needed. If RPC is not ready, skip the request.
3. Request `stopDaemon()` once. Repeated lifecycle events must not start overlapping
   shutdown attempts.
4. Check `getStatus()` within the execution time available on that platform.
   RPC acknowledgement alone does not mean LND has finished shutting down.
5. Record whether status reached `0`, the RPC failed, or the available time ended.
   A timeout must not be reported as successful shutdown.

The desktop ability to defer closing until shutdown completes does not transfer
to every mobile termination path. Keep cleanup bounded and respect lifecycle
deadlines; do not introduce an indefinite wait or an app-initiated force kill.

## Android task removal

`Service.onTaskRemoved` is the candidate hook for removal from Recents. It applies
to a running service; an Activity alone does not receive that callback. Before
implementation, establish how a native service will be present and receive task
removal while `persistentServicesEnabled` is false. Reusing a service that exists
only in Persistent Mode would miss the requested case.

The service configuration matters: `stopWithTask` suppresses `onTaskRemoved` and
stops the service instead. Do not substitute an unconditional Activity `onDestroy`
handler, which also needs to account for Activity recreation and other lifecycle
transitions. See the [Android Service reference](https://developer.android.com/reference/android/app/Service#onTaskRemoved(android.content.Intent)).

Run shutdown work without blocking Android's main thread and keep the relevant
service alive while the attempt has execution time. This remains best effort:
process death may bypass lifecycle callbacks. Android's Active apps Stop action
explicitly sends no callback, so it is not equivalent to a handled Recents swipe.
See [Android user-initiated stopping](https://developer.android.com/develop/background-work/services/fgs/handle-user-stopping).

Existing code to consult:

- `android/app/src/main/java/com/blixtwallet/LndMobileScheduledSyncWorker.kt` already
  requests `stopDaemon` and polls `getStatus`. Reuse the shutdown semantics, not
  its 120-second worker timeout as a termination deadline.
- `src/utils/restart-app.ts` also polls status for Android restarts, but currently
  proceeds after a timeout or error. Its behavior is not proof of completed shutdown.
- `src/state/NotificationManager.ts` manages the existing persistent foreground
  service. Its existence in nonpersistent mode must not be assumed.

## iOS termination

Add a native best-effort attempt through `applicationWillTerminate` in
`ios/BlixtWallet/AppDelegate.swift`, using native LND access and tracked readiness.
Apple documents approximately five seconds for this callback to return. The
implementation must fit within that budget; merely queuing asynchronous work and
returning does not ensure the process remains alive to execute it.

The callback is often absent, particularly when an app is already suspended.
Handle it when delivered without claiming that every app-switcher swipe will
invoke it. This limitation is accepted and is not a reason to omit the attempt.
See [Apple's termination callback documentation](https://developer.apple.com/documentation/uikit/uiapplicationdelegate/applicationwillterminate(_:)).

Do not trigger shutdown from ordinary background transitions. That would require
separate LND restart and subscription recovery work when the user returns, which
is outside this scope. Likewise, do not tear down React merely because the app
enters the background.

## Validation before considering implementation complete

- Android: remove the task from Recents with Persistent Mode off and confirm the
  native callback, stop request, and observed final status on a real device.
- Android: confirm Persistent Mode still keeps LND running after task removal.
- Both: confirm app switching and screen locking do not trigger this shutdown.
- Both: cover already-stopped LND, startup or locked state, duplicate callbacks,
  RPC failure, and exhaustion of the shutdown time budget.
- iOS: verify the bounded sequence when the callback is delivered, and separately
  document cases where the OS terminates without delivering it.
- Check reopening during or after an attempt, especially if Android retains the
  process, so a stale attempt cannot interfere with a new LND session.
- Distinguish an acknowledged stop RPC from an observed `getStatus() === 0` in logs.
