package ai.minepilot.app;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RadialGradient;
import android.graphics.RectF;
import android.graphics.Shader;
import android.util.AttributeSet;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewParent;
import android.view.animation.OvershootInterpolator;

/** 2.5D tactile touch joystick for bounded 360-degree analog manual bot movement. */
public final class ManualJoystickView extends View {
    public interface Listener {
        void onVectorChanged(float strafe, float forward);
        default void onUnavailable() {}
    }

    private final Paint base = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint ring = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint arcPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint shadow = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint knob = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint cross = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint highlight = new Paint(Paint.ANTI_ALIAS_FLAG);
    private Listener listener;
    private float x;
    private float y;
    private float centerX;
    private float centerY;
    private float radius;
    private float knobRadius;
    private boolean trackingTouch;
    private int activePointerId = MotionEvent.INVALID_POINTER_ID;
    private boolean controlEnabled;
    private float activeStrafe;
    private float activeForward;
    private ValueAnimator springBack;

    public ManualJoystickView(Context context) { super(context); init(); }
    public ManualJoystickView(Context context, AttributeSet attrs) { super(context, attrs); init(); }
    public ManualJoystickView(Context context, AttributeSet attrs, int style) { super(context, attrs, style); init(); }

    private void init() {
        setFocusable(true);
        setClickable(true);
        setContentDescription("Analog movement joystick. Drag in any direction for 360-degree movement; release to stop.");
        float density = getResources().getDisplayMetrics().density;
        ring.setColor(MinePilotTheme.ACCENT);
        ring.setStyle(Paint.Style.STROKE);
        ring.setStrokeWidth(density * 2f);
        arcPaint.setColor(0xaa5fd4ff);
        arcPaint.setStyle(Paint.Style.STROKE);
        arcPaint.setStrokeCap(Paint.Cap.ROUND);
        arcPaint.setStrokeWidth(density * 3.5f);
        shadow.setColor(0x8804070d);
        shadow.setStyle(Paint.Style.FILL);
        knob.setColor(MinePilotTheme.ACCENT);
        knob.setStyle(Paint.Style.FILL);
        cross.setColor(0xff3d4e68);
        cross.setStrokeWidth(density);
        highlight.setColor(0x99ffffff);
        highlight.setStyle(Paint.Style.STROKE);
        highlight.setStrokeWidth(density * 1.8f);
    }

    public void setListener(Listener value) { listener = value; }

    public void setControlEnabled(boolean enabled) {
        controlEnabled = enabled;
        // Keep the View touchable so an offline tap can explain what is missing.
        setEnabled(true);
        if (!enabled && trackingTouch) cancelCurrentTouch();
        setAlpha(enabled ? 1f : 0.58f);
        invalidate();
    }

    /**
     * Cancels the current pointer without emitting a new movement vector.
     * The owning control panel sends one final stop after all held controls clear.
     */
    void cancelCurrentTouch() {
        if (!trackingTouch) return;
        trackingTouch = false;
        activePointerId = MotionEvent.INVALID_POINTER_ID;
        activeStrafe = 0f;
        activeForward = 0f;
        if (springBack != null) { springBack.cancel(); springBack = null; }
        x = centerX;
        y = centerY;
        disallowParentInterception(false);
        invalidate();
    }

    @Override protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
        int desired = (int) (getResources().getDisplayMetrics().density * 182f);
        int width = resolveSize(desired, widthMeasureSpec);
        int height = resolveSize(desired, heightMeasureSpec);
        int size = Math.min(width, height);
        setMeasuredDimension(size, size);
    }

    @Override protected void onSizeChanged(int w, int h, int oldw, int oldh) {
        centerX = w / 2f;
        centerY = h / 2f;
        radius = Math.max(1f, Math.min(w, h) * 0.42f);
        knobRadius = radius * 0.30f;
        x = centerX;
        y = centerY;
        base.setShader(new RadialGradient(centerX, centerY - radius * 0.12f, radius * 1.05f,
                new int[]{0xff26354d, 0xff151f2f, 0xff0c121d},
                new float[]{0f, 0.72f, 1f}, Shader.TileMode.CLAMP));
    }

    @Override protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        float d = getResources().getDisplayMetrics().density;

        // Outer 2.5D bezel shadow + concentric well
        canvas.drawCircle(centerX, centerY + 3f * d, radius + 2f * d, shadow);
        canvas.drawCircle(centerX, centerY, radius, base);
        ring.setColor(trackingTouch ? MinePilotTheme.ACCENT : 0xff3b526e);
        canvas.drawCircle(centerX, centerY, radius, ring);

        // Inner deadzone ring & crosshairs
        cross.setStyle(Paint.Style.STROKE);
        canvas.drawCircle(centerX, centerY, radius * 0.14f, cross);
        canvas.drawCircle(centerX, centerY, radius * 0.56f, cross);
        canvas.drawLine(centerX - radius * 0.74f, centerY, centerX + radius * 0.74f, centerY, cross);
        canvas.drawLine(centerX, centerY - radius * 0.74f, centerX, centerY + radius * 0.74f, cross);

        // Directional arc indicator when dragging beyond deadzone
        float mag = (float) Math.hypot(activeStrafe, activeForward);
        if (mag >= 0.12f) {
            float angleDeg = (float) Math.toDegrees(Math.atan2(-activeForward, activeStrafe));
            RectF arcBounds = new RectF(
                    centerX - radius + 3f * d, centerY - radius + 3f * d,
                    centerX + radius - 3f * d, centerY + radius - 3f * d);
            canvas.drawArc(arcBounds, angleDeg - 28f, 56f, false, arcPaint);
        }

        // 2.5D puck drop-shadow + specular dome
        canvas.drawCircle(x, y + 4f * d, knobRadius, shadow);
        knob.setShader(new RadialGradient(x - knobRadius * 0.28f, y - knobRadius * 0.28f, knobRadius * 1.15f,
                new int[]{0xff9ef7ce, MinePilotTheme.ACCENT, 0xff2b8e67},
                new float[]{0f, 0.55f, 1f}, Shader.TileMode.CLAMP));
        canvas.drawCircle(x, y, knobRadius, knob);
        knob.setShader(null);
        canvas.drawCircle(x, y, knobRadius * 0.72f, highlight);
    }

    @Override public boolean onTouchEvent(MotionEvent event) {
        if (!isEnabled()) return false;
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                if (!controlEnabled) {
                    if (listener != null) listener.onUnavailable();
                    return true;
                }
                if (springBack != null) { springBack.cancel(); springBack = null; }
                activePointerId = event.getPointerId(0);
                trackingTouch = true;
                // The joystick is inside the dashboard ScrollView. Without this,
                // a vertical drag is stolen by the parent and arrives here as CANCEL.
                disallowParentInterception(true);
                update(event.getX(0), event.getY(0));
                return true;
            case MotionEvent.ACTION_POINTER_DOWN:
                // A second finger must not steal the joystick from its owner.
                return trackingTouch;
            case MotionEvent.ACTION_MOVE: {
                if (!trackingTouch) return false;
                int pointerIndex = event.findPointerIndex(activePointerId);
                if (pointerIndex < 0) {
                    endTracking();
                    return true;
                }
                disallowParentInterception(true);
                update(event.getX(pointerIndex), event.getY(pointerIndex));
                return true;
            }
            case MotionEvent.ACTION_POINTER_UP:
                if (trackingTouch && event.getPointerId(event.getActionIndex()) == activePointerId)
                    endTracking();
                return true;
            case MotionEvent.ACTION_UP:
                // A normal finger lift is a real input release. Unlike the
                // emergency STOP path, it must emit a neutral vector so the
                // runtime cancels its held movement instead of waiting for expiry.
                if (ManualJoystickTouchRelease.shouldEndTrackingWithNeutralRelease(
                        event.getActionMasked(), trackingTouch)) endTracking();
                performClick();
                return true;
            case MotionEvent.ACTION_CANCEL:
                if (ManualJoystickTouchRelease.shouldEndTrackingWithNeutralRelease(
                        event.getActionMasked(), trackingTouch)) endTracking();
                return true;
            default:
                return trackingTouch;
        }
    }

    private void endTracking() {
        trackingTouch = false;
        activePointerId = MotionEvent.INVALID_POINTER_ID;
        release();
        disallowParentInterception(false);
    }

    private void disallowParentInterception(boolean disallow) {
        ViewParent parent = getParent();
        if (parent != null) parent.requestDisallowInterceptTouchEvent(disallow);
    }

    @Override protected void onDetachedFromWindow() {
        if (springBack != null) { springBack.cancel(); springBack = null; }
        if (trackingTouch) endTracking();
        super.onDetachedFromWindow();
    }

    private void update(float touchX, float touchY) {
        float dx = touchX - centerX;
        float dy = touchY - centerY;
        float distance = (float) Math.hypot(dx, dy);
        float limit = radius * .78f;
        if (distance > limit && distance > 0f) {
            dx = dx * limit / distance;
            dy = dy * limit / distance;
        }
        x = centerX + dx;
        y = centerY + dy;
        float strafe = dx / Math.max(1f, limit);
        float forward = -dy / Math.max(1f, limit);
        float normalized = (float) Math.hypot(strafe, forward);
        if (normalized < .12f) {
            strafe = 0f;
            forward = 0f;
        } else if (normalized > 1f) {
            strafe /= normalized;
            forward /= normalized;
        }
        activeStrafe = strafe;
        activeForward = forward;
        if (listener != null) listener.onVectorChanged(strafe, forward);
        invalidate();
    }

    private void release() {
        activeStrafe = 0f;
        activeForward = 0f;
        // Emit neutral vector immediately so gameplay safety never waits for animation.
        if (listener != null) listener.onVectorChanged(0f, 0f);
        if (!MinePilotTheme.animationsEnabled(getContext()) || !isAttachedToWindow()) {
            x = centerX;
            y = centerY;
            invalidate();
            return;
        }
        final float startX = x;
        final float startY = y;
        if (springBack != null) springBack.cancel();
        springBack = ValueAnimator.ofFloat(0f, 1f);
        springBack.setDuration(190);
        springBack.setInterpolator(new OvershootInterpolator(1.3f));
        springBack.addUpdateListener(anim -> {
            float t = (float) anim.getAnimatedValue();
            x = startX + (centerX - startX) * t;
            y = startY + (centerY - startY) * t;
            invalidate();
        });
        springBack.start();
    }

    @Override public boolean performClick() {
        super.performClick();
        return true;
    }
}
