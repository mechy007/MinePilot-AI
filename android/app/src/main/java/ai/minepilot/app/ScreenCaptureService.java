package ai.minepilot.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Binder;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.DisplayMetrics;
import android.view.WindowManager;
import java.nio.ByteBuffer;

/**
 * User-consented, local-only screen capture. Pixels never leave this process;
 * only bounded object-detection metadata and an optional compact scene-category
 * grid may enter the existing private Bedrock friend-world session IPC.
 */
public final class ScreenCaptureService extends Service implements ScreenVisionProcessor.Listener, ScreenSceneSegmenter.Listener {
    public static final String ACTION_START = "ai.minepilot.screen.START";
    public static final String ACTION_STOP = "ai.minepilot.screen.STOP";
    static final String EXTRA_RESULT_CODE = "projection_result_code";
    static final String EXTRA_RESULT_DATA = "projection_result_data";
    private static final String CHANNEL = "minepilot_screen_capture";
    private static final int NOTIFICATION_ID = 7402;
    private static final long FRAME_INTERVAL_MS = 500L;
    private static final int MAX_OBSERVATION_JSON = 20 * 1024;

    private final IBinder binder = new LocalBinder();
    private HandlerThread thread;
    private Handler worker;
    private volatile MediaProjection projection;
    private VirtualDisplay display;
    private ImageReader reader;
    private ScreenVisionProcessor visionProcessor;
    private ScreenSceneSegmenter sceneSegmenter;
    private ExperienceFrameArchive experienceFrameArchive;
    private volatile Listener listener;
    private long lastFrameAt;
    private long frameCount;
    private int width;
    private int height;
    private int densityDpi;
    private float previousLuma = -1f;
    private volatile boolean stopping;
    private boolean sourceVisible = true;
    private volatile boolean capturePaused;
    private volatile int thermalStatus = -1;
    private PowerManager powerManager;
    private PowerManager.OnThermalStatusChangedListener thermalListener;

    public interface Listener {
        void onFrame(Bitmap bitmap, ScreenFrameAnalyzer.Result result);
        void onCaptureState(String state);
        void onDetections(String json);
    }

    public final class LocalBinder extends Binder {
        public ScreenCaptureService getService() { return ScreenCaptureService.this; }
    }

    @Override public void onCreate() {
        super.onCreate();
        thread = new HandlerThread("minepilot-screen-frames");
        thread.start();
        worker = new Handler(thread.getLooper());
        visionProcessor = new ScreenVisionProcessor(this, this);
        sceneSegmenter = new ScreenSceneSegmenter(this, this);
        experienceFrameArchive = new ExperienceFrameArchive(this);
        createChannel();
        registerThermalMonitor();
    }

    @Override public IBinder onBind(Intent intent) { return binder; }

    public void setListener(Listener value) {
        listener = value;
        if (value != null) value.onCaptureState(currentState());
    }

    public void reloadVisionModel() {
        if (visionProcessor != null) visionProcessor.reloadModel();
        if (sceneSegmenter != null) sceneSegmenter.reloadModel();
    }

    public void setCapturePaused(boolean paused) { capturePaused = paused; }

    public void setExperienceFrameCaptureEnabled(boolean enabled) {
        if (experienceFrameArchive != null) experienceFrameArchive.setEnabled(enabled);
        notifyState(enabled
                ? "Visual dataset recording ON · local-only · one frame per 5 seconds · 96 MB limit"
                : "Visual dataset recording OFF");
    }

    public void flushExperienceFrameArchive(Runnable completion) {
        if (experienceFrameArchive == null) {
            if (completion != null) completion.run();
            return;
        }
        experienceFrameArchive.flush(() -> {
            if (completion != null) new Handler(getMainLooper()).post(completion);
        });
    }

    public String experienceFrameArchiveStatus() {
        return experienceFrameArchive == null ? "unavailable" : experienceFrameArchive.status();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || ACTION_STOP.equals(intent.getAction())) {
            stopCapture();
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!ACTION_START.equals(intent.getAction())) return START_NOT_STICKY;
        if (projection != null || display != null) {
            notifyState("Screen capture is already active. Stop it before starting a new consent session.");
            return START_NOT_STICKY;
        }
        Notification notification = notification();
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
        int resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, 0);
        Intent resultData = getResultData(intent);
        if (resultData == null || resultCode == 0) {
            notifyState("Missing Android screen-capture consent.");
            stopSelf();
            return START_NOT_STICKY;
        }
        try {
            MediaProjectionManager manager = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
            projection = manager.getMediaProjection(resultCode, resultData);
            if (projection == null) throw new IllegalStateException("MediaProjection unavailable");
            projection.registerCallback(new MediaProjection.Callback() {
                @Override public void onStop() {
                    worker.post(() -> {
                        stopCapture();
                        notifyState("Android screen sharing ended.");
                        stopSelf();
                    });
                }

                @Override public void onCapturedContentVisibilityChanged(boolean isVisible) {
                    sourceVisible = isVisible;
                    worker.post(() -> notifyState(isVisible
                            ? "Minecraft capture source visible · " + visionStatus()
                            : "Minecraft capture source not visible · waiting for it to return"));
                }

                @Override public void onCapturedContentResize(int capturedWidth, int capturedHeight) {
                    worker.post(() -> resizeDisplay(capturedWidth, capturedHeight));
                }
            }, worker);
            startDisplay();
            notifyState("Screen capture active · local-only · max 2 fps · " + visionStatus());
        } catch (SecurityException | IllegalStateException error) {
            notifyState("Screen capture failed safely: " + error.getClass().getSimpleName());
            stopCapture();
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    @SuppressWarnings("deprecation")
    private Intent getResultData(Intent source) {
        if (Build.VERSION.SDK_INT >= 33) {
            return source.getParcelableExtra(EXTRA_RESULT_DATA, Intent.class);
        }
        return source.getParcelableExtra(EXTRA_RESULT_DATA);
    }

    private void startDisplay() {
        DisplayMetrics metrics = new DisplayMetrics();
        ((WindowManager) getSystemService(WINDOW_SERVICE)).getDefaultDisplay().getRealMetrics(metrics);
        densityDpi = metrics.densityDpi;
        configureDisplay(metrics.widthPixels, metrics.heightPixels);
        reader = newReader(width, height);
        display = projection.createVirtualDisplay(
                "MinePilot-Minecraft-Screen", width, height, densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                reader.getSurface(), null, worker);
        if (display == null) throw new IllegalStateException("Virtual display unavailable");
    }

    private void configureDisplay(int sourceWidth, int sourceHeight) {
        if (sourceWidth <= 0 || sourceHeight <= 0) return;
        float scale = Math.min(1f, 960f / Math.max(sourceWidth, sourceHeight));
        width = Math.max(1, Math.round(sourceWidth * scale));
        height = Math.max(1, Math.round(sourceHeight * scale));
    }

    private ImageReader newReader(int w, int h) {
        ImageReader next = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2);
        next.setOnImageAvailableListener(this::consume, worker);
        return next;
    }

    private void resizeDisplay(int sourceWidth, int sourceHeight) {
        if (stopping || projection == null || display == null) return;
        int oldWidth = width, oldHeight = height;
        configureDisplay(sourceWidth, sourceHeight);
        if (width == oldWidth && height == oldHeight) return;
        ImageReader previous = reader;
        ImageReader replacement = newReader(width, height);
        try {
            display.resize(width, height, densityDpi);
            display.setSurface(replacement.getSurface());
            reader = replacement;
            if (previous != null) {
                previous.setOnImageAvailableListener(null, null);
                previous.close();
            }
            previousLuma = -1f;
            notifyState("Capture surface resized · " + width + "×" + height + " · " + visionStatus());
        } catch (RuntimeException error) {
            replacement.setOnImageAvailableListener(null, null);
            replacement.close();
            notifyState("Capture resize failed safely.");
        }
    }

    private void consume(ImageReader source) {
        Image image = null;
        Bitmap frame = null;
        try {
            image = source.acquireLatestImage();
            if (image == null) return;
            if (capturePaused || !sourceVisible) return;
            long now = SystemClock.elapsedRealtime();
            if (now - lastFrameAt < currentFrameIntervalMs()) return;
            long elapsed = lastFrameAt == 0 ? FRAME_INTERVAL_MS : now - lastFrameAt;
            lastFrameAt = now;
            int frameWidth = image.getWidth();
            int frameHeight = image.getHeight();
            Image.Plane plane = image.getPlanes()[0];
            ByteBuffer buffer = plane.getBuffer();
            int rowPixels = plane.getRowStride() / plane.getPixelStride();
            Bitmap padded = Bitmap.createBitmap(rowPixels, frameHeight, Bitmap.Config.ARGB_8888);
            buffer.rewind();
            padded.copyPixelsFromBuffer(buffer);
            frame = rowPixels == frameWidth ? padded : Bitmap.createBitmap(padded, 0, 0, frameWidth, frameHeight);
            if (frame != padded) padded.recycle();
            ScreenFrameAnalyzer.Result metrics = ScreenFrameAnalyzer.analyze(
                    frame, ++frameCount, previousLuma, elapsed);
            previousLuma = metrics.rawMeanLuma;

            // Detection and segmentation receive their own bounded bitmap copies.
            // The original frame is never passed to Node or uploaded. A separate,
            // default-OFF user opt-in may retain sparse local JPEG samples.
            long capturedAtMs = System.currentTimeMillis();
            if (experienceFrameArchive != null)
                experienceFrameArchive.submit(frame, capturedAtMs, frameCount);
            if (visionProcessor != null) visionProcessor.submitFrame(frame, capturedAtMs);
            if (sceneSegmenter != null) sceneSegmenter.submitFrame(frame, capturedAtMs, frameCount);
            Listener current = listener;
            if (current != null) {
                current.onFrame(frame, metrics);
                frame = null; // listener owns this bitmap
            }
        } catch (RuntimeException error) {
            notifyState("A screen frame was skipped safely.");
        } finally {
            if (frame != null && !frame.isRecycled()) frame.recycle();
            if (image != null) image.close();
        }
    }

    @Override public void onVisionBatch(String json) {
        if (stopping || projection == null || json == null || json.length() > MAX_OBSERVATION_JSON) return;
        Listener current = listener;
        if (current != null) current.onDetections(json);
        try {
            ContentResolver resolver = getContentResolver();
            Uri uri = Uri.parse("content://" + getPackageName() + ".world-session");
            Bundle status = resolver.call(uri, "status", null, null);
            String sessionId = status == null ? "" : status.getString("session_id", "");
            if (sessionId.isEmpty() || !"spawned".equals(status.getString("phase"))) return;
            Bundle extras = new Bundle();
            extras.putString("observation_json", json);
            Bundle accepted = resolver.call(uri, "vision", sessionId, extras);
            if (accepted == null || !accepted.getBoolean("accepted", false)) {
                notifyState("Visual detections ready · Bedrock session IPC unavailable");
            }
        } catch (RuntimeException ignored) {
            // The visual pipeline must never interrupt the authenticated Bedrock session.
        }
    }

    @Override public void onSegmentationBatch(String json) {
        if (stopping || projection == null || json == null || json.length() > 12 * 1024) return;
        try {
            ContentResolver resolver = getContentResolver();
            Uri uri = Uri.parse("content://" + getPackageName() + ".world-session");
            Bundle status = resolver.call(uri, "status", null, null);
            String sessionId = status == null ? "" : status.getString("session_id", "");
            if (sessionId.isEmpty() || !"spawned".equals(status.getString("phase"))) return;
            Bundle extras = new Bundle();
            extras.putString("segmentation_json", json);
            Bundle accepted = resolver.call(uri, "segmentation", sessionId, extras);
            if (accepted == null || !accepted.getBoolean("accepted", false)) {
                notifyState("Scene segmentation ready · Bedrock session IPC unavailable");
            }
        } catch (RuntimeException ignored) {
            // Segmentation is optional and must never interrupt the authenticated Bedrock session.
        }
    }

    @Override public void onSegmentationState(String state) {
        notifyState("Scene segmentation · " + state);
    }

    @Override public void onVisionState(String state) {
        notifyState("Screen capture · " + state);
    }

    private String visionStatus() {
        String detector = visionProcessor == null ? "detector unavailable" : visionProcessor.status();
        String segmentation = sceneSegmenter == null ? "segmentation unavailable" : sceneSegmenter.status();
        return detector + " · " + segmentation;
    }

    private String currentState() {
        return projection == null ? "Capture stopped. " + visionStatus()
                : "Screen capture active · " + visionStatus();
    }

    private void notifyState(String message) {
        Listener current = listener;
        if (current != null) current.onCaptureState(message);
    }

    private Notification notification() {
        PendingIntent stop = PendingIntent.getService(
                this, 7403,
                new Intent(this, ScreenCaptureService.class).setAction(ACTION_STOP),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        return builder.setSmallIcon(android.R.drawable.ic_menu_view)
                .setContentTitle("MinePilot screen perception")
                .setContentText("Local screen capture and vision")
                .setOngoing(true)
                .addAction(new Notification.Action.Builder(
                        android.graphics.drawable.Icon.createWithResource(this, android.R.drawable.ic_media_pause),
                        "Stop", stop).build())
                .build();
    }

    private void registerThermalMonitor() {
        if (Build.VERSION.SDK_INT < 29) return;
        try {
            powerManager = (PowerManager) getSystemService(POWER_SERVICE);
            if (powerManager == null) return;
            thermalStatus = powerManager.getCurrentThermalStatus();
            thermalListener = status -> {
                thermalStatus = status;
                worker.post(() -> notifyState("Screen capture active · thermal-aware frame rate " +
                        currentFrameIntervalMs() + " ms · " + visionStatus()));
            };
            powerManager.addThermalStatusListener(getMainExecutor(), thermalListener);
        } catch (RuntimeException ignored) {
            thermalStatus = -1;
        }
    }

    private long currentFrameIntervalMs() {
        // Android thermal status: 4=SEVERE, 5=CRITICAL, 6=EMERGENCY, 7=SHUTDOWN.
        if (thermalStatus >= 5) return 2000L;
        if (thermalStatus >= 4) return 1000L;
        return FRAME_INTERVAL_MS;
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            getSystemService(NotificationManager.class).createNotificationChannel(
                    new NotificationChannel(CHANNEL, "MinePilot screen capture", NotificationManager.IMPORTANCE_LOW));
        }
    }

    private void stopCapture() {
        if (stopping) return;
        stopping = true;
        if (experienceFrameArchive != null) experienceFrameArchive.setEnabled(false);
        if (reader != null) {
            reader.setOnImageAvailableListener(null, null);
            reader.close();
            reader = null;
        }
        if (display != null) {
            display.release();
            display = null;
        }
        if (projection != null) {
            try { projection.stop(); } catch (RuntimeException ignored) {}
            projection = null;
        }
        previousLuma = -1f;
        lastFrameAt = 0;
        sourceVisible = true;
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
        else stopForeground(true);
        stopping = false;
    }

    @Override public void onDestroy() {
        stopCapture();
        if (Build.VERSION.SDK_INT >= 29 && powerManager != null && thermalListener != null) {
            try { powerManager.removeThermalStatusListener(thermalListener); } catch (RuntimeException ignored) {}
        }
        if (visionProcessor != null) visionProcessor.close();
        if (sceneSegmenter != null) sceneSegmenter.close();
        if (experienceFrameArchive != null) experienceFrameArchive.close();
        if (thread != null) thread.quitSafely();
        super.onDestroy();
    }
}
