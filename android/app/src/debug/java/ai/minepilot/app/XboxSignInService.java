package ai.minepilot.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import java.io.IOException;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Owns the polling runtime while Microsoft approval is open in the browser. */
public final class XboxSignInService extends Service {
    static volatile Path statusPath;
    static volatile String completedMessage;
    static volatile boolean started;
    static volatile boolean joining;
    private volatile boolean notifyOnAccountSave;
    private volatile boolean accountReadBack;
    private volatile int latestStartId;
    private static final int ACTIVE_NOTIFICATION = 6202;
    private static final int SIGN_IN_NOTIFICATION = 6201;
    private static final int MAX_ACCOUNT_JSON_BYTES = 64 * 1024;
    private static final String SIGN_IN_CHANNEL = "minepilot_sign_in";
    private static final String WORLD_SESSION_PREFERENCES = "minepilot_world_session";
    private static final String WORLD_SESSION_ACTIVE = "active";
    private static final String WORLD_SESSION_HOST = "host_xuid";

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        latestStartId = startId;
        if (started) return joining ? START_STICKY : START_NOT_STICKY;
        String host = intent == null ? null : intent.getStringExtra("host");
        boolean friends = intent != null && intent.getBooleanExtra("friends", false) && host == null;
        if (intent == null) {
            var savedSession = getSharedPreferences(WORLD_SESSION_PREFERENCES, MODE_PRIVATE);
            String savedHost = savedSession.getString(WORLD_SESSION_HOST, "");
            if (savedSession.getBoolean(WORLD_SESSION_ACTIVE, false) &&
                    BotAccount.saved(this) && savedHost.matches("[a-zA-Z0-9_-]{1,64}")) {
                host = savedHost;
            } else {
                savedSession.edit().remove(WORLD_SESSION_HOST)
                        .putBoolean(WORLD_SESSION_ACTIVE, false).apply();
                stopSelf(startId);
                return START_NOT_STICKY;
            }
        }
        if (host != null) {
            getSharedPreferences(WORLD_SESSION_PREFERENCES, MODE_PRIVATE).edit()
                    .putString(WORLD_SESSION_HOST, host)
                    .putBoolean(WORLD_SESSION_ACTIVE, true).apply();
        }
        completedMessage = null;
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(
                SIGN_IN_CHANNEL, "Xbox sign-in", NotificationManager.IMPORTANCE_LOW));
        Intent resume = new Intent(this, XboxAuthProbeActivity.class)
                .putExtra("host", host)
                .putExtra("friends", friends)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                        | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent open = PendingIntent.getActivity(this, ACTIVE_NOTIFICATION, resume,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        startForeground(ACTIVE_NOTIFICATION, new Notification.Builder(this, SIGN_IN_CHANNEL)
                .setSmallIcon(android.R.drawable.stat_notify_sync)
                .setContentTitle(friends ? "Refreshing Xbox friends" : host == null ? "Xbox sign-in in progress" : "Connecting to friend’s world")
                .setContentText("Tap to return to MinePilot.")
                .setContentIntent(open)
                .setOngoing(true)
                .build());
        notifyOnAccountSave = !friends && (host == null || !BotAccount.saved(this));
        startProbe(host, friends, startId);
        return host != null ? START_STICKY : START_NOT_STICKY;
    }

    private void startProbe(String host, boolean friends, int startId) {
        joining = host != null;
        if (!joining && !friends) XboxSignInReceiver.record(this, "");
        started = true;
        new Thread(() -> {
            RuntimeLog.begin(this, joining ? "join_start" : friends ? "friends_start" : "sign_in_start");
            Path directory = null;
            android.os.ParcelFileDescriptor[] savePipe = null;
            android.os.ParcelFileDescriptor[] nvidiaPipe = null;
            Thread accountWriter = null;
            try {
                Path cache = getCodeCacheDir().toPath();
                try (var stale = Files.newDirectoryStream(cache, "xbox-auth-probe-*")) {
                    for (Path old : stale) NodeSmokeActivity.removeSdk(old);
                }
                directory = Files.createTempDirectory(cache, "xbox-auth-probe-");
                NodeSmokeActivity.unpackSdk(this, directory);
                if (joining) Files.write(directory.resolve("owner-xuid"), host.getBytes(StandardCharsets.UTF_8));
                saveActiveNetworkAddresses(directory);
                statusPath = directory.resolve("auth-status.json");
                System.loadLibrary("minepilot_node_smoke");
                savePipe = android.os.ParcelFileDescriptor.createPipe();
                android.os.ParcelFileDescriptor accountSink = savePipe[0];
                accountWriter = new Thread(() -> readAndSaveAccount(accountSink), "minepilot-save-account");
                accountWriter.start();
                int exitCode;
                JSONObject sessionConfig = new JSONObject().put("saveFd", savePipe[1].getFd())
                        .put("logFile", RuntimeLog.file(this).toString());
                if (joining) {
                    Path experienceRoot = getFilesDir().toPath().resolve("minepilot-experience");
                    Files.createDirectories(experienceRoot.resolve("sessions"));
                    sessionConfig.put("experienceDirectory", experienceRoot.toString());
                }
                RuntimeLog.record(this, "runtime_ready");
                if (joining || friends) {
                    if (friends) {
                        String owner = BotAccount.xuid(this);
                        if (owner.isEmpty()) throw new IOException("Xbox account is unavailable");
                        sessionConfig.put("friendsOwner", owner);
                    }
                    android.os.ParcelFileDescriptor account = BotAccount.saved(this)
                            ? getContentResolver().openFileDescriptor(
                                    Uri.parse("content://" + getPackageName() + ".bot-session/refresh"), "r")
                            : null;
                    try {
                        if (friends && account == null) throw new IOException("Xbox session is unavailable");
                        if (account != null) sessionConfig.put("fd", account.getFd());
                        if (joining && NvidiaApiKeyStore.configured(this)) {
                            try {
                                nvidiaPipe = android.os.ParcelFileDescriptor.createPipe();
                                sessionConfig.put("nvidiaKeyFd", nvidiaPipe[0].getFd());
                                byte[] keyBytes = NvidiaApiKeyStore.read(this).getBytes(StandardCharsets.UTF_8);
                                try (java.io.OutputStream output = new android.os.ParcelFileDescriptor.AutoCloseOutputStream(nvidiaPipe[1])) {
                                    output.write(keyBytes);
                                    output.flush();
                                } finally {
                                    java.util.Arrays.fill(keyBytes, (byte) 0);
                                }
                            } catch (Exception keyFailure) {
                                RuntimeLog.record(this, "nemotron_key_unavailable");
                                if (nvidiaPipe != null) {
                                    try { nvidiaPipe[0].close(); } catch (IOException ignored) {}
                                    try { nvidiaPipe[1].close(); } catch (IOException ignored) {}
                                    nvidiaPipe = null;
                                }
                                sessionConfig.remove("nvidiaKeyFd");
                            }
                        }
                        Files.write(directory.resolve("device-session.json"),
                                sessionConfig.toString().getBytes(StandardCharsets.UTF_8));
                        exitCode = NodeSmokeActivity.runNode(directory.resolve(
                                friends ? "xbox-auth-probe.cjs" : "friend-world-session.cjs").toString());
                    } finally {
                        if (account != null) account.close();
                    }
                } else {
                    Files.write(directory.resolve("device-session.json"),
                            sessionConfig.toString().getBytes(StandardCharsets.UTF_8));
                    exitCode = NodeSmokeActivity.runNode(directory.resolve("xbox-auth-probe.cjs").toString());
                }
                savePipe[1].close();
                accountWriter.join(5000);
                JSONObject last = readStatus();
                if (last == null || (exitCode != 0 && !"failed".equals(last.optString("phase")))) {
                    RuntimeLog.record(this, "runtime_failed");
                } else if (!joining && !friends && "account_sent".equals(last.optString("phase"))) {
                    RuntimeLog.record(this, accountReadBack ? "account_saved" : "account_failed");
                }
                if (friends && exitCode == 0 && last != null && "friends_loaded".equals(last.optString("phase"))) {
                    last.put("updatedAt", System.currentTimeMillis());
                    XboxSignInReceiver.recordFriends(this, last);
                    completedMessage = "Friends updated. Return to the Xbox tab to view them.";
                } else completedMessage = !friends && !joining && accountReadBack
                        ? "Xbox account verified and saved on this phone."
                        : last == null
                        ? "FAIL. The sign-in runtime exited with code " + exitCode + "."
                        : finalMessage(last, exitCode);
            } catch (IOException | JSONException | UnsatisfiedLinkError | SecurityException failure) {
                RuntimeLog.record(this, "runtime_failed");
                completedMessage = "FAIL. The Android sign-in runtime could not start.";
            } catch (InterruptedException interrupted) {
                RuntimeLog.record(this, "runtime_interrupted");
                Thread.currentThread().interrupt();
                completedMessage = "Sign-in was interrupted. Try again.";
            } finally {
                if (savePipe != null) {
                    try { savePipe[1].close(); } catch (IOException ignored) {}
                }
                if (nvidiaPipe != null) {
                    try { nvidiaPipe[0].close(); } catch (IOException ignored) {}
                    try { nvidiaPipe[1].close(); } catch (IOException ignored) {}
                }
                if (accountWriter != null && accountWriter.isAlive()) {
                    try { accountWriter.join(1500); } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                    }
                }
                if (!joining && !friends && completedMessage != null) {
                    XboxSignInReceiver.record(this, completedMessage);
                }
                if (directory != null) NodeSmokeActivity.removeSdk(directory);
                if (!joining && notifyOnAccountSave) {
                    notifyOnAccountSave = false;
                    boolean accountSaved = accountReadBack;
                    if (!accountSaved && completedMessage != null && completedMessage.startsWith("PASS.")) {
                        completedMessage = "Xbox and Minecraft verification passed, but MinePilot could not save the account securely.";
                    }
                    String result = completedMessage == null
                            ? "Sign-in ended without a saved Xbox account." : completedMessage;
                    showSignInCompleteNotification(accountSaved, result);
                }
                if (joining) {
                    var savedSession = getSharedPreferences(WORLD_SESSION_PREFERENCES, MODE_PRIVATE);
                    if (host != null && host.equals(savedSession.getString(WORLD_SESSION_HOST, ""))) {
                        savedSession.edit().remove(WORLD_SESSION_HOST)
                                .putBoolean(WORLD_SESSION_ACTIVE, false).apply();
                    }
                }
                started = false;
                joining = false;
                statusPath = null;
                stopForeground(STOP_FOREGROUND_REMOVE);
                stopSelfResult(latestStartId);
            }
        }, "minepilot-xbox-auth-probe").start();
    }

    private void readAndSaveAccount(android.os.ParcelFileDescriptor source) {
        try (java.io.InputStream in = new android.os.ParcelFileDescriptor.AutoCloseInputStream(source);
                java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream()) {
            byte[] buffer = new byte[2048];
            for (int count; (count = in.read(buffer)) != -1;) {
                for (int i = 0; i < count; i++) {
                    if (buffer[i] == '\n') {
                        // The newline can arrive in the same pipe read as the JSON.
                        if (bytes.size() + i > MAX_ACCOUNT_JSON_BYTES)
                            throw new IOException("Xbox account payload is too large");
                        bytes.write(buffer, 0, i);
                        persistAccount(bytes);
                        return;
                    }
                }
                if (bytes.size() + count > MAX_ACCOUNT_JSON_BYTES)
                    throw new IOException("Xbox account payload is too large");
                bytes.write(buffer, 0, count);
            }
            persistAccount(bytes);
        } catch (Exception error) {
            accountReadBack = false;
        }
    }

    private void persistAccount(java.io.ByteArrayOutputStream bytes) throws Exception {
        if (bytes.size() == 0) return;
        JSONObject account = new JSONObject(bytes.toString("UTF-8"));
        BotAccount.save(this, account);
        if (!account.getString("xuid").equals(BotAccount.read(this).getString("xuid"))) {
            throw new IOException("Saved Xbox identity does not match");
        }
        accountReadBack = true;
        if (joining && notifyOnAccountSave) {
            notifyOnAccountSave = false;
            showSignInCompleteNotification(true, "Xbox account verified and saved on this phone.");
        }
    }

    private void showSignInCompleteNotification(boolean accountSaved, String result) {
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                != android.content.pm.PackageManager.PERMISSION_GRANTED) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null) return;
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(new NotificationChannel(
                    SIGN_IN_CHANNEL, "Xbox sign-in", NotificationManager.IMPORTANCE_LOW));
        }
        Intent dashboard = new Intent(this, DashboardActivity.class)
                .putExtra("open_tab", "Xbox")
                .putExtra("sign_in_saved", accountSaved)
                .putExtra("sign_in_message", result)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP
                        | (joining ? Intent.FLAG_ACTIVITY_REORDER_TO_FRONT : Intent.FLAG_ACTIVITY_CLEAR_TOP));
        PendingIntent returnToApp = PendingIntent.getActivity(this, SIGN_IN_NOTIFICATION, dashboard,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder notification = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, SIGN_IN_CHANNEL)
                : new Notification.Builder(this);
        notification.setSmallIcon(android.R.drawable.stat_notify_sync)
                .setContentTitle(accountSaved ? "Xbox account connected" : "Sign-in needs attention")
                .setContentText(accountSaved ? "Tap to return to MinePilot and continue."
                        : "Tap to return and review the sign-in result.")
                .setContentIntent(returnToApp)
                .setAutoCancel(true)
                .setPriority(Notification.PRIORITY_LOW);
        manager.notify(SIGN_IN_NOTIFICATION, notification.build());
    }

    private void saveActiveNetworkAddresses(Path directory) throws IOException {
        ConnectivityManager connectivity = getSystemService(ConnectivityManager.class);
        if (connectivity == null) return;
        Network active = connectivity.getActiveNetwork();
        if (active == null) return;
        LinkProperties properties = connectivity.getLinkProperties(active);
        if (properties == null) return;

        JSONArray addresses = new JSONArray();
        for (var link : properties.getLinkAddresses()) {
            InetAddress address = link.getAddress();
            if (address.isLoopbackAddress() || address.isLinkLocalAddress() || address.isAnyLocalAddress()) continue;
            String host = address.getHostAddress();
            int scope = host.indexOf('%');
            addresses.put(scope == -1 ? host : host.substring(0, scope));
        }
        if (addresses.length() > 0) {
            Files.write(directory.resolve("network-addresses.json"), addresses.toString().getBytes(StandardCharsets.UTF_8));
        }
    }

    static JSONObject readStatus() {
        Path file = statusPath;
        if (file == null) return null;
        try {
            return new JSONObject(new String(Files.readAllBytes(file), StandardCharsets.UTF_8));
        } catch (IOException | JSONException absent) {
            return null;
        }
    }

    static String finalMessage(JSONObject snapshot, int exitCode) {
        if (exitCode == 0 && "verified".equals(snapshot.optString("phase"))) {
            return "PASS. Xbox and Minecraft Bedrock verified for " + snapshot.optString("gamertag")
                    + ".\nXbox ID " + snapshot.optString("xuid") + ".";
        }
        if ("disconnected".equals(snapshot.optString("phase"))) return "The friend-world connection closed.";
        if ("stopped".equals(snapshot.optString("phase"))) return "Friend-world test ended.";
        if ("account_sent".equals(snapshot.optString("phase"))) {
            return "Xbox verified the account, but MinePilot could not read it back from secure storage.";
        }
        switch (snapshot.optString("stage")) {
            case "xbox_token":
                StringBuilder trace = new StringBuilder();
                JSONArray failures = snapshot.optJSONArray("exchangeFailures");
                if (failures != null) {
                    for (int i = 0; i < Math.min(failures.length(), 4); i++) {
                        String step = failures.optString(i);
                        if (step.matches("(Microsoft token refresh|Xbox (user|device|title|session) token): (HTTP [45][0-9]{2}|Error|TypeError|RangeError|SyntaxError|URIError|AbortError)")) {
                            trace.append(trace.length() == 0 ? " Steps: " : " → ").append(step);
                        }
                    }
                }
                String exchangeDetails = trace.length() == 0 ? "" : trace.append(".").toString();
                String xboxCode = snapshot.optString("xboxCode");
                if ("2148916233".equals(xboxCode)) {
                    return "Xbox could not find a profile for this Microsoft account (2148916233). Sign in at xbox.com and finish setting up your Xbox profile.";
                }
                if (xboxCode.matches("214[0-9]{7}")) {
                    return "Xbox did not issue a session (Xbox error " + xboxCode + ")." + exchangeDetails;
                }
                String transport = snapshot.optString("transport");
                if (!transport.isEmpty()) {
                    return "Xbox session request failed at the network step (" + transport + ")." + exchangeDetails;
                }
                int httpStatus = snapshot.optInt("httpStatus");
                if (httpStatus >= 400 && httpStatus <= 599) {
                    return "Xbox session request failed (HTTP " + httpStatus + ")." + exchangeDetails;
                }
                return exchangeDetails.isEmpty()
                        ? "Xbox session request failed before an exchange step could be identified."
                        : "Xbox exchange failed." + exchangeDetails;
            case "microsoft_token": return "Microsoft approval or token exchange did not complete. Start a fresh sign-in code.";
            case "xbox_profile": return "Microsoft approval succeeded, but the Xbox profile could not be loaded. Check that this account has an Xbox gamertag.";
            case "account_save": return "Xbox profile was verified, but MinePilot could not save the account securely.";
            case "friends":
                int friendsStatus = snapshot.optInt("httpStatus");
                return "Xbox friends could not be refreshed" + (friendsStatus >= 400 && friendsStatus <= 599
                        ? " (HTTP " + friendsStatus + ")." : ".");
            case "owner": return "Could not identify a separate host. Check your friend’s gamertag or XUID.";
            case "discovery":
                return snapshot.optBoolean("retried")
                        ? "The automatic retry could not find your friend’s world on Xbox."
                        : "The selected owner’s compatible world could not be found on Xbox.";
            case "connection":
            case "xbox_membership":
            case "world_transport":
            case "world_nonce":
            case "nethernet_signalling":
            case "nethernet_peer":
            case "bedrock_login":
            case "bedrock_spawn":
                String connectionStep = switch (snapshot.optString("stage")) {
                    case "xbox_membership" -> "Xbox world membership";
                    case "world_transport" -> "reading the world’s transport details";
                    case "world_nonce" -> "waiting for the host’s Minecraft login nonce";
                    case "nethernet_signalling" -> "connecting to the Minecraft signalling service";
                    case "nethernet_peer" -> "connecting to the host over NetherNet";
                    case "bedrock_login" -> "Minecraft login";
                    case "bedrock_spawn" -> "waiting for the bot to spawn";
                    default -> "Xbox membership or Bedrock network setup";
                };
                String connectionReason = switch (snapshot.optString("reason")) {
                    case "no_transport" -> "The world did not advertise a compatible NetherNet connection.";
                    case "transport" -> "NetherNet signalling or the peer connection failed.";
                    case "network" -> "The connection to the service or host failed.";
                    case "timeout" -> "The connection timed out.";
                    case "nonce_unavailable" -> "The host did not publish a login nonce for the bot’s Xbox account.";
                    case "host_disconnect" -> {
                        String bedrock = RuntimeLog.bedrockDisconnect(snapshot.optInt("bedrockCode", -1));
                        yield bedrock.isEmpty() ? "Minecraft disconnected the bot." : bedrock + ".";
                    }
                    case "nethernet_closed" -> {
                        int code = snapshot.optInt("nethernetCode");
                        yield switch (code) {
                            case 1 -> "NetherNet could no longer reach the host’s session (code 1).";
                            case 5, 9 -> "The peer network connection did not finish (NetherNet code " + code + ").";
                            case 14 -> "MinePilot did not receive a matching connection answer (NetherNet code 14).";
                            default -> code > 0 && code <= 255
                                    ? "NetherNet closed the connection (code " + code + ")."
                                    : "The NetherNet connection closed before Minecraft login.";
                        };
                    }
                    default -> "";
                };
                int connectionStatus = snapshot.optInt("httpStatus");
                String http = connectionStatus >= 400 && connectionStatus <= 599
                        ? " (HTTP " + connectionStatus + ")" : "";
                return "World found. Failed during " + connectionStep + http + "."
                        + (connectionReason.isEmpty() ? "" : " " + connectionReason)
                        + (snapshot.optBoolean("retried") ? " One automatic retry was attempted." : "");
            case "runtime": return "The embedded friend-world runtime could not start.";
            default: break;
        }
        if ("bedrock_credentials".equals(snapshot.optString("stage"))) {
            return "FAIL. Xbox sign-in passed, but Minecraft Bedrock credentials could not be issued.";
        }
        return "FAIL. Microsoft or Xbox sign-in did not complete.";
    }
}
