package ai.minepilot.app;

import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.RippleDrawable;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.ArrayList;

/** Phone-first 2.5D movement deck. Renders tactile controls and forwards intent to the session owner. */
public final class ManualControlPanel extends LinearLayout {
    public interface Listener {
        void onVectorChanged(float strafe, float forward);
        void onActionChanged(String mode, boolean pressed);
        void onLookChanged(String mode, boolean pressed);
        void onStop();
        default void onEmergencyStop() { onStop(); }
        void onUnavailable();
    }

    private final Listener listener;
    private final ManualJoystickView joystick;
    private final TextView vectorBadge;
    private final ArrayList<View> gatedControls = new ArrayList<>();
    private final ArrayList<Runnable> activeControlReleases = new ArrayList<>();
    private boolean controlEnabled;
    private boolean releasingInputs;

    public ManualControlPanel(Context context, Listener listener) {
        super(context);
        this.listener = listener;
        setOrientation(VERTICAL);
        setPadding(dp(15), dp(14), dp(15), dp(14));
        setBackground(MinePilotTheme.bevelSurface(
                context, MinePilotTheme.SURFACE_ELEVATED, MinePilotTheme.SURFACE_DEEP,
                MinePilotTheme.BORDER_HIGHLIGHT, 16));

        LinearLayout header = new LinearLayout(context);
        header.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = label("MANUAL CONTROL DECK", 11, MinePilotTheme.ACCENT, true);
        header.addView(title, new LayoutParams(0, -2, 1f));
        vectorBadge = MinePilotTheme.badge(context, "NEUTRAL", MinePilotTheme.CYAN);
        header.addView(vectorBadge);
        addView(header);

        TextView hint = label(
                "Drag the 2.5D stick to move in 360°. Release to brake. Hold camera or action keys while spawned.",
                12, MinePilotTheme.TEXT_SECONDARY, false);
        hint.setPadding(0, dp(6), 0, dp(10));
        addView(hint);

        joystick = new ManualJoystickView(context);
        joystick.setListener(new ManualJoystickView.Listener() {
            @Override public void onVectorChanged(float strafe, float forward) {
                updateVectorBadge(strafe, forward);
                if (ManualControlPanel.this.listener != null)
                    ManualControlPanel.this.listener.onVectorChanged(strafe, forward);
            }
            @Override public void onUnavailable() {
                if (ManualControlPanel.this.listener != null)
                    ManualControlPanel.this.listener.onUnavailable();
            }
        });
        LayoutParams stickParams = new LayoutParams(dp(176), dp(176));
        stickParams.gravity = Gravity.CENTER_HORIZONTAL;
        stickParams.bottomMargin = dp(10);
        addView(joystick, stickParams);

        LinearLayout look = new LinearLayout(context);
        look.setOrientation(VERTICAL);
        look.setGravity(Gravity.CENTER_HORIZONTAL);
        TextView camLabel = label("CAMERA LOOK", 10, MinePilotTheme.CYAN, true);
        camLabel.setPadding(0, dp(2), 0, dp(4));
        look.addView(camLabel);
        LinearLayout horizontalLook = controlRow();
        addControl(horizontalLook, "LOOK LEFT", "turn_left", false);
        addControl(horizontalLook, "LOOK RIGHT", "turn_right", false);
        look.addView(horizontalLook);
        LinearLayout verticalLook = controlRow();
        addControl(verticalLook, "LOOK UP", "look_up", false);
        addControl(verticalLook, "LOOK DOWN", "look_down", false);
        look.addView(verticalLook);

        TextView actLabel = label("MOVEMENT ACTIONS", 10, MinePilotTheme.ACCENT, true);
        actLabel.setPadding(0, dp(8), 0, dp(4));
        look.addView(actLabel);
        LinearLayout actions = controlRow();
        addControl(actions, "JUMP", "jump", true);
        addControl(actions, "SPRINT", "sprint", true);
        addControl(actions, "SNEAK", "sneak", true);
        look.addView(actions);

        Button stop = dangerStopButton("EMERGENCY STOP ALL MOVEMENT");
        stop.setContentDescription("Stop all manual movement");
        stop.setOnClickListener(view -> {
            releaseAllInputs();
            if (listener != null) listener.onEmergencyStop();
        });
        LayoutParams stopParams = new LayoutParams(-1, dp(52));
        stopParams.topMargin = dp(8);
        look.addView(stop, stopParams);
        addView(look, new LayoutParams(-1, -2));

        TextView footer = label(
                "Commands execute only when server authority, physics and observed terrain are ready. Inputs auto-release on focus loss.",
                11, MinePilotTheme.TEXT_SECONDARY, false);
        footer.setPadding(0, dp(9), 0, 0);
        addView(footer);
        setControlEnabled(false);
    }

    private void updateVectorBadge(float strafe, float forward) {
        float mag = (float) Math.hypot(strafe, forward);
        if (mag < 0.12f) {
            vectorBadge.setText("NEUTRAL");
            vectorBadge.setTextColor(MinePilotTheme.CYAN);
            vectorBadge.setBackground(MinePilotTheme.badgeBackground(getContext(), MinePilotTheme.CYAN));
        } else {
            int pct = Math.min(100, Math.round(mag * 100f));
            vectorBadge.setText("ACTIVE " + pct + "%");
            vectorBadge.setTextColor(MinePilotTheme.ACCENT);
            vectorBadge.setBackground(MinePilotTheme.badgeBackground(getContext(), MinePilotTheme.ACCENT));
        }
    }

    public void setControlEnabled(boolean enabled) {
        boolean changed = controlEnabled != enabled;
        controlEnabled = enabled;
        joystick.setControlEnabled(enabled);
        for (View view : gatedControls) {
            view.setEnabled(true);
            view.setAlpha(enabled ? 1f : 0.58f);
        }
        if (changed && !enabled) releaseAllInputs();
    }

    /**
     * Cancels every active pointer before issuing one final neutral stop.
     * Release callbacks are suppressed during cancellation so a held button
     * cannot enqueue another movement pulse while the remaining controls clear.
     */
    public void releaseAllInputs() {
        releasingInputs = true;
        try {
            joystick.cancelCurrentTouch();
            updateVectorBadge(0f, 0f);
            for (Runnable release : activeControlReleases) release.run();
        } finally {
            releasingInputs = false;
        }
        if (listener != null) listener.onStop();
    }

    @Override public void onWindowFocusChanged(boolean hasWindowFocus) {
        super.onWindowFocusChanged(hasWindowFocus);
        if (ManualJoystickTouchRelease.shouldReleaseAllInputsOnFocusChange(hasWindowFocus)) {
            releaseAllInputs();
        }
    }

    @Override protected void onVisibilityChanged(View changedView, int visibility) {
        super.onVisibilityChanged(changedView, visibility);
        if (ManualJoystickTouchRelease.shouldReleaseAllInputsOnVisibilityChange(visibility)) {
            releaseAllInputs();
        }
    }

    @Override protected void onDetachedFromWindow() {
        releaseAllInputs();
        super.onDetachedFromWindow();
    }

    private void addControl(LinearLayout row, String title, String mode, boolean action) {
        Button control = button(title, false);
        control.setTextSize(title.length() > 6 ? 10 : 12);
        control.setContentDescription(title + ". Press and hold.");
        final int[] activePointerId = { MotionEvent.INVALID_POINTER_ID };
        final Runnable releaseControl = () -> {
            if (activePointerId[0] == MotionEvent.INVALID_POINTER_ID) return;
            activePointerId[0] = MotionEvent.INVALID_POINTER_ID;
            control.setPressed(false);
            styleControlButton(control, false, action);
            if (control.getParent() != null)
                control.getParent().requestDisallowInterceptTouchEvent(false);
            if (listener != null && !releasingInputs) {
                if (action) listener.onActionChanged(mode, false);
                else listener.onLookChanged(mode, false);
            }
        };
        activeControlReleases.add(releaseControl);
        control.setEnabled(true);
        control.setOnTouchListener((view, event) -> {
            int actionType = event.getActionMasked();
            if (actionType == MotionEvent.ACTION_DOWN) {
                if (!controlEnabled) {
                    activePointerId[0] = MotionEvent.INVALID_POINTER_ID;
                    if (listener != null) listener.onUnavailable();
                    return true;
                }
                activePointerId[0] = event.getPointerId(0);
                if (view.getParent() != null)
                    view.getParent().requestDisallowInterceptTouchEvent(true);
                view.setPressed(true);
                styleControlButton(control, true, action);
                if (listener != null) {
                    if (action) listener.onActionChanged(mode, true);
                    else listener.onLookChanged(mode, true);
                }
                return true;
            }
            if (actionType == MotionEvent.ACTION_POINTER_DOWN) return true;
            if (actionType == MotionEvent.ACTION_MOVE) {
                if (activePointerId[0] != MotionEvent.INVALID_POINTER_ID &&
                        event.findPointerIndex(activePointerId[0]) < 0) releaseControl.run();
                return true;
            }
            if (actionType == MotionEvent.ACTION_POINTER_UP) {
                if (event.getPointerId(event.getActionIndex()) == activePointerId[0])
                    releaseControl.run();
                return true;
            }
            if (actionType == MotionEvent.ACTION_UP || actionType == MotionEvent.ACTION_CANCEL) {
                releaseControl.run();
                return true;
            }
            return true;
        });
        gatedControls.add(control);
        LayoutParams params = new LayoutParams(0, dp(50), 1f);
        params.setMargins(dp(3), dp(3), dp(3), dp(3));
        row.addView(control, params);
    }

    private void styleControlButton(Button control, boolean active, boolean actionButton) {
        int stroke = active
                ? (actionButton ? MinePilotTheme.ACCENT : MinePilotTheme.CYAN)
                : MinePilotTheme.BORDER;
        int top = active ? 0xff223847 : 0xff222f43;
        int bottom = active ? 0xff162733 : 0xff161f2f;
        control.setTextColor(active ? (actionButton ? MinePilotTheme.ACCENT : MinePilotTheme.CYAN)
                : MinePilotTheme.TEXT_PRIMARY);
        control.setBackground(new RippleDrawable(
                ColorStateList.valueOf(0x3373dab6),
                MinePilotTheme.bevelSurface(getContext(), top, bottom, stroke, 12), null));
    }

    private LinearLayout controlRow() {
        LinearLayout row = new LinearLayout(getContext());
        row.setOrientation(HORIZONTAL);
        row.setGravity(Gravity.CENTER);
        return row;
    }

    private Button dangerStopButton(String title) {
        Button result = new Button(getContext());
        result.setText(title);
        result.setAllCaps(false);
        result.setTextSize(13);
        result.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        result.setTextColor(MinePilotTheme.TEXT_PRIMARY);
        result.setGravity(Gravity.CENTER);
        result.setMinimumHeight(dp(52));
        result.setPadding(dp(12), dp(8), dp(12), dp(8));
        result.setBackground(new RippleDrawable(
                ColorStateList.valueOf(0x44ff6f7d),
                MinePilotTheme.bevelSurface(getContext(), 0xff5a1f2c, 0xff3b131c,
                        MinePilotTheme.DANGER, 14), null));
        return result;
    }

    private Button button(String title, boolean primary) {
        Button result = new Button(getContext());
        result.setText(title);
        result.setAllCaps(false);
        result.setTextSize(13);
        result.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        result.setTextColor(primary ? MinePilotTheme.BACKGROUND : MinePilotTheme.TEXT_PRIMARY);
        result.setGravity(Gravity.CENTER);
        result.setMinimumHeight(dp(48));
        result.setPadding(dp(8), dp(7), dp(8), dp(7));
        result.setBackground(new RippleDrawable(
                ColorStateList.valueOf(0x3373dab6),
                MinePilotTheme.bevelSurface(getContext(),
                        primary ? MinePilotTheme.ACCENT : 0xff222f43,
                        primary ? 0xff49bd8d : 0xff161f2f,
                        primary ? MinePilotTheme.ACCENT : MinePilotTheme.BORDER, 12), null));
        return result;
    }

    private TextView label(String value, int size, int color, boolean bold) {
        TextView result = new TextView(getContext());
        result.setText(value);
        result.setTextSize(size);
        result.setTextColor(color);
        if (bold) result.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        return result;
    }

    private int dp(int value) { return MinePilotTheme.dp(getContext(), value); }
}
