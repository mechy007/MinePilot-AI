package ai.minepilot.app;

import org.junit.Test;
import static org.junit.Assert.*;

public class ManualDispatchReceiptTest {
    @Test public void acceptsOnlyTheExplicitRuntimeQueueAcknowledgement() {
        assertTrue(ManualDispatchReceipt.isQueued(true, "queued_for_runtime"));
    }

    @Test public void acceptedWithoutQueueStageIsNotTreatedAsQueued() {
        assertFalse(ManualDispatchReceipt.isQueued(true, null));
        assertFalse(ManualDispatchReceipt.isQueued(true, ""));
        assertFalse(ManualDispatchReceipt.isQueued(true, "accepted"));
    }

    @Test public void rejectedReceiptIsNeverTreatedAsQueued() {
        assertFalse(ManualDispatchReceipt.isQueued(false, "queued_for_runtime"));
        assertFalse(ManualDispatchReceipt.isQueued(false, "rejected"));
    }
}
