package com.datouy.xyzwgame;

import android.Manifest;
import android.annotation.TargetApi;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebResourceRequest;
import android.webkit.RenderProcessGoneDetail;

import org.json.JSONObject;

import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Foreground service that keeps the scheduler WebView alive while enabled.
 * The service owns no game protocol code; it only hosts the same shared
 * scheduler engine used by the Windows worker.
 */
public final class SchedulerService extends Service {
    static final String ACTION_START = "com.datouy.xyzwgame.action.START_SCHEDULER";
    static final String ACTION_STOP = "com.datouy.xyzwgame.action.STOP_SCHEDULER";
    private static final String CHANNEL_ID = "xyzw_background_scheduler";
    private static final int NOTIFICATION_ID = 8137;
    private static final String STATUS_STATE = "scheduler-native-status";
    private static final String ENABLED_STATE = "background-enabled";
    private static final AtomicBoolean RUNNING = new AtomicBoolean(false);
    private static final AtomicBoolean READY = new AtomicBoolean(false);
    private static final long WAKE_LOCK_SLICE_MS = 30 * 60 * 1000L;
    private static final long WAKE_LOCK_RENEW_MS = 15 * 60 * 1000L;

    private WebView schedulerView;
    private LocalAssetServer assetServer;
    private PowerManager.WakeLock wakeLock;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Runnable wakeLockRenewal = this::renewWakeLock;
    private final Runnable schedulerRestart = this::startScheduler;
    private volatile int recovered;
    private volatile String lastError = "";

    static boolean isSchedulerRunning() {
        return RUNNING.get();
    }

    static boolean isSchedulerReady() {
        return RUNNING.get() && READY.get();
    }

    static void start(Context context) {
        Intent intent = new Intent(context, SchedulerService.class).setAction(ACTION_START);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent);
        else context.startService(intent);
    }

    static void stop(Context context) {
        context.stopService(new Intent(context, SchedulerService.class));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
        RUNNING.set(true);
        READY.set(false);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_START : intent.getAction();
        if (ACTION_STOP.equals(action)) {
            disableScheduler();
            stopScheduler();
            stopSelf();
            return START_NOT_STICKY;
        }

        // A user stop is persisted before the service is destroyed. If
        // Android later delivers a sticky restart for that old service, do
        // not resurrect it or overwrite the disabled flag.
        try {
            if (!NativeState.readBoolean(getApplicationContext(), ENABLED_STATE, false)) {
                stopScheduler();
                stopSelf();
                return START_NOT_STICKY;
            }
        } catch (Exception error) {
            recordError("无法读取后台启用状态：" + messageOf(error));
            stopScheduler();
            stopSelf();
            return START_NOT_STICKY;
        }

        if (!startForegroundSafely("后台调度启动中")) {
            stopScheduler();
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!clearPreviousError()) {
            stopScheduler();
            stopSelf();
            return START_NOT_STICKY;
        }
        acquireWakeLock();
        startScheduler();
        return START_STICKY;
    }

    void startScheduler() {
        if (schedulerView != null) return;
        READY.set(false);
        final Context context = getApplicationContext();
        assetServer = new LocalAssetServer(context);
        final String baseUrl;
        try {
            baseUrl = assetServer.start();
        } catch (Exception error) {
            recordError("无法启动后台页面服务：" + error.getMessage());
            return;
        }

        // WebView construction and all later calls happen on the main thread.
        schedulerView = new WebView(this);
        WebSettings settings = schedulerView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(false);
        settings.setDatabaseEnabled(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        schedulerView.addJavascriptInterface(new NativeVault(context), "XyzwNativeVault");
        schedulerView.addJavascriptInterface(new NativeState(context), "XyzwNativeState");
        schedulerView.addJavascriptInterface(new NativeLease(context, false), "XyzwNativeLease");
        schedulerView.addJavascriptInterface(new NativeService(context, this, true), "XyzwNativeService");
        final String schedulerOrigin = originOf(baseUrl);
        schedulerView.setWebViewClient(createSchedulerWebViewClient(schedulerOrigin));
        schedulerView.loadUrl(baseUrl + "scheduler.html");
    }

    private WebViewClient createSchedulerWebViewClient(final String schedulerOrigin) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return new Api26SchedulerWebViewClient(schedulerOrigin, this::handleRenderProcessGone);
        }
        return new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                // The native bridges are privileged. Never allow the hidden
                // scheduler document or any frame to leave its loopback origin.
                return !isSameOrigin(request.getUrl(), schedulerOrigin);
            }
        };
    }

    private void handleRenderProcessGone() {
        // The service owns the scheduler lifetime. A renderer crash must be
        // visible and recoverable without touching the persisted enabled flag
        // or replaying unfinished commands.
        recordError("后台调度页面进程已停止，正在重新加载");
        restartScheduler();
    }

    /** Loaded only on Android 8+, where the renderer callback exists. */
    @TargetApi(Build.VERSION_CODES.O)
    private static final class Api26SchedulerWebViewClient extends WebViewClient {
        private final String schedulerOrigin;
        private final Runnable onRenderProcessGone;

        Api26SchedulerWebViewClient(String schedulerOrigin, Runnable onRenderProcessGone) {
            this.schedulerOrigin = schedulerOrigin;
            this.onRenderProcessGone = onRenderProcessGone;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return !isSameOrigin(request.getUrl(), schedulerOrigin);
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            onRenderProcessGone.run();
            return true;
        }
    }

    private void restartScheduler() {
        if (schedulerView != null) {
            try { schedulerView.destroy(); } catch (RuntimeException ignored) { }
            schedulerView = null;
        }
        if (assetServer != null) {
            assetServer.stop();
            assetServer = null;
        }
        // Keep the restart callback cancellable when the user stops the
        // service during the one-second recovery delay.
        mainHandler.removeCallbacks(schedulerRestart);
        mainHandler.postDelayed(schedulerRestart, 1000);
    }

    private boolean clearPreviousError() {
        lastError = "";
        try {
            JSONObject status = new JSONObject()
                    .put("running", false)
                    .put("lastError", "")
                    .put("updatedAt", System.currentTimeMillis());
            NativeState.write(getApplicationContext(), STATUS_STATE, status.toString());
            return true;
        } catch (Exception error) {
            recordError("无法重置后台状态：" + messageOf(error));
            return false;
        }
    }

    void stopScheduler() {
        READY.set(false);
        mainHandler.removeCallbacks(wakeLockRenewal);
        mainHandler.removeCallbacks(schedulerRestart);
        if (schedulerView != null) {
            try { schedulerView.destroy(); } catch (RuntimeException ignored) { }
            schedulerView = null;
        }
        if (assetServer != null) {
            assetServer.stop();
            assetServer = null;
        }
        releaseWakeLock();
        RUNNING.set(false);
    }

    /** Persist a deliberate user stop. System destruction never calls this. */
    void disableScheduler() {
        try {
            NativeState.writeBoolean(getApplicationContext(), ENABLED_STATE, false);
        } catch (Exception error) {
            recordError("无法保存后台停用状态：" + messageOf(error));
        }
    }

    void publishStatus(JSONObject value) {
        try {
            boolean engineRunning = value.optBoolean("running", false);
            String publishedError = engineRunning ? "" : lastError;
            JSONObject status = new JSONObject()
                    .put("running", value.optBoolean("running", false))
                    .put("accounts", value.optInt("accounts", 0))
                    .put("nextDueAt", value.optLong("nextDueAt", 0))
                    .put("protocolBlocked", value.optBoolean("protocolBlocked", false))
                    .put("lastError", publishedError)
                    .put("updatedAt", System.currentTimeMillis());
            NativeState.write(getApplicationContext(), STATUS_STATE, status.toString());
            // Persist the snapshot before advertising readiness. A visible
            // page that sees `ready` can then always read a status snapshot.
            READY.set(engineRunning);
            lastError = publishedError;
            startForegroundSafely(status.optInt("accounts", 0) > 0
                    ? "后台调度运行中 · " + status.optInt("accounts", 0) + " 个角色"
                    : "后台调度运行中 · 等待账号");
        } catch (Exception error) {
            recordError(error.getMessage() == null || error.getMessage().trim().isEmpty()
                    ? "无法发布后台状态"
                    : error.getMessage());
        }
    }

    void markReady(int recoveredJobs) {
        READY.set(true);
        recovered = recoveredJobs;
        lastError = "";
        startForegroundSafely(recoveredJobs > 0
                ? "后台调度已恢复 " + recoveredJobs + " 个任务"
                : "后台调度已就绪");
    }

    void recordError(String message) {
        READY.set(false);
        lastError = message == null ? "" : message;
        try {
            JSONObject status = new JSONObject()
                    .put("running", false)
                    .put("lastError", lastError)
                    .put("updatedAt", System.currentTimeMillis());
            NativeState.write(getApplicationContext(), STATUS_STATE, status.toString());
        } catch (Exception ignored) { }
        updateNotification("后台调度异常：" + lastError);
    }

    boolean notify(String title, String message) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return false;
        }
        NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (manager == null) return false;
        manager.notify(NOTIFICATION_ID + 1, buildNotification(title, message, false));
        return true;
    }

    /** Android 15 can time out a data-sync foreground service. Stop cleanly. */
    @Override
    public void onTimeout(int startId, int foregroundServiceType) {
        handleForegroundTimeout(startId);
    }

    @Override
    public void onTimeout(int startId) {
        handleForegroundTimeout(startId);
    }

    private void handleForegroundTimeout(int startId) {
        recordError("系统已结束本次后台数据同步服务；重新打开应用后可再次启动后台调度");
        stopScheduler();
        stopSelf(startId);
    }

    @Override
    public void onDestroy() {
        stopScheduler();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                getString(R.string.background_channel_name),
                NotificationManager.IMPORTANCE_LOW);
        channel.setDescription(getString(R.string.background_channel_description));
        channel.setShowBadge(false);
        NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (manager != null) manager.createNotificationChannel(channel);
    }

    private Notification buildNotification(String title, String message, boolean ongoing) {
        Intent openIntent = new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent contentIntent = PendingIntent.getActivity(this, 0, openIntent, flags);
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        builder.setSmallIcon(android.R.drawable.ic_popup_sync)
                .setContentTitle(title)
                .setContentText(message)
                .setOngoing(ongoing)
                .setOnlyAlertOnce(true)
                .setContentIntent(contentIntent);
        builder.setColor(0xFF2F6A50);
        return builder.build();
    }

    private boolean startForegroundSafely(String message) {
        Notification notification = buildNotification("XYZW 后台调度", message, true);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            return true;
        } catch (RuntimeException error) {
            recordError("前台服务启动失败：" + error.getMessage());
            return false;
        }
    }

    private void updateNotification(String message) {
        NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (manager == null) return;
        try {
            manager.notify(NOTIFICATION_ID, buildNotification("XYZW 后台调度", message, true));
        } catch (RuntimeException ignored) {
            // A denied notification permission must not crash the scheduler.
        }
    }

    private void acquireWakeLock() {
        if (wakeLock != null) return;
        PowerManager manager = (PowerManager) getSystemService(POWER_SERVICE);
        if (manager == null) return;
        wakeLock = manager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "XYZW:Scheduler");
        wakeLock.setReferenceCounted(false);
        wakeLock.acquire(WAKE_LOCK_SLICE_MS);
        mainHandler.removeCallbacks(wakeLockRenewal);
        mainHandler.postDelayed(wakeLockRenewal, WAKE_LOCK_RENEW_MS);
    }

    private void renewWakeLock() {
        if (!RUNNING.get() || wakeLock == null) return;
        try {
            if (wakeLock.isHeld()) wakeLock.release();
            wakeLock.acquire(WAKE_LOCK_SLICE_MS);
            mainHandler.postDelayed(wakeLockRenewal, WAKE_LOCK_RENEW_MS);
        } catch (RuntimeException error) {
            recordError("无法续期后台唤醒锁：" + error.getMessage());
        }
    }

    private void releaseWakeLock() {
        mainHandler.removeCallbacks(wakeLockRenewal);
        if (wakeLock == null) return;
        try { if (wakeLock.isHeld()) wakeLock.release(); } catch (RuntimeException ignored) { }
        wakeLock = null;
    }

    private static String originOf(String baseUrl) {
        android.net.Uri uri = android.net.Uri.parse(baseUrl);
        return uri.getScheme() + "://" + uri.getHost() + ":" + uri.getPort();
    }

    private static boolean isSameOrigin(android.net.Uri uri, String origin) {
        if (uri == null) return false;
        return origin.equals(uri.getScheme() + "://" + uri.getHost() + ":" + uri.getPort());
    }

    private static String messageOf(Exception error) {
        String message = error.getMessage();
        if (message == null || message.trim().isEmpty()) return error.getClass().getSimpleName();
        return message;
    }
}
