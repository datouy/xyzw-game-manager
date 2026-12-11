package com.datouy.xyzwgame;

import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;

/**
 * Native command queue and status bridge.
 *
 * The visible console may enqueue commands, while only the hidden scheduler
 * page may consume them or publish service state. The queue lock is static
 * because the Activity and Service own different bridge instances in the same
 * process.
 */
final class NativeService {
    static final String COMMANDS_STATE = "scheduler-commands";
    static final String RESULTS_STATE = "scheduler-results";
    static final String STATUS_STATE = "scheduler-native-status";
    static final String ENABLED_STATE = "background-enabled";
    private static final Object QUEUE_LOCK = new Object();
    private static final int MAX_COMMAND_CHARS = 8 * 1024 * 1024;
    private static final int MAX_COMMAND_ROWS = 200;
    private static final int MAX_RESULT_ROWS = 200;
    private static final int MAX_ERROR_CHARS = 500;
    private static final String COMMAND_PENDING = "pending";
    private static final String COMMAND_PROCESSING = "processing";
    private static final long COMMAND_STALE_MS = 6 * 60 * 60 * 1000L;
    private static final Set<String> COMMANDS = new HashSet<>(Arrays.asList(
            "settings", "run", "retry", "protocol-clear"));

    private final Context context;
    private final SchedulerService service;
    private final boolean schedulerPage;

    NativeService(Context context, SchedulerService service, boolean schedulerPage) {
        this.context = context.getApplicationContext();
        this.service = service;
        this.schedulerPage = schedulerPage;
        if (schedulerPage && service == null) {
            throw new IllegalArgumentException("后台页面必须绑定调度服务");
        }
    }

    @JavascriptInterface
    public String status(String ignored) {
        try {
            boolean enabled = false;
            String stateError = "";
            try {
                enabled = NativeState.readBoolean(context, ENABLED_STATE, false);
            } catch (Exception error) {
                stateError = messageOf(error);
            }

            JSONObject saved = new JSONObject();
            try {
                saved = readJson(STATUS_STATE);
            } catch (Exception error) {
                if (stateError.isEmpty()) stateError = messageOf(error);
            }

            int pendingCommands = 0;
            int processingCommands = 0;
            try {
                JSONArray commands = readArray(COMMANDS_STATE);
                for (int index = 0; index < commands.length(); index++) {
                    String state = commands.getJSONObject(index).optString("state", COMMAND_PENDING);
                    if (COMMAND_PROCESSING.equals(state)) processingCommands += 1;
                    else pendingCommands += 1;
                }
            } catch (Exception error) {
                if (stateError.isEmpty()) stateError = messageOf(error);
            }

            return new JSONObject()
                    .put("available", true)
                    .put("enabled", enabled)
                    .put("running", SchedulerService.isSchedulerRunning())
                    .put("ready", SchedulerService.isSchedulerReady())
                    .put("notificationsGranted", notificationsGranted())
                    .put("stateError", stateError)
                    .put("lastError", saved.optString("lastError", ""))
                    .put("pendingCommands", pendingCommands)
                    .put("processingCommands", processingCommands)
                    .put("updatedAt", saved.optLong("updatedAt", 0))
                    .toString();
        } catch (Exception error) {
            return failure(error);
        }
    }

    @JavascriptInterface
    public String start(String ignored) {
        try {
            requireVisiblePage();
            NativeState.writeBoolean(context, ENABLED_STATE, true);
            try {
                SchedulerService.start(context);
            } catch (Exception error) {
                // The user explicitly requested a start. Do not leave a
                // stale enabled flag that can resurrect a service which the
                // system refused to create.
                try {
                    NativeState.writeBoolean(context, ENABLED_STATE, false);
                } catch (Exception rollbackError) {
                    // The original start failure is the useful error. The
                    // rollback failure must not hide it or leave the caller
                    // with an ambiguous success response.
                }
                throw error;
            }
            return new JSONObject()
                    .put("ok", true)
                    .put("starting", true)
                    .put("running", SchedulerService.isSchedulerRunning())
                    .toString();
        } catch (Exception error) {
            return failure(error);
        }
    }

    @JavascriptInterface
    public String stop(String ignored) {
        try {
            requireVisiblePage();
            NativeState.writeBoolean(context, ENABLED_STATE, false);
            SchedulerService.stop(context);
            return new JSONObject()
                    .put("ok", true)
                    .put("stopping", true)
                    .put("running", SchedulerService.isSchedulerRunning())
                    .toString();
        } catch (Exception error) {
            return failure(error);
        }
    }

    @JavascriptInterface
    public String requestNotifications(String ignored) {
        try {
            requireVisiblePage();
            android.content.Intent intent = new android.content.Intent(context, MainActivity.class)
                    .putExtra(MainActivity.EXTRA_REQUEST_NOTIFICATIONS, true)
                    .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK
                            | android.content.Intent.FLAG_ACTIVITY_CLEAR_TOP);
            context.startActivity(intent);
            return new JSONObject().put("ok", true).put("requested", true).toString();
        } catch (Exception error) {
            return failure(error);
        }
    }

    @JavascriptInterface
    public String command(String payload) {
        try {
            requireVisiblePage();
            String encoded = String.valueOf(payload);
            if (encoded.length() > MAX_COMMAND_CHARS) throw new IllegalArgumentException("后台命令超过大小限制");
            JSONObject request = new JSONObject(encoded);
            String action = request.optString("action", "").trim();
            if (!COMMANDS.contains(action)) throw new IllegalArgumentException("后台命令不在白名单中");
            JSONObject commandPayload = request.optJSONObject("payload") == null
                    ? new JSONObject()
                    : request.getJSONObject("payload");
            JSONObject row = new JSONObject()
                    .put("id", UUID.randomUUID().toString())
                    .put("action", action)
                    .put("payload", commandPayload)
                    .put("state", COMMAND_PENDING)
                    .put("createdAt", System.currentTimeMillis());
            synchronized (QUEUE_LOCK) {
                JSONArray commands = readArray(COMMANDS_STATE);
                String duplicateId = findDuplicate(commands, action, commandPayload);
                if (!duplicateId.isEmpty()) {
                    // Retrying a UI request must not create a second game
                    // write. Detection and insertion share the queue lock.
                    return new JSONObject()
                            .put("ok", true)
                            .put("accepted", true)
                            .put("duplicate", true)
                            .put("commandId", duplicateId)
                            .toString();
                }
                // Never discard an accepted command silently. A full queue is
                // reported to the page so it can retry after the worker has
                // completed earlier work.
                if (commands.length() >= MAX_COMMAND_ROWS) {
                    throw new IllegalStateException("后台命令队列已满，请等待当前命令完成");
                }
                commands.put(row);
                NativeState.write(context, COMMANDS_STATE, commands.toString());
            }
            return new JSONObject()
                    .put("ok", true)
                    .put("accepted", true)
                    .put("duplicate", false)
                    .put("commandId", row.getString("id"))
                    .toString();
        } catch (Exception error) {
            return failure(error);
        }
    }

    /** Called by the hidden scheduler page. */
    @JavascriptInterface
    public String takeCommands(String ignored) {
        try {
            requireSchedulerPage();
            JSONArray commands;
            JSONArray claimed = new JSONArray();
            synchronized (QUEUE_LOCK) {
                commands = readArray(COMMANDS_STATE);
                for (int index = 0; index < commands.length(); index++) {
                    JSONObject row = commands.getJSONObject(index);
                    if (COMMAND_PROCESSING.equals(row.optString("state", COMMAND_PENDING))) continue;
                    row.put("state", COMMAND_PROCESSING);
                    row.put("claimedAt", System.currentTimeMillis());
                    claimed.put(row);
                }
                // Commands stay persisted until completion. A scheduler page
                // crash therefore cannot silently erase accepted work.
                if (claimed.length() > 0) NativeState.write(context, COMMANDS_STATE, commands.toString());
            }
            return claimed.toString();
        } catch (Exception error) {
            return failure(error);
        }
    }

    /**
     * A command interrupted by a scheduler page/process restart has an
     * unknown outcome. Report it as failed instead of automatically running
     * it again and risking duplicate game writes.
     */
    @JavascriptInterface
    public String recoverCommands(String ignored) {
        try {
            requireSchedulerPage();
            int recovered = 0;
            synchronized (QUEUE_LOCK) {
                JSONArray commands = readArray(COMMANDS_STATE);
                JSONArray results = readArray(RESULTS_STATE);
                for (int index = commands.length() - 1; index >= 0; index--) {
                    JSONObject row = commands.getJSONObject(index);
                    if (!COMMAND_PROCESSING.equals(row.optString("state", COMMAND_PENDING))) continue;
                    String id = row.optString("id", "");
                    // A crash between persisting the result and removing the
                    // queue row must keep the known result unchanged.
                    if (!hasResult(results, id)) {
                        appendResult(results, id, false,
                                "后台调度在命令执行中中断，结果未确认；为避免重复执行，未自动重跑");
                    }
                    commands.remove(index);
                    recovered += 1;
                }
                if (recovered > 0) {
                    NativeState.write(context, COMMANDS_STATE, commands.toString());
                    NativeState.write(context, RESULTS_STATE, results.toString());
                }
            }
            return new JSONObject().put("ok", true).put("recovered", recovered).toString();
        } catch (Exception error) {
            return failure(error);
        }
    }

    /** Called by the hidden scheduler page. */
    @JavascriptInterface
    public String completeCommand(String payload) {
        try {
            requireSchedulerPage();
            JSONObject request = new JSONObject(String.valueOf(payload));
            synchronized (QUEUE_LOCK) {
                JSONArray commands = readArray(COMMANDS_STATE);
                JSONArray results = readArray(RESULTS_STATE);
                String id = request.optString("id", "");
                for (int index = commands.length() - 1; index >= 0; index--) {
                    if (id.equals(commands.getJSONObject(index).optString("id", ""))) {
                        commands.remove(index);
                        break;
                    }
                }
                appendResult(results, id, request.optBoolean("ok", false), request.optString("error", ""));
                NativeState.write(context, RESULTS_STATE, results.toString());
                NativeState.write(context, COMMANDS_STATE, commands.toString());
            }
            return "{\"ok\":true}";
        } catch (Exception error) {
            return failure(error);
        }
    }

    /** Called by the visible console to distinguish accepted from completed. */
    @JavascriptInterface
    public String commandResult(String payload) {
        try {
            requireVisiblePage();
            String id = new JSONObject(String.valueOf(payload)).optString("id", "").trim();
            if (id.isEmpty()) throw new IllegalArgumentException("后台命令编号不能为空");
            JSONArray results;
            JSONArray commands;
            synchronized (QUEUE_LOCK) {
                results = readArray(RESULTS_STATE);
                commands = readArray(COMMANDS_STATE);
            }
            for (int index = results.length() - 1; index >= 0; index--) {
                JSONObject row = results.getJSONObject(index);
                if (id.equals(row.optString("id", ""))) {
                    return new JSONObject()
                            .put("ok", true)
                            .put("pending", false)
                            .put("result", row)
                            .toString();
                }
            }
            for (int index = 0; index < commands.length(); index++) {
                if (id.equals(commands.getJSONObject(index).optString("id", ""))) {
                    return new JSONObject().put("ok", true).put("pending", true).toString();
                }
            }
            // The bounded result history may have evicted an old command.
            // Never leave the page waiting forever for a result that can no
            // longer exist.
            return new JSONObject()
                    .put("ok", true)
                    .put("pending", false)
                    .put("result", new JSONObject()
                            .put("id", id)
                            .put("ok", false)
                            .put("error", "后台命令结果已过期，请刷新状态后确认")
                            .put("completedAt", 0))
                    .toString();
        } catch (Exception error) {
            return failure(error);
        }
    }

    @JavascriptInterface
    public String publish(String payload) {
        try {
            requireSchedulerPage();
            JSONObject value = new JSONObject(String.valueOf(payload));
            service.publishStatus(value);
            return "{\"ok\":true}";
        } catch (Exception error) {
            return failure(error);
        }
    }

    @JavascriptInterface
    public String ready(String payload) {
        try {
            requireSchedulerPage();
            JSONObject value = new JSONObject(String.valueOf(payload));
            service.markReady(value.optInt("recovered", 0));
            return "{\"ok\":true}";
        } catch (Exception error) {
            return failure(error);
        }
    }

    @JavascriptInterface
    public String schedulerError(String payload) {
        try {
            requireSchedulerPage();
            JSONObject value = new JSONObject(String.valueOf(payload));
            service.recordError(value.optString("message", "后台调度错误"));
            return "{\"ok\":true}";
        } catch (Exception error) {
            return failure(error);
        }
    }

    @JavascriptInterface
    public String notify(String payload) {
        try {
            requireSchedulerPage();
            JSONObject value = new JSONObject(String.valueOf(payload));
            boolean delivered = service.notify(value.optString("title", "XYZW 后台任务"), value.optString("message", ""));
            return new JSONObject()
                    .put("ok", delivered)
                    .put("error", delivered ? "" : "系统通知权限未开启")
                    .toString();
        } catch (Exception error) {
            return failure(error);
        }
    }

    private void requireVisiblePage() {
        if (schedulerPage) throw new SecurityException("该接口只能由可见控制台调用");
    }

    private boolean notificationsGranted() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
                || context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED;
    }

    private void requireSchedulerPage() {
        if (!schedulerPage || service == null) {
            throw new SecurityException("该接口只能由后台调度页面调用");
        }
    }

    private JSONArray readArray(String name) throws Exception {
        String stored = NativeState.read(context, name);
        if (stored == null) return new JSONArray();
        return new JSONArray(stored);
    }

    private String findDuplicate(JSONArray commands, String action, JSONObject payload) throws Exception {
        String requested = payload.toString();
        long now = System.currentTimeMillis();
        for (int index = commands.length() - 1; index >= 0; index--) {
            JSONObject row = commands.getJSONObject(index);
            if (!action.equals(row.optString("action", ""))) continue;
            JSONObject existing = row.optJSONObject("payload");
            if (existing == null || !requested.equals(existing.toString())) continue;
            long createdAt = row.optLong("createdAt", 0);
            if (createdAt > 0 && now - createdAt <= COMMAND_STALE_MS) return row.optString("id", "");
        }
        return "";
    }

    private static void appendResult(JSONArray results, String id, boolean ok, String error) throws JSONException {
        String message = error == null ? "" : error;
        if (message.length() > MAX_ERROR_CHARS) message = message.substring(0, MAX_ERROR_CHARS);
        results.put(new JSONObject()
                .put("id", id)
                .put("ok", ok)
                .put("error", message)
                .put("completedAt", System.currentTimeMillis()));
        while (results.length() > MAX_RESULT_ROWS) results.remove(0);
    }

    private static boolean hasResult(JSONArray results, String id) {
        for (int index = results.length() - 1; index >= 0; index--) {
            JSONObject row = results.optJSONObject(index);
            if (row != null && id.equals(row.optString("id", ""))) return true;
        }
        return false;
    }

    private JSONObject readJson(String name) throws Exception {
        String stored = NativeState.read(context, name);
        if (stored == null) return new JSONObject();
        return new JSONObject(stored);
    }

    private static String messageOf(Exception error) {
        String message = error.getMessage();
        if (message == null || message.trim().isEmpty()) message = error.getClass().getSimpleName();
        return message;
    }

    private static String failure(Exception error) {
        String message = messageOf(error);
        try { return new JSONObject().put("ok", false).put("error", message).toString(); }
        catch (JSONException ignored) { return "{\"ok\":false,\"error\":\"native service error\"}"; }
    }
}
