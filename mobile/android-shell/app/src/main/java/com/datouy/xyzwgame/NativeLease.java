package com.datouy.xyzwgame;

import android.content.Context;
import android.webkit.JavascriptInterface;

import org.json.JSONException;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Process-wide account connection leases.
 *
 * The visible console and the scheduler service use different WebViews, so a
 * browser-only lock is not a sufficient boundary. Only a SHA-256 digest of the
 * account identity is retained in memory; the process restart clears all
 * leases together with the connections they protect.
 */
final class NativeLease {
    private static final long DEFAULT_TTL_MS = 5 * 60 * 1000L;
    private static final long MIN_TTL_MS = 30 * 1000L;
    private static final long MAX_TTL_MS = 15 * 60 * 1000L;
    private static final Map<String, Lease> LEASES = new ConcurrentHashMap<>();

    private final Context context;
    private final boolean allowForceRelease;

    NativeLease(Context context, boolean allowForceRelease) {
        this.context = context.getApplicationContext();
        this.allowForceRelease = allowForceRelease;
    }

    private static final class Lease {
        String owner;
        String source;
        long createdAt;
        long expiresAt;
    }

    @JavascriptInterface
    public String acquire(String payload) {
        try {
            JSONObject request = new JSONObject(String.valueOf(payload));
            String identity = request.optString("identity", "").trim();
            String owner = request.optString("owner", "").trim();
            if (identity.isEmpty() || owner.isEmpty()) throw new IllegalArgumentException("账号租约参数不完整");
            long ttlMs = clampTtl(request.optLong("ttlMs", DEFAULT_TTL_MS));
            String source = request.optString("source", "本地连接").trim();
            if (source.length() > 60) source = source.substring(0, 60);
            String key = digestIdentity(identity);
            long now = System.currentTimeMillis();
            synchronized (NativeLease.class) {
                Lease current = LEASES.get(key);
                if (current != null && current.expiresAt <= now) {
                    LEASES.remove(key);
                    current = null;
                }
                if (current != null && !current.owner.equals(owner)) {
                    return busy(current).toString();
                }
                if (current == null) {
                    current = new Lease();
                    current.owner = owner;
                    current.createdAt = now;
                    LEASES.put(key, current);
                }
                current.source = source.isEmpty() ? "本地连接" : source;
                current.expiresAt = now + ttlMs;
                return new JSONObject()
                        .put("ok", true)
                        .put("owner", owner)
                        .put("expiresAt", current.expiresAt)
                        .toString();
            }
        } catch (Exception error) {
            return failure(error);
        }
    }

    @JavascriptInterface
    public String renew(String payload) {
        try {
            JSONObject request = new JSONObject(String.valueOf(payload));
            String key = digestIdentity(request.optString("identity", ""));
            String owner = request.optString("owner", "").trim();
            long ttlMs = clampTtl(request.optLong("ttlMs", DEFAULT_TTL_MS));
            synchronized (NativeLease.class) {
                Lease current = LEASES.get(key);
                if (current == null || !current.owner.equals(owner) || current.expiresAt <= System.currentTimeMillis()) {
                    return new JSONObject().put("ok", false).put("error", "角色连接租约已失效").toString();
                }
                current.expiresAt = System.currentTimeMillis() + ttlMs;
                return new JSONObject().put("ok", true).put("expiresAt", current.expiresAt).toString();
            }
        } catch (Exception error) {
            return failure(error);
        }
    }

    @JavascriptInterface
    public String release(String payload) {
        try {
            JSONObject request = new JSONObject(String.valueOf(payload));
            String key = digestIdentity(request.optString("identity", ""));
            String owner = request.optString("owner", "").trim();
            synchronized (NativeLease.class) {
                Lease current = LEASES.get(key);
                if (current == null) return new JSONObject().put("ok", true).put("released", false).toString();
                if (!current.owner.equals(owner)) {
                    return new JSONObject().put("ok", false).put("error", "角色连接租约不属于当前连接").toString();
                }
                LEASES.remove(key);
                return new JSONObject().put("ok", true).put("released", true).toString();
            }
        } catch (Exception error) {
            return failure(error);
        }
    }

    @JavascriptInterface
    public String status(String payload) {
        try {
            JSONObject request = new JSONObject(String.valueOf(payload));
            String key = digestIdentity(request.optString("identity", ""));
            synchronized (NativeLease.class) {
                Lease current = LEASES.get(key);
                if (current == null || current.expiresAt <= System.currentTimeMillis()) {
                    if (current != null) LEASES.remove(key);
                    return new JSONObject().put("ok", true).put("locked", false).toString();
                }
                return new JSONObject()
                        .put("ok", true)
                        .put("locked", true)
                        .put("holder", holder(current))
                        .toString();
            }
        } catch (Exception error) {
            return failure(error);
        }
    }

    @JavascriptInterface
    public String forceRelease(String payload) {
        try {
            if (!allowForceRelease) {
                throw new SecurityException("后台调度页面不能强制释放其他连接的租约");
            }
            JSONObject request = new JSONObject(String.valueOf(payload));
            String key = digestIdentity(request.optString("identity", ""));
            synchronized (NativeLease.class) {
                Lease current = LEASES.remove(key);
                return new JSONObject()
                        .put("ok", true)
                        .put("released", current != null)
                        .put("holder", current == null ? JSONObject.NULL : holder(current))
                        .toString();
            }
        } catch (Exception error) {
            return failure(error);
        }
    }

    static void clearForTests() {
        LEASES.clear();
    }

    /** Stable, non-reversible public account handle used by scheduler state. */
    @JavascriptInterface
    public String digest(String payload) {
        try {
            JSONObject request = new JSONObject(String.valueOf(payload));
            return new JSONObject()
                    .put("ok", true)
                    .put("digest", digestIdentity(request.optString("value", "")))
                    .toString();
        } catch (Exception error) {
            return failure(error);
        }
    }

    private static JSONObject busy(Lease lease) throws JSONException {
        return new JSONObject()
                .put("ok", false)
                .put("error", "该角色已有连接，已拒绝重复登录")
                .put("holder", holder(lease));
    }

    private static JSONObject holder(Lease lease) throws JSONException {
        return new JSONObject()
                .put("source", lease.source)
                .put("since", lease.createdAt)
                .put("expiresAt", lease.expiresAt);
    }

    private static long clampTtl(long value) {
        if (value <= 0) return DEFAULT_TTL_MS;
        return Math.max(MIN_TTL_MS, Math.min(MAX_TTL_MS, value));
    }

    private static String digestIdentity(String identity) throws Exception {
        if (identity == null || identity.trim().isEmpty()) throw new IllegalArgumentException("账号缺少连接标识");
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] bytes = digest.digest(identity.trim().getBytes(StandardCharsets.UTF_8));
        StringBuilder result = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) result.append(String.format(Locale.ROOT, "%02x", value));
        return result.toString();
    }

    private static String failure(Exception error) {
        String message = error.getMessage();
        if (message == null || message.trim().isEmpty()) message = error.getClass().getSimpleName();
        try {
            return new JSONObject().put("ok", false).put("error", message).toString();
        } catch (JSONException ignored) {
            return "{\"ok\":false,\"error\":\"native lease error\"}";
        }
    }
}
