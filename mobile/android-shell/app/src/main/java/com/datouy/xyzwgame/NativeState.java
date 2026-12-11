package com.datouy.xyzwgame;

import android.content.Context;
import android.webkit.JavascriptInterface;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;

/** Encrypted JSON state shared by the visible console and scheduler service. */
final class NativeState {
    private static final int MAX_STATE_CHARS = 96 * 1024 * 1024;
    static final String ERROR_PREFIX = "__XYZW_STATE_ERROR__:";
    private final Context context;

    NativeState(Context context) {
        this.context = context.getApplicationContext();
    }

    static String read(Context context, String name) throws Exception {
        return VaultCipher.read(context.getApplicationContext(), name);
    }

    static void write(Context context, String name, String payload) throws Exception {
        VaultCipher.write(context.getApplicationContext(), name, payload);
    }

    static void delete(Context context, String name) throws Exception {
        VaultCipher.remove(context.getApplicationContext(), name);
    }

    /**
     * Read a persisted boolean without treating a damaged vault as either
     * enabled or disabled. A missing value uses the fallback; malformed or
     * unreadable data fails so callers can stop safely.
     */
    static boolean readBoolean(Context context, String name, boolean fallback) throws Exception {
        String value = read(context, name);
        if (value == null) return fallback;
        String normalized = value.trim();
        if ("true".equalsIgnoreCase(normalized)) return true;
        if ("false".equalsIgnoreCase(normalized)) return false;
        JSONObject object;
        try {
            object = new JSONObject(normalized);
        } catch (JSONException error) {
            throw new IOException("加密状态不是有效 JSON：" + name, error);
        }
        if (!object.has("enabled")) throw new IOException("加密状态缺少 enabled：" + name);
        Object enabled = object.get("enabled");
        if (!(enabled instanceof Boolean)) throw new IOException("加密状态 enabled 不是布尔值：" + name);
        return (Boolean) enabled;
    }

    static void writeBoolean(Context context, String name, boolean enabled) throws Exception {
        write(context, name, new JSONObject().put("enabled", enabled).toString());
    }

    @JavascriptInterface
    public String load(String name) {
        try {
            return VaultCipher.read(context, name);
        } catch (Exception error) {
            String message = error.getMessage();
            if (message == null || message.trim().isEmpty()) message = error.getClass().getSimpleName();
            return ERROR_PREFIX + message;
        }
    }

    @JavascriptInterface
    public String save(String name, String payload) {
        try {
            if (payload == null || payload.length() > MAX_STATE_CHARS) {
                throw new IllegalArgumentException("状态数据为空或超过限制");
            }
            VaultCipher.write(context, name, payload);
            return new JSONObject().put("ok", true).toString();
        } catch (Exception error) {
            return failure(error);
        }
    }

    @JavascriptInterface
    public String remove(String name) {
        try {
            VaultCipher.remove(context, name);
            return new JSONObject().put("ok", true).toString();
        } catch (Exception error) {
            return failure(error);
        }
    }

    private static String failure(Exception error) {
        String message = error.getMessage();
        if (message == null || message.trim().isEmpty()) message = error.getClass().getSimpleName();
        try { return new JSONObject().put("ok", false).put("error", message).toString(); }
        catch (JSONException ignored) { return "{\"ok\":false,\"error\":\"native state error\"}"; }
    }
}
