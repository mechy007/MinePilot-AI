package ai.minepilot.app;

import android.view.MotionEvent;
import android.view.View;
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

    @Test public void focusLossReleasesAllInputs() {
        assertTrue(ManualJoystickTouchRelease.shouldReleaseAllInputsOnFocusChange(false));
        assertFalse(ManualJoystickTouchRelease.shouldReleaseAllInputsOnFocusChange(true));
    }

    @Test public void nonVisiblePanelReleasesAllInputs() {
        assertTrue(ManualJoystickTouchRelease.shouldReleaseAllInputsOnVisibilityChange(View.INVISIBLE));
        assertTrue(ManualJoystickTouchRelease.shouldReleaseAllInputsOnVisibilityChange(View.GONE));
        assertFalse(ManualJoystickTouchRelease.shouldReleaseAllInputsOnVisibilityChange(View.VISIBLE));
    }
}
