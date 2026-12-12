package ai.minepilot.app;

import android.view.MotionEvent;
import android.view.View;

/** Pure policy for touch endings and lifecycle transitions that must release held controls. */
final class ManualJoystickTouchRelease {
    private ManualJoystickTouchRelease() {}

    static boolean shouldEndTrackingWithNeutralRelease(int actionMasked, boolean trackingTouch) {
        return trackingTouch && (actionMasked == MotionEvent.ACTION_UP ||
                actionMasked == MotionEvent.ACTION_CANCEL);
    }

    static boolean shouldReleaseAllInputsOnFocusChange(boolean hasWindowFocus) {
        return !hasWindowFocus;
    }

    static boolean shouldReleaseAllInputsOnVisibilityChange(int visibility) {
        return visibility != View.VISIBLE;
    }
}
