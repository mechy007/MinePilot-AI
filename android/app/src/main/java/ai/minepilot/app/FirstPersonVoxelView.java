package ai.minepilot.app;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Shader;
import android.os.Bundle;
import android.view.View;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.LinearInterpolator;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;

/**
 * Animated 3D perspective voxel viewport driven ONLY by decoded Bedrock packet
 * observations. Uses depth fog, crisp specular edges, 3D entity diamond beacons,
 * and smooth camera interpolation while never synthesizing unobserved terrain.
 */
public final class FirstPersonVoxelView extends View {
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private float[] blocks = new float[0];   // dx, dy, dz, type, visible-face mask
    private float[] actors = new float[0];   // dx, dy, dz, classification
    private float yaw, pitch, eyeHeight = 1.62f;
    private float targetYaw, targetPitch;
    private boolean hasCameraSample;
    private boolean available;
    private String reason = "Waiting for a first-person scene";
    private final ArrayList<Face> faces = new ArrayList<>(1000);
    private float idleSpin = 0f;
    private ValueAnimator cameraAnimator;
    private ValueAnimator idleAnimator;
    private static final float NEAR = 0.15f;
    private static final int SKY_TOP = 0xff0b1320;
    private static final int SKY_HORIZON = 0xff142336;
    private static final int FOG_COLOR = 0xff132234;
    private static final int[] COLORS = {
        0xff627187, 0xff7b5a40, 0xff8c929c, 0xff92694b, 0xff498848,
        0xff2f9cc4, 0xffff8636, 0xffd2ba7d, 0xff6f8398
    };
    private static final int[][] FACES = {
        {0, 2, 6, 4}, {1, 5, 7, 3}, {0, 1, 5, 4},
        {2, 6, 7, 3}, {0, 1, 3, 2}, {4, 5, 7, 6}
    };
    private static final float[][] VERTICES = {
        {0, 0, 0}, {1, 0, 0}, {0, 1, 0}, {1, 1, 0},
        {0, 0, 1}, {1, 0, 1}, {0, 1, 1}, {1, 1, 1}
    };
    private static final int[][] CUBE_EDGES = {
        {0, 1}, {1, 3}, {3, 2}, {2, 0},
        {4, 5}, {5, 7}, {7, 6}, {6, 4},
        {0, 4}, {1, 5}, {2, 6}, {3, 7}
    };

    private static final class Face {
        final Path path;
        final float depth;
        final int color;
        final boolean outline;

        Face(Path path, float depth, int color, boolean outline) {
            this.path = path;
            this.depth = depth;
            this.color = color;
            this.outline = outline;
        }
    }

    public FirstPersonVoxelView(Context context) {
        super(context);
        setContentDescription("Reconstructed 3D voxel approximation from decoded Bedrock packet observations; not a Minecraft video or screen capture.");
    }

    public void update(Bundle data) {
        Bundle safe = data == null ? Bundle.EMPTY : data;
        available = "spawned".equals(safe.getString("phase", ""))
                && safe.getBoolean("fp_available", false);
        if (!available) {
            if (cameraAnimator != null) {
                cameraAnimator.cancel();
                cameraAnimator = null;
            }
            blocks = new float[0];
            actors = new float[0];
            hasCameraSample = false;
            reason = safe.getString("fp_reason", "Waiting for decoded blocks and camera rotation");
        } else {
            float[] next = safe.getFloatArray("fp_blocks");
            float[] entities = safe.getFloatArray("fp_entities");
            blocks = next != null && next.length <= 720 && next.length % 5 == 0
                    ? next.clone() : new float[0];
            actors = entities != null && entities.length <= 64 && entities.length % 4 == 0
                    ? entities.clone() : new float[0];
            float nextYaw = safe.getFloat("fp_yaw", 0f);
            float nextPitch = Math.max(-89f, Math.min(89f, safe.getFloat("fp_pitch", 0f)));
            eyeHeight = 1.62f;
            reason = "Decoded scene: " + (blocks.length / 5) + " voxels";
            animateCameraTo(nextYaw, nextPitch);
        }
        syncIdleAnimator();
        invalidate();
    }

    private void animateCameraTo(float nextYaw, float nextPitch) {
        if (!hasCameraSample || !MinePilotTheme.animationsEnabled(getContext())
                || !isAttachedToWindow()) {
            if (cameraAnimator != null) {
                cameraAnimator.cancel();
                cameraAnimator = null;
            }
            yaw = nextYaw;
            pitch = nextPitch;
            targetYaw = nextYaw;
            targetPitch = nextPitch;
            hasCameraSample = true;
            return;
        }
        if (Math.abs(shortestAngleDelta(yaw, nextYaw)) < 0.25f
                && Math.abs(nextPitch - pitch) < 0.25f) {
            if (cameraAnimator != null) {
                cameraAnimator.cancel();
                cameraAnimator = null;
            }
            yaw = nextYaw;
            pitch = nextPitch;
            targetYaw = nextYaw;
            targetPitch = nextPitch;
            return;
        }
        targetYaw = nextYaw;
        targetPitch = nextPitch;
        final float startYaw = yaw;
        final float deltaYaw = shortestAngleDelta(startYaw, targetYaw);
        final float startPitch = pitch;
        final float deltaPitch = targetPitch - startPitch;
        if (cameraAnimator != null) cameraAnimator.cancel();
        cameraAnimator = ValueAnimator.ofFloat(0f, 1f);
        cameraAnimator.setDuration(260);
        cameraAnimator.setInterpolator(new DecelerateInterpolator(1.6f));
        cameraAnimator.addUpdateListener(anim -> {
            float t = (float) anim.getAnimatedValue();
            yaw = startYaw + deltaYaw * t;
            pitch = startPitch + deltaPitch * t;
            invalidate();
        });
        cameraAnimator.start();
    }

    private static float shortestAngleDelta(float from, float to) {
        float diff = ((to - from + 180f) % 360f);
        if (diff < 0f) diff += 360f;
        return diff - 180f;
    }

    private void syncIdleAnimator() {
        boolean shouldIdleSpin = !available
                && isAttachedToWindow()
                && getVisibility() == VISIBLE
                && MinePilotTheme.animationsEnabled(getContext());
        if (shouldIdleSpin) {
            if (idleAnimator == null) {
                idleAnimator = ValueAnimator.ofFloat(0f, 360f);
                idleAnimator.setDuration(9000);
                idleAnimator.setRepeatCount(ValueAnimator.INFINITE);
                idleAnimator.setInterpolator(new LinearInterpolator());
                idleAnimator.addUpdateListener(anim -> {
                    idleSpin = (float) anim.getAnimatedValue();
                    invalidate();
                });
                idleAnimator.start();
            } else if (!idleAnimator.isRunning()) {
                idleAnimator.start();
            }
        } else if (idleAnimator != null) {
            idleAnimator.cancel();
            idleAnimator = null;
        }
    }

    @Override protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        syncIdleAnimator();
    }

    @Override protected void onDetachedFromWindow() {
        if (cameraAnimator != null) {
            cameraAnimator.cancel();
            cameraAnimator = null;
        }
        if (idleAnimator != null) {
            idleAnimator.cancel();
            idleAnimator = null;
        }
        super.onDetachedFromWindow();
    }

    @Override protected void onVisibilityChanged(View changedView, int visibility) {
        super.onVisibilityChanged(changedView, visibility);
        syncIdleAnimator();
    }

    private float[] cameraPoint(float x, float y, float z) {
        double angle = Math.toRadians(yaw);
        float sine = (float) Math.sin(angle), cosine = (float) Math.cos(angle);
        float horizontal = x * cosine + z * sine;
        float forward = -x * sine + z * cosine;
        double tilt = Math.toRadians(pitch);
        return new float[]{horizontal,
                (float) (y * Math.cos(tilt) + forward * Math.sin(tilt)),
                (float) (forward * Math.cos(tilt) - y * Math.sin(tilt))};
    }

    private float[] screenPoint(float[] xyz, float width, float height) {
        if (xyz[2] < NEAR) return null;
        float focal = width * 0.94f;
        float px = width / 2f + xyz[0] * focal / xyz[2];
        float py = height / 2f - xyz[1] * focal / xyz[2];
        return Float.isFinite(px) && Float.isFinite(py)
                ? new float[]{px, py, xyz[2]} : null;
    }

    private float[] project(float x, float y, float z, float width, float height) {
        return screenPoint(cameraPoint(x, y, z), width, height);
    }

    private static int shadeAndFog(int color, float ratio, float depth) {
        int r = Math.min(255, (int) (Color.red(color) * ratio));
        int g = Math.min(255, (int) (Color.green(color) * ratio));
        int b = Math.min(255, (int) (Color.blue(color) * ratio));
        float fog = Math.max(0f, Math.min(0.62f, (depth - 3.5f) / 14f));
        r = (int) (r + (Color.red(FOG_COLOR) - r) * fog);
        g = (int) (g + (Color.green(FOG_COLOR) - g) * fog);
        b = (int) (b + (Color.blue(FOG_COLOR) - b) * fog);
        return Color.rgb(r, g, b);
    }

    private static ArrayList<float[]> clipNear(float[][] vertices, int[] indices) {
        ArrayList<float[]> polygon = new ArrayList<>(6);
        for (int id : indices) polygon.add(vertices[id]);
        ArrayList<float[]> clipped = new ArrayList<>(6);
        for (int i = 0; i < polygon.size(); i++) {
            float[] start = polygon.get(i);
            float[] end = polygon.get((i + 1) % polygon.size());
            boolean a = start[2] >= NEAR, b = end[2] >= NEAR;
            if (a) clipped.add(start);
            if (a != b) {
                float fraction = (NEAR - start[2]) / (end[2] - start[2]);
                clipped.add(new float[]{
                    start[0] + fraction * (end[0] - start[0]),
                    start[1] + fraction * (end[1] - start[1]), NEAR
                });
            }
        }
        return clipped;
    }

    private static boolean cameraSeesFace(int face, float bx, float by, float bz) {
        switch (face) {
            case 0: return bx > 0f;
            case 1: return bx + 1f < 0f;
            case 2: return by > 0f;
            case 3: return by + 1f < 0f;
            case 4: return bz > 0f;
            case 5: return bz + 1f < 0f;
            default: return false;
        }
    }

    private void buildFaces(int index, float width, float height) {
        float bx = blocks[index], by = blocks[index + 1] - eyeHeight, bz = blocks[index + 2];
        int type = Math.max(1, Math.min(COLORS.length - 1, (int) blocks[index + 3]));
        int mask = (int) blocks[index + 4];
        float[][] vertices = new float[8][];
        for (int v = 0; v < 8; v++) {
            float[] corner = VERTICES[v];
            vertices[v] = cameraPoint(bx + corner[0], by + corner[1], bz + corner[2]);
        }
        for (int f = 0; f < FACES.length; f++) {
            if ((mask & (1 << f)) == 0 || !cameraSeesFace(f, bx, by, bz)) continue;
            ArrayList<float[]> clipped = clipNear(vertices, FACES[f]);
            if (clipped.size() < 3) continue;
            Path path = new Path();
            float depth = 0f;
            boolean valid = true;
            for (int j = 0; j < clipped.size(); j++) {
                float[] p = screenPoint(clipped.get(j), width, height);
                if (p == null) { valid = false; break; }
                if (j == 0) path.moveTo(p[0], p[1]);
                else path.lineTo(p[0], p[1]);
                depth += p[2];
            }
            if (!valid) continue;
            path.close();
            float avgDepth = depth / clipped.size();
            float brightness = f == 3 ? 1.22f : f == 2 ? 0.56f : f == 4 ? 0.90f : f == 5 ? 0.76f : 0.66f;
            faces.add(new Face(path, avgDepth, shadeAndFog(COLORS[type], brightness, avgDepth), avgDepth < 8.5f));
        }
    }

    private void drawStandbyWireframeCube(Canvas canvas, float w, float h, float d) {
        float cx = w * 0.5f;
        float cy = h * 0.54f;
        double a = Math.toRadians(idleSpin);
        double tilt = Math.toRadians(22.0);
        float cosA = (float) Math.cos(a), sinA = (float) Math.sin(a);
        float cosT = (float) Math.cos(tilt), sinT = (float) Math.sin(tilt);
        float size = Math.min(w, h) * 0.16f;
        float[][] projected = new float[8][2];
        for (int i = 0; i < 8; i++) {
            float vx = VERTICES[i][0] - 0.5f;
            float vy = VERTICES[i][1] - 0.5f;
            float vz = VERTICES[i][2] - 0.5f;
            float rx = vx * cosA + vz * sinA;
            float rz = -vx * sinA + vz * cosA;
            float ry = vy * cosT - rz * sinT;
            float depth = 3.2f + (vy * sinT + rz * cosT);
            float scale = size * 2.6f / Math.max(1f, depth);
            projected[i][0] = cx + rx * scale;
            projected[i][1] = cy - ry * scale;
        }
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(1.5f * d);
        paint.setColor(0x665fd4ff);
        for (int[] edge : CUBE_EDGES) {
            canvas.drawLine(projected[edge[0]][0], projected[edge[0]][1],
                    projected[edge[1]][0], projected[edge[1]][1], paint);
        }
    }

    private void text(Canvas canvas, String message, float x, float y, int color, float size) {
        paint.setColor(color);
        paint.setStyle(Paint.Style.FILL);
        paint.setTextSize(size);
        canvas.drawText(message, x, y, paint);
    }

    @Override protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        float w = getWidth(), h = getHeight(), density = getResources().getDisplayMetrics().density;
        if (w <= 0f || h <= 0f) return;

        // Atmospheric 3D gradient sky/void
        paint.setStyle(Paint.Style.FILL);
        paint.setShader(new LinearGradient(0f, 0f, 0f, h,
                new int[]{SKY_TOP, SKY_HORIZON, 0xff0d1624},
                new float[]{0f, 0.58f, 1f}, Shader.TileMode.CLAMP));
        canvas.drawRoundRect(new RectF(0f, 0f, w, h), 16f * density, 16f * density, paint);
        paint.setShader(null);

        if (!available) {
            drawStandbyWireframeCube(canvas, w, h, density);
            text(canvas, "3D FIRST-PERSON  ·  RECONSTRUCTED", 14f * density, 22f * density,
                    MinePilotTheme.ACCENT, 11f * density);
            text(canvas, reason.replace('_', ' '), 14f * density, h - 34f * density,
                    MinePilotTheme.TEXT_PRIMARY, 12f * density);
            text(canvas, "No synthetic terrain is displayed · awaiting decoded packets",
                    14f * density, h - 14f * density, MinePilotTheme.TEXT_SECONDARY, 10f * density);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(1f * density);
            paint.setColor(MinePilotTheme.BORDER_HIGHLIGHT);
            canvas.drawRoundRect(new RectF(0.5f * density, 0.5f * density, w - 0.5f * density, h - 0.5f * density),
                    16f * density, 16f * density, paint);
            return;
        }

        faces.clear();
        for (int i = 0; i + 4 < blocks.length; i += 5) {
            buildFaces(i, w, h);
        }

        // 3D entity diamond markers participating in depth sort
        for (int i = 0; i + 3 < actors.length; i += 4) {
            float[] point = project(actors[i], actors[i + 1] - 0.65f, actors[i + 2], w, h);
            if (point == null || point[0] < 0f || point[0] > w || point[1] < 0f || point[1] > h) {
                continue;
            }
            int color = actors[i + 3] == 2 ? MinePilotTheme.DANGER
                    : actors[i + 3] == 1 ? MinePilotTheme.CYAN : MinePilotTheme.WARNING;
            float r = Math.max(4f * density, Math.min(14f * density, 30f * density / point[2]));
            Path diamond = new Path();
            diamond.moveTo(point[0], point[1] - r);
            diamond.lineTo(point[0] + r * 0.78f, point[1]);
            diamond.lineTo(point[0], point[1] + r);
            diamond.lineTo(point[0] - r * 0.78f, point[1]);
            diamond.close();
            faces.add(new Face(diamond, point[2], color, true));
        }

        Collections.sort(faces, Comparator.comparingDouble((Face face) -> face.depth).reversed());
        for (Face face : faces) {
            paint.setStyle(Paint.Style.FILL);
            paint.setColor(face.color);
            canvas.drawPath(face.path, paint);
            if (face.outline) {
                paint.setStyle(Paint.Style.STROKE);
                paint.setStrokeWidth(0.75f * density);
                paint.setColor(0x33eef4ff);
                canvas.drawPath(face.path, paint);
            }
        }

        // 3D HUD reticle
        paint.setStyle(Paint.Style.STROKE);
        paint.setColor(MinePilotTheme.ACCENT);
        paint.setStrokeWidth(1.5f * density);
        float gap = 4f * density;
        float arm = 11f * density;
        canvas.drawLine(w / 2f - arm, h / 2f, w / 2f - gap, h / 2f, paint);
        canvas.drawLine(w / 2f + gap, h / 2f, w / 2f + arm, h / 2f, paint);
        canvas.drawLine(w / 2f, h / 2f - arm, w / 2f, h / 2f - gap, paint);
        canvas.drawLine(w / 2f, h / 2f + gap, w / 2f, h / 2f + arm, paint);

        // Top HUD glass bar
        paint.setStyle(Paint.Style.FILL);
        paint.setColor(0xcc0b1320);
        canvas.drawRect(0f, 0f, w, 40f * density, paint);
        text(canvas, "3D FIRST-PERSON  ·  VOXEL RECONSTRUCTION", 12f * density, 16f * density,
                MinePilotTheme.ACCENT, 10.5f * density);
        text(canvas, "Yaw " + Math.round(yaw) + "° · Pitch " + Math.round(pitch)
                        + "°  ·  " + (blocks.length / 5) + " observed cubes",
                12f * density, 32f * density, MinePilotTheme.TEXT_PRIMARY, 10f * density);
        text(canvas, "Unknown blocks hidden · Packet-verified only",
                10f * density, h - 10f * density, MinePilotTheme.TEXT_SECONDARY, 9f * density);

        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(1f * density);
        paint.setColor(MinePilotTheme.BORDER_HIGHLIGHT);
        canvas.drawRoundRect(new RectF(0.5f * density, 0.5f * density, w - 0.5f * density, h - 0.5f * density),
                16f * density, 16f * density, paint);
    }
}
