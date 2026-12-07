package ai.minepilot.app;

/**
 * Distinguishes an Android-to-runtime inbox acknowledgement from gameplay execution.
 * A queued command is not evidence that Minecraft accepted or applied the action.
 */
final class ManualDispatchReceipt {
    private ManualDispatchReceipt() {}

    static boolean isQueued(boolean accepted, String queueStage) {
        return accepted && "queued_for_runtime".equals(queueStage);
    }
}
