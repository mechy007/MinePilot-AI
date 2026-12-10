package ai.minepilot.app;

import android.content.Context;
import android.graphics.Bitmap;
import android.os.Handler;
import android.os.HandlerThread;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Explicit opt-in visual dataset sampler. Disabled by default, one JPEG at most
 * every five seconds, one write in flight, and hard per-install sample/byte caps.
 * Images remain in app-private storage and are never transmitted to Node or cloud.
 */
final class ExperienceFrameArchive implements AutoCloseable {
    static final long MAX_BYTES = 96L * 1024L * 1024L;
    static final int MAX_SAMPLES = 300;
    private static final long SAMPLE_INTERVAL_MS = 5000L;
    private static final int JPEG_QUALITY = 82;

    private final Path root;
    private final Path samples;
    private final Path metadata;
    private final HandlerThread thread;
    private final Handler handler;
    private final AtomicBoolean inFlight = new AtomicBoolean(false);
    private volatile boolean enabled;
    private volatile boolean closed;
    private volatile boolean ready;
    private long lastSampleAt;
    private volatile long totalBytes;
    private volatile int sampleCount;

    ExperienceFrameArchive(Context context) {
        root = context.getApplicationContext().getFilesDir().toPath()
                .resolve("minepilot-experience").resolve("visual-dataset");
        samples = root.resolve("samples");
        metadata = root.resolve("samples.jsonl");
        thread = new HandlerThread("minepilot-visual-dataset-writer");
        thread.start();
        handler = new Handler(thread.getLooper());
        handler.post(this::scanExisting);
    }

    private void scanExisting() {
        try {
            Files.createDirectories(samples);
            try (java.util.stream.Stream<Path> files = Files.list(samples)) {
                for (Path file : (Iterable<Path>) files::iterator) {
                    if (!Files.isRegularFile(file) || Files.isSymbolicLink(file)) continue;
                    long size = Files.size(file);
                    totalBytes = Math.min(MAX_BYTES + 1, totalBytes + size);
                    if (file.getFileName().toString().endsWith(".jpg")) sampleCount++;
                }
            }
            if (Files.isRegularFile(metadata)) totalBytes = Math.min(MAX_BYTES + 1,
                    totalBytes + Files.size(metadata));
            ready = true;
        } catch (Exception ignored) {
            totalBytes = MAX_BYTES + 1;
            ready = true;
        }
    }

    void setEnabled(boolean value) {
        if (closed) return;
        enabled = value;
    }

    boolean isEnabled() { return enabled && !closed; }

    String status() {
        if (closed) return "closed";
        if (!enabled) return "off";
        if (sampleCount >= MAX_SAMPLES || totalBytes >= MAX_BYTES) return "limit_reached";
        return "recording_opt_in";
    }

    void submit(Bitmap frame, long capturedAtMs, long sequence) {
        if (!ready || !enabled || closed || frame == null || frame.isRecycled() ||
                sampleCount >= MAX_SAMPLES || totalBytes >= MAX_BYTES ||
                capturedAtMs < lastSampleAt || capturedAtMs - lastSampleAt < SAMPLE_INTERVAL_MS ||
                !inFlight.compareAndSet(false, true)) return;
        lastSampleAt = capturedAtMs;
        Bitmap owned;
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
        if (!handler.post(() -> writeSample(owned, capturedAtMs, sequence))) {
            if (!owned.isRecycled()) owned.recycle();
            inFlight.set(false);
        }
    }

    private void writeSample(Bitmap bitmap, long capturedAtMs, long sequence) {
        Path target = null;
        Path temporary = null;
        boolean metadataWritten = false;
        try {
            if (closed || !enabled || sampleCount >= MAX_SAMPLES || totalBytes >= MAX_BYTES) return;
            Files.createDirectories(samples);
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            if (!bitmap.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, bytes))
                throw new IllegalStateException("JPEG compression failed");
            byte[] image = bytes.toByteArray();
            if (image.length == 0) return;
            String digest = sha256(image);
            String name = String.format(Locale.ROOT, "frame-%06d-%d.jpg", sampleCount + 1, sequence);
            target = samples.resolve(name);
            temporary = samples.resolve(name + ".tmp");
            long now = System.currentTimeMillis();
            String row = new org.json.JSONObject()
                    .put("schema", "minepilot.visual-sample.v1")
                    .put("sequence", sequence)
                    .put("capturedAtMs", capturedAtMs)
                    .put("recordedAtMs", now)
                    .put("width", bitmap.getWidth())
                    .put("height", bitmap.getHeight())
                    .put("path", "visual-dataset/samples/" + name)
                    .put("sha256", digest)
                    .put("jpegQuality", JPEG_QUALITY)
                    .put("labels", "unlabelled_needs_annotation")
                    .toString() + "\n";
            byte[] metadataRow = row.getBytes(StandardCharsets.UTF_8);
            if (totalBytes + image.length + metadataRow.length > MAX_BYTES) return;
            Files.write(temporary, image, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE);
            try {
                Files.move(temporary, target, StandardCopyOption.ATOMIC_MOVE);
            } catch (java.nio.file.AtomicMoveNotSupportedException unsupported) {
                Files.move(temporary, target);
            }
            Files.write(metadata, metadataRow,
                    StandardOpenOption.CREATE, StandardOpenOption.WRITE, StandardOpenOption.APPEND);
            metadataWritten = true;
            totalBytes += image.length + metadataRow.length;
            sampleCount++;
        } catch (Exception ignored) {
            // Dataset sampling is optional; failures never block screen capture or Bedrock.
        } finally {
            if (!metadataWritten && target != null) {
                try { Files.deleteIfExists(target); } catch (Exception ignored) {}
            }
            if (temporary != null) {
                try { Files.deleteIfExists(temporary); } catch (Exception ignored) {}
            }
            if (!bitmap.isRecycled()) bitmap.recycle();
            inFlight.set(false);
        }
    }

    void flush(Runnable completion) {
        if (closed || !handler.post(() -> {
            if (completion != null) completion.run();
        })) {
            if (completion != null) completion.run();
        }
    }

    private static String sha256(byte[] bytes) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(bytes);
        StringBuilder out = new StringBuilder(digest.length * 2);
        for (byte value : digest) out.append(String.format(Locale.ROOT, "%02x", value & 0xff));
        return out.toString();
    }

    @Override public void close() {
        if (closed) return;
        enabled = false;
        closed = true;
        handler.post(() -> thread.quitSafely());
    }
}
