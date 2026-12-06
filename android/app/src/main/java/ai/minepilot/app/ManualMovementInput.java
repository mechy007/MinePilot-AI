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
}
