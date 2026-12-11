package com.datouy.xyzwgame;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Restores the foreground scheduler only when the user previously enabled it. */
public final class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? "" : intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
                && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) return;
        try {
            // A missing flag means the user never enabled the service. A
            // damaged flag is an error and must not silently start or skip it.
            if (!NativeState.readBoolean(context, "background-enabled", false)) return;
            SchedulerService.start(context);
        } catch (Exception ignored) {
            // Android can reject a background foreground-service start. The
            // visible console starts it again when the user opens the app.
        }
    }
}
