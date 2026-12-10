package ai.minepilot.app;

import org.junit.Test;
import static org.junit.Assert.*;

public class ManualMovementInputTest {
    @Test public void dispatchesWhenDirectionChangesWhileJoystickRemainsHeld() {
        assertTrue(ManualMovementInput.hasMeaningfulVectorChange(1f, 0f, 0f, 1f));
        assertTrue(ManualMovementInput.hasMeaningfulVectorChange(-1f, 0f, 1f, 0f));
    }

    @Test public void dispatchesFirstVectorOfANewHold() {
        assertTrue(ManualMovementInput.hasMeaningfulVectorChange(0f, 1f, Float.NaN, Float.NaN));
    }

    @Test public void ignoresTinyTouchJitter() {
        assertFalse(ManualMovementInput.hasMeaningfulVectorChange(0.04f, 0.98f, 0f, 1f));
    }

    @Test public void rejectsNonFiniteInput() {
        assertFalse(ManualMovementInput.hasMeaningfulVectorChange(Float.NaN, 0f, 0f, 1f));
    }

    @Test public void normalJoystickReleaseEmitsNeutralInputForAnActiveTouch() {
        final int[] releases = { 0 };
        assertTrue(ManualMovementInput.finishTrackedTouch(true, () -> releases[0]++));
        assertEquals(1, releases[0]);
    }

    @Test public void duplicateOrUntrackedJoystickReleaseDoesNotEmitAnotherNeutralInput() {
        final int[] releases = { 0 };
        assertFalse(ManualMovementInput.finishTrackedTouch(false, () -> releases[0]++));
        assertFalse(ManualMovementInput.finishTrackedTouch(true, null));
        assertEquals(0, releases[0]);
    }
}
