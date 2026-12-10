package ai.minepilot.app;

import android.content.Context;
import android.graphics.Bitmap;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.SystemClock;
import com.google.mediapipe.framework.image.BitmapImageBuilder;
import com.google.mediapipe.framework.image.ByteBufferExtractor;
import com.google.mediapipe.framework.image.MPImage;
import com.google.mediapipe.tasks.core.BaseOptions;
import com.google.mediapipe.tasks.core.Delegate;
import com.google.mediapipe.tasks.vision.core.RunningMode;
import com.google.mediapipe.tasks.vision.imagesegmenter.ImageSegmenter;
import com.google.mediapipe.tasks.vision.imagesegmenter.ImageSegmenterResult;
import java.io.File;
import java.io.FileInputStream;
import java.nio.ByteBuffer;
import java.nio.MappedByteBuffer;
import java.nio.channels.FileChannel;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Optional local Minecraft semantic-segmentation adapter.
 *
 * Only user-imported, metadata-labelled Minecraft models are accepted. It samples
 * one frame in five, keeps one inference in flight, and emits a 32x18 category grid.
 * The grid is environmental evidence only; it is not an autonomous movement command.
 */
final class ScreenSceneSegmenter implements AutoCloseable {
    static final String MODEL_RELATIVE_PATH = "vision-models/minecraft-scene-segmentation.tflite";
    private static final long MAX_MODEL_BYTES = 32L * 1024L * 1024L;
    private static final int GRID_WIDTH = 32;
    private static final int GRID_HEIGHT = 18;
    private static final int SAMPLE_EVERY_FRAMES = 5;
    private static final int MAX_LABELS = 32;

    interface Listener {
        void onSegmentationBatch(String json);
        void onSegmentationState(String state);
    }

    private final Context context;
    private final Listener listener;
    private final HandlerThread thread;
    private final Handler handler;
    private final AtomicBoolean inFlight = new AtomicBoolean(false);
    private final AtomicLong sequence = new AtomicLong(SystemClock.elapsedRealtime() * 1000L);
    private final Map<Long, Long> wallClockByTimestamp = new HashMap<>();
    private final Map<Long, Bitmap> bitmapByTimestamp = new HashMap<>();
    private final Map<Long, MPImage> imageByTimestamp = new HashMap<>();
    private volatile ImageSegmenter segmenter;
    private volatile String state = "No Minecraft scene-segmentation model installed";
    private volatile boolean closed;
    private long pendingTimestamp;

    ScreenSceneSegmenter(Context context, Listener listener) {
        this.context = context.getApplicationContext();
        this.listener = listener;
        thread = new HandlerThread("minepilot-scene-segmentation");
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
        if (inFlight.get()) {
            handler.postDelayed(this::reloadModelWhenIdle, 75L);
            return;
        }
        closeSegmenter();
        File model = modelFile();
        if (!model.isFile() || model.length() < 1024 || model.length() > MAX_MODEL_BYTES) {
            state = "Scene segmentation unavailable · import a Minecraft-labelled .tflite model";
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
            ImageSegmenter.ImageSegmenterOptions options =
                    ImageSegmenter.ImageSegmenterOptions.builder()
                            .setBaseOptions(base)
                            .setRunningMode(RunningMode.LIVE_STREAM)
                            .setOutputCategoryMask(true)
                            .setOutputConfidenceMasks(false)
                            .setResultListener(this::onResult)
                            .setErrorListener(this::onError)
                            .build();
            ImageSegmenter candidate = ImageSegmenter.createFromOptions(context, options);
            List<String> labels = candidate.getLabels();
            if (labels == null || labels.size() < 2 || labels.size() > MAX_LABELS) {
                candidate.close();
                state = "Scene model rejected · add 2–32 category labels to model metadata";
                notifyState();
                return;
            }
            int minecraftLabelCount = 0;
            for (String label : labels) {
                String normalized = normalizeLabel(label);
                if (normalized.isEmpty()) {
                    candidate.close();
                    state = "Scene model rejected · invalid category label metadata";
                    notifyState();
                    return;
                }
                if (isMinecraftSceneLabel(normalized)) minecraftLabelCount++;
            }
            if (minecraftLabelCount < 2) {
                candidate.close();
                state = "Scene model rejected · category labels are not Minecraft terrain classes";
                notifyState();
                return;
            }
            segmenter = candidate;
            state = "Minecraft scene segmenter ready · " + labels.size() +
                    " labels · CPU · samples every 5 frames";
        } catch (Exception error) {
            closeSegmenter();
            state = "Scene model rejected · incompatible MediaPipe metadata or tensors";
        }
        notifyState();
    }

    void submitFrame(Bitmap frame, long capturedAtMs, long frameNumber) {
        if (closed || frame == null || frame.isRecycled() ||
                frameNumber % SAMPLE_EVERY_FRAMES != 0 || !inFlight.compareAndSet(false, true)) return;
        final Bitmap owned;
        try {
            owned = frame.copy(Bitmap.Config.ARGB_8888, false);
            if (owned == null) {
                inFlight.set(false);
                return;
            }
        } catch (RuntimeException error) {
            inFlight.set(false);
            return;
        }
        // The in-flight lease is acquired before posting, so slow inference cannot
        // accumulate a queue of retained bitmaps on the worker thread.
        handler.post(() -> submitOwnedFrame(owned, capturedAtMs));
    }

    private void submitOwnedFrame(Bitmap owned, long capturedAtMs) {
        if (closed || segmenter == null) {
            if (owned != null && !owned.isRecycled()) owned.recycle();
            inFlight.set(false);
            return;
        }
        MPImage image = null;
        long timestamp = SystemClock.uptimeMillis();
        try {
            image = new BitmapImageBuilder(owned).build();
            synchronized (wallClockByTimestamp) {
                wallClockByTimestamp.put(timestamp, capturedAtMs);
                bitmapByTimestamp.put(timestamp, owned);
                imageByTimestamp.put(timestamp, image);
                pendingTimestamp = timestamp;
            }
            segmenter.segmentAsync(image, timestamp);
        } catch (RuntimeException error) {
            synchronized (wallClockByTimestamp) {
                wallClockByTimestamp.remove(timestamp);
                bitmapByTimestamp.remove(timestamp);
                imageByTimestamp.remove(timestamp);
            }
            if (image != null) try { image.close(); } catch (RuntimeException ignored) {}
            if (!owned.isRecycled()) owned.recycle();
            inFlight.set(false);
            state = "Scene segmentation skipped a frame";
            notifyState();
        }
    }

    private void onResult(ImageSegmenterResult result, MPImage inputImage) {
        long timestamp = result.timestampMs();
        handler.post(() -> {
            MPImage mask = null;
            try {
                long capturedAt;
                synchronized (wallClockByTimestamp) {
                    capturedAt = wallClockByTimestamp.getOrDefault(timestamp, System.currentTimeMillis());
                }
                if (!result.categoryMask().isPresent()) throw new IllegalStateException("Category mask missing");
                mask = result.categoryMask().get();
                List<String> modelLabels = segmenter == null ? new ArrayList<>() : segmenter.getLabels();
                if (modelLabels.size() < 2 || modelLabels.size() > MAX_LABELS)
                    throw new IllegalStateException("Category labels missing");
                ByteBuffer pixels = ByteBufferExtractor.extract(mask).duplicate();
                pixels.position(0);
                int maskWidth = mask.getWidth();
                int maskHeight = mask.getHeight();
                long expectedMaskBytes = (long) maskWidth * maskHeight;
                if (maskWidth < 1 || maskHeight < 1 || expectedMaskBytes > Integer.MAX_VALUE ||
                        pixels.remaining() < expectedMaskBytes)
                    throw new IllegalStateException("Category mask dimensions invalid");

                JSONArray categories = new JSONArray();
                for (String label : modelLabels) categories.put(normalizeLabel(label));
                JSONArray grid = new JSONArray();
                for (int gy = 0; gy < GRID_HEIGHT; gy++) {
                    int y = Math.min(maskHeight - 1, (int) ((gy + 0.5f) * maskHeight / GRID_HEIGHT));
                    for (int gx = 0; gx < GRID_WIDTH; gx++) {
                        int x = Math.min(maskWidth - 1, (int) ((gx + 0.5f) * maskWidth / GRID_WIDTH));
                        int index = y * maskWidth + x;
                        int category = pixels.get(index) & 0xff;
                        if (category >= modelLabels.size()) throw new IllegalStateException("Unknown category index");
                        grid.put(category);
                    }
                }
                JSONObject batch = new JSONObject()
                        .put("schema", "minepilot.segmentation.v1")
                        .put("sequence", sequence.incrementAndGet())
                        .put("capturedAtMs", capturedAt)
                        .put("width", inputImage.getWidth())
                        .put("height", inputImage.getHeight())
                        .put("gridWidth", GRID_WIDTH)
                        .put("gridHeight", GRID_HEIGHT)
                        .put("categories", categories)
                        .put("grid", grid);
                listener.onSegmentationBatch(batch.toString());
            } catch (Exception error) {
                state = "Scene segmentation result rejected · frame dropped";
                notifyState();
            } finally {
                if (mask != null) try { mask.close(); } catch (RuntimeException ignored) {}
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
            state = "Scene segmentation inference error · frame dropped";
            notifyState();
        });
    }

    private static boolean isMinecraftSceneLabel(String label) {
        if (label == null) return false;
        String[] exact = {"air", "sky", "void", "ground", "walkable_ground", "solid_ground",
                "wall", "solid_wall", "water", "lava", "fire", "foliage", "leaves", "leaf",
                "wood", "log", "ore", "stone", "dirt", "grass", "sand", "snow", "ice",
                "cactus", "magma", "powder_snow", "unknown", "block", "resource", "structure",
                "terrain", "hazard", "bedrock"};
        for (String value : exact) if (value.equals(label)) return true;
        return label.endsWith("_block") || label.endsWith("_ore") ||
                label.endsWith("_log") || label.endsWith("_leaves") ||
                label.endsWith("_grass") || label.endsWith("_stone") ||
                label.endsWith("_dirt") || label.endsWith("_sand") ||
                label.endsWith("_water") || label.endsWith("_lava") ||
                label.endsWith("_fire") || label.endsWith("_snow") ||
                label.endsWith("_ice") || label.endsWith("_magma") ||
                label.endsWith("_cactus");
    }

    private static String normalizeLabel(String raw) {
        if (raw == null) return "";
        String label = raw.trim().toLowerCase(java.util.Locale.ROOT);
        if (label.startsWith("minecraft:")) label = label.substring("minecraft:".length());
        int slash = label.lastIndexOf('/');
        if (slash >= 0 && slash + 1 < label.length()) label = label.substring(slash + 1);
        int colon = label.lastIndexOf(':');
        if (colon >= 0 && colon + 1 < label.length()) label = label.substring(colon + 1);
        label = label.replaceAll("[^a-z0-9_ -]", "").replace(' ', '_');
        return label.length() > 40 ? "" : label;
    }

    private void notifyState() {
        if (listener != null) listener.onSegmentationState(state);
    }

    private void closeSegmenter() {
        ImageSegmenter active = segmenter;
        segmenter = null;
        if (active != null) {
            try { active.close(); } catch (RuntimeException ignored) {}
        }
        synchronized (wallClockByTimestamp) {
            for (Bitmap bitmap : bitmapByTimestamp.values())
                if (bitmap != null && !bitmap.isRecycled()) bitmap.recycle();
            for (MPImage image : imageByTimestamp.values())
                if (image != null) try { image.close(); } catch (RuntimeException ignored) {}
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
        closeSegmenter();
        thread.quitSafely();
    }

    @Override public void close() {
        if (closed) return;
        closed = true;
        handler.post(() -> closeWhenIdle(0));
    }
}
