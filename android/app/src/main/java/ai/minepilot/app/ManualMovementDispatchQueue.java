package ai.minepilot.app;

import java.util.Objects;

/**
 * Bounded, thread-safe mailbox for Android manual movement IPC.
 *
 * Only the latest unsent input is retained. A stop request supersedes any
 * older pending input and is always drained before a later fresh input.
 */
final class ManualMovementDispatchQueue<T> {
    private T pendingInput;
    private T pendingRelease;
    private boolean drainScheduled;

    synchronized boolean offerInput(T input) {
        pendingInput = Objects.requireNonNull(input, "input");
        if (drainScheduled) return false;
        drainScheduled = true;
        return true;
    }

    synchronized boolean offerRelease(T release) {
        pendingInput = null;
        pendingRelease = Objects.requireNonNull(release, "release");
        if (drainScheduled) return false;
        drainScheduled = true;
        return true;
    }

    synchronized T takeNext() {
        if (pendingRelease != null) {
            T next = pendingRelease;
            pendingRelease = null;
            return next;
        }
        if (pendingInput != null) {
            T next = pendingInput;
            pendingInput = null;
            return next;
        }
        drainScheduled = false;
        return null;
    }

    /**
     * Completes one dispatch. Returns true when another drain task must be
     * scheduled; otherwise atomically marks the queue idle.
     */
    synchronized boolean finishDispatch() {
        if (pendingRelease != null || pendingInput != null) return true;
        drainScheduled = false;
        return false;
    }

    synchronized void discardPendingInput() {
        pendingInput = null;
    }

    synchronized void clear() {
        pendingInput = null;
        pendingRelease = null;
        drainScheduled = false;
    }
}
