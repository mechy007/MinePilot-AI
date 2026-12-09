package ai.minepilot.app;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RectF;
import android.util.AttributeSet;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/** Draws local-only model detections over the matching first-person preview frame. */
final class ScreenDetectionOverlay extends View {
    private static final class DetectionBox {
        final String label;
        final float score;
        final RectF bounds;
        DetectionBox(String label, float score, RectF bounds) {
            this.label = label;
            this.score = score;
            this.bounds = bounds;
        }
    }

    private final Paint boxPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint textPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint backgroundPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final List<DetectionBox> detections = new ArrayList<>();
    private int imageWidth = 1;
    private int imageHeight = 1;
    private final Handler expiryHandler = new Handler(Looper.getMainLooper());
    private final Runnable expiry = this::clear;

    ScreenDetectionOverlay(Context context) { super(context); init(); }
    ScreenDetectionOverlay(Context context, AttributeSet attrs) { super(context, attrs); init(); }

    private void init() {
        setWillNotDraw(false);
        boxPaint.setColor(0xff65e4ad);
        boxPaint.setStyle(Paint.Style.STROKE);
        boxPaint.setStrokeWidth(3f);
        textPaint.setColor(0xffffffff);
        textPaint.setTextSize(28f);
        textPaint.setStyle(Paint.Style.FILL);
        backgroundPaint.setColor(0xcc101923);
        backgroundPaint.setStyle(Paint.Style.FILL);
    }

    void setObservation(String raw) {
        List<DetectionBox> next = new ArrayList<>();
        try {
            JSONObject root = new JSONObject(raw);
            int width = root.optInt("width", 0);
            int height = root.optInt("height", 0);
            JSONArray items = root.optJSONArray("detections");
            if (width < 1 || height < 1 || items == null || items.length() > 32) return;
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item == null) continue;
                float left = (float) item.optDouble("left", -1);
                float top = (float) item.optDouble("top", -1);
                float right = (float) item.optDouble("right", -1);
                float bottom = (float) item.optDouble("bottom", -1);
                float score = (float) item.optDouble("score", -1);
                String label = item.optString("label", "");
                if (label.length() > 48 || score < 0 || score > 1 ||
                        left < 0 || top < 0 || right > 1 || bottom > 1 ||
                        right <= left || bottom <= top) continue;
                next.add(new DetectionBox(label, score,
                        new RectF(left, top, right, bottom)));
            }
            synchronized (detections) {
                detections.clear();
                detections.addAll(next);
                imageWidth = width;
                imageHeight = height;
            }
            expiryHandler.removeCallbacks(expiry);
            expiryHandler.postDelayed(expiry, 1200L);
            postInvalidate();
        } catch (Exception ignored) {
            clear();
        }
    }

    void clear() {
        expiryHandler.removeCallbacks(expiry);
        synchronized (detections) { detections.clear(); }
        postInvalidate();
    }

    @Override protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        final List<DetectionBox> copy;
        final int sourceWidth, sourceHeight;
        synchronized (detections) {
            copy = new ArrayList<>(detections);
            sourceWidth = imageWidth;
            sourceHeight = imageHeight;
        }
        if (copy.isEmpty() || getWidth() <= 0 || getHeight() <= 0) return;
        float scale = Math.min(getWidth() / (float) sourceWidth, getHeight() / (float) sourceHeight);
        float drawnWidth = sourceWidth * scale;
        float drawnHeight = sourceHeight * scale;
        float offsetX = (getWidth() - drawnWidth) / 2f;
        float offsetY = (getHeight() - drawnHeight) / 2f;
        for (DetectionBox detection : copy) {
            RectF box = new RectF(
                    offsetX + detection.bounds.left * drawnWidth,
                    offsetY + detection.bounds.top * drawnHeight,
                    offsetX + detection.bounds.right * drawnWidth,
                    offsetY + detection.bounds.bottom * drawnHeight);
            canvas.drawRect(box, boxPaint);
            String label = detection.label + " " + Math.round(detection.score * 100) + "%";
            float textWidth = textPaint.measureText(label);
            float baseline = Math.max(offsetY + 30f, box.top - 8f);
            canvas.drawRect(box.left, baseline - 30f, box.left + textWidth + 16f, baseline + 5f, backgroundPaint);
            canvas.drawText(label, box.left + 8f, baseline, textPaint);
        }
    }
}
