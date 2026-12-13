package ai.minepilot.app;

import android.app.Activity;
import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;
import android.view.WindowInsets;
import android.view.WindowInsets.Type;
import android.widget.ImageView;
import android.graphics.drawable.RippleDrawable;
import android.content.res.ColorStateList;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.view.Gravity;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.util.ArrayList;
import java.util.concurrent.Executors;
import org.json.JSONObject;

public final class DashboardActivity extends Activity {
    private LinearLayout body;
    private TextView status;
    private TextView latestRuntimeStatus;
    private TextView runtimeEvents;
    private TextView worldState;
    private TextView worldDetail;
    private TextView worldHealth;
    private TextView worldHunger;
    private TextView lastEvent;
    private TextView gameplayStatus;
    private Button telemetryExpand;
    private boolean telemetryExpanded;
    private final android.os.Handler manualControlHandler =
            new android.os.Handler(android.os.Looper.getMainLooper());
    private String activeManualMode = "";
    private float manualJoystickX;
    private float manualJoystickY;
    private float lastManualSentX = Float.NaN;
    private float lastManualSentY = Float.NaN;
    private boolean manualJump;
    private boolean manualSprint;
    private boolean manualSneak;
    private String manualLookMode = "";
    private int manualControlGeneration;
    private boolean manualControlsEnabled;
    private ManualControlPanel manualControlPanel;
    private TextView manualControlStatus;
    private boolean manualMovementReady;
    private boolean manualQueueNoticeShown;
    private String lastManualRuntimeFingerprint = "";
    private String lastManualRuntimeSession = "";
    private final ManualMovementDispatchQueue<ManualDispatch> manualDispatchQueue =
            new ManualMovementDispatchQueue<>();
    private static final class ManualDispatch {
        final String session;
        final Bundle extras;
        final int generation;
        final boolean release;
        ManualDispatch(String session, Bundle extras, int generation, boolean release) {
            this.session = session;
            this.extras = new Bundle(extras);
            this.generation = generation;
            this.release = release;
        }
    }
    private final Runnable repeatManualControl = new Runnable() {
        @Override public void run() {
            if (activeManualMode.isEmpty() || !manualControlsEnabled) return;
            sendManualMotionPulse(activeManualMode);
            manualControlHandler.postDelayed(this, 450);
        }
    };
    private DashboardShell dashboardShell;
    private LifeAnalyticsView lifeAnalytics;
    private HealthMonitorView healthMonitor;
    private FirstPersonVoxelView firstPersonView;
    private TacticalIsometricView tacticalRadar;
    private TextView brainStatus;
    private Button autoFollow;
    private Button autoStop;
    private Button gameplayAgentStart;
    private Button gameplayAgentStop;
    private TextView gameplayAgentState;
    private TextView nemotronStatusText;
    private Button nemotronModeButton;
    private Button nemotronReviewButton;
    private boolean nemotronEnabled;
    private TextView missionStatusText;
    private Button missionGuardianButton;
    private Button missionSurvivalButton;
    private Button missionExploreButton;
    private Button missionBuilderPreviewButton;
    private Button missionBuilderStartButton;
    private Button missionStopButton;
    private TextView learningState;
    private Button learningStart;
    private Button learningStop;
    private Button automaticModeButton;
    private boolean automaticModeEnabled;
    private String learningNextTaskId = "";
    private Button experimentalBreak;
    private Button stopMovement;
    private Button inspectWorld;
    private Button waitHere;
    private Button planFollow;
    private Button planReturn;
    private Button markHome;
    private Button planCollect;
    private Button inspectUpdatedBlocks;
    private Button planFood;
    private Button planShelter;
    private Button planPlanks;
    private Button planFarm;
    private Button planStorage;
    private Button advisorMode;
    private Button advisorReview;
    private Button stopWorld;
    private Button joinFriend;
    private Button immediateRespawnButton;
    private boolean failuresOnly;
    private String worldSessionId = "";
    private boolean dashboardVisible;
    private boolean worldRuntimeAvailable;
    private int worldViewGeneration;
    private final java.util.concurrent.ExecutorService worldReader = Executors.newSingleThreadExecutor();
    private final Runnable pollWorld = this::refreshCommandCenter;
    private final Runnable refreshSecondarySessionControls = this::refreshSecondarySessionControls;
    private final android.os.Handler logRefresh = new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable updateLogs = new Runnable() {
        @Override public void run() {
            if (!"Logs".equals(currentTab)) return;
            refreshRuntimeLogs();
            logRefresh.postDelayed(this, 1000);
        }
    };
    private String currentTab = "World";
    // UI-thread-only generation counter prevents stale asynchronous diagnostic results.
    private int udpDiagnosticGeneration;
    private EditText xuidInput;
    private String xuidDraft;
    private String pendingAuthHost;
    private boolean pendingAuthSwitch;
    private boolean pendingBotFlow;
    private static final int NOTIFICATION_REQUEST = 101;
    private static final int BG = MinePilotTheme.BACKGROUND;
    private static final int PANEL = MinePilotTheme.SURFACE;
    private static final int GRASS = MinePilotTheme.ACCENT;
    private static final int INK = MinePilotTheme.TEXT_PRIMARY;
    private static final int BORDER = MinePilotTheme.BORDER;
    private static final int MUTED = MinePilotTheme.TEXT_SECONDARY;
    private static final int AMBER = MinePilotTheme.WARNING;
    private int dp(int value) { return MinePilotTheme.dp(this, value); }
    private GradientDrawable surface(int color, int radius) {
        return MinePilotTheme.surface(this, color, radius);
    }
    private TextView text(String value, float size, int color, boolean bold) {
        TextView t = new TextView(this); t.setText(value); t.setTextSize(size);
        t.setTextColor(color); if (bold) t.setTypeface(Typeface.create("sans-serif-condensed", Typeface.BOLD));
        return t;
    }
    private void label(String value, int size) {
        TextView t = text(value, size, size >= 19 ? INK : MUTED, size >= 19);
        t.setPadding(dp(16), dp(14), dp(16), dp(14));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.setMargins(0, 0, 0, dp(10));
        t.setBackground(surface(PANEL, 6)); body.addView(t, lp);
    }
    private void button(String name, Runnable callback) {
        action(name, false, callback);
    }

    private void primaryButton(String name, Runnable callback) {
        action(name, true, callback);
    }

    private void action(String name, boolean primary, Runnable callback) {
        body.addView(actionButton(name, primary, callback), panelLayout(9));
    }

    private LinearLayout.LayoutParams panelLayout(int margin) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.bottomMargin = dp(margin);
        return params;
    }

    private Button actionButton(String name, boolean primary, Runnable callback) {
        Button button = new Button(this);
        button.setText(name);
        button.setAllCaps(false);
        button.setTextSize(14.5f);
        button.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        button.setTextColor(primary ? BG : INK);
        button.setGravity(Gravity.CENTER);
        button.setMinimumHeight(dp(48));
        button.setPadding(dp(14), dp(10), dp(14), dp(10));
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x2673dab6),
                primary
                        ? MinePilotTheme.bevelSurface(this, 0xff7df2be, GRASS, GRASS, 12)
                        : MinePilotTheme.bevelSurface(this, MinePilotTheme.SURFACE_ELEVATED,
                                MinePilotTheme.SURFACE, MinePilotTheme.BORDER_HIGHLIGHT, 12),
                null));
        button.setOnClickListener(view -> callback.run());
        return button;
    }

    private void section(String name) {
        TextView heading = text(name, 17, INK, true);
        heading.setPadding(0, dp(15), 0, dp(9));
        body.addView(heading);
    }

    private void accountCard(boolean signedIn) {
        LinearLayout card = card();
        card.addView(MinePilotTheme.badge(this, signedIn ? "XBOX LINKED" : "SIGN-IN REQUIRED",
                signedIn ? GRASS : AMBER), new LinearLayout.LayoutParams(-2, -2));
        TextView title = text(signedIn ? BotAccount.gamertag(this) : "No account connected", 19, INK, true);
        title.setPadding(0, dp(8), 0, dp(4));
        card.addView(title);
        TextView detail = text(signedIn ? "Encrypted Android Keystore session"
                : "Sign in with a separate Microsoft account for your bot.", 13, MUTED, false);
        card.addView(detail);
        body.addView(card, panelLayout(12));
        MinePilotTheme.animateEntrance(card, 1);
    }

    private void hero(String eyebrow, String headline, String detail) {
        LinearLayout panel = new LinearLayout(this);
        panel.setGravity(Gravity.CENTER_VERTICAL);
        panel.setPadding(dp(16), dp(15), dp(10), dp(15));
        GradientDrawable backdrop = new GradientDrawable(GradientDrawable.Orientation.TL_BR,
                new int[]{0xff17343c, 0xff131c2b});
        backdrop.setStroke(dp(1), 0xff356b6e);
        backdrop.setCornerRadius(dp(16));
        panel.setBackground(backdrop);
        LinearLayout copy = new LinearLayout(this);
        copy.setOrientation(LinearLayout.VERTICAL);
        TextView tag = text(eyebrow, 10.5f, MinePilotTheme.CYAN, true);
        tag.setLetterSpacing(.1f);
        copy.addView(tag);
        TextView title = text(headline, 26, INK, true);
        title.setPadding(0, dp(4), 0, dp(5));
        copy.addView(title);
        copy.addView(text(detail, 13, MUTED, false));
        panel.addView(copy, new LinearLayout.LayoutParams(0, -2, 1));
        ImageView emblem = new ImageView(this);
        emblem.setImageResource(R.drawable.minepilot_icon_foreground);
        emblem.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        panel.addView(emblem, new LinearLayout.LayoutParams(dp(84), dp(84)));
        body.addView(panel, panelLayout(12));
        MinePilotTheme.animateEntrance(panel, 0);
    }

    private void launchDiagnostic(String activityName) {
        try {
            Intent intent = new Intent();
            intent.setClassName(getPackageName(), activityName);
            startActivity(intent);
        } catch (android.content.ActivityNotFoundException | SecurityException error) {
            showStatus("This diagnostic is available in the ARM64 runtime-enabled debug APK only.");
        }
    }
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        worldRuntimeAvailable = getPackageManager().resolveContentProvider(getPackageName() + ".world-session", 0) != null;
        if (state != null) {
            currentTab = state.getString("tab", "World");
            xuidDraft = state.getString("xuid_draft");
        } else if ("Xbox".equals(getIntent().getStringExtra("open_tab"))) {
            currentTab = "Xbox";
        } else if ("Logs".equals(getIntent().getStringExtra("open_tab"))) {
            currentTab = "Logs";
        }
        show(currentTab);
        showSignInReturnStatus(getIntent());
    }
    @Override protected void onSaveInstanceState(Bundle state) {
        state.putString("tab", currentTab);
        state.putString("xuid_draft", xuidInput != null ? xuidInput.getText().toString() : xuidDraft);
        super.onSaveInstanceState(state);
    }
    @Override protected void onResume() {
        super.onResume();
        dashboardVisible = true;
        if ("Xbox".equals(currentTab) || "World".equals(currentTab) || "Manual".equals(currentTab)) show(currentTab);
        if ("Logs".equals(currentTab)) {
            logRefresh.removeCallbacks(updateLogs);
            updateLogs.run();
        }
        scheduleSecondarySessionRefresh();
    }

    @Override public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (ManualJoystickTouchRelease.shouldReleaseAllInputsOnFocusChange(hasFocus)) {
            if (manualControlPanel != null) manualControlPanel.releaseAllInputs();
            else stopManualControl();
        }
    }

    @Override protected void onPause() {
        manualControlsEnabled = false;
        if (manualControlPanel != null) manualControlPanel.releaseAllInputs();
        else stopManualControl();
        dashboardVisible = false;
        worldViewGeneration++;
        logRefresh.removeCallbacks(pollWorld);
        logRefresh.removeCallbacks(updateLogs);
        logRefresh.removeCallbacks(refreshSecondarySessionControls);
        super.onPause();
    }

    @Override protected void onDestroy() {
        // stopManualControl queues a neutral input on the single session
        // executor. Drain that safety release instead of cancelling it with
        // shutdownNow while the activity is being destroyed.
        manualControlsEnabled = false;
        if (manualControlPanel != null) manualControlPanel.releaseAllInputs();
        else stopManualControl();
        manualControlHandler.removeCallbacksAndMessages(null);
        worldReader.shutdown();
        super.onDestroy();
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String requestedTab = intent.getStringExtra("open_tab");
        if ("World".equals(requestedTab) || "Manual".equals(requestedTab) || "Xbox".equals(requestedTab) || "Logs".equals(requestedTab)) show(requestedTab);
        showSignInReturnStatus(intent);
    }

    private void showNemotronApiKeyDialog() {
        EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setInputType(android.text.InputType.TYPE_CLASS_TEXT |
                android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD);
        input.setTextColor(INK);
        input.setHintTextColor(MUTED);
        input.setHint("NVIDIA API key");
        input.setAutofillHints((String[]) null);
        new android.app.AlertDialog.Builder(this)
                .setTitle("Configure NVIDIA Nemotron")
                .setMessage("Paste the NVIDIA Build API key. MinePilot stores it encrypted using Android Keystore and streams it only to the local Bedrock runtime. It is never placed in device-session.json or logged. NVIDIA trial services may record prompts and outputs; do not send private or confidential data.")
                .setView(input)
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Save securely", (dialog, which) -> {
                    try {
                        NvidiaApiKeyStore.save(this, input.getText().toString());
                        input.setText("");
                        show("Settings");
                        showStatus("NVIDIA API key encrypted and saved. Rejoin the Bedrock world to pass the updated key to its runtime.");
                    } catch (Exception failure) {
                        input.setText("");
                        showStatus("The NVIDIA key could not be stored securely. Check its length and device Keystore.");
                    }
                }).show();
    }

    private void showSignInReturnStatus(Intent intent) {
        if (intent == null || !intent.hasExtra("sign_in_saved")) return;
        String result = intent.getStringExtra("sign_in_message");
        if (result != null && !result.isEmpty()) {
            showStatus(result);
        } else if (intent.getBooleanExtra("sign_in_saved", false)) {
            showStatus("Xbox account saved. MinePilot returned from Microsoft sign-in.");
        } else {
            showStatus("Microsoft sign-in ended without an Xbox account. Review the sign-in result and try again.");
        }
    }

    private void openBotFlow(String host, boolean switchAccount) {
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            pendingAuthHost = host;
            pendingAuthSwitch = switchAccount;
            pendingBotFlow = true;
            showStatus("Allow notifications so MinePilot can alert you when sign-in is complete.");
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATION_REQUEST);
            return;
        }
        launchBotFlow(host, switchAccount);
    }

    private void launchBotFlow(String host, boolean switchAccount) {
        launchBotFlow(host, switchAccount, false);
    }

    private void launchBotFlow(String host, boolean switchAccount, boolean friends) {
        Intent runtime = new Intent().setClassName(this, "ai.minepilot.app.XboxAuthProbeActivity");
        if (host != null) runtime.putExtra("host", host);
        if (friends) runtime.putExtra("friends", true);
        if (getPackageManager().resolveActivity(runtime, 0) == null) {
            showStatus("Install the ARM64 runtime-enabled APK to sign in and connect.");
            return;
        }
        if (switchAccount) runtime.putExtra("switch_account", true);
        runtime.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        try {
            startActivity(runtime);
        } catch (android.content.ActivityNotFoundException | SecurityException error) {
            showStatus("The Xbox sign-in runtime is unavailable in this build.");
        }
    }
    private void showXboxFriends() {
        button("Refresh friends", () -> launchBotFlow(null, false, true));
        button("Send or accept requests on Xbox", () -> {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, android.net.Uri.parse("https://play.xbox.com/")));
            } catch (android.content.ActivityNotFoundException unavailable) {
                showStatus("Open the Xbox app to manage friend requests.");
            }
        });
        org.json.JSONObject snapshot = XboxSignInReceiver.latestFriends(this);
        if (snapshot == null) return;
        org.json.JSONArray friends = snapshot.optJSONArray("friends");
        if (friends == null) return;
        long updated = snapshot.optLong("updatedAt");
        label((friends.length() == 0 ? "No Xbox friends found" : friends.length() + " Xbox friends")
                + (snapshot.optBoolean("truncated") ? " (partial list)" : "")
                + " · Updated " + java.text.DateFormat.getDateTimeInstance(
                        java.text.DateFormat.SHORT, java.text.DateFormat.SHORT).format(new java.util.Date(updated)), 14);
        for (int i = 0; i < friends.length(); i++) {
            org.json.JSONObject friend = friends.optJSONObject(i);
            if (friend == null) continue;
            String xuid = friend.optString("xuid");
            if (!xuid.matches("[0-9]{1,20}")) continue;
            String gamertag = friend.optString("gamertag");
            String name = gamertag.isEmpty() ? "Xbox player " + xuid : gamertag;
            String presence = friend.optString("state");
            String state = switch (presence) {
                case "Online", "Offline", "Away" -> presence;
                default -> "Status unavailable";
            };
            boolean playing = friend.optBoolean("minecraft");
            LinearLayout card = card();
            card.addView(text(name, 18, INK, true));
            card.addView(text(playing ? state + " · Playing Minecraft" : state, 13, playing ? GRASS : MUTED, false));
            if (playing) {
                Button join = actionButton("Check and join", false, () -> openBotFlow(xuid, false));
                join.setContentDescription("Check and join " + name);
                LinearLayout.LayoutParams action = panelLayout(0);
                action.topMargin = dp(8);
                card.addView(join, action);
            }
            body.addView(card, panelLayout(8));
        }
    }

    private void show(String tab) {
        manualControlsEnabled = false;
        if (manualControlPanel != null) manualControlPanel.releaseAllInputs();
        else stopManualControl();
        manualControlPanel = null;
        logRefresh.removeCallbacks(updateLogs);
        logRefresh.removeCallbacks(pollWorld);
        worldViewGeneration++;
        if (xuidInput != null) xuidDraft = xuidInput.getText().toString();
        xuidInput = null;
        currentTab = tab;
        manualControlStatus = null;
        immediateRespawnButton = null;
        manualMovementReady = false;
        manualQueueNoticeShown = false;
        DashboardShell shell = new DashboardShell(this, tab, this::show);
        dashboardShell = shell;
        body = shell.content();
        status = shell.status();
        setContentView(shell);
        lifeAnalytics = null;
        healthMonitor = null;
        firstPersonView = null;
        tacticalRadar = null;

        boolean signedIn = BotAccount.saved(this);
        switch (tab) {
            case "Manual":
                showManualControlScreen(signedIn);
                break;
            case "Skills":
                showSkills();
                break;
            case "Logs":
                showRuntimeLogs(signedIn);
                break;
            case "Xbox":
                hero("MULTIPLAYER", "Xbox friends", "See who’s around and check for a world you can join.");
                if (signedIn) {
                    showManualJoin();
                    section("Friends list");
                    showXboxFriends();
                } else {
                    accountCard(false);
                    primaryButton("Sign in with Microsoft", () -> openBotFlow(null, false));
                }
                String signInResult = XboxSignInReceiver.latest(this);
                if (!signInResult.isEmpty()) label(signInResult, 14);
                break;
            case "Settings":
                section("Xbox account");
                accountCard(signedIn);
                if (signedIn) {
                    button("Switch Xbox account", () -> openBotFlow(null, true));
                    button("Disconnect account", () -> new android.app.AlertDialog.Builder(this)
                            .setTitle("Disconnect Xbox account?")
                            .setMessage("Your saved sign-in and friends list will be removed from this phone.")
                            .setNegativeButton("Cancel", null)
                            .setPositiveButton("Disconnect", (dialog, which) -> {
                                BotAccount.forget(this);
                                XboxSignInReceiver.clearFriends(this);
                                XboxSignInReceiver.record(this, "");
                                show("Settings");
                            }).show());
                } else {
                    primaryButton("Sign in with Microsoft", () -> openBotFlow(null, false));
                }
                section("NVIDIA Nemotron · Strategic AI");
                label(NvidiaApiKeyStore.configured(this)
                        ? "NVIDIA API key saved with Android Keystore encryption. It is passed to the Bedrock runtime through a private pipe."
                        : "No NVIDIA API key saved. Get an API key from NVIDIA Build, then save it here.", 13);
                button("Save or replace NVIDIA API key", this::showNemotronApiKeyDialog);
                if (NvidiaApiKeyStore.configured(this)) {
                    button("Remove NVIDIA API key", () -> new android.app.AlertDialog.Builder(this)
                            .setTitle("Remove NVIDIA API key?")
                            .setMessage("Nemotron strategic decisions will stop working until a key is saved again.")
                            .setNegativeButton("Cancel", null)
                            .setPositiveButton("Remove", (dialog, which) -> {
                                if (nemotronEnabled) {
                                    showStatus("Disable Nemotron in the world first, then remove the key. The active session keeps its in-memory key until it disconnects.");
                                    return;
                                }
                                NvidiaApiKeyStore.forget(this);
                                show("Settings");
                            }).show());
                }
                label("The NVIDIA-hosted free prototype endpoint is subject to NVIDIA trial terms, availability and quotas. Do not send personal, private or confidential data.", 12);
                section("Support");
                button("Connection diagnostics", () -> show("Diagnostics"));
                break;
            case "Diagnostics":
                section("Connection diagnostics");
                label("Android runtime: " + RuntimeProbe.inspect(this), 14);
                label("Native bridge: " + NativeBridge.diagnostic(), 14);
                button("Run Node and NetherNet self-test", () -> launchDiagnostic("ai.minepilot.app.NodeSmokeActivity"));
                button("Run local UDP test", () -> {
                    showStatus("Testing local UDP…");
                    int generation = ++udpDiagnosticGeneration;
                    new Thread(() -> {
                        String result = NativeBridge.raknetUdpLoopbackDiagnostic();
                        runOnUiThread(() -> {
                            if (!isFinishing() && !isDestroyed() && "Diagnostics".equals(currentTab)
                                    && generation == udpDiagnosticGeneration) showStatus(result);
                        });
                    }, "minepilot-udp-diagnostic").start();
                });
                break;
            default:
                showCommandCenter(signedIn);
        }
        scheduleSecondarySessionRefresh();
    }

    private boolean usesSecondarySessionControls() {
        return !"World".equals(currentTab) && !"Manual".equals(currentTab);
    }

    private void scheduleSecondarySessionRefresh() {
        logRefresh.removeCallbacks(refreshSecondarySessionControls);
        if (!dashboardVisible || !worldRuntimeAvailable || !usesSecondarySessionControls()) return;
        logRefresh.post(refreshSecondarySessionControls);
    }

    private void refreshSecondarySessionControls() {
        if (!dashboardVisible || !worldRuntimeAvailable || !usesSecondarySessionControls()
                || dashboardShell == null) return;
        final int generation = worldViewGeneration;
        try {
            worldReader.execute(() -> {
                Bundle current = worldRequest("status", null);
                runOnUiThread(() -> {
                    if (generation != worldViewGeneration || !dashboardVisible
                            || !usesSecondarySessionControls() || dashboardShell == null) return;
                    Bundle snapshot = current == null ? Bundle.EMPTY : current;
                    String phase = snapshot.getString("phase", "");
                    String sid = snapshot.getString("session_id", "");
                    // Clear stale identity too: a stopped/replaced session must hide STOP.
                    worldSessionId = sid;
                    boolean stopVisible = "spawned".equals(phase) && !sid.isEmpty();
                    dashboardShell.updateSessionControls(phase, stopVisible, this::emergencyStopAll);
                    logRefresh.postDelayed(refreshSecondarySessionControls, 1000);
                });
            });
        } catch (java.util.concurrent.RejectedExecutionException unavailable) {
            // Activity teardown owns the executor; do not spin while it is unavailable.
        }
    }

    private void emergencyStopAll() {
        // Release local touch state first. This queues manual_stop before the
        // broader runtime stop command on the single world executor.
        if (manualControlPanel != null) manualControlPanel.releaseAllInputs();
        else stopManualControl();

        final String session = worldSessionId;
        if (session.isEmpty()) {
            showStatus("Emergency STOP: no active world session. Local controls were released.");
            return;
        }

        Bundle extras = new Bundle();
        extras.putString("action", "stop_movement");
        extras.putBoolean("confirmed", false);
        final int generation = worldViewGeneration;
        showStatus("Emergency STOP requested. Waiting for the world runtime receipt…");
        try {
            worldReader.execute(() -> {
                Bundle receipt = worldRequest("gameplay", session, extras);
                boolean accepted = receipt != null && receipt.getBoolean("accepted", false);
                String reason = receipt == null
                        ? "no_receipt_from_world_session_provider"
                        : receipt.getString("reason", accepted ? "" : "runtime_rejected_stop");
                org.json.JSONObject event = new org.json.JSONObject();
                try {
                    event.put("action", "stop_movement")
                            .put("status", accepted ? "accepted" : "rejected")
                            .put("queueStage", receipt == null ? "" : receipt.getString("queue_stage", ""))
                            .put("reason", reason);
                } catch (org.json.JSONException ignored) {}
                RuntimeLog.record(this, accepted ? "emergency_stop_accepted" : "emergency_stop_rejected", event);
                runOnUiThread(() -> {
                    if (generation != worldViewGeneration || !dashboardVisible) return;
                    showStatus(accepted
                            ? "Emergency STOP accepted by the world runtime. Server-side movement cessation is still awaiting confirmation."
                            : "Emergency STOP was not accepted by the world runtime: " + reason.replace('_', ' '));
                });
            });
        } catch (java.util.concurrent.RejectedExecutionException unavailable) {
            showStatus("Emergency STOP could not be dispatched because the world executor is unavailable. Local controls were released.");
        }
    }

    private LinearLayout card() {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(15), dp(13), dp(15), dp(13));
        card.setBackground(MinePilotTheme.bevelSurface(
                this, MinePilotTheme.SURFACE_ELEVATED, MinePilotTheme.SURFACE,
                MinePilotTheme.BORDER_HIGHLIGHT, 15));
        return card;
    }

    private LinearLayout cardHeader(String title, String badgeText, int badgeColor) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        TextView label = text(title, 11, GRASS, true);
        label.setLetterSpacing(0.06f);
        row.addView(label, new LinearLayout.LayoutParams(0, -2, 1f));
        row.addView(MinePilotTheme.badge(this, badgeText, badgeColor));
        return row;
    }

    private void showManualControlScreen(boolean signedIn) {
        LinearLayout session = card();
        session.addView(cardHeader("CONTROL DECK · DIRECT INPUT", "MANUAL PRIORITY", GRASS));
        worldState = text("Checking world connection…", 20, INK, true);
        worldState.setPadding(0, dp(6), 0, dp(2));
        session.addView(worldState);
        worldDetail = text("Waiting for a Bedrock session", 13, MUTED, false);
        session.addView(worldDetail);
        manualControlStatus = text("Checking movement and connection readiness…", 12, MUTED, false);
        manualControlStatus.setPadding(0, dp(8), 0, 0);
        session.addView(manualControlStatus);
        addImmediateRespawnButton(session);
        body.addView(session, panelLayout(10));
        MinePilotTheme.animateEntrance(session, 0);

        if (!signedIn) {
            primaryButton("Sign in with Microsoft", () -> openBotFlow(null, false));
        } else if (worldSessionId.isEmpty()) {
            button("Find or join a friend's world", () -> show("Xbox"));
        }

        // Keep the 2.5D joystick, camera buttons and STOP directly under the user's thumb.
        addManualControlPanel();
        if (manualControlPanel != null) MinePilotTheme.animateEntrance(manualControlPanel, 1);

        LinearLayout spatialDeck = new LinearLayout(this);
        spatialDeck.setOrientation(LinearLayout.VERTICAL);
        spatialDeck.setVisibility(View.VISIBLE);

        LinearLayout povCard = card();
        povCard.addView(cardHeader("3D RECONSTRUCTED VOXEL VIEW", "PACKET DATA · NOT VIDEO", MinePilotTheme.CYAN));
        firstPersonView = new FirstPersonVoxelView(this);
        LinearLayout.LayoutParams fpParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(196));
        fpParams.topMargin = dp(8);
        povCard.addView(firstPersonView, fpParams);
        spatialDeck.addView(povCard, panelLayout(10));

        tacticalRadar = new TacticalIsometricView(this);
        spatialDeck.addView(tacticalRadar, panelLayout(10));

        Button spatialToggle = actionButton("Hide 3D & 2.5D live viewport", false, () -> {});
        spatialToggle.setOnClickListener(view -> {
            boolean visible = spatialDeck.getVisibility() != View.VISIBLE;
            spatialDeck.setVisibility(visible ? View.VISIBLE : View.GONE);
            spatialToggle.setText(visible ? "Hide 3D & 2.5D live viewport" : "Show 3D & 2.5D live viewport");
        });
        body.addView(spatialToggle, panelLayout(8));
        body.addView(spatialDeck);

        LinearLayout vitals = new LinearLayout(this);
        worldHealth = addVital(vitals, "Health", 8);
        worldHunger = addVital(vitals, "Hunger", 0);
        body.addView(vitals, panelLayout(10));

        LinearLayout healthCard = card();
        healthCard.addView(cardHeader("SYSTEM HEALTH · LIVE", "2D TELEMETRY", GRASS));
        healthMonitor = new HealthMonitorView(this);
        LinearLayout.LayoutParams hmParams = new LinearLayout.LayoutParams(-1, dp(252));
        hmParams.topMargin = dp(8);
        healthCard.addView(healthMonitor, hmParams);
        body.addView(healthCard, panelLayout(10));

        LinearLayout screenPerception = card();
        screenPerception.addView(cardHeader("SCREEN PERCEPTION · ON-DEVICE", "CONSENTED", MinePilotTheme.CYAN));
        TextView spDesc = text("Capture the Minecraft PE display with Android screen-sharing consent. Frames stay local; no screenshots are uploaded.", 12, MUTED, false);
        spDesc.setPadding(0, dp(6), 0, dp(8));
        screenPerception.addView(spDesc);
        Button openScreenView = actionButton("Open screen perception", true, () -> {
            try { startActivity(new Intent(this, ScreenPerceptionActivity.class)); }
            catch (SecurityException unavailable) { showStatus("Android screen capture is unavailable on this device."); }
        });
        screenPerception.addView(openScreenView, panelLayout(0));
        body.addView(screenPerception, panelLayout(10));

        refreshCommandCenter();
    }

    private void showCommandCenter(boolean signedIn) {
        int cardIdx = 0;
        hero("3D · 2.5D · 2D  BEDROCK", "Pilot Deck",
                signedIn ? "Observe, decide and verify · " + BotAccount.gamertag(this)
                        : "Connect an Xbox account to give your local AI a world to observe.");

        LinearLayout session = card();
        session.addView(cardHeader("WORLD SESSION", "LIVE BRIDGE", GRASS));
        worldState = text("Bot on standby", 22, INK, true);
        worldState.setPadding(0, dp(6), 0, dp(2));
        session.addView(worldState);
        worldDetail = text("No active connection", 13, MUTED, false);
        session.addView(worldDetail);
        addImmediateRespawnButton(session);
        body.addView(session, panelLayout(10));
        MinePilotTheme.animateEntrance(session, cardIdx++);

        LinearLayout vitals = new LinearLayout(this);
        worldHealth = addVital(vitals, "Health", 8);
        worldHunger = addVital(vitals, "Hunger", 0);
        body.addView(vitals, panelLayout(10));
        MinePilotTheme.animateEntrance(vitals, cardIdx++);

        stopWorld = actionButton("Disconnect bot", false, this::requestWorldStop);
        stopWorld.setTextColor(MinePilotTheme.DANGER);
        stopWorld.setVisibility(View.GONE);
        body.addView(stopWorld, panelLayout(9));
        joinFriend = actionButton(signedIn ? "Browse Xbox friends & join world" : "Sign in with Microsoft", true,
                () -> { if (signedIn) show("Xbox"); else openBotFlow(null, false); });
        body.addView(joinFriend, panelLayout(10));

        // 3D First-Person Voxel Viewport + 2.5D Isometric Tactical Radar
        LinearLayout povCard = card();
        povCard.addView(cardHeader("3D BOT VIEWPORT · VOXEL RECONSTRUCTION", "3D PACKET-ONLY", MinePilotTheme.CYAN));
        firstPersonView = new FirstPersonVoxelView(this);
        LinearLayout.LayoutParams fpParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(216));
        fpParams.topMargin = dp(8);
        povCard.addView(firstPersonView, fpParams);
        TextView povNote = text("Reconstructed strictly from decoded Bedrock block & entity packets; never a game stream.",
                11, MUTED, false);
        povNote.setPadding(0, dp(6), 0, 0);
        povCard.addView(povNote);
        body.addView(povCard, panelLayout(10));
        MinePilotTheme.animateEntrance(povCard, cardIdx++);

        tacticalRadar = new TacticalIsometricView(this);
        body.addView(tacticalRadar, panelLayout(10));
        MinePilotTheme.animateEntrance(tacticalRadar, cardIdx++);

        LinearLayout analytics = card();
        analytics.addView(cardHeader("2D RADAR & SURVIVAL ANALYTICS", "PACKET OBSERVED", GRASS));
        lifeAnalytics = new LifeAnalyticsView(this);
        LinearLayout.LayoutParams laParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(240));
        laParams.topMargin = dp(8);
        analytics.addView(lifeAnalytics, laParams);
        analytics.setVisibility(View.GONE);
        Button analyticsToggle = actionButton("Show 2D classic radar breakdown", false, () -> {});
        analyticsToggle.setOnClickListener(view -> {
            boolean visible = analytics.getVisibility() != View.VISIBLE;
            analytics.setVisibility(visible ? View.VISIBLE : View.GONE);
            analyticsToggle.setText(visible ? "Hide 2D classic radar breakdown" : "Show 2D classic radar breakdown");
        });
        body.addView(analyticsToggle, panelLayout(8));
        body.addView(analytics, panelLayout(10));

        LinearLayout healthCard = card();
        healthCard.addView(cardHeader("SYSTEM HEALTH · LIVE", "2D TELEMETRY", GRASS));
        healthMonitor = new HealthMonitorView(this);
        LinearLayout.LayoutParams hmParams = new LinearLayout.LayoutParams(-1, dp(252));
        hmParams.topMargin = dp(8);
        healthCard.addView(healthMonitor, hmParams);
        body.addView(healthCard, panelLayout(10));
        MinePilotTheme.animateEntrance(healthCard, cardIdx++);

        LinearLayout screenPerception = card();
        screenPerception.addView(cardHeader("SCREEN PERCEPTION · LOCAL VISION", "ON-DEVICE", MinePilotTheme.CYAN));
        TextView spCopy = text("Capture the Minecraft PE display with Android screen-sharing consent. Frames stay on this device; no screenshots are uploaded.", 12, MUTED, false);
        spCopy.setPadding(0, dp(6), 0, dp(8));
        screenPerception.addView(spCopy);
        Button openScreenView = actionButton("Open screen perception", true, () -> {
            try { startActivity(new Intent(this, ScreenPerceptionActivity.class)); }
            catch (SecurityException unavailable) { showStatus("Android screen capture is unavailable on this device."); }
        });
        screenPerception.addView(openScreenView, panelLayout(0));
        body.addView(screenPerception, panelLayout(10));
        MinePilotTheme.animateEntrance(screenPerception, cardIdx++);

        LinearLayout intelligencePanel = card();
        intelligencePanel.addView(cardHeader("AI BRAIN · STRATEGIC + LOCAL", "OPT-IN · GATED", MinePilotTheme.WARNING));
        brainStatus = text("Waiting for the bot's first world observations", 13, MUTED, false);
        brainStatus.setPadding(0, dp(9), 0, dp(4));
        intelligencePanel.addView(brainStatus);
        gameplayAgentState = text("Gameplay agent inactive", 12, MUTED, false);
        gameplayAgentState.setPadding(0, dp(7), 0, dp(1));
        intelligencePanel.addView(gameplayAgentState);
        nemotronStatusText = text(NvidiaApiKeyStore.configured(this)
                ? "Nemotron · configured but disabled"
                : "Nemotron · API key not configured", 12, MUTED, false);
        nemotronStatusText.setPadding(0, dp(10), 0, dp(3));
        intelligencePanel.addView(nemotronStatusText);
        nemotronModeButton = actionButton("Enable NVIDIA Nemotron strategic mode", false,
                () -> requestNemotronMode(!nemotronEnabled));
        nemotronModeButton.setVisibility(View.GONE);
        intelligencePanel.addView(nemotronModeButton, panelLayout(6));
        nemotronReviewButton = actionButton("Request one Nemotron strategic review", false,
                () -> requestGameplay("nemotron_review", true));
        nemotronReviewButton.setVisibility(View.GONE);
        intelligencePanel.addView(nemotronReviewButton, panelLayout(2));
        body.addView(intelligencePanel, panelLayout(10));
        MinePilotTheme.animateEntrance(intelligencePanel, cardIdx++);

        LinearLayout missionPanel = card();
        missionPanel.addView(cardHeader("BEDROCK MISSION COMMANDER", "CONFIRM REQUIRED", MinePilotTheme.WARNING));
        missionStatusText = text("Join a Bedrock world to inspect supported Guardian, Survival, Explorer and Builder missions.", 13, MUTED, false);
        missionStatusText.setPadding(0, dp(8), 0, dp(5));
        missionPanel.addView(missionStatusText);
        missionGuardianButton = actionButton("Start Guardian escort · select visible player", true,
                this::requestGuardianMission);
        missionGuardianButton.setVisibility(View.GONE);
        missionPanel.addView(missionGuardianButton, panelLayout(5));
        missionSurvivalButton = actionButton("Start bounded Survival patrol", true,
                () -> confirmMissionStart("survival_patrol", null));
        missionSurvivalButton.setVisibility(View.GONE);
        missionPanel.addView(missionSurvivalButton, panelLayout(5));
        missionExploreButton = actionButton("Start safe Explorer mission", true,
                () -> confirmMissionStart("safe_exploration", null));
        missionExploreButton.setVisibility(View.GONE);
        missionPanel.addView(missionExploreButton, panelLayout(5));
        missionBuilderPreviewButton = actionButton("Preview verified 3×3 Builder shelter", false,
                () -> requestMissionCommand("mission_preview", "builder_shelter_walls", null));
        missionBuilderPreviewButton.setVisibility(View.GONE);
        missionPanel.addView(missionBuilderPreviewButton, panelLayout(5));
        missionBuilderStartButton = actionButton("Build 14-block shelter walls", true,
                () -> confirmMissionStart("builder_shelter_walls", null));
        missionBuilderStartButton.setVisibility(View.GONE);
        missionPanel.addView(missionBuilderStartButton, panelLayout(5));
        missionStopButton = actionButton("Stop current mission", false,
                () -> requestMissionCommand("mission_stop", null, null));
        missionStopButton.setVisibility(View.GONE);
        missionPanel.addView(missionStopButton, panelLayout(5));
        missionPanel.addView(text("Guardian follows one exact visible player and retreats from recognized threats; it does not attack. Builder places 14 full blocks as a two-high perimeter with a two-block-high doorway and no roof. Every block needs fresh terrain plus server-confirmed block and inventory updates. Manual control always takes priority.", 11, MUTED, false));
        body.addView(missionPanel, panelLayout(10));
        MinePilotTheme.animateEntrance(missionPanel, cardIdx++);

        LinearLayout learningPanel = card();
        learningPanel.addView(cardHeader("VOYAGER + ODYSSEY LEARNING", "BOUNDED CURRICULUM", MinePilotTheme.CYAN));
        learningState = text("Join a Bedrock world to inspect the learning curriculum.", 13, MUTED, false);
        learningState.setPadding(0, dp(8), 0, dp(4));
        learningPanel.addView(learningState);
        learningStart = actionButton("Start recommended learning task", true, this::confirmLearningStart);
        learningStart.setVisibility(View.GONE);
        learningPanel.addView(learningStart, panelLayout(6));
        learningStop = actionButton("Stop learning task", false,
                () -> requestGameplay("learning_stop", false));
        learningStop.setVisibility(View.GONE);
        learningPanel.addView(learningStop, panelLayout(6));
        automaticModeButton = actionButton("Enable Automatic Mode", true, this::toggleAutomaticMode);
        automaticModeButton.setVisibility(View.GONE);
        learningPanel.addView(automaticModeButton, panelLayout(2));
        body.addView(learningPanel, panelLayout(10));
        MinePilotTheme.animateEntrance(learningPanel, cardIdx++);

        LinearLayout gameplay = card();
        gameplay.addView(cardHeader("GAMEPLAY TELEMETRY", "PACKET LOG", MinePilotTheme.CYAN));
        gameplayStatus = text("Waiting for a server-reported position", 13, MUTED, false);
        gameplayStatus.setPadding(0, dp(5), 0, dp(6));
        gameplayStatus.setMaxLines(14);
        gameplayStatus.setEllipsize(android.text.TextUtils.TruncateAt.END);
        gameplay.addView(gameplayStatus);
        telemetryExpand = actionButton("Show full diagnostics", false, () -> {
            telemetryExpanded = !telemetryExpanded;
            gameplayStatus.setMaxLines(telemetryExpanded ? Integer.MAX_VALUE : 14);
            gameplayStatus.setEllipsize(telemetryExpanded ? null : android.text.TextUtils.TruncateAt.END);
            telemetryExpand.setText(telemetryExpanded ? "Collapse diagnostics" : "Show full diagnostics");
        });
        gameplay.addView(telemetryExpand, panelLayout(2));
        body.addView(gameplay, panelLayout(10));

        // Group planning previews and experimental tools in an expandable drawer so the main Pilot Deck stays clean.
        LinearLayout previewDrawer = new LinearLayout(this);
        previewDrawer.setOrientation(LinearLayout.VERTICAL);
        previewDrawer.setVisibility(View.GONE);

        inspectWorld = actionButton("Inspect bot status", false, () -> requestGameplay("inspect", false));
        inspectWorld.setVisibility(View.GONE);
        previewDrawer.addView(inspectWorld, panelLayout(8));
        waitHere = actionButton("Stay here", false, () -> requestGameplay("stay", false));
        waitHere.setVisibility(View.GONE);
        previewDrawer.addView(waitHere, panelLayout(8));
        planFollow = actionButton("Follow player (experimental)", false, this::requestFollowPlan);
        planFollow.setVisibility(View.GONE);
        previewDrawer.addView(planFollow, panelLayout(8));
        markHome = actionButton("Mark current position as home", false, () -> requestGameplay("set_home", false));
        markHome.setVisibility(View.GONE);
        previewDrawer.addView(markHome, panelLayout(8));
        planReturn = actionButton("Plan return home", false, () -> requestGameplay("plan_return", false));
        planReturn.setVisibility(View.GONE);
        previewDrawer.addView(planReturn, panelLayout(8));
        planCollect = actionButton("Plan collection of observed item", false, this::requestCollectionPlan);
        planCollect.setVisibility(View.GONE);
        previewDrawer.addView(planCollect, panelLayout(8));
        inspectUpdatedBlocks = actionButton("Inspect recent block updates", false,
                () -> requestGameplay("inspect_block", false));
        inspectUpdatedBlocks.setVisibility(View.GONE);
        previewDrawer.addView(inspectUpdatedBlocks, panelLayout(8));
        planFood = actionButton("Plan food from observed inventory", false,
                () -> requestGameplay("plan_food", false));
        planFood.setVisibility(View.GONE);
        previewDrawer.addView(planFood, panelLayout(8));
        planShelter = actionButton("Plan 3×3 shelter (no placement)", false, this::requestShelterPlan);
        planShelter.setVisibility(View.GONE);
        previewDrawer.addView(planShelter, panelLayout(8));
        planPlanks = actionButton("Plan plank crafting (no crafting)", false, this::requestPlankCraftPlan);
        planPlanks.setVisibility(View.GONE);
        previewDrawer.addView(planPlanks, panelLayout(8));
        planFarm = actionButton("Preview farming workflow", false,
                () -> requestGameplay("plan_workflow", false, null, "farm_preview", 0));
        planFarm.setVisibility(View.GONE);
        previewDrawer.addView(planFarm, panelLayout(8));
        planStorage = actionButton("Preview storage workflow", false,
                () -> requestGameplay("plan_workflow", false, null, "storage_preview", 0));
        planStorage.setVisibility(View.GONE);
        previewDrawer.addView(planStorage, panelLayout(8));
        advisorMode = actionButton("Enable suggestions-only companion advisor", false,
                () -> requestGameplay("advisor_mode", false, null, "suggestions", 0));
        advisorMode.setVisibility(View.GONE);
        previewDrawer.addView(advisorMode, panelLayout(8));
        advisorReview = actionButton("Review companion's suggested next step", false,
                () -> requestGameplay("advisor_review", false));
        advisorReview.setVisibility(View.GONE);
        previewDrawer.addView(advisorReview, panelLayout(8));
        stopMovement = actionButton("Stop movement", false, () -> requestGameplay("stop_movement", false));
        stopMovement.setVisibility(View.GONE);
        previewDrawer.addView(stopMovement, panelLayout(8));
        autoFollow = actionButton("Start autonomous Follow/Return", false,
                this::showAutonomyConfirmation);
        autoFollow.setVisibility(View.GONE);
        previewDrawer.addView(autoFollow, panelLayout(8));
        autoStop = actionButton("Stop autonomous Follow", false,
                () -> requestGameplay("autonomy_stop", false));
        autoStop.setVisibility(View.GONE);
        previewDrawer.addView(autoStop, panelLayout(8));
        gameplayAgentStart = actionButton("Start Intelligent Gameplay (experimental)", true,
                this::chooseIntelligentGameplayGoal);
        gameplayAgentStart.setVisibility(View.GONE);
        previewDrawer.addView(gameplayAgentStart, panelLayout(8));
        gameplayAgentStop = actionButton("Stop Intelligent Gameplay", false,
                () -> requestGameplay("agent_stop", false));
        gameplayAgentStop.setVisibility(View.GONE);
        previewDrawer.addView(gameplayAgentStop, panelLayout(8));
        experimentalBreak = actionButton("Experimental break one observed block", false,
                this::showBlockBreakDialog);
        experimentalBreak.setVisibility(View.GONE);
        previewDrawer.addView(experimentalBreak, panelLayout(8));

        Button previewToggle = actionButton("Show planning previews & experimental tools", false, () -> {});
        previewToggle.setOnClickListener(view -> {
            boolean opening = previewDrawer.getVisibility() != View.VISIBLE;
            previewDrawer.setVisibility(opening ? View.VISIBLE : View.GONE);
            previewToggle.setText(opening
                    ? "Hide planning previews & experimental tools"
                    : "Show planning previews & experimental tools");
            if (opening && MinePilotTheme.animationsEnabled(this)) {
                previewDrawer.setAlpha(0f);
                previewDrawer.animate().alpha(1f).setDuration(200).start();
            }
        });
        body.addView(previewToggle, panelLayout(8));
        body.addView(previewDrawer);

        section("Latest activity");
        LinearLayout activity = card();
        lastEvent = text("", 14, INK, false);
        activity.addView(lastEvent);
        body.addView(activity, panelLayout(9));
        button("Open activity", () -> show("Logs"));
        refreshCommandCenter();
    }

    private void addImmediateRespawnButton(LinearLayout parent) {
        immediateRespawnButton = actionButton("Immediate Respawn", true,
                () -> requestGameplay("immediate_respawn", false));
        immediateRespawnButton.setVisibility(View.GONE);
        LinearLayout.LayoutParams params = panelLayout(0);
        params.topMargin = dp(10);
        parent.addView(immediateRespawnButton, params);
    }

    private TextView addVital(LinearLayout row, String title, int gap) {
        LinearLayout tile = card();
        tile.addView(text(title, 13, MUTED, true));
        TextView value = text("—", 23, INK, true);
        tile.addView(value);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, -1, 1);
        params.setMarginEnd(dp(gap));
        row.addView(tile, params);
        return value;
    }

    private void showSkills() {
        SkillsScreen.render(this, body, new SkillsScreen.WorkflowActions() {
            @Override public void onStartRequested(String skillId) {
                showSkillWorkflowConfirmation(skillId);
            }
            @Override public void onStopRequested() {
                requestGameplay("learning_stop", true, null, null, 0);
            }
            @Override public void onResourceGatherRequested(String skillId) {
                showResourceGatherDialog(skillId);
            }
        });
    }

    private boolean restoreActiveWorldSession() {
        if (!worldRuntimeAvailable) {
            worldSessionId = "";
            return false;
        }
        // The Skills tab can be reopened after the in-memory ID was cleared.
        // Re-read the provider's current authenticated session before dispatch.
        Bundle current = worldRequest("status", null);
        String session = current == null ? "" : current.getString("session_id", "");
        boolean active = current != null && "spawned".equals(current.getString("phase", ""))
                && !session.isEmpty();
        worldSessionId = active ? session : "";
        return active;
    }

    private void showResourceGatherDialog(String skillId) {
        if (!"wood_gathering".equals(skillId) && !"stone_gathering".equals(skillId)) return;
        if (!restoreActiveWorldSession()) {
            Toast.makeText(this, "Join your Bedrock world before gathering resources.", Toast.LENGTH_LONG).show();
            return;
        }
        android.widget.EditText coordinates = new android.widget.EditText(this);
        coordinates.setSingleLine(true);
        coordinates.setInputType(android.text.InputType.TYPE_CLASS_TEXT);
        coordinates.setHint("Block coordinates: x,y,z");
        String resource = "wood_gathering".equals(skillId) ? "wood" : "stone / cobblestone";
        String instructions = "Aim at a nearby block and enter its integer world coordinates (x,y,z). "
                + "MinePilot only breaks one verified block within reach. It requires a fresh inventory baseline "
                + "and reports collection only after a matching inventory increase. "
                + ("stone_gathering".equals(skillId)
                    ? "A pickaxe must already be selected and confirmed by the Bedrock server."
                    : "An axe is recommended; hand-mining is allowed.");
        new android.app.AlertDialog.Builder(this)
                .setTitle("Gather " + resource)
                .setMessage(instructions)
                .setView(coordinates)
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Confirm and mine one block", (dialog, which) -> {
                    String[] parts = coordinates.getText().toString().trim().split(",", -1);
                    if (parts.length != 3) {
                        Toast.makeText(this, "Enter coordinates as x,y,z.", Toast.LENGTH_LONG).show();
                        return;
                    }
                    try {
                        int x = Integer.parseInt(parts[0].trim());
                        int y = Integer.parseInt(parts[1].trim());
                        int z = Integer.parseInt(parts[2].trim());
                        if (Math.abs((long) x) > 30000000 || Math.abs((long) z) > 30000000 ||
                                y < -256 || y > 512) throw new NumberFormatException();
                        requestGameplay("native_skill_start", true, x + "," + y + "," + z,
                                null, 0, skillId);
                    } catch (NumberFormatException invalid) {
                        Toast.makeText(this, "Invalid block coordinates. Use integer x,y,z.", Toast.LENGTH_LONG).show();
                    }
                })
                .show();
    }

    private void showContainerTransferDialog() {
        if (!restoreActiveWorldSession()) {
            Toast.makeText(this, "Join your Bedrock world before transferring items.", Toast.LENGTH_LONG).show();
            return;
        }
        android.widget.EditText window = new android.widget.EditText(this);
        window.setSingleLine(true);
        window.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
        window.setHint("Server-open window ID (1–127)");
        android.widget.Spinner containerType = new android.widget.Spinner(this);
        String[] containerTypes = new String[]{"container", "barrel", "shulker",
                "furnace_ingredient", "furnace_fuel", "furnace_output"};
        containerType.setAdapter(new android.widget.ArrayAdapter<>(this,
                android.R.layout.simple_spinner_dropdown_item, containerTypes));
        android.widget.EditText containerSlot = new android.widget.EditText(this);
        containerSlot.setSingleLine(true);
        containerSlot.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
        containerSlot.setHint("Container slot (0–255)");
        android.widget.EditText playerSlot = new android.widget.EditText(this);
        playerSlot.setSingleLine(true);
        playerSlot.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
        playerSlot.setHint("Player inventory slot (0–35)");
        android.widget.EditText count = new android.widget.EditText(this);
        count.setSingleLine(true);
        count.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
        count.setText("1");
        count.setHint("Count (1–255)");
        android.widget.Spinner direction = new android.widget.Spinner(this);
        String[] directions = new String[]{"Container → Player", "Player → Container"};
        direction.setAdapter(new android.widget.ArrayAdapter<>(this,
                android.R.layout.simple_spinner_dropdown_item, directions));
        android.widget.LinearLayout panel = new android.widget.LinearLayout(this);
        panel.setOrientation(android.widget.LinearLayout.VERTICAL);
        int pad = Math.round(14 * getResources().getDisplayMetrics().density);
        panel.setPadding(pad, pad, pad, pad);
        panel.addView(window);
        panel.addView(containerType);
        panel.addView(containerSlot);
        panel.addView(playerSlot);
        panel.addView(count);
        panel.addView(direction);
        new android.app.AlertDialog.Builder(this)
                .setTitle("Transfer items")
                .setMessage("First open the chest or furnace from Skills and use the window ID shown in World Status. Transfers are allowed only through a server-open window and complete only after the server acknowledges the request and both source and destination slots update.")
                .setView(panel)
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Confirm transfer", (dialog, which) -> {
                    try {
                        int windowId = Integer.parseInt(window.getText().toString().trim());
                        int remoteSlot = Integer.parseInt(containerSlot.getText().toString().trim());
                        int inventorySlot = Integer.parseInt(playerSlot.getText().toString().trim());
                        int transferCount = Integer.parseInt(count.getText().toString().trim());
                        if (windowId < 1 || windowId > 127 || remoteSlot < 0 || remoteSlot > 255 ||
                                inventorySlot < 0 || inventorySlot > 35 || transferCount < 1 ||
                                transferCount > 255) throw new NumberFormatException();
                        String remoteContainer = containerTypes[containerType.getSelectedItemPosition()];
                        boolean toPlayer = direction.getSelectedItemPosition() == 0;
                        Bundle args = new Bundle();
                        args.putString("source_container", toPlayer ? remoteContainer : "hotbar_and_inventory");
                        args.putInt("source_window", toPlayer ? windowId : 0);
                        args.putInt("source_slot", toPlayer ? remoteSlot : inventorySlot);
                        args.putInt("destination_window", toPlayer ? 0 : windowId);
                        args.putString("destination_container", toPlayer ? "hotbar_and_inventory" : remoteContainer);
                        args.putInt("destination_slot", toPlayer ? inventorySlot : remoteSlot);
                        args.putInt("transfer_count", transferCount);
                        requestOdysseyPrimitive("transferItems", args);
                    } catch (NumberFormatException invalid) {
                        showStatus("Check window ID, slots and count. Use an open window and valid slot numbers.");
                    }
                })
                .show();
    }

    private void showOpenContainerDialog() {
        if (!restoreActiveWorldSession()) {
            Toast.makeText(this, "Join your Bedrock world before opening a container.", Toast.LENGTH_LONG).show();
            return;
        }
        android.widget.EditText coordinates = new android.widget.EditText(this);
        coordinates.setSingleLine(true);
        coordinates.setInputType(android.text.InputType.TYPE_CLASS_TEXT);
        coordinates.setHint("Container block coordinates: x,y,z");
        android.widget.Spinner face = new android.widget.Spinner(this);
        String[] faces = new String[]{"Down", "Up", "North", "South", "West", "East"};
        face.setAdapter(new android.widget.ArrayAdapter<>(this,
                android.R.layout.simple_spinner_dropdown_item, faces));
        face.setSelection(1);
        android.widget.LinearLayout panel = new android.widget.LinearLayout(this);
        panel.setOrientation(android.widget.LinearLayout.VERTICAL);
        int pad = Math.round(14 * getResources().getDisplayMetrics().density);
        panel.setPadding(pad, pad, pad, pad);
        panel.addView(coordinates);
        panel.addView(face);
        new android.app.AlertDialog.Builder(this)
                .setTitle("Open chest, barrel or furnace")
                .setMessage("Enter the coordinates of a nearby, already observed container block. MinePilot sends one Bedrock block-use transaction and waits for the server to open that exact container before allowing transfers.")
                .setView(panel)
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Open container", (dialog, which) -> {
                    String[] parts = coordinates.getText().toString().trim().split(",", -1);
                    if (parts.length != 3) {
                        showStatus("Enter coordinates as x,y,z.");
                        return;
                    }
                    try {
                        int x = Integer.parseInt(parts[0].trim());
                        int y = Integer.parseInt(parts[1].trim());
                        int z = Integer.parseInt(parts[2].trim());
                        if (Math.abs((long)x) > 30000000 || Math.abs((long)z) > 30000000 ||
                                y < -64 || y > 319) throw new NumberFormatException();
                        Bundle args = new Bundle();
                        args.putString("block_position", x + "," + y + "," + z);
                        args.putInt("face", face.getSelectedItemPosition());
                        requestOdysseyPrimitive("openContainer", args);
                    } catch (NumberFormatException invalid) {
                        showStatus("Coordinates are outside valid Bedrock build bounds.");
                    }
                })
                .show();
    }

    private void showSurvivalPlacementDialog() {
        if (!restoreActiveWorldSession()) {
            Toast.makeText(this, "Join your Bedrock world before placing blocks.", Toast.LENGTH_LONG).show();
            return;
        }
        android.widget.EditText support = new android.widget.EditText(this);
        support.setSingleLine(true);
        support.setInputType(android.text.InputType.TYPE_CLASS_TEXT);
        support.setHint("Support block coordinates: x,y,z");
        android.widget.Spinner face = new android.widget.Spinner(this);
        String[] faces = new String[]{"Down", "Up", "North", "South", "West", "East"};
        face.setAdapter(new android.widget.ArrayAdapter<>(this,
                android.R.layout.simple_spinner_dropdown_item, faces));
        face.setSelection(1);
        android.widget.LinearLayout panel = new android.widget.LinearLayout(this);
        panel.setOrientation(android.widget.LinearLayout.VERTICAL);
        int pad = Math.round(14 * getResources().getDisplayMetrics().density);
        panel.setPadding(pad, pad, pad, pad);
        panel.addView(support);
        panel.addView(face);
        new android.app.AlertDialog.Builder(this)
                .setTitle("Place one block in survival")
                .setMessage("Enter a nearby, already observed solid support block. The selected face determines the adjacent air cell. MinePilot will use your server-confirmed held block and stop unless the server confirms both the block change and inventory decrease.")
                .setView(panel)
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Place one block", (dialog, which) -> {
                    String[] parts = support.getText().toString().trim().split(",", -1);
                    if (parts.length != 3) {
                        showStatus("Enter coordinates as x,y,z.");
                        return;
                    }
                    try {
                        int x = Integer.parseInt(parts[0].trim());
                        int y = Integer.parseInt(parts[1].trim());
                        int z = Integer.parseInt(parts[2].trim());
                        if (Math.abs((long)x) > 30000000 || Math.abs((long)z) > 30000000 ||
                                y < -64 || y > 319) throw new NumberFormatException();
                        Bundle args = new Bundle();
                        args.putString("support_position", x + "," + y + "," + z);
                        args.putInt("face", face.getSelectedItemPosition());
                        requestOdysseyPrimitive("placeBlockSurvival", args);
                    } catch (NumberFormatException invalid) {
                        showStatus("Coordinates are outside valid Bedrock build bounds.");
                    }
                })
                .show();
    }

    private void showEatFoodDialog() {
        if (!restoreActiveWorldSession()) {
            Toast.makeText(this, "Join your Bedrock world before using food.", Toast.LENGTH_LONG).show();
            return;
        }
        android.widget.EditText slot = new android.widget.EditText(this);
        slot.setSingleLine(true);
        slot.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
        slot.setHint("Player inventory slot (0–35)");
        new android.app.AlertDialog.Builder(this)
                .setTitle("Eat one food item")
                .setMessage("Enter the inventory slot containing food. MinePilot checks the item against a safe food list, requires fresh server hunger below full, consumes exactly one, and verifies the inventory and hunger change.")
                .setView(slot)
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Eat one", (dialog, which) -> {
                    try {
                        int index = Integer.parseInt(slot.getText().toString().trim());
                        if (index < 0 || index > 35) throw new NumberFormatException();
                        Bundle args = new Bundle();
                        args.putString("source_container", "hotbar_and_inventory");
                        args.putInt("source_window", 0);
                        args.putInt("source_slot", index);
                        requestOdysseyPrimitive("consumeFood", args);
                    } catch (NumberFormatException invalid) {
                        showStatus("Enter a player inventory slot from 0 to 35.");
                    }
                })
                .show();
    }

    private void requestOdysseyPrimitive(String primitive, Bundle arguments) {
        String session = worldSessionId;
        if (session.isEmpty()) {
            showStatus("Join your Bedrock world before sending gameplay actions.");
            return;
        }
        Bundle extras = new Bundle();
        extras.putString("action", "odyssey_execute");
        extras.putString("primitive", primitive);
        extras.putBoolean("confirmed", true);
        if (arguments != null) extras.putAll(arguments);
        int generation = worldViewGeneration;
        worldReader.execute(() -> {
            org.json.JSONObject sent = new org.json.JSONObject();
            try {
                sent.put("action", "odyssey_execute").put("primitive", primitive)
                        .put("confirmed", true);
                if (arguments != null) {
                    for (String key : arguments.keySet()) {
                        Object value = arguments.get(key);
                        sent.put(key, value == null ? org.json.JSONObject.NULL : value);
                    }
                }
            } catch (org.json.JSONException ignored) {}
            RuntimeLog.record(this, "app_command_sent", sent);
            Bundle receipt = worldRequest("gameplay", session, extras);
            boolean accepted = receipt != null && receipt.getBoolean("accepted");
            org.json.JSONObject outcome = new org.json.JSONObject();
            try {
                outcome.put("action", "odyssey_execute").put("primitive", primitive)
                        .put("status", accepted ? "accepted" : "rejected")
                        .put("reason", receipt == null ? "no_receipt_from_world_session_provider"
                                : receipt.getString("reason", "unspecified"));
            } catch (org.json.JSONException ignored) {}
            RuntimeLog.record(this, accepted ? "app_command_accepted" : "app_command_rejected", outcome);
            runOnUiThread(() -> {
                if (generation != worldViewGeneration || !dashboardVisible) return;
                showStatus(accepted
                        ? "Bedrock action queued. Completion requires server-confirmed results."
                        : "Bedrock action could not be queued for this session.");
            });
        });
    }

    private void showSkillWorkflowConfirmation(String skillId) {
        if (worldSessionId.isEmpty() && !restoreActiveWorldSession()) {
            Toast.makeText(this, "Join your Bedrock world before starting a mission.", Toast.LENGTH_LONG).show();
            return;
        }
        if ("open_container".equals(skillId)) {
            showOpenContainerDialog();
            return;
        }
        if ("transfer_container_items".equals(skillId)) {
            showContainerTransferDialog();
            return;
        }
        if ("survival_place_block".equals(skillId)) {
            showSurvivalPlacementDialog();
            return;
        }
        if ("eat_food".equals(skillId)) {
            showEatFoodDialog();
            return;
        }
        if (skillId.startsWith("odyssey_")) {
            if (!restoreActiveWorldSession()) {
                Toast.makeText(this, "Join your Bedrock world before previewing skills.", Toast.LENGTH_LONG).show();
                return;
            }
            String displayName = skillId.substring("odyssey_".length()).replace('_', ' ');
            android.app.AlertDialog.Builder skillDialog = new android.app.AlertDialog.Builder(this)
                    .setTitle("Bedrock skill · " + displayName)
                    .setNegativeButton("Cancel", null);
            boolean craftingSkill = skillId.startsWith("odyssey_craft_") ||
                    skillId.startsWith("odyssey_make_");
            if (craftingSkill) {
                skillDialog.setMessage("Run this as a dependency-aware Bedrock workflow. MinePilot checks the prerequisite graph, fresh authoritative inventory and exact server recipes, then executes supported dependencies in order. It may gather nearby wood in bounded steps, with up to four nearby wood-gather operations total per workflow, and craft intermediate items; every world change and inventory result must be verified. For a wooden pickaxe, MinePilot can move a crafted table into an empty hotbar slot, select it after server equipment confirmation, find a fresh solid-support/air cell, place it, and open it. It advances to the 3×3 recipe only after the server confirms the placement, inventory decrement and nearby crafting-table window. If terrain, inventory, reach or server confirmation is missing, it stops with a blocker. Specialist-station and other non-implemented actions remain blocked.")
                        .setNeutralButton("Preview", (dialog, which) ->
                                requestGameplay("native_skill_start", true, null, null, 0, skillId))
                        .setPositiveButton("Run verified workflow", (dialog, which) ->
                                requestGameplay("native_skill_start", true, null, null, 0, skillId, true));
            } else {
                skillDialog.setMessage("MinePilot will resolve this skill's dependency graph and current Bedrock prerequisites. Run may gather resources, craft supported intermediates and execute verified dependencies in order. Actions without a native Bedrock executor, server recipe or required station remain blocked; Preview is read-only.")
                        .setNeutralButton("Preview", (dialog, which) ->
                                requestGameplay("native_skill_start", true, null, null, 0, skillId))
                        .setPositiveButton("Run dependency workflow", (dialog, which) ->
                                requestGameplay("native_skill_start", true, null, null, 0, skillId, true));
            }
            skillDialog.show();
            return;
        }
        String title;
        String details;
        switch (skillId) {
            case "guardian_companion":
                title = "Guardian companion mission";
                details = "Runs the existing safety patrol, then escorts your already-selected player and returns to your marked home. Select the player and mark a home in this same dimension first. The mission stops if any stage is not server-verified.";
                break;
            case "scout_and_return":
                title = "Safe scout and return";
                details = "Explores only verified safe terrain within the existing movement budget, then returns to your marked home in the same dimension. Mark a home first. Unknown terrain remains blocked.";
                break;
            case "collect_and_return":
                title = "Retrieve resource and return";
                details = "Approaches only a previously selected, server-observed item drop. It must verify the inventory increase before starting the marked-home return. Select the drop and mark a home first.";
                break;
            case "escort_and_return":
                title = "Player escort and return";
                details = "Follows your already-selected visible player using bounded navigation, then returns to your marked home. Select the player and mark a home in this dimension first.";
                break;
            default:
                Toast.makeText(this, "Unknown Bedrock mission.", Toast.LENGTH_SHORT).show();
                return;
        }
        new android.app.AlertDialog.Builder(this)
                .setTitle(title)
                .setMessage(details + "\n\nOnly one gameplay task controls movement at a time. Manual movement keeps priority. A failed, interrupted or newly blocked stage stops the mission.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Start mission", (dialog, which) ->
                        requestGameplay("native_skill_start", true, null, null, 0, skillId))
                .show();
    }



    private Bundle worldRequest(String method, String sessionId) {
        return worldRequest(method, sessionId, null);
    }

    private Bundle worldRequest(String method, String sessionId, Bundle extras) {
        try {
            return getContentResolver().call(Uri.parse("content://" + getPackageName() + ".world-session"),
                    method, sessionId, extras);
        } catch (IllegalArgumentException | IllegalStateException | SecurityException unavailable) {
            return null;
        }
    }

    private void refreshCommandCenter() {
        if (!dashboardVisible || (!"World".equals(currentTab) && !"Manual".equals(currentTab))) return;
        int generation = worldViewGeneration;
        worldReader.execute(() -> {
            Bundle current = worldRuntimeAvailable ? worldRequest("status", null) : null;
            var events = RuntimeLog.recent(this);
            String latest = events.isEmpty() ? "No session events yet" : RuntimeLog.describe(events.getLast());
            runOnUiThread(() -> {
                if (generation != worldViewGeneration || !dashboardVisible) return;
                Bundle snapshot = current == null ? Bundle.EMPTY : current;
                if ("Manual".equals(currentTab)) showManualControlStatus(snapshot);
                else showWorldStatus(snapshot);
                if (lastEvent != null) lastEvent.setText(latest);
                if (worldRuntimeAvailable) logRefresh.postDelayed(pollWorld, 1000);
            });
        });
    }

    private void showManualControlStatus(Bundle current) {
        String phase = current.getString("phase", "");
        String observedSession = current.getString("session_id", "");
        if (!observedSession.equals(lastManualRuntimeSession)) {
            lastManualRuntimeSession = observedSession;
            lastManualRuntimeFingerprint = "";
        }
        recordManualRuntimeObservation(current);
        worldSessionId = current.getString("session_id", "");
        boolean playing = "spawned".equals(phase);
        boolean dead = WorldSessionStatus.isDead(
                current.getString("life_state", ""), current.getString("assessment", ""));
        boolean connectedAndAlive = playing && !dead && !worldSessionId.isEmpty();
        if (immediateRespawnButton != null)
            immediateRespawnButton.setVisibility(dead ? View.VISIBLE : View.GONE);
        manualMovementReady = playing && current.getBoolean("movement_ready", false);
        // Keep touch input responsive while terrain is loading. The runtime still
        // enforces server-authority, collision and survival gates before moving.
        manualControlsEnabled = connectedAndAlive;
        if (manualControlPanel != null) manualControlPanel.setControlEnabled(connectedAndAlive);
        if (!connectedAndAlive) stopManualControl();
        if (manualMovementReady) manualQueueNoticeShown = false;

        if (worldState != null) {
            worldState.setText(dead ? "Bot is waiting to respawn" :
                    playing ? "In your friend's world" :
                    "connecting".equals(phase) ? "Connecting to world" : "Bot on standby");
            worldState.setTextColor(playing && !dead ? GRASS : INK);
        }
        if (worldDetail != null) {
            worldDetail.setText(playing
                    ? (dead ? "Death detected · automatic respawn recovery is active" :
                        "Connected · " + android.text.format.DateUtils.formatElapsedTime(current.getLong("seconds")) +
                        " · " + current.getLong("chunks") + " chunks")
                    : "connecting".equals(phase) ? "Waiting for the Minecraft session" : "No active connection");
        }
        if (worldHealth != null) worldHealth.setText(current.getString("health", "—"));
        if (worldHunger != null) worldHunger.setText(current.getString("hunger", "—"));
        if (healthMonitor != null) healthMonitor.update(current, worldRuntimeAvailable);
        if (firstPersonView != null) firstPersonView.update(current);
        if (tacticalRadar != null) tacticalRadar.update(current);
        if (dashboardShell != null) {
            dashboardShell.updateSessionControls(phase, playing && !worldSessionId.isEmpty(), this::emergencyStopAll);
        }

        if (manualControlStatus != null) {
            String capability = current.getString("movement_capability", "unavailable");
            String reason = current.getString("movement_last_reason", "");
            String terrainGate = current.getString("movement_terrain_gate", "");
            String inputState = current.getString("movement_input_state", "");
            String inputReason = current.getString("movement_input_reason", "");
            String message;
            if (!playing) {
                message = "Join a friend-hosted world to activate the controls.";
            } else if (dead) {
                message = "Controls pause while the bot is dead. MinePilot is handling respawn automatically.";
            } else if (manualMovementReady) {
                message = "Connected · movement physics and observed terrain are ready.";
            } else {
                message = "Connected · touch controls are active. Movement will start when server authority, physics and terrain are ready." +
                        "\nCurrent capability: " + capability.replace('_', ' ');
            }
            if (!manualMovementReady) {
                String gate = !terrainGate.isEmpty() ? terrainGate : reason;
                if (!gate.isEmpty()) message += "\nMovement gate: " + gate.replace('_', ' ');
                message += "\nTerrain: " + current.getInt("movement_decoded_sections", 0) +
                        " sections · " + current.getInt("movement_subchunk_response_successes", 0) +
                        " responses · " + current.getInt("movement_decode_errors", 0) + " decode errors";
                String unknown = current.getString("movement_unknown_reason", "");
                if (!unknown.isEmpty()) message += "\nUnknown block: " + unknown.replace('_', ' ');
            }
            if (current.getBoolean("movement_input_active", false) || !inputState.isEmpty()) {
                message += "\nRuntime manual input: " + (inputState.isEmpty() ? "unknown" : inputState.replace('_', ' '));
                if (!inputReason.isEmpty()) message += " · " + inputReason.replace('_', ' ');
            }
            String movementStatus = current.getString("movement_last_status", "");
            String movementReason = current.getString("movement_last_reason", "");
            if (!movementStatus.isEmpty()) {
                message += "\nMovement controller: " + movementStatus.replace('_', ' ');
                if (!movementReason.isEmpty()) message += " · " + movementReason.replace('_', ' ');
            }
            if (current.getBoolean("movement_unconfirmed", false)) {
                message += "\nServer evidence: awaiting an authoritative position change; input frames are not proof of movement.";
            } else if (!movementStatus.isEmpty()) {
                message += "\nServer evidence: no movement is currently pending confirmation; this alone does not prove the last input moved the player.";
            }
            String serverPosition = current.getString("position", "");
            if (!serverPosition.isEmpty()) message += "\nServer-observed position: " + serverPosition;
            String movementPresence = current.getString("movement_presence_state", "");
            if (!movementPresence.isEmpty()) {
                message += "\nMovement input queue: " + movementPresence.replace('_', ' ');
                if ("waiting".equals(movementPresence)) {
                    String presenceReason = current.getString("movement_presence_reason", "");
                    if (!presenceReason.isEmpty())
                        message += " · " + presenceReason.replace('_', ' ');
                    message += " (retrying)";
                }
            }
            String runtimeCapability = current.getString("runtime_capability_state", "");
            if (!runtimeCapability.isEmpty())
                message += "\nSystem capability assessment: " + runtimeCapability.replace('_', ' ');
            String[] missingCapabilities = current.getStringArray("runtime_capability_missing");
            if (missingCapabilities != null && missingCapabilities.length > 0)
                message += "\nNot ready for task execution: " + String.join(", ", missingCapabilities).replace('_', ' ');
            int queuedFrames = current.getInt("movement_frames", 0);
            if (queuedFrames > 0) {
                String inputFlags = current.getString("movement_last_input_flags", "");
                message += "\nInput frames sent by controller: " + queuedFrames;
                if (!inputFlags.isEmpty()) message += " · last flags: " + inputFlags.replace('_', ' ');
            }
            if (current.getBoolean("movement_stuck_suspected", false)) {
                String stuckReason = current.getString("movement_stuck_reason", "movement_input_without_server_progress");
                message += "\nPossible stuck state: " + stuckReason.replace('_', ' ') +
                        " · stop/reorient/repath suggested; no automatic movement issued.";
            }
            String awarenessState = current.getString("world_awareness_state", "");
            if (!awarenessState.isEmpty()) {
                message += "\nWorld awareness: " + awarenessState.replace('_', ' ') +
                        (current.getBoolean("world_awareness_fresh", false) ? " · fresh" : " · stale");
                long observationAgeMs = current.getLong("world_awareness_age_ms", -1);
                if (observationAgeMs >= 0)
                    message += " (" + (observationAgeMs / 1000) + "s ago)";
                message += "\nNearby: " + current.getInt("world_nearby_players", 0) + " players · " +
                        current.getInt("world_nearby_hostiles", 0) + " hostile · " +
                        current.getInt("world_nearby_passive", 0) + " passive · " +
                        current.getInt("world_nearby_drops", 0) + " drops";
                message += "\nLocal terrain: " + current.getInt("world_terrain_walkable", 0) +
                        " walkable · " + current.getInt("world_terrain_hazard", 0) + " hazards · " +
                        current.getInt("world_terrain_unknown", 0) + " unknown cells";
                message += "\nThree-layer surroundings analysis (one shared snapshot):";
                for (String layerId : new String[]{"primary", "secondary", "tertiary"}) {
                    String prefix = "world_layer_" + layerId + "_";
                    String label = "primary".equals(layerId) ? "Primary · immediate safety" :
                            ("secondary".equals(layerId) ? "Secondary · tactical area" : "Tertiary · strategic area");
                    String layerState = current.getString(prefix + "state", "unavailable");
                    message += "\n" + label + " [" + layerState.replace('_', ' ') + "] · radius " +
                            current.getInt(prefix + "radius", 0) + " · coverage " +
                            Math.round(current.getFloat(prefix + "coverage", 0f) * 100f) + "%";
                    message += " · hazards " + current.getInt(prefix + "hazard", 0) +
                            " · blocked " + current.getInt(prefix + "blocked", 0) +
                            " · unknown " + current.getInt(prefix + "unknown", 0);
                    message += " · hostiles " + current.getInt(prefix + "hostiles", 0) +
                            " · players " + current.getInt(prefix + "players", 0);
                }
            }
            String lastStatus = current.getString("last_command_status", "");
            String lastReason = current.getString("last_command_reason", "");
            if ("rejected".equals(lastStatus) && !lastReason.isEmpty() && connectedAndAlive) {
                message += "\nLast command: " + lastReason.replace('_', ' ');
            }
            manualControlStatus.setText(message);
        }
    }

    private void recordManualRuntimeObservation(Bundle current) {
        String inputState = current.getString("movement_input_state", "");
        String inputReason = current.getString("movement_input_reason", "");
        String movementStatus = current.getString("movement_last_status", "");
        String movementReason = current.getString("movement_last_reason", "");
        String serverPosition = current.getString("position", "");
        String inputTick = current.getString("movement_last_input_tick", "");
        String inputFlags = current.getString("movement_last_input_flags", "");
        boolean unconfirmed = current.getBoolean("movement_unconfirmed", false);
        int frames = current.getInt("movement_frames", 0);
        int corrections = current.getInt("movement_corrections", 0);
        String fingerprint = inputState + "|" + inputReason + "|" + movementStatus + "|" +
                movementReason + "|" + serverPosition + "|" + inputFlags + "|" + unconfirmed;
        if (fingerprint.equals(lastManualRuntimeFingerprint)) return;
        lastManualRuntimeFingerprint = fingerprint;
        org.json.JSONObject details = new org.json.JSONObject();
        try {
            details.put("inputState", inputState).put("inputReason", inputReason)
                    .put("movementStatus", movementStatus).put("movementReason", movementReason)
                    .put("serverPosition", serverPosition).put("inputTick", inputTick)
                    .put("inputFlags", inputFlags).put("unconfirmed", unconfirmed)
                    .put("framesSent", frames).put("corrections", corrections);
        } catch (org.json.JSONException ignored) {}
        RuntimeLog.record(this, "manual_runtime_observed", details);
    }

    private void addManualControlPanel() {
        manualControlPanel = new ManualControlPanel(this, new ManualControlPanel.Listener() {
            @Override public void onVectorChanged(float strafe, float forward) {
                onManualJoystickVector(strafe, forward);
            }
            @Override public void onActionChanged(String mode, boolean pressed) {
                setManualAction(mode, pressed);
            }
            @Override public void onLookChanged(String mode, boolean pressed) {
                setManualLookAction(mode, pressed);
            }
            @Override public void onStop() { stopManualControl(); }
            @Override public void onEmergencyStop() { emergencyStopAll(); }
            @Override public void onUnavailable() {
                showStatus("Movement is unavailable until the world and collision data are ready.");
            }
        });
        manualControlPanel.setControlEnabled(manualControlsEnabled);
        body.addView(manualControlPanel, panelLayout(10));
    }





    private void onManualJoystickVector(float strafe, float forward) {
        manualJoystickX = Math.max(-1f, Math.min(1f, strafe));
        manualJoystickY = Math.max(-1f, Math.min(1f, forward));
        boolean moving = Math.hypot(manualJoystickX, manualJoystickY) >= 0.12;
        if (!manualControlsEnabled || worldSessionId.isEmpty()) {
            stopManualControl();
            if (moving) showStatus("Movement is unavailable until the world and collision data are ready.");
            return;
        }
        if (!moving && !manualJump && !manualSprint && !manualSneak && manualLookMode.isEmpty()) {
            if (!activeManualMode.isEmpty()) stopManualControl();
            return;
        }
        String nextMode = manualLookMode.isEmpty() ? "vector" : manualLookMode;
        boolean startPulse = !nextMode.equals(activeManualMode);
        boolean vectorChanged = ManualMovementInput.hasMeaningfulVectorChange(
                manualJoystickX, manualJoystickY, lastManualSentX, lastManualSentY);
        activeManualMode = nextMode;
        // The mode remains "vector" while the player drags in a new direction.
        // Dispatch changed axes immediately instead of waiting for the repeat pulse.
        if (startPulse || vectorChanged) {
            sendManualMotionPulse(nextMode);
            manualControlHandler.removeCallbacks(repeatManualControl);
            manualControlHandler.postDelayed(repeatManualControl, 450);
        }
    }

    private void setManualLookAction(String mode, boolean pressed) {
        if (!manualControlsEnabled || worldSessionId.isEmpty()) {
            stopManualControl();
            return;
        }
        if (pressed) {
            manualLookMode = mode;
            activeManualMode = mode;
            sendManualMotionPulse(mode);
            manualControlHandler.removeCallbacks(repeatManualControl);
            manualControlHandler.postDelayed(repeatManualControl, 450);
            return;
        }
        if (!mode.equals(manualLookMode)) return;
        manualLookMode = "";
        if (Math.hypot(manualJoystickX, manualJoystickY) >= 0.12 ||
                manualJump || manualSprint || manualSneak) {
            activeManualMode = "vector";
            sendManualMotionPulse("vector");
        } else {
            stopManualControl();
        }
    }

    private void setManualAction(String mode, boolean pressed) {
        if (!manualControlsEnabled || worldSessionId.isEmpty()) {
            stopManualControl();
            return;
        }
        switch (mode) {
            case "jump" -> manualJump = pressed;
            case "sprint" -> manualSprint = pressed;
            case "sneak" -> manualSneak = pressed;
            default -> { return; }
        }
        boolean active = Math.hypot(manualJoystickX, manualJoystickY) >= 0.12 ||
                manualJump || manualSprint || manualSneak || !manualLookMode.isEmpty();
        if (!active) {
            stopManualControl();
            return;
        }
        activeManualMode = manualLookMode.isEmpty() ? "vector" : manualLookMode;
        sendManualMotionPulse(activeManualMode);
        manualControlHandler.removeCallbacks(repeatManualControl);
        manualControlHandler.postDelayed(repeatManualControl, 450);
    }



    private void sendManualMotionPulse(String mode) {
        String session = worldSessionId;
        if (session.isEmpty() || !manualControlsEnabled) return;
        int generation = manualControlGeneration;
        Bundle extras = new Bundle();
        extras.putString("action", "manual_move");
        extras.putBoolean("confirmed", true);
        boolean hasAnalog = Math.hypot(manualJoystickX, manualJoystickY) >= 0.12 ||
                manualJump || manualSprint || manualSneak;
        boolean lookControl = mode.startsWith("turn_") || mode.startsWith("look_");
        String effectiveMode = hasAnalog && !lookControl ? "vector" : mode;
        extras.putString("motion_mode", effectiveMode);
        extras.putFloat("motion_x", manualJoystickX);
        extras.putFloat("motion_y", manualJoystickY);
        extras.putBoolean("jump", manualJump);
        extras.putBoolean("sprint", manualSprint);
        extras.putBoolean("sneak", manualSneak);
        extras.putInt("motion_ticks", 8);
        lastManualSentX = manualJoystickX;
        lastManualSentY = manualJoystickY;

        ManualDispatch dispatch = new ManualDispatch(session, extras, generation, false);
        if (manualDispatchQueue.offerInput(dispatch)) {
            scheduleManualDispatchDrain();
        } else {
            org.json.JSONObject coalesced = new org.json.JSONObject();
            try {
                coalesced.put("mode", effectiveMode).put("motionX", manualJoystickX)
                        .put("motionY", manualJoystickY).put("jump", manualJump)
                        .put("sprint", manualSprint).put("sneak", manualSneak);
            } catch (org.json.JSONException ignored) {}
            RuntimeLog.record(this, "manual_input_coalesced", coalesced);
        }
    }

    private void sendManualRelease() {
        String session = worldSessionId;
        if (session.isEmpty()) {
            manualDispatchQueue.discardPendingInput();
            return;
        }
        Bundle extras = new Bundle();
        extras.putString("action", "manual_stop");
        ManualDispatch dispatch = new ManualDispatch(session, extras, manualControlGeneration, true);
        if (manualDispatchQueue.offerRelease(dispatch)) {
            scheduleManualDispatchDrain();
        } else {
            RuntimeLog.record(this, "manual_input_release_queued", new org.json.JSONObject());
        }
    }

    private void scheduleManualDispatchDrain() {
        try {
            worldReader.execute(this::drainManualDispatch);
        } catch (java.util.concurrent.RejectedExecutionException rejected) {
            if (worldReader.isShutdown()) {
                // onDestroy() shuts down the executor after queuing manual_stop.
                // Drain any already-accepted release inline on the current worker.
                drainManualDispatch();
            } else {
                manualDispatchQueue.clear();
                RuntimeLog.record(this, "manual_dispatch_rejected", new org.json.JSONObject());
            }
        }
    }

    private void drainManualDispatch() {
        ManualDispatch dispatch = manualDispatchQueue.takeNext();
        if (dispatch == null) return;
        try {
            if (dispatch.release) {
                Bundle receipt = worldRequest("gameplay", dispatch.session, dispatch.extras);
                boolean accepted = receipt != null && receipt.getBoolean("accepted", false);
                String queueStage = receipt == null ? "" : receipt.getString("queue_stage", "");
                boolean queued = ManualDispatchReceipt.isQueued(accepted, queueStage);
                org.json.JSONObject details = new org.json.JSONObject();
                try {
                    details.put("status", queued ? "queued_for_runtime" : "rejected")
                            .put("queueStage", queueStage)
                            .put("requestId", receipt == null ? "" : receipt.getString("request_id", ""))
                            .put("reason", receipt == null ? "no_receipt_from_world_session_provider"
                                    : receipt.getString("reason", queued ? "" : "runtime_queue_not_confirmed"));
                } catch (org.json.JSONException ignored) {}
                RuntimeLog.record(this, queued ? "manual_stop_queued" : "manual_stop_queue_rejected", details);
            } else if (dispatch.generation == manualControlGeneration &&
                    !activeManualMode.isEmpty() && manualControlsEnabled &&
                    dispatch.session.equals(worldSessionId)) {
                String mode = dispatch.extras.getString("motion_mode", "");
                org.json.JSONObject sent = new org.json.JSONObject();
                try {
                    sent.put("mode", mode).put("motionX", dispatch.extras.getFloat("motion_x"))
                            .put("motionY", dispatch.extras.getFloat("motion_y"))
                            .put("jump", dispatch.extras.getBoolean("jump"))
                            .put("sprint", dispatch.extras.getBoolean("sprint"))
                            .put("sneak", dispatch.extras.getBoolean("sneak"))
                            .put("ticks", dispatch.extras.getInt("motion_ticks"));
                } catch (org.json.JSONException ignored) {}
                RuntimeLog.record(this, "manual_input_submit_attempt", sent);
                Bundle receipt = worldRequest("gameplay", dispatch.session, dispatch.extras);
                boolean accepted = receipt != null && receipt.getBoolean("accepted", false);
                String queueStage = receipt == null ? "" : receipt.getString("queue_stage", "");
                boolean queued = ManualDispatchReceipt.isQueued(accepted, queueStage);
                org.json.JSONObject outcome = new org.json.JSONObject();
                try {
                    outcome.put("mode", mode).put("status", queued ? "queued_for_runtime" : "rejected")
                            .put("queueStage", queueStage)
                            .put("requestId", receipt == null ? "" : receipt.getString("request_id", ""))
                            .put("reason", receipt == null ? "no_receipt_from_world_session_provider"
                                    : receipt.getString("reason", queued ? "" : "runtime_queue_not_confirmed"));
                } catch (org.json.JSONException ignored) {}
                RuntimeLog.record(this, queued ? "manual_input_queued" : "manual_input_queue_rejected", outcome);
                if (!queued) {
                    runOnUiThread(() -> {
                        if (dispatch.generation == manualControlGeneration && !activeManualMode.isEmpty() &&
                                !manualQueueNoticeShown) {
                            manualQueueNoticeShown = true;
                            showStatus("MinePilot could not confirm that this input reached the runtime queue. No in-game movement is confirmed; keep holding only after checking the connection and diagnostics.");
                        }
                    });
                } else {
                    runOnUiThread(() -> {
                        if (dispatch.generation == manualControlGeneration) manualQueueNoticeShown = false;
                    });
                }
            }
        } catch (RuntimeException failure) {
            org.json.JSONObject details = new org.json.JSONObject();
            try { details.put("reason", "manual_dispatch_exception")
                    .put("error", failure.getClass().getSimpleName()); }
            catch (org.json.JSONException ignored) {}
            RuntimeLog.record(this, "manual_dispatch_failed", details);
        } finally {
            // Schedule at most one next dispatch. Repeated touch updates overwrite
            // the pending vector, and release always runs before any newer input.
            if (manualDispatchQueue.finishDispatch()) {
                if (worldReader.isShutdown()) {
                    drainManualDispatch();
                } else {
                    scheduleManualDispatchDrain();
                }
            }
        }
    }

    private void stopManualControl() {
        manualControlGeneration++;
        manualQueueNoticeShown = false;
        manualControlHandler.removeCallbacks(repeatManualControl);
        boolean wasMoving = !activeManualMode.isEmpty();
        activeManualMode = "";
        manualJoystickX = 0f;
        manualJoystickY = 0f;
        lastManualSentX = Float.NaN;
        lastManualSentY = Float.NaN;
        manualJump = false;
        manualSprint = false;
        manualSneak = false;
        manualLookMode = "";
        if (wasMoving) sendManualRelease();
    }

    private void showWorldStatus(Bundle current) {
        String phase = current.getString("phase", "");
        worldSessionId = current.getString("session_id", "");
        boolean playing = "spawned".equals(phase);
        boolean dead = WorldSessionStatus.isDead(
                current.getString("life_state", ""), current.getString("assessment", ""));
        boolean movementReady = playing && current.getBoolean("movement_ready", false);
        boolean connectedAndAlive = playing && !dead && !worldSessionId.isEmpty();
        if (immediateRespawnButton != null)
            immediateRespawnButton.setVisibility(dead ? View.VISIBLE : View.GONE);
        manualMovementReady = movementReady;
        manualControlsEnabled = connectedAndAlive;
        if (manualControlPanel != null) manualControlPanel.setControlEnabled(connectedAndAlive);
        if (!connectedAndAlive) stopManualControl();
        boolean canStop = (playing || "connecting".equals(phase)) && !worldSessionId.isEmpty();
        if (dashboardShell != null) {
            dashboardShell.updateSessionControls(phase, playing && !worldSessionId.isEmpty(), this::emergencyStopAll);
        }
        String assessment = switch (current.getString("assessment", "")) {
            case "dead" -> "Bot is down";
            case "recover_health" -> "Health is low";
            case "needs_food" -> "Food is needed";
            case "ready" -> "Vitals stable";
            default -> "Waiting for vitals";
        };
        worldState.setText(switch (phase) {
            case "spawned" -> "In your friend’s world";
            case "connecting" -> "Connecting to world";
            case "stopping" -> "Disconnecting";
            default -> "Bot on standby";
        });
        worldState.setTextColor(playing ? GRASS : INK);
        worldDetail.setText(playing
                ? assessment + " · " + android.text.format.DateUtils.formatElapsedTime(current.getLong("seconds"))
                        + " connected · " + current.getLong("chunks") + " chunks"
                : switch (phase) {
                    case "connecting" -> "Waiting for the Minecraft session";
                    case "stopping" -> "Finishing the world session";
                    default -> "No active connection";
                });
        worldHealth.setText(current.getString("health", "—"));
        worldHunger.setText(current.getString("hunger", "—"));
        if (healthMonitor != null) healthMonitor.update(current, worldRuntimeAvailable);
        if (lifeAnalytics != null) lifeAnalytics.update(current);
        if (firstPersonView != null) firstPersonView.update(current);
        if (tacticalRadar != null) tacticalRadar.update(current);
        if (nemotronStatusText != null) {
            nemotronEnabled = current.getBoolean("nemotron_enabled", false);
            boolean configured = current.getBoolean("nemotron_configured", false);
            String providerState = current.getString("nemotron_provider", "unconfigured");
            String state = current.getString("nemotron_state", "unconfigured");
            String reason = current.getString("nemotron_reason", "nvidia_key_not_configured");
            String intent = current.getString("nemotron_intent", "none");
            String execution = current.getString("nemotron_execution", "");
            nemotronStatusText.setText("NVIDIA Nemotron · " + (nemotronEnabled ? "enabled" : "disabled")
                    + " · " + state.replace('_', ' ')
                    + "\nProvider: " + providerState.replace('_', ' ')
                    + " · Requests this hour: " + current.getInt("nemotron_calls_hour") + "/12"
                    + "\nLast intent: " + intent.replace('_', ' ')
                    + (execution.isEmpty() ? "" : " · Executor: " + execution.replace('_', ' '))
                    + "\nStatus: " + reason.replace('_', ' ')
                    + (current.getString("nemotron_execution_reason", "").isEmpty() ? ""
                        : "\nExecution note: " + current.getString("nemotron_execution_reason").replace('_', ' '))
                    + "\nWorld awareness: " + current.getString("perception_awareness_status", "unavailable").replace('_', ' ')
                    + " · " + (current.getBoolean("perception_awareness_fresh", false) ? "fresh" : "stale/unavailable")
                    + "\nPrimary: " + current.getString("perception_primary_status", "unknown").replace('_', ' ')
                    + " (" + current.getInt("perception_primary_hazard") + " hazards, "
                    + current.getInt("perception_primary_unknown") + " unknown)"
                    + "\nSecondary: " + current.getString("perception_secondary_status", "unknown").replace('_', ' ')
                    + " · Tertiary: " + current.getString("perception_tertiary_status", "unknown").replace('_', ' ')
                    + "\nEntities: " + current.getInt("perception_players") + " players · "
                    + current.getInt("perception_hostiles") + " hostiles · "
                    + current.getInt("perception_drops") + " drops"
                    + "\nVoxel route: " + current.getString("terrain_route_status", "not planned").replace('_', ' ')
                    + " · " + current.getInt("terrain_route_length") + " waypoints");
            if (nemotronModeButton != null) {
                nemotronModeButton.setVisibility(playing ? View.VISIBLE : View.GONE);
                nemotronModeButton.setEnabled(playing && configured);
                nemotronModeButton.setText(configured
                        ? (nemotronEnabled ? "Disable NVIDIA Nemotron strategic mode" : "Enable NVIDIA Nemotron strategic mode")
                        : "Configure NVIDIA API key in Settings");
            }
            if (nemotronReviewButton != null) {
                nemotronReviewButton.setVisibility(playing && nemotronEnabled ? View.VISIBLE : View.GONE);
                nemotronReviewButton.setEnabled(playing && nemotronEnabled && !current.getBoolean("nemotron_in_flight", false));
            }
        }
        if (missionStatusText != null) {
            boolean missionActive = playing && current.getBoolean("mission_active", false);
            String missionId = current.getString("mission_id", "none");
            String missionState = current.getString("mission_status", missionActive ? "active" : "idle");
            String missionReason = current.getString("mission_reason", "no_active_mission");
            String owner = current.getString("mission_owner", "none");
            String builderState = current.getString("mission_builder_status", "idle");
            int builderCompleted = current.getInt("mission_builder_completed", 0);
            int builderTotal = current.getInt("mission_builder_total", 14);
            String previewId = current.getString("mission_preview_id", "");
            String previewState = current.getString("mission_preview_status", "");
            String previewReason = current.getString("mission_preview_reason", "");
            StringBuilder status = new StringBuilder();
            status.append(missionActive ? "MISSION ACTIVE · " : "MISSION · ")
                    .append(missionId.replace('_', ' '))
                    .append("\nState: ").append(missionState.replace('_', ' '))
                    .append(" · Owner: ").append(owner.replace('_', ' '))
                    .append("\nVerified steps: ").append(current.getInt("mission_verified_steps", 0))
                    .append(" · Server complete: ").append(current.getBoolean("mission_server_verified", false) ? "yes" : "not yet");
            if (!missionReason.isEmpty()) status.append("\nResult: ").append(missionReason.replace('_', ' '));
            if ("builder_shelter_walls".equals(missionId) || !"idle".equals(builderState)) {
                status.append("\nBuilder: ").append(builderState.replace('_', ' '))
                        .append(" · ").append(builderCompleted).append(" / ")
                        .append(builderTotal > 0 ? builderTotal : 14).append(" blocks server-confirmed");
                String builderReason = current.getString("mission_builder_reason", "");
                if (!builderReason.isEmpty()) status.append("\nBuilder detail: ").append(builderReason.replace('_', ' '));
            }
            if (!previewId.isEmpty()) {
                status.append("\nLatest preview: ").append(previewId.replace('_', ' '))
                        .append(" · ").append(previewState.replace('_', ' '));
                if (!previewReason.isEmpty()) status.append("\nPreview gate: ").append(previewReason.replace('_', ' '));
                String description = current.getString("mission_preview_description", "");
                if (!description.isEmpty()) status.append("\n").append(description);
            }
            if (!playing) status.append("\nJoin a world to unlock mission controls.");
            missionStatusText.setText(status.toString());
            if (missionGuardianButton != null) missionGuardianButton.setVisibility(playing ? View.VISIBLE : View.GONE);
            if (missionSurvivalButton != null) missionSurvivalButton.setVisibility(playing ? View.VISIBLE : View.GONE);
            if (missionExploreButton != null) missionExploreButton.setVisibility(playing ? View.VISIBLE : View.GONE);
            if (missionBuilderPreviewButton != null) missionBuilderPreviewButton.setVisibility(playing ? View.VISIBLE : View.GONE);
            if (missionBuilderStartButton != null) missionBuilderStartButton.setVisibility(playing ? View.VISIBLE : View.GONE);
            if (missionStopButton != null) {
                missionStopButton.setVisibility(missionActive ? View.VISIBLE : View.GONE);
                missionStopButton.setEnabled(missionActive);
            }
            boolean idleForMission = playing && !missionActive && !current.getBoolean("agent_active", false)
                    && !current.getBoolean("learning_active", false)
                    && !current.getBoolean("learning_autopilot_enabled", false);
            if (missionGuardianButton != null) missionGuardianButton.setEnabled(idleForMission);
            if (missionSurvivalButton != null) missionSurvivalButton.setEnabled(idleForMission);
            if (missionExploreButton != null) missionExploreButton.setEnabled(idleForMission);
            if (missionBuilderPreviewButton != null) missionBuilderPreviewButton.setEnabled(idleForMission);
            if (missionBuilderStartButton != null) missionBuilderStartButton.setEnabled(idleForMission);
        }
        if (gameplayAgentState != null) {
            boolean active = playing && current.getBoolean("agent_active", false);
            String phaseName=current.getString("agent_phase", "idle").replace('_',' ');
            gameplayAgentState.setText(active ? "GAMEPLAY ENGINE ACTIVE  ·  " + phaseName
                + "\nGoal: " + current.getString("agent_goal", "unknown").replace('_',' ')
                + "\nAttempted: " + current.getInt("agent_attempted")
                + " · Server-verified: " + current.getInt("agent_verified")
                + " · Failures: " + current.getInt("agent_failures")
                + "\nVerified drop pickups: " + current.getInt("agent_collected")
                + "\nStatus: " + current.getString("agent_reason", "waiting").replace('_',' ')
                : "Gameplay agent inactive · " + current.getString("agent_reason", "ready").replace('_',' '));
            if (playing && current.containsKey("gameplay_skill_ready")) {
                gameplayAgentState.append("\nCapabilities: "
                        + current.getInt("gameplay_skill_ready") + " available/experimental · "
                        + current.getInt("gameplay_skill_limited") + " limited · "
                        + current.getInt("gameplay_skill_unsupported") + " unsupported");
            }
        }
        learningNextTaskId = current.getString("learning_next_task_id", "");
        boolean learningActive = playing && current.getBoolean("learning_active", false);
        String odysseyWorkflowStatus = current.getString("odyssey_workflow_status", "");
        boolean odysseyWorkflowRunning = playing && "running".equals(odysseyWorkflowStatus);
        boolean odysseyWorkflowTerminal = playing &&
                ("completed".equals(odysseyWorkflowStatus) || "failed".equals(odysseyWorkflowStatus) ||
                 "cancelled".equals(odysseyWorkflowStatus) || "interrupted".equals(odysseyWorkflowStatus) ||
                 "blocked".equals(odysseyWorkflowStatus) || "rejected".equals(odysseyWorkflowStatus));
        automaticModeEnabled = playing && current.getBoolean("automatic_mode_enabled", false);
        if (learningState != null) {
            if (!playing) {
                learningState.setText("Connect to a Bedrock world to load reusable skills and curriculum.");
            } else if (odysseyWorkflowRunning) {
                learningState.setText("ODYSSEY WORKFLOW RUNNING · "
                        + current.getString("odyssey_workflow_skill", "crafting").replace('_', ' ')
                        + "\nStage: " + current.getString("odyssey_workflow_phase", "crafting").replace('_', ' ')
                        + "\nDependency steps: " + current.getInt("odyssey_workflow_step")
                        + " / " + current.getInt("odyssey_workflow_steps")
                        + "\nStatus: " + current.getString("odyssey_workflow_reason", "awaiting_server_confirmation")
                        .replace('_', ' '));
            } else if (odysseyWorkflowTerminal) {
                learningState.setText("ODYSSEY WORKFLOW · "
                        + odysseyWorkflowStatus.toUpperCase(java.util.Locale.ROOT)
                        + " · " + current.getString("odyssey_workflow_skill", "skill").replace('_', ' ')
                        + "\nResult: " + current.getString("odyssey_workflow_reason", odysseyWorkflowStatus)
                        .replace('_', ' '));
            } else if (automaticModeEnabled) {
                learningState.setText("AUTOMATIC MODE · "
                        + current.getString("automatic_mode_phase", "starting").replace('_', ' ').toUpperCase(java.util.Locale.ROOT)
                        + "\nStatus: " + current.getString("automatic_mode_reason", "arming").replace('_', ' ')
                        + "\nCycles completed: " + current.getInt("automatic_mode_cycles_completed")
                        + " · Server-verified steps: " + current.getInt("automatic_mode_verified_steps"));
            } else if (learningActive) {
                learningState.setText("RUNNING · " + current.getString("learning_active_title", "Learning task")
                        + "\nGoal: " + current.getString("learning_active_goal", "unknown").replace('_', ' ')
                        + " · Phase: " + current.getString("learning_active_phase", "starting").replace('_', ' ')
                        + "\nServer-verified steps: " + current.getInt("learning_active_verified")
                        + "\nStatus: " + current.getString("learning_active_reason", "running").replace('_', ' '));
            } else if (!learningNextTaskId.isEmpty()) {
                learningState.setText("Recommended next task · " + current.getString("learning_next_task_title", learningNextTaskId)
                        + "\nGoal: " + current.getString("learning_next_task_goal", "unknown").replace('_', ' ')
                        + "\nMastered skills: " + current.getInt("learning_learned")
                        + " · Verified navigation steps: " + current.getInt("learning_verified_total")
                        + "\nProposals awaiting review: " + current.getInt("learning_proposed"));
            } else {
                learningState.setText("No currently eligible learning task. Mastered skills: "
                        + current.getInt("learning_learned")
                        + " · Verified navigation steps: " + current.getInt("learning_verified_total")
                        + "\nLast result: " + current.getString("learning_last_outcome", "none")
                        .replace('_', ' ') + " · " + current.getString("learning_last_reason", "no recent run")
                        .replace('_', ' '));
            }
        }
        if (learningState != null && playing && !odysseyWorkflowRunning && !odysseyWorkflowTerminal) {
            if (automaticModeEnabled) {
                learningState.append("\nAutomatic mode owns the gameplay agent until stopped.");
                String lastReason = current.getString("automatic_mode_last_reason", "");
                if (!lastReason.isEmpty())
                    learningState.append("\nPrevious cycle: " + lastReason.replace('_', ' '));
            }
            learningState.append("\nODYSSEY library: " + current.getInt("odyssey_total")
                    + " skills · " + current.getInt("odyssey_ready") + " ready · "
                    + current.getInt("odyssey_partial") + " partial · "
                    + current.getInt("odyssey_manual") + " manual · "
                    + current.getInt("odyssey_blocked") + " blocked");
            if (current.containsKey("odyssey_executor_backed")) {
                learningState.append("\nExecution handlers: " + current.getInt("odyssey_executor_backed")
                        + " registered · " + current.getInt("odyssey_no_executor")
                        + " awaiting Bedrock executors");
            }
        }
        if (learningStart != null) learningStart.setVisibility(
                playing && !learningActive && !odysseyWorkflowRunning &&
                        !learningNextTaskId.isEmpty() ? View.VISIBLE : View.GONE);
        if (learningStop != null) {
            learningStop.setVisibility(learningActive || odysseyWorkflowRunning ? View.VISIBLE : View.GONE);
            learningStop.setText(odysseyWorkflowRunning && !learningActive
                    ? "Stop ODYSSEY workflow" : "Stop learning task");
        }
        if (automaticModeButton != null) {
            automaticModeButton.setVisibility(playing ? View.VISIBLE : View.GONE);
            automaticModeButton.setText(automaticModeEnabled
                    ? "Stop Automatic Mode" : "Enable Automatic Mode");
        }
        if (brainStatus != null) {
            if (!playing || !current.getBoolean("brain_available", false)) {
                brainStatus.setText("Awaiting authenticated world telemetry");
            } else {
                String priority = current.getString("brain_action", "observe").replace('_', ' ');
                String reason = current.getString("brain_reason", "awaiting_observation").replace('_', ' ');
                brainStatus.setText("Current decision: " + priority
                    + "\nWhy: " + reason
                    + " · Urgency: " + current.getInt("brain_priority") + "/100"
                    + "\nSelected goal: " + current.getString("brain_goal", "standby").replace('_', ' ')
                    + "\nVisited areas remembered: " + current.getInt("brain_memory_cells")
                    + " · Decisions: " + current.getInt("brain_decisions")
                    + "\nPosition: " + ("server_fresh".equals(current.getString("brain_position_mode", "stale"))
                        ? "server-confirmed"
                        : "idle_spawn_anchor".equals(current.getString("brain_position_mode", "stale"))
                            ? "idle spawn anchor · no movement confirmed"
                            : current.getBoolean("brain_position_usable", false)
                                ? "usable" : "stale · waiting for server position")
                    + " · Verified movement steps: " + current.getInt("brain_verified_steps")
                    + "\nMode: suggestions + emergency movement stop; no automatic combat or mining");
            }
        }
        String coordinates = current.getString("position", "");
        String movement = current.getString("movement", "unavailable");
        String effectiveMode = current.getString("effective_gamemode", "unknown");
        String movementAuthority = current.getString("movement_authority", "unknown");
        String movementAuthoritySource = current.getString("movement_authority_source", "unknown");
        String command = current.getString("last_command", "");
        String odysseyPreviewSkill = current.getString("last_odyssey_preview_skill", "");
        String odysseyPreviewStatus = current.getString("last_odyssey_preview_status", "");
        String odysseyPreviewBand = current.getString("last_odyssey_preview_band", "");
        String odysseyPreviewGaps = current.getString("last_odyssey_preview_gaps", "");
        String[] openContainerDescriptions = current.getStringArray("container_open_descriptions");
        String task = current.getString("gameplay_task", "");
        String taskState = current.getString("gameplay_task_state", "");
        String movementOwner = current.getString("movement_owner", "");
        boolean inventoryKnown = current.getBoolean("inventory_known", false);
        String visibleNames = current.getString("visible_player_names", "");
        String followState = current.getString("follow_state", "");
        String followGoal = current.getString("follow_goal", "");
        String followReason = current.getString("follow_reason", "");
        String followTarget = current.getString("follow_player", "");
        String followHeading = current.getString("follow_heading", "");
        String followDistance = current.getString("follow_distance", "");
        String resourceStatus = current.getString("resource_state", "");
        String resourceReason = current.getString("resource_reason", "");
        String nearbyResources = current.getString("resource_nearby_items", "");
        String resourceTarget = current.getString("resource_target_name", "");
        int resourceRequested = current.getInt("resource_requested", 0);
        int resourceObserved = current.getInt("resource_observed", 0);
        String resourceDistance = current.getString("resource_distance", "");
        String survivalLevel = current.getString("survival_level", "unknown");
        String survivalReason = current.getString("survival_reason", "");
        String survivalTask = current.getString("survival_task_status", "");
        String survivalFoods = current.getString("survival_foods", "");
        String survivalFoodPlan = current.getString("survival_food_plan", "");
        String buildKind = current.getString("build_kind", "none");
        String buildState = current.getString("build_state", "");
        String buildMaterial = current.getString("build_material", "");
        String buildReason = current.getString("build_reason", "");
        String workflowKind = current.getString("workflow_kind", "none");
        String workflowState = current.getString("workflow_state", "");
        String workflowNext = current.getString("workflow_next", "");
        String addonNavOwner = current.getString("addon_nav_owner", "none");
        String terrainStatus = current.getString("terrain_route_status", "");
        String terrainReason = current.getString("terrain_route_reason", "");
        boolean autonomyActive = current.getBoolean("autonomy_active", false);
        boolean gameplayAgentActive = current.getBoolean("agent_active",false);
        String addonNavState = current.getString("addon_nav_state", "idle");
        String addonNavReason = current.getString("addon_nav_reason", "");
        String advisorModeText = current.getString("advisor_mode", "off");
        String advisorAction = current.getString("advisor_action", "none");
        String advisorReason = current.getString("advisor_reason", "");
        String advisorState = current.getString("advisor_state", "");
        String betaStage = current.getString("beta_stage", "");
        String betaBlockers = current.getString("beta_blockers", "");
        String betaPlanReason = current.getString("beta_plan_reason", "");
        String inventory = inventoryKnown
                ? current.getInt("inventory_occupied") + "/" + current.getInt("inventory_slots") + " occupied slots"
                : "inventory not observed";
        gameplayStatus.setText(coordinates.isEmpty() ? "Awaiting server position and chunks"
                : "Position: " + coordinates + " · Nearby players: " + current.getInt("nearby_players")
                        + " · Corrections: " + current.getInt("corrections")
                        + "\nMovement: " + movement
                        + "\nServer game mode: " + effectiveMode
                        + " · Difficulty: " + (current.containsKey("world_difficulty")
                            ? String.valueOf(current.getInt("world_difficulty")) : "unknown")
                        + "\nMovement authority: " + movementAuthority + " (" + movementAuthoritySource + ")"
                        + "\nLoading handshake: "
                        + (current.getBoolean("spawn_loading_completed", false) ? "sent" : "not confirmed")
                        + " · Respawn acks: " + current.getInt("spawn_respawn_acks")
                        + " · Errors: " + current.getInt("spawn_handshake_errors")
                        + "\nInventory: " + inventory
                        + "\nPhysics movement: " + (movementReady ? "ready" : "waiting for server / terrain")
                        + " · Frames: " + current.getInt("movement_frames")
                        + " · Server corrections: " + current.getInt("movement_corrections")
                        + " · Correction pending: " + current.getBoolean("movement_unconfirmed", false)
                        + " (server sends corrections when prediction differs)"
                        + "\nCollision data: " + current.getInt("movement_physics_blocks") + " blocks / "
                        + current.getInt("movement_physics_states") + " states"
                        + " · Terrain: " + (current.getBoolean("movement_terrain_ready", false) ? "observed" : "incomplete")
                        + " · Queries: " + current.getInt("movement_terrain_queries")
                        + (current.getString("movement_last_reason", "").isEmpty() ? "" :
                            "\nMovement status: " + current.getString("movement_last_status", "unknown").replace('_', ' ')
                            + " · " + current.getString("movement_last_reason").replace('_', ' '))
                        + (current.getString("movement_unknown_position", "").isEmpty() ? "" :
                            "\nMissing collision cell: " + current.getString("movement_unknown_position")
                            + " · " + current.getString("movement_unknown_reason", "terrain unknown").replace('_', ' '))
                        + (betaStage.isEmpty() ? "" :
                            "\nGameplay beta: " + betaStage
                            + (current.getBoolean("beta_ready", false) ? " · ready" : " · not device-verified")
                            + (betaPlanReason.isEmpty() ? "" : "\nPlanning gate: " + betaPlanReason)
                            + (betaBlockers.isEmpty() ? "" : "\nMissing verification: " + betaBlockers))
                        + "\nDecoded sections: " + current.getInt("terrain_sections")
                        + " · Registry ready: " + current.getBoolean("terrain_registry_ready", false)
                        + " · Decode errors: " + current.getInt("terrain_decode_errors")
                        + "\nSubchunk requests: " + current.getInt("subchunk_requests_sent")
                        + " · Request errors: " + current.getInt("subchunk_request_errors")
                        + "\\nBlock ID mode: " + (current.getBoolean("block_network_ids_are_hashes", false)
                            ? "hashed (hash resolver needed)"
                            : current.getInt("server_custom_block_properties", 0) > 0
                                ? "numeric + custom IDs unknown" : "vanilla numeric")
                        + (terrainStatus.isEmpty() ? "" : "\nVerified route: " + terrainStatus
                            + " · " + terrainReason + " · " + current.getInt("terrain_route_length") + " cells")
                        + "\nAutonomous Follow: " + (autonomyActive ? "active" : "stopped")
                        + " · Attempted: " + current.getInt("autonomy_attempted")
                        + " · Server-confirmed: " + current.getInt("autonomy_verified")
                        + " · Prediction-only: " + current.getInt("autonomy_predicted_steps")
                        + (current.getString("autonomy_reason", "").isEmpty() ? ""
                            : "\nAutonomy reason: " + current.getString("autonomy_reason"))
                        + "\nBlock action: " + current.getString("block_break_status", "idle")
                        + " · Frames: " + current.getInt("block_break_frames")
                        + " · Server block changed: " + current.getBoolean("block_break_changed", false)
                        + (current.getString("block_break_reason", "").isEmpty() ? ""
                            : "\nBlock action note: " + current.getString("block_break_reason"))
                        + "\nResource gathering: " + current.getString("resource_gather_status", "idle")
                         + " · " + current.getString("resource_gather_type", "")
                         + " · " + current.getString("resource_gather_block", "")
                         + " · Block changed: " + current.getBoolean("resource_gather_block_changed", false)
                         + " · Inventory verified: " + current.getBoolean("resource_gather_inventory_verified", false)
                         + (current.getString("resource_gather_reason", "").isEmpty() ? ""
                             : "\nGather note: " + current.getString("resource_gather_reason"))
                         + "\nCrafting guide: " + current.getInt("crafting_guide_count")
                         + " recipes · Live server recipes: " + current.getInt("crafting_server_recipe_count")
                         + "\nNavigation owner: " + addonNavOwner + " · " + addonNavState
                        + (addonNavReason.isEmpty() ? "" : "\nNavigation note: " + addonNavReason)
                        + "\nCompanion advisor: " + advisorModeText
                        + ("off".equals(advisorModeText) ? "" :
                            "\nSuggested next step (not executed): " + advisorAction
                            + " · " + advisorReason + " · " + advisorState
                            + "\nPrivate session observations: " + current.getInt("advisor_journal_count"))
                        + ("none".equals(workflowKind) ? "" :
                            "\nWorkflow preview: " + workflowKind + " · " + workflowState
                            + "\nReview step: " + current.getInt("workflow_checkpoint")
                                + "/" + current.getInt("workflow_total")
                            + (workflowNext.isEmpty() ? "" : " · " + workflowNext))
                        + "\nObserved storage windows: " + current.getInt("workflow_containers")
                        + " · Farm-region updates: " + current.getInt("workflow_updates")
                        + ("none".equals(buildKind) ? "" :
                            "\nBuild/craft proposal: " + buildKind + " · " + buildState
                            + (buildMaterial.isEmpty() ? "" : "\nMaterial: " + buildMaterial)
                            + "\nRequired: " + current.getInt("build_required")
                            + (current.containsKey("build_onhand") ? " · Owned: " + current.getInt("build_onhand") : "")
                            + (current.containsKey("build_missing") ? " · Missing: " + current.getInt("build_missing") : "")
                            + (current.containsKey("build_logs_needed") ? "\nPossible logs needed (unverified recipe): "
                                + current.getInt("build_logs_needed") : "")
                            + "\nPlan details: " + buildReason
                            + " · Block updates near plan: " + current.getInt("build_observed_updates"))
                        + "\nSurvival observation: " + survivalLevel
                        + (survivalReason.isEmpty() ? "" : " · " + survivalReason)
                        + (survivalTask.isEmpty() ? "" : "\nTask safety: " + survivalTask)
                        + (survivalFoods.isEmpty() ? "" : "\nObserved food: " + survivalFoods)
                        + (survivalFoodPlan.isEmpty() ? "" : "\nFood plan (not used): " + survivalFoodPlan)
                        + "\nDrop actors: " + current.getInt("resource_drops")
                        + " · Recent block updates: " + current.getInt("resource_blocks")
                        + " · Registered item types: " + current.getInt("resource_items")
                        + (nearbyResources.isEmpty() ? "" : "\nObserved items: " + nearbyResources)
                        + (resourceStatus.isEmpty() || "idle".equals(resourceStatus) ? "" :
                            "\nResource plan: " + resourceStatus
                            + (resourceTarget.isEmpty() ? "" : " (" + resourceTarget + ")")
                            + " · " + resourceReason
                            + (resourceRequested <= 0 ? "" : "\nServer-observed count: "
                                + resourceObserved + "/" + resourceRequested)
                            + (resourceDistance.isEmpty() ? "" : " · Distance " + resourceDistance))
                        + (visibleNames.isEmpty() ? "" : "\nObserved players: " + visibleNames)
                        + (followGoal.isEmpty() ? "" : "\nNavigation plan: " + followGoal + " · " + followState
                            + (followTarget.isEmpty() ? "" : " (" + followTarget + ")")
                            + "\nPlan status: " + followReason
                            + (followDistance.isEmpty() ? "" : " · Distance " + followDistance)
                            + (followHeading.isEmpty() ? "" : " · Heading " + followHeading + "°"))
                        + (current.getBoolean("home_known", false) ? "\nHome: saved for this world session" : "")
                        + (current.containsKey("equipment_slot") ? "\nHeld slot: " + current.getInt("equipment_slot") : "")
                        + (task.isEmpty() ? "" : "\nTask: " + task + " · " + taskState)
                        + (movementOwner.isEmpty() ? "" : "\nMovement owner: " + movementOwner)
                        + (current.getBoolean("safety_hold", false) ? "\nSurvival hold: critical health" : "")
                        + (command.isEmpty() ? "" : "\nLast command: " + command
                            + " · Runtime: " + current.getString("last_command_execution_stage", "awaiting receipt").replace('_', ' ')
                            + " · Dispatch accepted: " + current.getBoolean("last_command_dispatch_accepted", false)
                            + (current.getString("last_command_server_confirmation", "").isEmpty() ? "" :
                                " · Server: " + current.getString("last_command_server_confirmation").replace('_', ' '))
                            + (current.getBoolean("last_command_postcondition_verified", false)
                                ? " · Postcondition: verified" : ""))
                        + (openContainerDescriptions == null || openContainerDescriptions.length == 0
                            ? "\nServer-open containers: none"
                            : "\nServer-open containers: " + String.join(" · ", openContainerDescriptions))
                        + (odysseyPreviewSkill.isEmpty() ? "" : "\nODYSSEY preview: "
                            + odysseyPreviewSkill.replace("odyssey_", "").replace('_', ' ')
                            + " · " + odysseyPreviewStatus.replace('_', ' ')
                            + " · " + odysseyPreviewBand.replace('_', ' ')
                            + (odysseyPreviewGaps.isEmpty() ? "" : "\nRemaining Bedrock gaps: " + odysseyPreviewGaps)));
        inspectWorld.setVisibility(playing ? View.VISIBLE : View.GONE);
        waitHere.setVisibility(playing ? View.VISIBLE : View.GONE);
        planFollow.setVisibility(playing ? View.VISIBLE : View.GONE);
        markHome.setVisibility(playing ? View.VISIBLE : View.GONE);
        planReturn.setVisibility(playing && current.getBoolean("home_known", false)
                ? View.VISIBLE : View.GONE);
        planCollect.setVisibility(playing ? View.VISIBLE : View.GONE);
        inspectUpdatedBlocks.setVisibility(playing ? View.VISIBLE : View.GONE);
        planFood.setVisibility(playing ? View.VISIBLE : View.GONE);
        planShelter.setVisibility(playing ? View.VISIBLE : View.GONE);
        planPlanks.setVisibility(playing ? View.VISIBLE : View.GONE);
        planFarm.setVisibility(playing ? View.VISIBLE : View.GONE);
        planStorage.setVisibility(playing ? View.VISIBLE : View.GONE);
        advisorMode.setVisibility(playing ? View.VISIBLE : View.GONE);
        advisorReview.setVisibility(playing && "suggestions".equals(advisorModeText)
                ? View.VISIBLE : View.GONE);
        advisorMode.setText("suggestions".equals(advisorModeText)
                ? "Disable companion suggestions" : "Enable companion suggestions (no actions)");
        advisorMode.setOnClickListener(view -> requestGameplay("advisor_mode", false,
                null, "suggestions".equals(advisorModeText) ? "off" : "suggestions", 0));
        stopMovement.setVisibility(playing ? View.VISIBLE : View.GONE);
        autoFollow.setVisibility(movementReady && !autonomyActive && !gameplayAgentActive
                ? View.VISIBLE : View.GONE);
        autoStop.setVisibility(playing && autonomyActive ? View.VISIBLE : View.GONE);
        gameplayAgentStart.setVisibility(movementReady &&
                current.getBoolean("terrain_registry_ready",false) &&
                !autonomyActive && !gameplayAgentActive ? View.VISIBLE : View.GONE);
        gameplayAgentStop.setVisibility(playing && gameplayAgentActive ? View.VISIBLE : View.GONE);
        experimentalBreak.setVisibility(movementReady &&
                current.getBoolean("terrain_registry_ready", false) && !autonomyActive && !gameplayAgentActive
                ? View.VISIBLE : View.GONE);
        stopWorld.setVisibility(canStop ? View.VISIBLE : View.GONE);
        stopWorld.setEnabled(canStop);
        joinFriend.setVisibility(playing || "connecting".equals(phase) || "stopping".equals(phase)
                ? View.GONE : View.VISIBLE);
    }

    private void requestFollowPlan() {
        EditText target = new EditText(this);
        target.setSingleLine(true);
        target.setHint("Exact observed gamertag");
        target.setTextColor(INK);
        target.setHintTextColor(MUTED);
        new android.app.AlertDialog.Builder(this)
                .setTitle("Follow player")
                .setMessage("Enter an exact observed gamertag. Follow is experimental: the bot will attempt short movement steps on verified terrain only, stopping if the host does not confirm progress.")
                .setView(target)
                .setNegativeButton("Cancel", null)
                .setNeutralButton("Plan only", (dialog, which) ->
                        requestGameplay("plan_follow", false, target.getText().toString().trim()))
                .setPositiveButton("Start Follow", (dialog, which) ->
                        requestGameplay("follow_player", true, target.getText().toString().trim()))
                .show();
    }

    private void showBlockBreakDialog() {
        EditText coordinate = new EditText(this);
        coordinate.setSingleLine(true);
        coordinate.setHint("x,y,z (observed block coordinates)");
        coordinate.setTextColor(INK);
        coordinate.setHintTextColor(MUTED);
        new android.app.AlertDialog.Builder(this)
                .setTitle("Experimental block break")
                .setMessage("Break one known solid block within 4.5 blocks. Only test in a private world with permission. This sends bounded Bedrock input; the host may reject it, and a block update is needed before the app reports a change.")
                .setView(coordinate)
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Attempt break", (dialog, which) ->
                        requestGameplay("experimental_break", true,
                                coordinate.getText().toString().trim()))
                .show();
    }
    private void chooseIntelligentGameplayGoal() {
        final String[] goals = {"Automatic AI movement: choose safe actions and explore",
                "Survive: explore and collect observed drops",
                "Explore verified terrain", "Follow a player",
                "Return to marked home", "Collect an observed item drop"};
        final String[] ids = {"auto","survive","explore","follow","return_home","gather"};
        new android.app.AlertDialog.Builder(this)
                .setTitle("Gameplay Intelligence")
                .setMessage("Automatic AI movement chooses safe local exploration, avoids recognized nearby hostiles, and may approach server-observed item drops. It will pause instead of guessing when terrain, health, hunger or server confirmation is insufficient. No automatic combat, eating, mining or building.")
                .setItems(goals, (dialog, which) -> {
                    String goal=ids[which];
                    if ("follow".equals(goal)) {
                        EditText target = new EditText(this);
                        target.setSingleLine(true);
                        target.setHint("Exact observed player gamertag");
                        target.setTextColor(INK);
                        target.setHintTextColor(MUTED);
                        new android.app.AlertDialog.Builder(this)
                            .setTitle("Intelligent Follow")
                            .setMessage("Follow will only use a player you explicitly select. The bot stops if movement cannot be confirmed.")
                            .setView(target)
                            .setNegativeButton("Cancel",null)
                            .setPositiveButton("Start", (d,b)->requestGameplayAgent(goal,
                                    target.getText().toString().trim()))
                            .show();
                    } else {
                        new android.app.AlertDialog.Builder(this)
                            .setTitle("Start " + goals[which])
                            .setMessage("Runs a bounded local action loop with actual Bedrock movement. If terrain or server confirmation is unavailable, it will not guess.")
                            .setNegativeButton("Cancel",null)
                            .setPositiveButton("Start", (d,b)->requestGameplayAgent(goal,null))
                            .show();
                    }
                }).show();
    }

    private void requestGameplayAgent(String goal,String playerName) {
        String session=worldSessionId;
        if(session.isEmpty())return;
        Bundle extras=new Bundle();
        extras.putString("action","agent_start");
        extras.putBoolean("confirmed",true);
        extras.putString("agent_goal",goal);
        if(playerName!=null)extras.putString("player_name",playerName);
        int generation=worldViewGeneration;
        worldReader.execute(()->{
            Bundle receipt=worldRequest("gameplay",session,extras);
            runOnUiThread(()->{
                if(generation!=worldViewGeneration||!dashboardVisible)return;
                showStatus(receipt!=null&&receipt.getBoolean("accepted")
                        ?"Gameplay start queued. Check AI Brain for actual acceptance."
                        :"Gameplay agent could not be queued. Check the current world session.");
            });
        });
    }

    private void showAutonomyConfirmation() {
        new android.app.AlertDialog.Builder(this)
                .setTitle("Autonomous Follow/Return")
                .setMessage("Use only in a safe private world. Follow mode continuously tracks the selected player, keeps about 3 blocks of distance, waits safely if the player is temporarily not visible, and resumes when fresh position data returns. Return-home remains a bounded task. Both use verified terrain and stop on safety, session or dimension failures. Manual movement cancels Follow and takes control.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Start autonomous goal", (dialog, which) ->
                        requestGameplay("autonomy_follow", true))
                .show();
    }

    private void requestCollectionPlan() {
        LinearLayout fields = new LinearLayout(this);
        fields.setOrientation(LinearLayout.VERTICAL);
        fields.setPadding(dp(16), dp(4), dp(16), dp(4));
        EditText item = new EditText(this);
        item.setSingleLine(true);
        item.setHint("minecraft:oak_log");
        item.setTextColor(INK);
        item.setHintTextColor(MUTED);
        fields.addView(item);
        EditText count = new EditText(this);
        count.setSingleLine(true);
        count.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
        count.setHint("Item count (1–64)");
        count.setTextColor(INK);
        count.setHintTextColor(MUTED);
        fields.addView(count);
        new android.app.AlertDialog.Builder(this)
                .setTitle("Plan resource collection")
                .setMessage("Use an item name from the observed item registry. This creates a target plan, not automatic mining or pickup.")
                .setView(fields)
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Plan only", (dialog, which) -> {
                    int requested;
                    try { requested = Integer.parseInt(count.getText().toString().trim()); }
                    catch (NumberFormatException invalid) {
                        showStatus("Enter a valid quantity from 1 to 64.");
                        return;
                    }
                    if (requested < 1 || requested > 64) {
                        showStatus("Quantity must be between 1 and 64.");
                        return;
                    }
                    requestGameplay("plan_collect", false, null,
                            item.getText().toString().trim(), requested);
                }).show();
    }

    private void requestShelterPlan() {
        EditText material = new EditText(this);
        material.setSingleLine(true);
        material.setText("minecraft:oak_planks");
        material.setHint("minecraft:oak_planks");
        material.setTextColor(INK);
        new android.app.AlertDialog.Builder(this)
                .setTitle("Plan a small wooden shelter")
                .setMessage("Creates a 3×3, two-high wall and roof blueprint with doorway. Terrain is not scanned; no blocks will be placed.")
                .setView(material)
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Create plan only", (dialog, which) ->
                        requestGameplay("plan_shelter", false, null, material.getText().toString().trim(), 0))
                .show();
    }

    private void requestPlankCraftPlan() {
        LinearLayout fields = new LinearLayout(this);
        fields.setOrientation(LinearLayout.VERTICAL);
        EditText material = new EditText(this);
        material.setSingleLine(true);
        material.setText("minecraft:oak_planks");
        material.setTextColor(INK);
        fields.addView(material);
        EditText amount = new EditText(this);
        amount.setSingleLine(true);
        amount.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
        amount.setHint("Plank count (1–256)");
        amount.setTextColor(INK);
        fields.addView(amount);
        new android.app.AlertDialog.Builder(this)
                .setTitle("Plan plank crafting")
                .setMessage("Estimates required logs based on inventory. It will not craft or change your items.")
                .setView(fields)
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Plan only", (dialog, which) -> {
                    int count;
                    try { count = Integer.parseInt(amount.getText().toString().trim()); }
                    catch (NumberFormatException invalid) {
                        showStatus("Enter a plank count from 1 to 256.");
                        return;
                    }
                    if (count < 1 || count > 256) {
                        showStatus("Plank count must be 1 to 256.");
                        return;
                    }
                    requestGameplay("plan_craft_planks", false, null,
                            material.getText().toString().trim(), count);
                }).show();
    }

    private void requestNemotronMode(boolean enabled) {
        String session = worldSessionId;
        if (session.isEmpty()) {
            showStatus("Join a friend-hosted Bedrock world before enabling Nemotron.");
            return;
        }
        if (enabled && !NvidiaApiKeyStore.configured(this)) {
            show("Settings");
            showStatus("Save an NVIDIA API key before enabling Nemotron.");
            return;
        }
        Bundle extras = new Bundle();
        extras.putString("action", "nemotron_mode");
        extras.putBoolean("confirmed", true);
        extras.putBoolean("enabled", enabled);
        int generation = worldViewGeneration;
        worldReader.execute(() -> {
            Bundle receipt = worldRequest("gameplay", session, extras);
            boolean accepted = receipt != null && receipt.getBoolean("accepted", false);
            runOnUiThread(() -> {
                if (generation != worldViewGeneration || !dashboardVisible) return;
                showStatus(accepted
                        ? (enabled ? "Nemotron enable request queued. Provider readiness and strategic decisions will appear in the AI panel."
                            : "Nemotron disable request queued. Any Nemotron-owned bounded task will be stopped safely.")
                        : "Nemotron mode request could not be queued for this session.");
            });
        });
    }

    private void requestGuardianMission() {
        EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setTextColor(INK);
        input.setHintTextColor(MUTED);
        input.setHint("Exact visible Minecraft gamertag");
        input.setInputType(android.text.InputType.TYPE_CLASS_TEXT |
                android.text.InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        new android.app.AlertDialog.Builder(this)
                .setTitle("Choose Guardian escort target")
                .setMessage("Enter the exact gamertag of a player currently visible in this Bedrock world. Guardian follows that player and retreats from recognized threats. It does not attack.")
                .setView(input)
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Continue", (dialog, which) -> {
                    String target = input.getText().toString().trim();
                    if (!target.matches("[a-zA-Z0-9_ #.\\-]{1,32}")) {
                        showStatus("Enter a valid visible gamertag.");
                        return;
                    }
                    confirmMissionStart("guardian_escort", target);
                }).show();
    }

    private void confirmMissionStart(String missionId, String playerName) {
        String title;
        String detail;
        switch (missionId) {
            case "guardian_escort":
                title = "Start Guardian escort";
                detail = "Follow the selected, currently visible player using the existing Bedrock agent. Retreat is allowed only on a verified safe route. No autonomous combat or weapon attacks are enabled.";
                break;
            case "survival_patrol":
                title = "Start Survival patrol";
                detail = "Start the existing bounded survival gameplay goal. MinePilot uses observed world state, verified terrain and its safety policy. It does not claim autonomous combat, eating or mining.";
                break;
            case "safe_exploration":
                title = "Start safe exploration";
                detail = "Explore only collision-classified, server-observed terrain within the existing agent's time and step budgets. Unknown terrain, manual control and safety holds stop the mission.";
                break;
            case "builder_shelter_walls":
                title = "Build verified shelter walls";
                detail = "Place 14 full blocks: a 3×3 perimeter, two blocks high, with a two-block-high doorway. There is no roof. MinePilot requires Survival mode, 14 server-observed full blocks in the selected hotbar stack, fresh air/support observations, and a server block update plus inventory decrement after every placement. One missing confirmation stops the build.";
                break;
            default:
                showStatus("Unsupported mission.");
                return;
        }
        new android.app.AlertDialog.Builder(this)
                .setTitle(title)
                .setMessage(detail + "\n\nOnly one mission may own gameplay at a time. Manual movement always has priority. You can stop the mission at any time.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Start mission", (dialog, which) ->
                        requestMissionCommand("mission_start", missionId, playerName))
                .show();
    }

    private void requestMissionCommand(String action, String missionId, String playerName) {
        String session = worldSessionId;
        if (session.isEmpty()) {
            showStatus("Join a friend-hosted Bedrock world before starting a mission.");
            return;
        }
        Bundle extras = new Bundle();
        extras.putString("action", action);
        if (missionId != null) extras.putString("mission_id", missionId);
        if ("mission_start".equals(action)) extras.putBoolean("confirmed", true);
        if (playerName != null) extras.putString("player_name", playerName);
        int generation = worldViewGeneration;
        worldReader.execute(() -> {
            Bundle receipt = worldRequest("gameplay", session, extras);
            boolean accepted = receipt != null && receipt.getBoolean("accepted", false);
            String reason = receipt == null ? "no_runtime_receipt" : receipt.getString("reason", "");
            runOnUiThread(() -> {
                if (generation != worldViewGeneration || !dashboardVisible) return;
                if (accepted) {
                    showStatus("Mission command queued. MinePilot will report preflight and server-verified progress in the Mission Commander.");
                } else {
                    showStatus("Mission command was not queued" +
                            (reason.isEmpty() ? "." : ": " + reason.replace('_', ' ') + "."));
                }
                refreshCommandCenter();
            });
        });
    }

    private void requestGameplay(String action, boolean confirmed) {
        requestGameplay(action, confirmed, null);
    }

    private void requestGameplay(String action, boolean confirmed, String playerName) {
        requestGameplay(action, confirmed, playerName, null, 0);
    }

    private void toggleAutomaticMode() {
        if (automaticModeEnabled) {
            requestGameplay("automatic_mode_stop", false);
            return;
        }
        new android.app.AlertDialog.Builder(this)
                .setTitle("Enable Automatic Mode")
                .setMessage("After one confirmation, MinePilot will act without further gameplay commands. It uses its local survival controller to explore only verified safe terrain, collect currently observed drops and retreat from recognized nearby threats. It restarts bounded movement cycles only after verified progress. Unknown terrain, unsafe survival state, manual joystick input or missing server confirmation pauses or stops it. Manual controls take priority. Automatic mining, combat, eating, crafting and building are not enabled. You can stop the mode at any time.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Enable", (dialog, which) ->
                        requestGameplay("automatic_mode_start", true))
                .show();
    }

    private void confirmLearningStart() {
        String taskId = learningNextTaskId;
        if (taskId.isEmpty()) {
            showStatus("No learning task is currently eligible in this Bedrock world.");
            return;
        }
        String title = learningState == null ? taskId : learningState.getText().toString();
        new android.app.AlertDialog.Builder(this)
                .setTitle("Start MinePilot learning")
                .setMessage("Run the recommended, bounded Bedrock task?\n\n"
                        + title + "\n\nMinePilot uses its existing gameplay safety checks. "
                        + "The task stops on unsafe state, failed server confirmation or its run budget. "
                        + "You can stop it at any time. It will not execute generated code.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Start task", (dialog, which) ->
                        requestGameplay("learning_start", true, null, null, 0, taskId))
                .show();
    }

    private void requestGameplay(String action, boolean confirmed, String playerName,
                                 String itemName, int itemCount) {
        requestGameplay(action, confirmed, playerName, itemName, itemCount, null);
    }

    private void requestGameplay(String action, boolean confirmed, String playerName,
                                 String itemName, int itemCount, String taskId) {
        requestGameplay(action, confirmed, playerName, itemName, itemCount, taskId, false);
    }

    private void requestGameplay(String action, boolean confirmed, String playerName,
                                 String itemName, int itemCount, String taskId, boolean executeOdyssey) {
        String session = worldSessionId;
        if (session.isEmpty()) return;
        Bundle extras = new Bundle();
        extras.putString("action", action);
        extras.putBoolean("confirmed", confirmed);
        if (playerName != null) {
            if ("experimental_break".equals(action) || "native_skill_start".equals(action))
                extras.putString("block_position", playerName);
            else extras.putString("player_name", playerName);
        }
        if (itemName != null) {
            extras.putString("item_name", itemName);
            extras.putInt("item_count", itemCount);
        }
        if (taskId != null) {
            if ("native_skill_start".equals(action)) extras.putString("skill_id", taskId);
            else extras.putString("task_id", taskId);
        }
        if (executeOdyssey && "native_skill_start".equals(action)) extras.putBoolean("execute", true);
        int generation = worldViewGeneration;
        worldReader.execute(() -> {
            org.json.JSONObject sent = new org.json.JSONObject();
            try {
                sent.put("action", action).put("confirmed", confirmed)
                        .put("hasPlayerTarget", playerName != null)
                        .put("item", itemName == null ? "" : itemName)
                        .put("itemCount", itemCount).put("hasTaskId", taskId != null)
                        .put("executeOdyssey", executeOdyssey);
            } catch (org.json.JSONException ignored) {}
            RuntimeLog.record(this, "app_command_sent", sent);
            Bundle receipt = worldRequest("gameplay", session, extras);
            org.json.JSONObject outcome = new org.json.JSONObject();
            boolean accepted = receipt != null && receipt.getBoolean("accepted");
            try {
                outcome.put("action", action)
                        .put("status", accepted ? "accepted" : "rejected")
                        .put("reason", receipt == null ? "no_receipt_from_world_session_provider"
                                : receipt.getString("reason", "unspecified"));
            } catch (org.json.JSONException ignored) {}
            RuntimeLog.record(this, accepted ? "app_command_accepted" : "app_command_rejected", outcome);
            runOnUiThread(() -> {
                if (generation != worldViewGeneration || !dashboardVisible) return;
                showStatus(accepted
                        ? "Gameplay command queued. Check the server response below."
                        : "Gameplay request could not be queued for this session.");
            });
        });
    }

    private void requestWorldStop() {
        String session = worldSessionId;
        if (session.isEmpty()) return;
        stopWorld.setEnabled(false);
        int generation = worldViewGeneration;
        worldReader.execute(() -> {
            Bundle receipt = worldRequest("stop", session);
            runOnUiThread(() -> {
                if (generation != worldViewGeneration || !dashboardVisible) return;
                if (receipt == null || !receipt.getBoolean("accepted")) {
                    showStatus("The world session has ended or could not be stopped.");
                }
            });
        });
    }

    private void showRuntimeLogs(boolean signedIn) {
        hero("SESSION HISTORY", "Activity", "Inspect Xbox, world connection, and runtime events.");
        section("App status");
        label(signedIn ? "Xbox account connected" : "Xbox account disconnected", 14);
        latestRuntimeStatus = text("", 16, INK, true);
        body.addView(latestRuntimeStatus);
        section("Recent events");
        android.widget.Switch filter = new android.widget.Switch(this);
        filter.setText("Failures only");
        filter.setTextColor(INK);
        filter.setChecked(failuresOnly);
        filter.setPadding(dp(12), 0, dp(12), 0);
        filter.setMinimumHeight(dp(48));
        body.addView(filter, panelLayout(9));
        button("Copy recent logs", () -> {
            android.content.ClipboardManager clipboard = getSystemService(android.content.ClipboardManager.class);
            var events = RuntimeLog.recent(this);
            if (clipboard == null || events.isEmpty()) return;
            clipboard.setPrimaryClip(android.content.ClipData.newPlainText("MinePilot logs", formatRuntimeEvents(events)));
        });
        runtimeEvents = text("", 14, MUTED, false);
        runtimeEvents.setTextIsSelectable(true);
        runtimeEvents.setLineSpacing(dp(5), 1f);
        body.addView(runtimeEvents);
        filter.setOnCheckedChangeListener((view, checked) -> {
            failuresOnly = checked;
            refreshRuntimeLogs();
        });
        updateLogs.run();
    }

    private void refreshRuntimeLogs() {
        var events = RuntimeLog.recent(this);
        String latest = events.isEmpty() ? "Ready" : RuntimeLog.describe(events.getLast());
        latestRuntimeStatus.setText("Latest status · " + latest);
        if (failuresOnly) events.removeIf(event -> !RuntimeLog.hasFailure(event));
        String history = events.isEmpty() && failuresOnly ? "No failures in recent events." : formatRuntimeEvents(events);
        if (!android.text.TextUtils.equals(runtimeEvents.getText(), history)) runtimeEvents.setText(history);
    }

    private String formatRuntimeEvents(java.util.ArrayDeque<org.json.JSONObject> events) {
        if (events.isEmpty()) return "No events yet. Try signing in or joining a world.";
        var timeFormat = java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.SHORT, java.text.DateFormat.MEDIUM);
        var history = new StringBuilder();
        var newestFirst = events.descendingIterator();
        while (newestFirst.hasNext()) {
            var event = newestFirst.next();
            if (history.length() != 0) history.append('\n');
            history.append(timeFormat.format(new java.util.Date(event.optLong("at")))).append("  ")
                    .append(RuntimeLog.describe(event));
        }
        return history.toString();
    }

    private void showManualJoin() {
        section("Join by gamertag");
        EditText field = new EditText(this);
        field.setTextColor(INK);
        field.setHintTextColor(MUTED);
        field.setHint("Friend’s gamertag or Xbox XUID");
        field.setSingleLine(true);
        field.setInputType(android.text.InputType.TYPE_CLASS_TEXT);
        field.setPadding(dp(14), dp(12), dp(14), dp(12));
        field.setMinimumHeight(dp(48));
        field.setBackground(surface(PANEL, 6));
        field.setText(xuidDraft != null ? xuidDraft : getPreferences(MODE_PRIVATE).getString("owner_xuid", ""));
        xuidInput = field;
        LinearLayout.LayoutParams input = new LinearLayout.LayoutParams(-1, -2);
        input.bottomMargin = dp(9);
        body.addView(field, input);
        button("Check and join world", () -> {
            String host = field.getText().toString().trim();
            if (host.isEmpty() || host.length() > 32) {
                field.setError("Enter your friend’s gamertag or Xbox XUID.");
                return;
            }
            getPreferences(MODE_PRIVATE).edit().putString("owner_xuid", host).apply();
            openBotFlow(host, false);
        });
    }

    private void showStatus(String message) {
        boolean newlyVisible = status.getVisibility() != View.VISIBLE;
        status.setText(message);
        status.setVisibility(View.VISIBLE);
        if (newlyVisible && MinePilotTheme.animationsEnabled(this)) {
            status.setAlpha(0f);
            status.setTranslationY(dp(8));
            status.animate().alpha(1f).translationY(0f).setDuration(180).start();
        }
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != NOTIFICATION_REQUEST) return;
        boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
        if (pendingBotFlow) {
            String host = pendingAuthHost;
            boolean switchAccount = pendingAuthSwitch;
            pendingBotFlow = false;
            pendingAuthHost = null;
            if (!granted) showStatus("Sign-in will continue. Return to MinePilot manually after Microsoft approval.");
            launchBotFlow(host, switchAccount);
        } else if (!granted) {
            showStatus("Notifications are off. Return to MinePilot manually after Microsoft approval.");
        }
    }
}
