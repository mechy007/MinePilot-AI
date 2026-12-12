package ai.minepilot.app;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Shader;
import android.os.Bundle;
import android.view.View;
import android.view.animation.LinearInterpolator;

/**
 * 2.5D isometric tactical radar and local terrain diorama driven strictly by
 * packet-observed Bundle telemetry. Unknown cells remain explicitly slate-unknown
 * and no synthetic terrain or entities are invented.
 */
public final class TacticalIsometricView extends View {
    private static final float RANGE = 24f;
    private static final float ISO_Y_SQUASH = 0.56f;

    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path path = new Path();
    private float[] entities = new float[0]; // dx, dz, hostile(1/0), player(1/0)
    private String state = "awaiting_world";
    private String intent = "observe";
    private String routeStatus = "";
    private int routeLength = 0;
    private int hostiles = 0;
    private int walkable = 0;
    private int hazards = 0;
    private int blocked = 0;
    private int unknown = 25;
    private float yawDegrees = 0f;
    private boolean yawAvailable = false;
    private boolean connected = false;
    private float sweepPhase = 0f;
    private ValueAnimator sweepAnimator;

    public TacticalIsometricView(Context context) {
        super(context);
        setContentDescription("2.5D tactical radar. Terrain counts are aggregate only; the grid does not claim per-cell positions.");
    }

    /** Pure 2.5D isometric projection helper for a (dx, dz) offset within +/-range blocks. */
    static float[] projectIsometric(
            float dx, float dz, float centerX, float centerY, float halfSpan, float range) {
        if (!Float.isFinite(dx) || !Float.isFinite(dz) || !Float.isFinite(halfSpan)
                || !Float.isFinite(range) || range <= 0f || halfSpan <= 0f) {
            return null;
        }
        float nx = Math.max(-1f, Math.min(1f, dx / range));
        float nz = Math.max(-1f, Math.min(1f, dz / range));
        float isoX = (nx - nz) * 0.5f * halfSpan;
        float isoY = (nx + nz) * 0.5f * halfSpan * ISO_Y_SQUASH;
        return new float[]{centerX + isoX, centerY + isoY};
    }

    public void update(Bundle data) {
        Bundle safe = data == null ? Bundle.EMPTY : data;
        connected = "spawned".equals(safe.getString("phase", ""));
        if (!connected || !safe.getBoolean("life_available", false)) {
            entities = new float[0];
            state = connected ? "awaiting_observations" : "standby";
            intent = "observe";
            routeStatus = safe.getString("terrain_route_status", "");
            routeLength = safe.getInt("terrain_route_length", 0);
            hostiles = 0;
            walkable = 0;
            hazards = 0;
            blocked = 0;
            unknown = 25;
            yawAvailable = false;
        } else {
            state = safe.getString("life_state", "awaiting_world");
            intent = safe.getString("life_intent", "observe");
            routeStatus = safe.getString("terrain_route_status", "");
            routeLength = safe.getInt("terrain_route_length", 0);
            hostiles = safe.getInt("life_hostiles", 0);
            walkable = safe.getInt("life_walkable", 0);
            hazards = safe.getInt("life_hazard", 0);
            blocked = safe.getInt("life_blocked", 0);
            unknown = safe.getInt("life_unknown", 25);
            yawAvailable = safe.getBoolean("fp_available", false);
            yawDegrees = safe.getFloat("fp_yaw", 0f);
            float[] observed = safe.getFloatArray("life_entity_vectors");
            entities = observed == null || observed.length > 96 || observed.length % 4 != 0
                    ? new float[0] : observed.clone();
        }
        syncAnimator();
        invalidate();
    }

    private void syncAnimator() {
        boolean shouldAnimate = connected
                && isAttachedToWindow()
                && getVisibility() == VISIBLE
                && MinePilotTheme.animationsEnabled(getContext());
        if (shouldAnimate) {
            if (sweepAnimator == null) {
                sweepAnimator = ValueAnimator.ofFloat(0f, 1f);
                sweepAnimator.setDuration(4200);
                sweepAnimator.setRepeatCount(ValueAnimator.INFINITE);
                sweepAnimator.setInterpolator(new LinearInterpolator());
                sweepAnimator.addUpdateListener(anim -> {
                    sweepPhase = (float) anim.getAnimatedValue();
                    invalidate();
                });
                sweepAnimator.start();
            } else if (!sweepAnimator.isRunning()) {
                sweepAnimator.start();
            }
        } else if (sweepAnimator != null) {
            sweepAnimator.cancel();
            sweepAnimator = null;
        }
    }

    @Override protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        syncAnimator();
    }

    @Override protected void onDetachedFromWindow() {
        if (sweepAnimator != null) {
            sweepAnimator.cancel();
            sweepAnimator = null;
        }
        super.onDetachedFromWindow();
    }

    @Override protected void onVisibilityChanged(View changedView, int visibility) {
        super.onVisibilityChanged(changedView, visibility);
        syncAnimator();
    }

    @Override protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
        int width = MeasureSpec.getSize(widthMeasureSpec);
        int desired = MinePilotTheme.dp(getContext(), 282);
        setMeasuredDimension(width, resolveSize(desired, heightMeasureSpec));
    }

    @Override protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        float w = getWidth();
        float h = getHeight();
        float d = getResources().getDisplayMetrics().density;
        if (w <= 0f || h <= 0f) return;

        // 2.5D beveled container backdrop
        paint.setShader(new LinearGradient(0f, 0f, 0f, h,
                0xff162134, 0xff0d1421, Shader.TileMode.CLAMP));
        paint.setStyle(Paint.Style.FILL);
        canvas.drawRoundRect(new RectF(0f, 0f, w, h), 16f * d, 16f * d, paint);
        paint.setShader(null);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(1f * d);
        paint.setColor(MinePilotTheme.BORDER_HIGHLIGHT);
        canvas.drawRoundRect(new RectF(0.5f * d, 0.5f * d, w - 0.5f * d, h - 0.5f * d),
                16f * d, 16f * d, paint);

        float pad = 14f * d;
        drawText(canvas, "2.5D TACTICAL RADAR  ·  ISOMETRIC", pad, 20f * d,
                MinePilotTheme.CYAN, 10.5f * d, true);
        drawText(canvas, connected ? "LIVE 24M" : "STANDBY",
                w - pad, 20f * d,
                connected ? MinePilotTheme.ACCENT : MinePilotTheme.WARNING,
                10f * d, true, true);
        drawText(canvas, "State: " + state.replace('_', ' ')
                        + "  ·  Priority: " + intent.replace('_', ' '),
                pad, 36f * d, MinePilotTheme.TEXT_SECONDARY, 10.5f * d, false);

        float deckTop = 44f * d;
        float deckBottom = h - 66f * d;
        float deckHeight = Math.max(80f * d, deckBottom - deckTop);
        float cx = w * 0.5f;
        float cy = deckTop + deckHeight * 0.5f;
        // projectIsometric maps the full coordinate square to +/-halfSpan horizontally
        // and +/-halfSpan*ISO_Y_SQUASH vertically. Fit both extents inside the deck.
        float halfSpan = Math.min((w - pad * 2f) * 0.5f,
                deckHeight / (2f * ISO_Y_SQUASH)) * 0.94f;
        float slabDepth = 10f * d;

        // Use the four corners of the source coordinate square. Axis intercepts
        // describe a smaller diamond and do not enclose all accepted entity coordinates.
        float[] north = projectIsometric(-RANGE, -RANGE, cx, cy, halfSpan, RANGE);
        float[] east = projectIsometric(RANGE, -RANGE, cx, cy, halfSpan, RANGE);
        float[] south = projectIsometric(RANGE, RANGE, cx, cy, halfSpan, RANGE);
        float[] west = projectIsometric(-RANGE, RANGE, cx, cy, halfSpan, RANGE);
        if (north == null || east == null || south == null || west == null) return;

        // Extruded 2.5D slab side walls (south-west and south-east bevel)
        paint.setStyle(Paint.Style.FILL);
        paint.setColor(0xff0b121e);
        path.reset();
        path.moveTo(west[0], west[1]);
        path.lineTo(south[0], south[1]);
        path.lineTo(south[0], south[1] + slabDepth);
        path.lineTo(west[0], west[1] + slabDepth);
        path.close();
        canvas.drawPath(path, paint);

        paint.setColor(0xff101a2a);
        path.reset();
        path.moveTo(south[0], south[1]);
        path.lineTo(east[0], east[1]);
        path.lineTo(east[0], east[1] + slabDepth);
        path.lineTo(south[0], south[1] + slabDepth);
        path.close();
        canvas.drawPath(path, paint);

        // Top isometric deck diamond
        paint.setShader(new LinearGradient(north[0], north[1], south[0], south[1],
                0xff19273d, 0xff101928, Shader.TileMode.CLAMP));
        path.reset();
        path.moveTo(north[0], north[1]);
        path.lineTo(east[0], east[1]);
        path.lineTo(south[0], south[1]);
        path.lineTo(west[0], west[1]);
        path.close();
        canvas.drawPath(path, paint);
        paint.setShader(null);

        // Isometric grid lines (4x4 sectors)
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(0.9f * d);
        paint.setColor(0xff2a3b55);
        for (int i = -3; i <= 3; i++) {
            float pos = i * (RANGE / 4f);
            float[] a = projectIsometric(pos, -RANGE, cx, cy, halfSpan, RANGE);
            float[] b = projectIsometric(pos, RANGE, cx, cy, halfSpan, RANGE);
            if (a != null && b != null) canvas.drawLine(a[0], a[1], b[0], b[1], paint);
            float[] c = projectIsometric(-RANGE, pos, cx, cy, halfSpan, RANGE);
            float[] e = projectIsometric(RANGE, pos, cx, cy, halfSpan, RANGE);
            if (c != null && e != null) canvas.drawLine(c[0], c[1], e[0], e[1], paint);
        }

        // Inner 5x5 local terrain tile mosaic around bot center
        drawTerrainMosaic(canvas, cx, cy, halfSpan, d);

        // Deck rim highlight
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(1.2f * d);
        paint.setColor(connected ? 0x885fd4ff : MinePilotTheme.BORDER);
        path.reset();
        path.moveTo(north[0], north[1]);
        path.lineTo(east[0], east[1]);
        path.lineTo(south[0], south[1]);
        path.lineTo(west[0], west[1]);
        path.close();
        canvas.drawPath(path, paint);

        // Animated radar sweep ray + bot yaw FOV cone
        if (connected) {
            double sweepRad = sweepPhase * Math.PI * 2.0;
            float sx = (float) Math.cos(sweepRad) * RANGE * 0.92f;
            float sz = (float) Math.sin(sweepRad) * RANGE * 0.92f;
            float[] sweepTip = projectIsometric(sx, sz, cx, cy, halfSpan, RANGE);
            if (sweepTip != null) {
                paint.setStyle(Paint.Style.STROKE);
                paint.setStrokeWidth(1.6f * d);
                paint.setColor(0x5565e4ad);
                canvas.drawLine(cx, cy, sweepTip[0], sweepTip[1], paint);
            }
            if (yawAvailable) {
                double yawRad = Math.toRadians(yawDegrees);
                double halfFov = Math.toRadians(28.0);
                float[] leftRay = projectIsometric(
                        (float) (-Math.sin(yawRad - halfFov) * 10f),
                        (float) (Math.cos(yawRad - halfFov) * 10f),
                        cx, cy, halfSpan, RANGE);
                float[] rightRay = projectIsometric(
                        (float) (-Math.sin(yawRad + halfFov) * 10f),
                        (float) (Math.cos(yawRad + halfFov) * 10f),
                        cx, cy, halfSpan, RANGE);
                if (leftRay != null && rightRay != null) {
                    paint.setStyle(Paint.Style.FILL);
                    paint.setColor(0x285fd4ff);
                    path.reset();
                    path.moveTo(cx, cy);
                    path.lineTo(leftRay[0], leftRay[1]);
                    path.lineTo(rightRay[0], rightRay[1]);
                    path.close();
                    canvas.drawPath(path, paint);
                }
            }
        }

        // 2.5D bot beacon at center
        drawEntityPillar(canvas, cx, cy, MinePilotTheme.ACCENT, 13f * d, d, false);

        // 2.5D entity pillars sorted back-to-front by screen Y
        java.util.ArrayList<float[]> sortedActors = new java.util.ArrayList<>();
        for (int i = 0; i + 3 < entities.length; i += 4) {
            float dx = entities[i];
            float dz = entities[i + 1];
            if (!Float.isFinite(dx) || !Float.isFinite(dz) || Math.hypot(dx, dz) > RANGE) continue;
            float[] pt = projectIsometric(dx, dz, cx, cy, halfSpan, RANGE);
            if (pt == null) continue;
            sortedActors.add(new float[]{pt[0], pt[1], entities[i + 2], entities[i + 3]});
        }
        sortedActors.sort((a, b) -> Float.compare(a[1], b[1]));
        for (float[] actor : sortedActors) {
            boolean isHostile = actor[2] >= 0.5f;
            boolean isPlayer = actor[3] >= 0.5f;
            int color = isHostile ? MinePilotTheme.DANGER
                    : isPlayer ? MinePilotTheme.CYAN : MinePilotTheme.WARNING;
            drawEntityPillar(canvas, actor[0], actor[1], color, 11f * d, d, isHostile);
        }

        // Bottom 2.5D safety summary bar
        float barY = h - 48f * d;
        drawText(canvas, "AGGREGATE TERRAIN COUNTS  ·  Safe " + walkable
                        + "  ·  Hazard " + hazards
                        + "  ·  Blocked " + blocked
                        + "  ·  Unknown " + unknown,
                pad, barY, MinePilotTheme.TEXT_PRIMARY, 10f * d, false);

        float barTop = h - 36f * d;
        float barWidth = Math.max(20f * d, w - pad * 2f);
        float total = Math.max(1f, walkable + hazards + blocked + unknown);
        int[] counts = {walkable, hazards, blocked, unknown};
        int[] colors = {MinePilotTheme.ACCENT, MinePilotTheme.DANGER,
                MinePilotTheme.WARNING, 0xff304057};
        float x = pad;
        paint.setStyle(Paint.Style.FILL);
        for (int i = 0; i < 4; i++) {
            float seg = barWidth * Math.max(0, counts[i]) / total;
            if (seg > 0f) {
                paint.setColor(colors[i]);
                canvas.drawRect(x, barTop, x + seg, barTop + 8f * d, paint);
                x += seg;
            }
        }
        String footer = connected
                ? ("Hostiles: " + hostiles
                    + (routeStatus.isEmpty() ? "" : "  ·  Route: " + routeStatus.replace('_', ' ')
                    + " (" + routeLength + ")")
                    + "  ·  Aggregate counts; cell positions unavailable")
                : "Awaiting live world telemetry  ·  No synthetic map data";
        drawText(canvas, footer, pad, h - 12f * d, MinePilotTheme.TEXT_SECONDARY, 9.5f * d, false);
    }

    /**
     * Draw a neutral positional grid only. Runtime telemetry currently exposes
     * aggregate terrain counts, not a position-indexed 5x5 cell array. Mapping
     * those totals onto individual cells would invent locations and mislead navigation.
     */
    private void drawTerrainMosaic(Canvas canvas, float cx, float cy, float halfSpan, float d) {
        float cellWorld = 2.6f;
        for (int gx = -2; gx <= 2; gx++) {
            for (int gz = -2; gz <= 2; gz++) {
                float x0 = (gx - 0.44f) * cellWorld;
                float x1 = (gx + 0.44f) * cellWorld;
                float z0 = (gz - 0.44f) * cellWorld;
                float z1 = (gz + 0.44f) * cellWorld;
                float[] p0 = projectIsometric(x0, z0, cx, cy, halfSpan, RANGE);
                float[] p1 = projectIsometric(x1, z0, cx, cy, halfSpan, RANGE);
                float[] p2 = projectIsometric(x1, z1, cx, cy, halfSpan, RANGE);
                float[] p3 = projectIsometric(x0, z1, cx, cy, halfSpan, RANGE);
                if (p0 == null || p1 == null || p2 == null || p3 == null) continue;
                path.reset();
                path.moveTo(p0[0], p0[1]);
                path.lineTo(p1[0], p1[1]);
                path.lineTo(p2[0], p2[1]);
                path.lineTo(p3[0], p3[1]);
                path.close();
                paint.setStyle(Paint.Style.FILL);
                paint.setColor(connected ? 0x334b607a : 0x222c3a50);
                canvas.drawPath(path, paint);
                paint.setStyle(Paint.Style.STROKE);
                paint.setStrokeWidth(0.65f * d);
                paint.setColor(connected ? 0x554b607a : 0x332c3a50);
                canvas.drawPath(path, paint);
            }
        }
        paint.setStyle(Paint.Style.FILL);
    }

    private void drawEntityPillar(
            Canvas canvas, float x, float y, int color, float height, float d, boolean pulseRing) {
        paint.setStyle(Paint.Style.FILL);
        paint.setColor(0x66000000);
        canvas.drawOval(new RectF(x - 5.5f * d, y - 2.6f * d, x + 5.5f * d, y + 2.6f * d), paint);

        if (pulseRing && connected) {
            float pulse = (sweepPhase * 2f) % 1f;
            float ringR = (5f + pulse * 9f) * d;
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(1.3f * d);
            paint.setColor((color & 0x00ffffff) | ((int) ((1f - pulse) * 180) << 24));
            canvas.drawOval(new RectF(x - ringR, y - ringR * 0.56f, x + ringR, y + ringR * 0.56f), paint);
        }

        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(2.4f * d);
        paint.setColor(color);
        canvas.drawLine(x, y, x, y - height, paint);

        paint.setStyle(Paint.Style.FILL);
        canvas.drawCircle(x, y - height, 4.2f * d, paint);
        paint.setColor(0xffffffff);
        canvas.drawCircle(x - 0.8f * d, y - height - 0.8f * d, 1.3f * d, paint);
    }

    private void drawText(Canvas canvas, String text, float x, float y, int color, float size, boolean bold) {
        drawText(canvas, text, x, y, color, size, bold, false);
    }

    private void drawText(
            Canvas canvas, String text, float x, float y, int color, float size, boolean bold, boolean rightAlign) {
        paint.setStyle(Paint.Style.FILL);
        paint.setColor(color);
        paint.setTextSize(size);
        paint.setTypeface(bold
                ? android.graphics.Typeface.create("sans-serif-condensed", android.graphics.Typeface.BOLD)
                : android.graphics.Typeface.DEFAULT);
        paint.setTextAlign(rightAlign ? Paint.Align.RIGHT : Paint.Align.LEFT);
        canvas.drawText(text, x, y, paint);
        paint.setTextAlign(Paint.Align.LEFT);
    }
}
