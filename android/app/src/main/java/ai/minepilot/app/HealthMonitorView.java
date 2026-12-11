package ai.minepilot.app;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Shader;
import android.os.Bundle;
import android.view.View;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.LinearInterpolator;

/**
 * 2D/2.5D animated live health monitor. Data is supplied strictly by the
 * one-second world-status poll; this view never invents missing telemetry.
 */
public final class HealthMonitorView extends View {
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final float density;
    private Bundle snapshot = Bundle.EMPTY;
    private boolean runtimeAvailable;
    private float animatedHealth = -1f;
    private float animatedHunger = -1f;
    private float targetHealth = -1f;
    private float targetHunger = -1f;
    private float pulsePhase = 0f;
    private ValueAnimator barAnimator;
    private ValueAnimator pulseAnimator;

    public HealthMonitorView(Context context) {
        super(context);
        density = context.getResources().getDisplayMetrics().density;
        setMinimumHeight(dp(252));
        setContentDescription("Live MinePilot system and player health monitor");
    }

    public void update(Bundle current, boolean available) {
        snapshot = current == null ? Bundle.EMPTY : new Bundle(current);
        runtimeAvailable = available;
        String phase = snapshot.getString("phase", "");
        String health = snapshot.getString("health", "—");
        String hunger = snapshot.getString("hunger", "—");
        String capability = snapshot.getString("movement_capability", "unavailable");
        setContentDescription("MinePilot live health monitor. Connection: "
                + (available ? phase : "runtime unavailable")
                + ". Player health: " + health + ". Hunger: " + hunger
                + ". Movement: " + capability.replace('_', ' '));

        float nextHealth = parseRatio(health);
        float nextHunger = parseRatio(hunger);
        animateBars(nextHealth, nextHunger);
        syncPulse("spawned".equals(phase) && available);
        invalidate();
    }

    private void animateBars(float nextHealth, float nextHunger) {
        if (!MinePilotTheme.animationsEnabled(getContext()) || !isAttachedToWindow()) {
            animatedHealth = nextHealth;
            animatedHunger = nextHunger;
            targetHealth = nextHealth;
            targetHunger = nextHunger;
            return;
        }
        if (Math.abs(nextHealth - targetHealth) < 0.005f
                && Math.abs(nextHunger - targetHunger) < 0.005f) {
            return;
        }
        final float startH = animatedHealth < 0f ? Math.max(0f, nextHealth) : animatedHealth;
        final float startF = animatedHunger < 0f ? Math.max(0f, nextHunger) : animatedHunger;
        targetHealth = nextHealth;
        targetHunger = nextHunger;
        if (barAnimator != null) barAnimator.cancel();
        barAnimator = ValueAnimator.ofFloat(0f, 1f);
        barAnimator.setDuration(300);
        barAnimator.setInterpolator(new DecelerateInterpolator(1.6f));
        barAnimator.addUpdateListener(anim -> {
            float t = (float) anim.getAnimatedValue();
            animatedHealth = nextHealth < 0f ? -1f : startH + (nextHealth - startH) * t;
            animatedHunger = nextHunger < 0f ? -1f : startF + (nextHunger - startF) * t;
            invalidate();
        });
        barAnimator.start();
    }

    private void syncPulse(boolean live) {
        boolean shouldPulse = live && isAttachedToWindow()
                && getVisibility() == VISIBLE
                && MinePilotTheme.animationsEnabled(getContext());
        if (shouldPulse) {
            if (pulseAnimator == null) {
                pulseAnimator = ValueAnimator.ofFloat(0f, 1f);
                pulseAnimator.setDuration(1800);
                pulseAnimator.setRepeatCount(ValueAnimator.INFINITE);
                pulseAnimator.setInterpolator(new LinearInterpolator());
                pulseAnimator.addUpdateListener(anim -> {
                    pulsePhase = (float) anim.getAnimatedValue();
                    invalidate();
                });
                pulseAnimator.start();
            } else if (!pulseAnimator.isRunning()) {
                pulseAnimator.start();
            }
        } else if (pulseAnimator != null) {
            pulseAnimator.cancel();
            pulseAnimator = null;
        }
    }

    @Override protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        syncPulse(runtimeAvailable && "spawned".equals(snapshot.getString("phase", "")));
    }

    @Override protected void onDetachedFromWindow() {
        if (barAnimator != null) { barAnimator.cancel(); barAnimator = null; }
        if (pulseAnimator != null) { pulseAnimator.cancel(); pulseAnimator = null; }
        super.onDetachedFromWindow();
    }

    @Override protected void onVisibilityChanged(View changedView, int visibility) {
        super.onVisibilityChanged(changedView, visibility);
        syncPulse(runtimeAvailable && "spawned".equals(snapshot.getString("phase", "")));
    }

    @Override protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
        int width = MeasureSpec.getSize(widthMeasureSpec);
        int desired = dp(252);
        int height = resolveSize(desired, heightMeasureSpec);
        setMeasuredDimension(width, height);
    }

    @Override protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        float w = getWidth();
        float h = getHeight();
        float pad = dp(14);
        float inner = Math.max(0, w - pad * 2);

        // 2.5D beveled container
        paint.setStyle(Paint.Style.FILL);
        paint.setShader(new LinearGradient(0f, dp(4), 0f, h - dp(4),
                0xff192336, 0xff111927, Shader.TileMode.CLAMP));
        canvas.drawRoundRect(new RectF(0f, dp(4), w, h - dp(4)), dp(16), dp(16), paint);
        paint.setShader(null);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(dp(1));
        paint.setColor(MinePilotTheme.BORDER_HIGHLIGHT);
        canvas.drawRoundRect(new RectF(0.5f, dp(4) + 0.5f, w - 0.5f, h - dp(4) - 0.5f),
                dp(16), dp(16), paint);

        drawText(canvas, "LIVE SYSTEM HEALTH", pad, dp(28), 10, MinePilotTheme.ACCENT, true);

        String phase = snapshot.getString("phase", "");
        boolean live = runtimeAvailable && "spawned".equals(phase);
        if (live) {
            float halo = dp(4) + pulsePhase * dp(5);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(dp(1));
            paint.setColor((MinePilotTheme.ACCENT & 0x00ffffff) | ((int) ((1f - pulsePhase) * 160) << 24));
            canvas.drawCircle(w - pad - dp(66), dp(24), halo, paint);
        }
        drawText(canvas, runtimeAvailable ? (live ? "● LIVE" : "MONITORING") : "RUNTIME OFFLINE",
                w - pad, dp(28), 9,
                runtimeAvailable ? MinePilotTheme.ACCENT : MinePilotTheme.WARNING, true, true);

        float y = dp(50);
        float gap = dp(8);
        float col = (inner - gap) / 2f;
        boolean connected = runtimeAvailable && ("spawned".equals(phase) || "connecting".equals(phase));
        boolean alive = "spawned".equals(phase)
                && !"dead".equalsIgnoreCase(snapshot.getString("life_state", ""))
                && !"dead".equalsIgnoreCase(snapshot.getString("assessment", ""));
        boolean movementReady = alive && snapshot.getBoolean("movement_ready", false);
        boolean agentActive = alive && snapshot.getBoolean("agent_active", false);

        tile(canvas, pad, y, col, "CONNECTION",
                !runtimeAvailable ? "Unavailable" : connected ? phaseLabel(phase) : "Offline",
                !runtimeAvailable ? MinePilotTheme.WARNING : connected ? MinePilotTheme.ACCENT : 0xff8995a8);
        tile(canvas, pad + col + gap, y, col, "PLAYER",
                !runtimeAvailable ? "Unknown" : alive ? "Alive" : "Not spawned",
                alive ? MinePilotTheme.ACCENT : MinePilotTheme.WARNING);
        y += dp(58);
        tile(canvas, pad, y, col, "MOVEMENT",
                !runtimeAvailable ? "Unknown" : movementReady ? "Ready" : "Waiting",
                movementReady ? MinePilotTheme.ACCENT : MinePilotTheme.WARNING);
        tile(canvas, pad + col + gap, y, col, "AI AGENT",
                !runtimeAvailable ? "Unknown" : agentActive ? "Active" : "Idle",
                agentActive ? MinePilotTheme.ACCENT : 0xff8995a8);

        y += dp(66);
        drawText(canvas, "PLAYER VITALS", pad, y, 10, MinePilotTheme.TEXT_SECONDARY, true);
        String health = snapshot.getString("health", "—");
        String hunger = snapshot.getString("hunger", "—");
        drawText(canvas, "Health  " + health, pad, y + dp(20), 11, MinePilotTheme.TEXT_PRIMARY, true);
        drawText(canvas, "Hunger  " + hunger, pad + col + gap, y + dp(20), 11, MinePilotTheme.TEXT_PRIMARY, true);
        float hRatio = animatedHealth >= 0f ? animatedHealth : parseRatio(health);
        float fRatio = animatedHunger >= 0f ? animatedHunger : parseRatio(hunger);
        drawBar(canvas, pad, y + dp(28), col - dp(4), hRatio, hRatio >= 0 && hRatio < 0.32f);
        drawBar(canvas, pad + col + gap, y + dp(28), col - dp(4), fRatio, fRatio >= 0 && fRatio < 0.32f);

        String reason = snapshot.getString("movement_last_reason", "");
        if (reason.isEmpty()) reason = snapshot.getString("agent_reason", "");
        String detail = !runtimeAvailable ? "Join a world to begin telemetry."
                : !reason.isEmpty() ? reason.replace('_', ' ')
                : "Session " + snapshot.getString("session_id", "—")
                    + "  ·  " + snapshot.getLong("chunks", 0) + " chunks";
        drawText(canvas, detail, pad, h - dp(16), 9.5f, MinePilotTheme.TEXT_SECONDARY, false);
    }

    private void tile(Canvas canvas, float x, float y, float width,
            String title, String value, int statusColor) {
        paint.setStyle(Paint.Style.FILL);
        paint.setShader(new LinearGradient(x, y, x, y + dp(50),
                0xff223047, 0xff182234, Shader.TileMode.CLAMP));
        canvas.drawRoundRect(new RectF(x, y, x + width, y + dp(50)), dp(10), dp(10), paint);
        paint.setShader(null);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(1f);
        paint.setColor(MinePilotTheme.BORDER);
        canvas.drawRoundRect(new RectF(x, y, x + width, y + dp(50)), dp(10), dp(10), paint);
        paint.setStyle(Paint.Style.FILL);
        paint.setColor(statusColor);
        canvas.drawCircle(x + dp(11), y + dp(16), dp(3.5f), paint);
        drawText(canvas, title, x + dp(20), y + dp(19), 8.5f, MinePilotTheme.TEXT_SECONDARY, true);
        drawText(canvas, value, x + dp(11), y + dp(38), 11, MinePilotTheme.TEXT_PRIMARY, true);
    }

    private void drawBar(Canvas canvas, float x, float y, float width, float ratio, boolean low) {
        paint.setStyle(Paint.Style.FILL);
        paint.setColor(0xff2c3a50);
        canvas.drawRoundRect(new RectF(x, y, x + width, y + dp(6)), dp(3), dp(3), paint);
        if (ratio >= 0) {
            paint.setColor(low ? MinePilotTheme.DANGER : MinePilotTheme.ACCENT);
            canvas.drawRoundRect(new RectF(x, y, x + width * ratio, y + dp(6)), dp(3), dp(3), paint);
        }
    }

    private float parseRatio(String value) {
        if (value == null || value.isEmpty() || "—".equals(value)) return -1f;
        try {
            String[] parts = value.split("/");
            float current = Float.parseFloat(parts[0].trim());
            float maximum = parts.length > 1 ? Float.parseFloat(parts[1].trim()) : 20f;
            if (maximum <= 0) return -1f;
            return Math.max(0f, Math.min(1f, current / maximum));
        } catch (RuntimeException ignored) {
            return -1f;
        }
    }

    private String phaseLabel(String phase) {
        return switch (phase) {
            case "spawned" -> "Connected";
            case "connecting" -> "Connecting";
            default -> phase;
        };
    }

    private void drawText(Canvas canvas, String text, float x, float y,
            float sp, int color, boolean bold) {
        drawText(canvas, text, x, y, sp, color, bold, false);
    }

    private void drawText(Canvas canvas, String text, float x, float y,
            float sp, int color, boolean bold, boolean rightAlign) {
        paint.setStyle(Paint.Style.FILL);
        paint.setColor(color);
        paint.setTextSize(sp * density);
        paint.setFakeBoldText(bold);
        paint.setTextAlign(rightAlign ? Paint.Align.RIGHT : Paint.Align.LEFT);
        canvas.drawText(text, x, y, paint);
        paint.setTextAlign(Paint.Align.LEFT);
    }

    private int dp(int value) {
        return Math.round(value * density);
    }

    private float dp(float value) {
        return value * density;
    }
}
