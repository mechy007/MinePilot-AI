package ai.minepilot.app;

import android.view.MotionEvent;
import org.junit.Test;
import static org.junit.Assert.*;

public class ManualJoystickTouchReleaseTest {
    @Test public void normalFingerReleaseEmitsNeutralMovement() {
        assertTrue(ManualJoystickTouchRelease.shouldEndTrackingWithNeutralRelease(
                MotionEvent.ACTION_UP, true));
    }

    @Test public void interruptedTouchEmitsNeutralMovement() {
        assertTrue(ManualJoystickTouchRelease.shouldEndTrackingWithNeutralRelease(
                MotionEvent.ACTION_CANCEL, true));
    }

    @Test public void inactiveTouchDoesNotEmitDuplicateRelease() {
        assertFalse(ManualJoystickTouchRelease.shouldEndTrackingWithNeutralRelease(
                MotionEvent.ACTION_UP, false));
        assertFalse(ManualJoystickTouchRelease.shouldEndTrackingWithNeutralRelease(
                MotionEvent.ACTION_CANCEL, false));
    }

    @Test public void movementEventsDoNotEndTracking() {
        assertFalse(ManualJoystickTouchRelease.shouldEndTrackingWithNeutralRelease(
                MotionEvent.ACTION_MOVE, true));
    }
}
