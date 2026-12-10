package ai.minepilot.app;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.RectF;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.SystemClock;
import com.google.mediapipe.framework.image.BitmapImageBuilder;
import com.google.mediapipe.framework.image.MPImage;
import com.google.mediapipe.tasks.core.BaseOptions;
import com.google.mediapipe.tasks.core.Delegate;
import com.google.mediapipe.tasks.vision.core.RunningMode;
import com.google.mediapipe.tasks.vision.objectdetector.ObjectDetector;
import com.google.mediapipe.tasks.vision.objectdetector.ObjectDetectorResult;
import com.google.mediapipe.tasks.components.containers.Category;
import com.google.mediapipe.tasks.components.containers.Detection;
import java.io.File;
import java.io.FileInputStream;
import java.nio.MappedByteBuffer;
import java.nio.channels.FileChannel;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Local-only MediaPipe Object Detector adapter for Minecraft screen frames.
 * A user-supplied Minecraft-trained .tflite model is required; no generic COCO
 * detector or cloud vision fallback is enabled.
 */
final class ScreenVisionProcessor implements AutoCloseable {
    static final String MODEL_RELATIVE_PATH = "vision-models/minecraft-object-detector.tflite";
    private static final long MAX_MODEL_BYTES = 32L * 1024L * 1024L;
    private static final int MAX_RESULTS = 32;
    private static final float SCORE_THRESHOLD = 0.35f;

    interface Listener {
        void onVisionBatch(String json);
        void onVisionState(String state);
    }

    private final Context context;
    private final Listener listener;
    private final HandlerThread thread;
    private final Handler handler;
    private final AtomicBoolean inFlight = new AtomicBoolean(false);
    // Epoch-based sequence remains monotonic if Android restarts the capture service mid-session.
    private final AtomicLong sequence = new AtomicLong(SystemClock.elapsedRealtime() * 1000L);
    private final Map<Long, Long> wallClockByTimestamp = new HashMap<>();
    private final Map<Long, Bitmap> bitmapByTimestamp = new HashMap<>();
    private final Map<Long, MPImage> imageByTimestamp = new HashMap<>();
    private volatile ObjectDetector detector;
    private volatile String state = "No local Minecraft vision model installed";
    private long pendingTimestamp;
    private volatile boolean closed;

    ScreenVisionProcessor(Context context, Listener listener) {
        this.context = context.getApplicationContext();
        this.listener = listener;
        thread = new HandlerThread("minepilot-vision-inference");
        thread.start();
        handler = new Handler(thread.getLooper());
        reloadModel();
    }

    String status() { return state; }

    File modelFile() {
        return new File(context.getFilesDir(), MODEL_RELATIVE_PATH);
    }

    void reloadModel() {
        handler.post(this::reloadModelWhenIdle);
    }

    private void reloadModelWhenIdle() {
        if (closed) return;
        // Do not close a MediaPipe task while it still owns an asynchronous frame.
        if (inFlight.get()) {
            handler.postDelayed(this::reloadModelWhenIdle, 50L);
            return;
        }
        closeDetector();
        File model = modelFile();
        if (!model.isFile() || model.length() < 1024 || model.length() > MAX_MODEL_BYTES) {
            state = "No compatible local Minecraft model · import a .tflite model";
            notifyState();
            return;
        }
        try (FileInputStream input = new FileInputStream(model);
             FileChannel channel = input.getChannel()) {
            MappedByteBuffer mapped = channel.map(FileChannel.MapMode.READ_ONLY, 0, channel.size());
            BaseOptions base = BaseOptions.builder()
                    .setModelAssetBuffer(mapped)
                    .setDelegate(Delegate.CPU)
                    .build();
            ObjectDetector.ObjectDetectorOptions detectorOptions =
                    ObjectDetector.ObjectDetectorOptions.builder()
                            .setBaseOptions(base)
                            .setRunningMode(RunningMode.LIVE_STREAM)
                            .setScoreThreshold(SCORE_THRESHOLD)
                            .setMaxResults(MAX_RESULTS)
                            .setResultListener(this::onResult)
                            .setErrorListener(this::onError)
                            .build();
            detector = ObjectDetector.createFromOptions(context, detectorOptions);
            state = "Local Minecraft detector ready · CPU delegate";
        } catch (Exception error) {
            closeDetector();
            state = "Local model rejected · incompatible metadata or tensors";
        }
        notifyState();
    }

    void submitFrame(Bitmap frame, long capturedAtMs) {
        if (closed || detector == null || frame == null || frame.isRecycled() ||
                !inFlight.compareAndSet(false, true)) return;
        Bitmap owned = null;
        MPImage image = null;
        long timestamp = SystemClock.uptimeMillis();
        try {
            owned = frame.copy(Bitmap.Config.ARGB_8888, false);
            if (owned == null) throw new IllegalStateException("Frame copy unavailable");
            image = new BitmapImageBuilder(owned).build();
            synchronized (wallClockByTimestamp) {
                wallClockByTimestamp.put(timestamp, capturedAtMs);
                bitmapByTimestamp.put(timestamp, owned);
                imageByTimestamp.put(timestamp, image);
                pendingTimestamp = timestamp;
            }
            detector.detectAsync(image, timestamp);
            // MediaPipe retains the MPImage for asynchronous inference.
        } catch (RuntimeException error) {
            synchronized (wallClockByTimestamp) {
                wallClockByTimestamp.remove(timestamp);
                bitmapByTimestamp.remove(timestamp);
                imageByTimestamp.remove(timestamp);
            }
            if (image != null) try { image.close(); } catch (RuntimeException ignored) {}
            if (owned != null && !owned.isRecycled()) owned.recycle();
            inFlight.set(false);
            state = "Local detector skipped a frame";
        }
    }

    private void onResult(ObjectDetectorResult result, MPImage inputImage) {
        final long timestamp = result.timestampMs();
        handler.post(() -> {
            try {
                long capturedAt;
                synchronized (wallClockByTimestamp) {
                    capturedAt = wallClockByTimestamp.getOrDefault(timestamp, System.currentTimeMillis());
                }
                JSONArray detections = new JSONArray();
                for (Detection detection : result.detections()) {
                    if (detection.categories().isEmpty()) continue;
                    Category category = detection.categories().get(0);
                    String label = category.categoryName();
                    if (label == null || label.trim().isEmpty()) label = category.displayName();
                    if (label == null || label.trim().isEmpty()) continue;
                    RectF box = detection.boundingBox();
                    float left = clamp(box.left / Math.max(1f, inputImage.getWidth()));
                    float top = clamp(box.top / Math.max(1f, inputImage.getHeight()));
                    float right = clamp(box.right / Math.max(1f, inputImage.getWidth()));
                    float bottom = clamp(box.bottom / Math.max(1f, inputImage.getHeight()));
                    if (right <= left || bottom <= top) continue;
                    detections.put(new JSONObject()
                            .put("label", label)
                            .put("score", Math.max(0f, Math.min(1f, category.score())))
                            .put("left", left).put("top", top)
                            .put("right", right).put("bottom", bottom));
                    if (detections.length() >= MAX_RESULTS) break;
                }
                JSONObject batch = new JSONObject()
                        .put("schema", "minepilot.vision.v1")
                        .put("sequence", sequence.incrementAndGet())
                        .put("capturedAtMs", capturedAt)
                        .put("width", inputImage.getWidth())
                        .put("height", inputImage.getHeight())
                        .put("detections", detections);
                listener.onVisionBatch(batch.toString());
            } catch (Exception error) {
                state = "Local detector result could not be normalised";
                notifyState();
            } finally {
                synchronized (wallClockByTimestamp) {
                    wallClockByTimestamp.remove(timestamp);
                    Bitmap completed = bitmapByTimestamp.remove(timestamp);
                    imageByTimestamp.remove(timestamp);
                    if (completed != null && !completed.isRecycled()) completed.recycle();
                }
                try { inputImage.close(); } catch (RuntimeException ignored) {}
                inFlight.set(false);
            }
        });
    }

    private void onError(RuntimeException error) {
        handler.post(() -> {
            synchronized (wallClockByTimestamp) {
                Long timestamp = pendingTimestamp;
                wallClockByTimestamp.remove(timestamp);
                Bitmap pending = bitmapByTimestamp.remove(timestamp);
                MPImage pendingImage = imageByTimestamp.remove(timestamp);
                if (pending != null && !pending.isRecycled()) pending.recycle();
                if (pendingImage != null) try { pendingImage.close(); } catch (RuntimeException ignored) {}
            }
            inFlight.set(false);
            state = "Local detector inference error · frame dropped";
            notifyState();
        });
    }

    private static float clamp(float value) {
        return Math.max(0f, Math.min(1f, value));
    }

    private void notifyState() {
        if (listener != null) listener.onVisionState(state);
    }

    private void closeDetector() {
        ObjectDetector active = detector;
        detector = null;
        if (active != null) {
            try { active.close(); } catch (RuntimeException ignored) {}
        }
        synchronized (wallClockByTimestamp) {
            for (Bitmap bitmap : bitmapByTimestamp.values()) {
                if (bitmap != null && !bitmap.isRecycled()) bitmap.recycle();
            }
            for (MPImage image : imageByTimestamp.values()) {
                if (image != null) try { image.close(); } catch (RuntimeException ignored) {}
            }
            imageByTimestamp.clear();
            bitmapByTimestamp.clear();
            wallClockByTimestamp.clear();
        }
        inFlight.set(false);
    }

    private void closeWhenIdle(int attempts) {
        if (inFlight.get() && attempts < 40) {
            handler.postDelayed(() -> closeWhenIdle(attempts + 1), 50L);
            return;
        }
        closeDetector();
        thread.quitSafely();
    }

    @Override public void close() {
        if (closed) return;
        closed = true;
        handler.post(() -> closeWhenIdle(0));
    }
}
