package ai.minepilot.app;

import org.junit.Test;
import static org.junit.Assert.*;

public class ManualMovementDispatchQueueTest {
    @Test public void coalescesHeldInputToTheLatestDirection() {
        ManualMovementDispatchQueue<String> queue = new ManualMovementDispatchQueue<>();
        assertTrue(queue.offerInput("forward"));
        assertFalse(queue.offerInput("left"));
        assertFalse(queue.offerInput("backward"));
        assertEquals("backward", queue.takeNext());
        assertFalse(queue.finishDispatch());
    }

    @Test public void releaseDiscardsOldInputAndRunsBeforeANewerHold() {
        ManualMovementDispatchQueue<String> queue = new ManualMovementDispatchQueue<>();
        assertTrue(queue.offerInput("first"));
        assertEquals("first", queue.takeNext());

        assertFalse(queue.offerInput("stale-direction"));
        assertFalse(queue.offerRelease("stop"));
        assertFalse(queue.offerInput("new-hold"));

        assertEquals("stop", queue.takeNext());
        assertTrue(queue.finishDispatch());
        assertEquals("new-hold", queue.takeNext());
        assertFalse(queue.finishDispatch());
    }

    @Test public void queueCanBeReusedAfterBecomingIdle() {
        ManualMovementDispatchQueue<String> queue = new ManualMovementDispatchQueue<>();
        assertTrue(queue.offerInput("forward"));
        assertEquals("forward", queue.takeNext());
        assertFalse(queue.finishDispatch());
        assertTrue(queue.offerInput("right"));
        assertEquals("right", queue.takeNext());
        assertFalse(queue.finishDispatch());
    }

    @Test public void discardPendingInputDoesNotDiscardAnExplicitStop() {
        ManualMovementDispatchQueue<String> queue = new ManualMovementDispatchQueue<>();
        assertTrue(queue.offerInput("in-flight"));
        assertEquals("in-flight", queue.takeNext());
        assertFalse(queue.offerInput("stale"));
        assertFalse(queue.offerRelease("stop"));
        queue.discardPendingInput();
        assertEquals("stop", queue.takeNext());
        assertFalse(queue.finishDispatch());
    }
}
