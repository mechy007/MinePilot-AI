package ai.minepilot.app;

/** Small, deterministic helpers for deciding when a held joystick needs a new input pulse. */
final class ManualMovementInput {
    private static final float MIN_VECTOR_DELTA = 0.12f;

    private ManualMovementInput() {}

    static boolean hasMeaningfulVectorChange(float x, float y, float lastX, float lastY) {
        if (!Float.isFinite(x) || !Float.isFinite(y)) return false;
        if (!Float.isFinite(lastX) || !Float.isFinite(lastY)) return true;
        return Math.hypot(x - lastX, y - lastY) >= MIN_VECTOR_DELTA;
    }

    /**
     * Completes a normal joystick touch and emits its release exactly once.
     * STOP/lifecycle cancellation deliberately uses a separate silent path.
     */
    static boolean finishTrackedTouch(boolean trackingTouch, Runnable release) {
        if (!trackingTouch || release == null) return false;
        release.run();
        return true;
    }
}
