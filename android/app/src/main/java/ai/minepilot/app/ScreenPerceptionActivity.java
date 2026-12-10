package ai.minepilot.app;

import android.app.Activity;
import android.graphics.Bitmap;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.provider.OpenableColumns;
import android.view.Gravity;
import android.widget.FrameLayout;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Switch;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import java.nio.file.Path;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;

public final class ScreenPerceptionActivity extends Activity implements ScreenCaptureService.Listener {
    private static final int REQUEST_CAPTURE = 7401;
    private static final int REQUEST_MODEL = 7404;
    private static final int REQUEST_EXPERIENCE_EXPORT = 7405;
    private static final int REQUEST_SCENE_MODEL = 7406;
    private static final long MAX_EXPERIENCE_EXPORT_BYTES = 256L * 1024L * 1024L;
    private static final long MAX_MODEL_BYTES = 32L * 1024L * 1024L;
    private ImageView preview;
    private ScreenDetectionOverlay detectionOverlay;
    private TextView state;
    private TextView metrics;
    private Switch datasetRecordingToggle;
    private Switch includeScreenshotsOnExport;
    private ScreenCaptureService service;
    private boolean bound;
    private boolean waiting;
    private boolean backgroundingToGame;

    private final android.content.ServiceConnection connection = new android.content.ServiceConnection() {
        @Override public void onServiceConnected(android.content.ComponentName name, android.os.IBinder binder) {
            service = ((ScreenCaptureService.LocalBinder) binder).getService();
            bound = true;
            service.setListener(ScreenPerceptionActivity.this);
            service.setCapturePaused(true);
            service.setExperienceFrameCaptureEnabled(datasetRecordingToggle != null && datasetRecordingToggle.isChecked());
        }
        @Override public void onServiceDisconnected(android.content.ComponentName name) {
            bound = false;
            service = null;
            if (state != null) state.setText("Capture service disconnected");
        }
    };

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(20, 20, 20, 20);
        root.setBackgroundColor(0xff101923);
        TextView title = new TextView(this);
        title.setText("Minecraft screen · visual intelligence");
        title.setTextColor(0xff65e4ad);
        title.setTextSize(21);
        title.setGravity(Gravity.CENTER_VERTICAL);
        root.addView(title);
        state = new TextView(this);
        state.setTextColor(0xffd5e0eb);
        state.setTextSize(14);
        state.setText("No local Minecraft detector or scene-segmentation model is installed.");
        state.setPadding(0, 12, 0, 8);
        root.addView(state);
        FrameLayout previewFrame = new FrameLayout(this);
        previewFrame.setBackgroundColor(0xff172839);
        preview = new ImageView(this);
        preview.setScaleType(ImageView.ScaleType.FIT_CENTER);
        detectionOverlay = new ScreenDetectionOverlay(this);
        previewFrame.addView(preview, new FrameLayout.LayoutParams(-1, -1));
        previewFrame.addView(detectionOverlay, new FrameLayout.LayoutParams(-1, -1));
        root.addView(previewFrame, new LinearLayout.LayoutParams(-1, 0, 1));
        metrics = new TextView(this);
        metrics.setTextColor(0xffb6c5d6);
        metrics.setTextSize(12);
        metrics.setPadding(0, 10, 0, 10);
        metrics.setText("Waiting for first frame");
        root.addView(metrics);
        TextView privacy = new TextView(this);
        privacy.setTextColor(0xff9eafc2);
        privacy.setTextSize(12);
        privacy.setText("Screen sharing requires Android consent for each session. Pixels stay in memory and are never uploaded or automatically saved. Only bounded detection metadata and an optional 32×18 labelled scene grid enter the private Bedrock session. Scene segmentation requires a Minecraft-specific .tflite model with category-label metadata; unrelated generic models are not substituted. Capture is capped at 2 fps and 960 px on the long edge. On Android 14+, choose the Minecraft app window when offered. On older Android, return to Minecraft after starting; MinePilot pauses capture while this app is in the foreground to prevent preview feedback.");
        root.addView(privacy);
        TextView datasetWarning = new TextView(this);
        datasetWarning.setTextColor(0xffffc078);
        datasetWarning.setTextSize(12);
        datasetWarning.setText("Optional visual dataset: saved screenshots may contain Minecraft chat, player names, coordinates or other private UI. Recording is OFF by default. Enable only when you are comfortable storing those images locally. Nothing is uploaded. Samples are unlabelled and need annotation before model training.");
        datasetWarning.setPadding(0, 10, 0, 4);
        root.addView(datasetWarning);
        datasetRecordingToggle = new Switch(this);
        datasetRecordingToggle.setText("Opt in: save one visual sample every 5 seconds");
        datasetRecordingToggle.setTextColor(0xffd5e0eb);
        datasetRecordingToggle.setChecked(false);
        datasetRecordingToggle.setOnCheckedChangeListener((button, checked) -> {
            if (service != null) service.setExperienceFrameCaptureEnabled(checked);
            if (state != null) state.setText(checked
                    ? "Visual dataset recording enabled · local-only · 96 MB / 300 sample limit"
                    : "Visual dataset recording disabled");
        });
        root.addView(datasetRecordingToggle);
        includeScreenshotsOnExport = new Switch(this);
        includeScreenshotsOnExport.setText("Include saved screenshots in ZIP export (OFF by default)");
        includeScreenshotsOnExport.setTextColor(0xffffc078);
        includeScreenshotsOnExport.setChecked(false);
        root.addView(includeScreenshotsOnExport);
        Button importModel = new Button(this);
        importModel.setText("Import Minecraft .tflite model");
        importModel.setOnClickListener(v -> requestModel());
        root.addView(importModel);
        Button importSceneModel = new Button(this);
        importSceneModel.setText("Import Minecraft scene-segmentation .tflite model");
        importSceneModel.setOnClickListener(v -> requestSceneModel());
        root.addView(importSceneModel);
        Button exportExperience = new Button(this);
        exportExperience.setText("Export MinePilot experience data (ZIP)");
        exportExperience.setOnClickListener(v -> requestExperienceExport());
        root.addView(exportExperience);
        Button start = new Button(this);
        start.setText("Start screen capture");
        start.setOnClickListener(v -> requestCapture());
        root.addView(start);
        Button returnToGame = new Button(this);
        returnToGame.setText("Return to Minecraft");
        returnToGame.setOnClickListener(v -> {
            backgroundingToGame = true;
            if (service != null) service.setCapturePaused(false);
            moveTaskToBack(true);
        });
        root.addView(returnToGame);
        Button stop = new Button(this);
        stop.setText("Stop capture");
        stop.setOnClickListener(v -> stopCapture());
        root.addView(stop);
        setContentView(root);
        bindService(new Intent(this, ScreenCaptureService.class), connection, Context.BIND_AUTO_CREATE);
    }

    private void requestModel() {
        Intent choose = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        choose.addCategory(Intent.CATEGORY_OPENABLE);
        choose.setType("*/*");
        choose.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/octet-stream", "application/x-tflite"});
        try { startActivityForResult(choose, REQUEST_MODEL); }
        catch (RuntimeException error) { state.setText("Model picker is unavailable."); }
    }

    private String displayName(Uri uri) {
        try (Cursor cursor = getContentResolver().query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int column = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (column >= 0) return cursor.getString(column);
            }
        } catch (RuntimeException ignored) {}
        return "model.tflite";
    }

    private void importModel(Uri uri) {
        String name = displayName(uri);
        if (!name.toLowerCase().endsWith(".tflite")) {
            state.setText("Choose a .tflite model with MediaPipe Object Detector metadata.");
            return;
        }
        File target = new File(getFilesDir(), ScreenVisionProcessor.MODEL_RELATIVE_PATH);
        File parent = target.getParentFile();
        if (parent == null || (!parent.exists() && !parent.mkdirs())) {
            state.setText("Could not create private model storage.");
            return;
        }
        File temporary = new File(parent, "minecraft-object-detector.importing");
        long total = 0;
        try (InputStream input = getContentResolver().openInputStream(uri);
             FileOutputStream output = new FileOutputStream(temporary, false)) {
            if (input == null) throw new IllegalStateException("File could not be opened");
            byte[] buffer = new byte[16 * 1024];
            int read;
            while ((read = input.read(buffer)) != -1) {
                total += read;
                if (total > MAX_MODEL_BYTES) throw new IllegalArgumentException("Model exceeds 32 MB limit");
                output.write(buffer, 0, read);
            }
            output.getFD().sync();
            if (total < 1024) throw new IllegalArgumentException("Model file is empty or truncated");
            try {
                Files.move(temporary.toPath(), target.toPath(),
                        StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            } catch (java.nio.file.AtomicMoveNotSupportedException unsupported) {
                Files.move(temporary.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING);
            }
            if (service != null) service.reloadVisionModel();
            state.setText("Model imported privately. MediaPipe will validate its metadata and tensors; no generic model fallback is used.");
        } catch (Exception error) {
            try { Files.deleteIfExists(temporary.toPath()); } catch (Exception ignored) {}
            state.setText("Model import failed: " + error.getClass().getSimpleName());
        }
    }

    private void requestExperienceExport() {
        Path root = getFilesDir().toPath().resolve("minepilot-experience");
        if (!Files.isDirectory(root)) {
            state.setText("No MinePilot experience data exists yet. Join a Bedrock world and use the bot first.");
            return;
        }
        Runnable openPicker = () -> {
            Intent choose = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            choose.addCategory(Intent.CATEGORY_OPENABLE);
            choose.setType("application/zip");
            choose.putExtra(Intent.EXTRA_TITLE, "MinePilot-experience-data.zip");
            try { startActivityForResult(choose, REQUEST_EXPERIENCE_EXPORT); }
            catch (RuntimeException error) { state.setText("The Android file picker is unavailable."); }
        };
        if (service != null) {
            state.setText("Finishing pending local visual samples before export…");
            service.flushExperienceFrameArchive(openPicker);
        } else openPicker.run();
    }

    private void exportExperienceZip(Uri destination) {
        Path root = getFilesDir().toPath().resolve("minepilot-experience");
        final boolean includeScreenshots = includeScreenshotsOnExport != null &&
                includeScreenshotsOnExport.isChecked();
        state.setText("Preparing experience export…");
        new Thread(() -> {
            try (OutputStream raw = getContentResolver().openOutputStream(destination, "w")) {
                if (raw == null) throw new IllegalStateException("Export destination unavailable");
                try (ZipOutputStream zip = new ZipOutputStream(raw);
                     java.util.stream.Stream<Path> paths = Files.walk(root)) {
                    byte[] buffer = new byte[32 * 1024];
                    long total = 0;
                    java.util.Iterator<Path> iterator = paths.iterator();
                    while (iterator.hasNext()) {
                        Path file = iterator.next();
                        if (!Files.isRegularFile(file) || Files.isSymbolicLink(file)) continue;
                        String name = file.getFileName().toString();
                        boolean screenshot = name.toLowerCase(java.util.Locale.ROOT).endsWith(".jpg") ||
                                name.toLowerCase(java.util.Locale.ROOT).endsWith(".jpeg");
                        if (screenshot && !includeScreenshots) continue;
                        if (!(name.endsWith(".json") || name.endsWith(".jsonl") ||
                                name.endsWith(".csv") || name.endsWith(".md") || screenshot)) continue;
                        long size = Files.size(file);
                        if (size <= 0) continue;
                        total += size;
                        if (total > MAX_EXPERIENCE_EXPORT_BYTES)
                            throw new IllegalStateException("Experience export exceeds the 256 MiB safety limit");
                        String entryName = root.relativize(file).toString().replace(File.separatorChar, '/');
                        zip.putNextEntry(new ZipEntry(entryName));
                        try (InputStream input = Files.newInputStream(file)) {
                            int count;
                            while ((count = input.read(buffer)) != -1) zip.write(buffer, 0, count);
                        }
                        zip.closeEntry();
                    }
                    zip.finish();
                }
                final String exportNotice = includeScreenshots
                        ? "Experience data exported, including opt-in screenshots. Review the ZIP before sharing."
                        : "Experience data exported without screenshots. Screenshot inclusion is a separate opt-in.";
                runOnUiThread(() -> state.setText(exportNotice));
            } catch (Exception error) {
                runOnUiThread(() -> state.setText("Experience export failed: " + error.getClass().getSimpleName()));
            }
        }, "minepilot-experience-export").start();
    }

    private void requestSceneModel() {
        Intent choose = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        choose.addCategory(Intent.CATEGORY_OPENABLE);
        choose.setType("*/*");
        choose.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/octet-stream", "application/x-tflite"});
        try { startActivityForResult(choose, REQUEST_SCENE_MODEL); }
        catch (RuntimeException error) { state.setText("Model picker is unavailable."); }
    }

    private void importSceneModel(Uri uri) {
        String name = displayName(uri);
        if (!name.toLowerCase().endsWith(".tflite")) {
            state.setText("Choose a .tflite model with MediaPipe Image Segmenter metadata and labelled categories.");
            return;
        }
        File target = new File(getFilesDir(), ScreenSceneSegmenter.MODEL_RELATIVE_PATH);
        File parent = target.getParentFile();
        if (parent == null || (!parent.exists() && !parent.mkdirs())) {
            state.setText("Could not create private scene-model storage.");
            return;
        }
        File temporary = new File(parent, "minecraft-scene-segmentation.importing");
        long total = 0;
        try (InputStream input = getContentResolver().openInputStream(uri);
             FileOutputStream output = new FileOutputStream(temporary, false)) {
            if (input == null) throw new IllegalStateException("File could not be opened");
            byte[] buffer = new byte[16 * 1024];
            int read;
            while ((read = input.read(buffer)) != -1) {
                total += read;
                if (total > MAX_MODEL_BYTES) throw new IllegalArgumentException("Model exceeds 32 MB limit");
                output.write(buffer, 0, read);
            }
            output.getFD().sync();
            if (total < 1024) throw new IllegalArgumentException("Model file is empty or truncated");
            try {
                Files.move(temporary.toPath(), target.toPath(),
                        StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            } catch (java.nio.file.AtomicMoveNotSupportedException unsupported) {
                Files.move(temporary.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING);
            }
            if (service != null) service.reloadVisionModel();
            state.setText("Scene model imported privately. It will be enabled only when MediaPipe validates its metadata and category labels.");
        } catch (Exception error) {
            try { Files.deleteIfExists(temporary.toPath()); } catch (Exception ignored) {}
            state.setText("Scene model import failed: " + error.getClass().getSimpleName());
        }
    }

    private void requestCapture() {
        if (waiting) return;
        MediaProjectionManager manager = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
        if (manager == null) { state.setText("Screen capture is not supported."); return; }
        waiting = true;
        try { startActivityForResult(manager.createScreenCaptureIntent(), REQUEST_CAPTURE); }
        catch (RuntimeException error) {
            waiting = false;
            state.setText("Could not open Android screen-sharing consent.");
        }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == REQUEST_MODEL) {
            if (result == RESULT_OK && data != null && data.getData() != null) importModel(data.getData());
            return;
        }
        if (request == REQUEST_EXPERIENCE_EXPORT) {
            if (result == RESULT_OK && data != null && data.getData() != null) exportExperienceZip(data.getData());
            return;
        }
        if (request == REQUEST_SCENE_MODEL) {
            if (result == RESULT_OK && data != null && data.getData() != null) importSceneModel(data.getData());
            return;
        }
        if (request != REQUEST_CAPTURE) return;
        waiting = false;
        if (result != RESULT_OK || data == null) {
            state.setText("Capture cancelled. Nothing is being captured.");
            return;
        }
        if (service != null) service.setCapturePaused(true);
        backgroundingToGame = true;
        Intent start = new Intent(this, ScreenCaptureService.class)
                .setAction(ScreenCaptureService.ACTION_START)
                .putExtra(ScreenCaptureService.EXTRA_RESULT_CODE, result)
                .putExtra(ScreenCaptureService.EXTRA_RESULT_DATA, data);
        try {
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(start);
            else startService(start);
            if (!bound) bindService(new Intent(this, ScreenCaptureService.class), connection, Context.BIND_AUTO_CREATE);
            state.setText("Capture starting. Choose Minecraft as the app window when offered, then return to Minecraft.");
            new Handler(getMainLooper()).postDelayed(() -> moveTaskToBack(true), 500);
        } catch (RuntimeException error) {
            state.setText("Could not start protected screen capture.");
        }
    }

    private void stopCapture() {
        try { startService(new Intent(this, ScreenCaptureService.class).setAction(ScreenCaptureService.ACTION_STOP)); }
        catch (RuntimeException ignored) {}
        preview.setImageDrawable(null);
        if (detectionOverlay != null) detectionOverlay.clear();
        if (datasetRecordingToggle != null) datasetRecordingToggle.setChecked(false);
        state.setText("Capture stopped.");
    }

    @Override protected void onResume() {
        super.onResume();
        backgroundingToGame = false;
        if (service != null) service.setCapturePaused(true);
    }

    @Override protected void onStop() {
        // Resume capture only when the user explicitly returns to Minecraft.
        // Opening a document picker, permission UI or unrelated app stays paused.
        if (backgroundingToGame && service != null) service.setCapturePaused(false);
        super.onStop();
    }

    @Override public void onFrame(Bitmap bitmap, ScreenFrameAnalyzer.Result result) {
        runOnUiThread(() -> {
            if (isFinishing() || isDestroyed()) {
                if (!bitmap.isRecycled()) bitmap.recycle();
                return;
            }
            android.graphics.drawable.Drawable drawable = preview.getDrawable();
            Bitmap old = drawable instanceof android.graphics.drawable.BitmapDrawable
                    ? ((android.graphics.drawable.BitmapDrawable) drawable).getBitmap() : null;
            preview.setImageBitmap(bitmap);
            if (old != null && old != bitmap && !old.isRecycled()) old.recycle();
            metrics.setText("Frame " + result.frameNumber + " · " + result.width + "×" + result.height +
                    " · luminance " + result.meanLuma + "/255 · scene change " + result.sceneChange +
                    " · " + result.framesPerSecond + " fps\nPixels stay on device. Semantic recognition requires a compatible local Minecraft model. Bedrock packet data remains authoritative.");
        });
    }

    @Override public void onCaptureState(String text) {
        runOnUiThread(() -> { if (state != null) state.setText(text); });
    }

    @Override public void onDetections(String json) {
        runOnUiThread(() -> {
            if (detectionOverlay != null && !isFinishing() && !isDestroyed()) {
                detectionOverlay.setObservation(json);
            }
        });
    }

    @Override protected void onDestroy() {
        if (bound) {
            service.setExperienceFrameCaptureEnabled(false);
            service.setListener(null);
            unbindService(connection);
            bound = false;
        }
        super.onDestroy();
    }
}
