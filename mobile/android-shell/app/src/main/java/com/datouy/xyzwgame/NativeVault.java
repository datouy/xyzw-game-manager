package com.datouy.xyzwgame;

import android.content.Context;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.Iterator;

import javax.crypto.AEADBadTagException;

/** WebView bridge for the encrypted account and bin store. */
final class NativeVault {
    private static final String STORE = "credentials";
    private static final int MAX_BRIDGE_CHARS = 96 * 1024 * 1024;
    private static final Object STORE_LOCK = new Object();
    private final Context context;

    NativeVault(Context context) {
        this.context = context.getApplicationContext();
    }

    @JavascriptInterface
    public String load(String ignored) {
        synchronized (STORE_LOCK) {
            try {
                JSONObject value = readStored();
                value.put("ok", true);
                value.put("kind", "android-keystore");
                return value.toString();
            } catch (Exception error) {
                return failure(error).toString();
            }
        }
    }

    @JavascriptInterface
    public String save(String payload) {
        synchronized (STORE_LOCK) {
            try {
                if (payload == null || payload.length() > MAX_BRIDGE_CHARS) {
                    throw new IllegalArgumentException("凭证数据为空或超过限制");
                }
                JSONObject incoming = new JSONObject(payload);
                JSONArray accounts = incoming.optJSONArray("accounts");
                JSONObject bins = incoming.optJSONObject("bins");
                if (accounts == null) accounts = new JSONArray();
                if (bins == null) bins = new JSONObject();

                JSONObject value;
                if (incoming.optBoolean("replace", false)) {
                    value = new JSONObject();
                    value.put("accounts", accounts);
                    value.put("bins", bins);
                } else {
                    value = readStored();
                    value.put("accounts", mergeAccounts(value.optJSONArray("accounts"), accounts));
                    value.put("bins", mergeBins(value.optJSONObject("bins"), bins));
                }
                value.put("version", 1);
                value.put("kind", "android-keystore");
                value.put("updatedAt", System.currentTimeMillis());
                VaultCipher.write(context, STORE, value.toString());
                return new JSONObject()
                        .put("ok", true)
                        .put("kind", "android-keystore")
                        .put("accounts", value.getJSONArray("accounts").length())
                        .put("bins", value.getJSONObject("bins").length())
                        .toString();
            } catch (Exception error) {
                return failure(error).toString();
            }
        }
    }

    @JavascriptInterface
    public String clear(String ignored) {
        synchronized (STORE_LOCK) {
            VaultCipher.remove(context, STORE);
            try {
                return new JSONObject().put("ok", true).put("kind", "android-keystore").toString();
            } catch (JSONException error) {
                return failure(error).toString();
            }
        }
    }

    @JavascriptInterface
    public String status(String ignored) {
        boolean available = VaultCipher.available();
        try {
            return new JSONObject()
                    .put("ok", available)
                    .put("available", available)
                    .put("kind", "android-keystore")
                    .put("encrypted", true)
                    .put("hasData", VaultCipher.exists(context, STORE))
                    .toString();
        } catch (JSONException error) {
            return failure(error).toString();
        }
    }

    private JSONObject readStored() throws Exception {
        try {
            String stored = VaultCipher.read(context, STORE);
            if (stored == null) return empty();
            JSONObject value = new JSONObject(stored);
            if (!value.has("accounts")) value.put("accounts", new JSONArray());
            if (!value.has("bins")) value.put("bins", new JSONObject());
            return value;
        } catch (AEADBadTagException error) {
            // Releases built before the IV fix encrypted with one IV but wrote
            // another. The ciphertext can no longer be recovered, so move the
            // unusable file aside and let the next successful write start clean.
            VaultCipher.quarantine(context, STORE);
            return empty().put("recovered", true);
        }
    }

    private static JSONObject empty() throws JSONException {
        return new JSONObject()
                .put("ok", true)
                .put("kind", "android-keystore")
                .put("version", 1)
                .put("accounts", new JSONArray())
                .put("bins", new JSONObject());
    }

    private static String accountKey(JSONObject account) {
        for (String key : new String[]{"roleId", "uid", "id", "name"}) {
            String value = account.optString(key, "").trim();
            if (!value.isEmpty()) return key + ":" + value;
        }
        return "index:" + account.toString().hashCode();
    }

    private static JSONArray mergeAccounts(JSONArray current, JSONArray incoming) throws JSONException {
        JSONArray result = new JSONArray();
        java.util.LinkedHashMap<String, JSONObject> rows = new java.util.LinkedHashMap<>();
        if (current != null) {
            for (int index = 0; index < current.length(); index++) {
                JSONObject row = current.optJSONObject(index);
                if (row != null) rows.put(accountKey(row), row);
            }
        }
        for (int index = 0; index < incoming.length(); index++) {
            JSONObject row = incoming.optJSONObject(index);
            if (row != null) rows.put(accountKey(row), row);
        }
        for (JSONObject row : rows.values()) result.put(row);
        return result;
    }

    private static JSONObject mergeBins(JSONObject current, JSONObject incoming) throws JSONException {
        JSONObject result = new JSONObject();
        if (current != null) {
            Iterator<String> keys = current.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                result.put(key, current.get(key));
            }
        }
        Iterator<String> keys = incoming.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            result.put(key, incoming.get(key));
        }
        return result;
    }

    private static JSONObject failure(Exception error) {
        String message = error.getMessage();
        if (message == null || message.trim().isEmpty()) message = error.getClass().getSimpleName();
        try {
            return new JSONObject().put("ok", false).put("error", message);
        } catch (JSONException ignored) {
            return new JSONObject();
        }
    }
}
