package ai.minepilot.app;

import android.view.MotionEvent;

/** Pure policy for touch endings that must emit one neutral movement vector. */
final class ManualJoystickTouchRelease {
    private ManualJoystickTouchRelease() {}

    static boolean shouldEndTrackingWithNeutralRelease(int actionMasked, boolean trackingTouch) {
        return trackingTouch && (actionMasked == MotionEvent.ACTION_UP ||
                actionMasked == MotionEvent.ACTION_CANCEL);
    }
}
