package com.datouy.xyzwgame;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.io.IOException;
import java.util.Locale;

/** Visible console WebView. The privileged bridges stay on its loopback origin. */
public final class MainActivity extends Activity {
    static final String EXTRA_REQUEST_NOTIFICATIONS = "com.datouy.xyzwgame.REQUEST_NOTIFICATIONS";
    private static final int FILE_CHOOSER_REQUEST = 1001;
    private static final int NOTIFICATION_PERMISSION_REQUEST = 1002;

    private WebView webView;
    private LocalAssetServer assetServer;
    private ValueCallback<Uri[]> filePathCallback;
    private String pageOrigin = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        getWindow().setStatusBarColor(Color.rgb(245, 244, 240));
        getWindow().setNavigationBarColor(Color.rgb(245, 244, 240));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
        }
        int systemUiVisibility = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            systemUiVisibility |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        }
        getWindow().getDecorView().setSystemUiVisibility(systemUiVisibility);

        assetServer = new LocalAssetServer(getApplicationContext());
        final String baseUrl;
        try {
            baseUrl = assetServer.start();
        } catch (IOException error) {
            throw new IllegalStateException("无法启动本地页面服务", error);
        }
        pageOrigin = originOf(baseUrl);

        webView = new WebView(this);
        webView.setBackgroundColor(Color.rgb(245, 244, 240));
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(245, 244, 240));
        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            root.setOnApplyWindowInsetsListener((view, windowInsets) -> {
                Insets bars = windowInsets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return windowInsets;
            });
        }

        configureWebView();
        if (savedInstanceState == null) {
            webView.loadUrl(baseUrl + "console.html");
        } else {
            webView.restoreState(savedInstanceState);
            restoreOnCurrentOrigin(baseUrl);
        }
        requestNotificationsIfNeeded(getIntent());
    }

    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            settings.setSafeBrowsingEnabled(true);
        }

        WebView.setWebContentsDebuggingEnabled(false);
        webView.addJavascriptInterface(new NativeVault(getApplicationContext()), "XyzwNativeVault");
        webView.addJavascriptInterface(new NativeState(getApplicationContext()), "XyzwNativeState");
        webView.addJavascriptInterface(new NativeLease(getApplicationContext(), true), "XyzwNativeLease");
        webView.addJavascriptInterface(
                new NativeService(getApplicationContext(), null, false),
                "XyzwNativeService");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleNavigation(request.getUrl());
            }

            @SuppressWarnings("deprecation")
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleNavigation(Uri.parse(url));
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                if (!isPageOrigin(Uri.parse(url))) {
                    // Defense in depth for redirects that bypass the regular
                    // navigation callback. Remote documents never get bridges.
                    view.stopLoading();
                    openExternally(Uri.parse(url));
                }
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(
                    WebView view,
                    ValueCallback<Uri[]> callback,
                    FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;

                Intent pickFile = new Intent(Intent.ACTION_GET_CONTENT);
                pickFile.addCategory(Intent.CATEGORY_OPENABLE);
                pickFile.setType("*/*");
                if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    pickFile.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }
                startActivityForResult(
                        Intent.createChooser(pickFile, getString(R.string.choose_bin)),
                        FILE_CHOOSER_REQUEST);
                return true;
            }
        });
    }

    /**
     * A restored WebView points at the old ephemeral port. Reload the same
     * console route on the new loopback origin instead of leaving a dead page.
     */
    private void restoreOnCurrentOrigin(String baseUrl) {
        Uri restored = Uri.parse(webView.getUrl() == null ? "" : webView.getUrl());
        if (isPageOrigin(restored)) return;
        String fragment = restored.getFragment();
        webView.loadUrl(baseUrl + "console.html"
                + (fragment == null || fragment.isEmpty() ? "" : "#" + fragment));
    }

    private boolean handleNavigation(Uri uri) {
        if (isPageOrigin(uri)) return false;
        openExternally(uri);
        return true;
    }

    private boolean isPageOrigin(Uri uri) {
        if (uri == null || pageOrigin.isEmpty()) return false;
        return pageOrigin.equals(originOf(uri));
    }

    private static String originOf(Uri uri) {
        if (uri == null || uri.getScheme() == null || uri.getHost() == null) return "";
        return uri.getScheme().toLowerCase(Locale.ROOT)
                + "://" + uri.getHost().toLowerCase(Locale.ROOT)
                + ":" + uri.getPort();
    }

    private static String originOf(String url) {
        return originOf(Uri.parse(url));
    }

    private void openExternally(Uri uri) {
        if (uri == null || uri.getScheme() == null) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (RuntimeException ignored) {
            // Unsupported custom schemes should not crash the app.
        }
    }

    private void requestNotificationsIfNeeded(Intent intent) {
        if (intent == null || !intent.getBooleanExtra(EXTRA_REQUEST_NOTIFICATIONS, false)) return;
        intent.removeExtra(EXTRA_REQUEST_NOTIFICATIONS);
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return;
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return;
        requestPermissions(
                new String[]{Manifest.permission.POST_NOTIFICATIONS},
                NOTIFICATION_PERMISSION_REQUEST);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        requestNotificationsIfNeeded(intent);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode != FILE_CHOOSER_REQUEST) {
            super.onActivityResult(requestCode, resultCode, data);
            return;
        }
        if (filePathCallback == null) return;

        Uri[] result = null;
        if (resultCode == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                int count = data.getClipData().getItemCount();
                result = new Uri[count];
                for (int index = 0; index < count; index++) {
                    result[index] = data.getClipData().getItemAt(index).getUri();
                }
            } else if (data.getData() != null) {
                result = new Uri[]{data.getData()};
            }
        }
        filePathCallback.onReceiveValue(result);
        filePathCallback = null;
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        webView.saveState(outState);
        super.onSaveInstanceState(outState);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
    }

    @Override
    protected void onPause() {
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (filePathCallback != null) {
            filePathCallback.onReceiveValue(null);
            filePathCallback = null;
        }
        if (webView != null) {
            webView.removeJavascriptInterface("XyzwNativeVault");
            webView.removeJavascriptInterface("XyzwNativeState");
            webView.removeJavascriptInterface("XyzwNativeLease");
            webView.removeJavascriptInterface("XyzwNativeService");
            webView.destroy();
            webView = null;
        }
        if (assetServer != null) {
            assetServer.stop();
            assetServer = null;
        }
        // The scheduler is an independent foreground service. Destroying the
        // visible Activity intentionally does not stop an enabled service.
        super.onDestroy();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }
}
