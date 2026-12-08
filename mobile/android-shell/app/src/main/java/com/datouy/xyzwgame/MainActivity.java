package com.datouy.xyzwgame;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.res.AssetManager;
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

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

public final class MainActivity extends Activity {
    private static final int FILE_CHOOSER_REQUEST = 1001;
    private static final int LOCAL_HTTP_PORT = 28765;

    private WebView webView;
    private LocalAssetServer assetServer;
    private ValueCallback<Uri[]> filePathCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        getWindow().setStatusBarColor(Color.rgb(245, 244, 240));
        getWindow().setNavigationBarColor(Color.rgb(245, 244, 240));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
        }
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);

        assetServer = new LocalAssetServer(getApplicationContext());
        String startUrl;
        try {
            startUrl = assetServer.start();
        } catch (IOException error) {
            throw new IllegalStateException("无法启动本地页面服务", error);
        }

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

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setSupportMultipleWindows(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);

        WebView.setWebContentsDebuggingEnabled(false);
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return openExternalSchemeIfNeeded(request.getUrl());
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

        if (savedInstanceState == null) {
            webView.loadUrl(startUrl + "console.html");
        } else {
            webView.restoreState(savedInstanceState);
        }
    }

    private boolean openExternalSchemeIfNeeded(Uri uri) {
        if (uri == null) {
            return false;
        }
        String scheme = uri.getScheme();
        String host = uri.getHost();
        boolean webUrl = "http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme);
        boolean loopback = "127.0.0.1".equals(host) || "localhost".equalsIgnoreCase(host);
        if (webUrl && loopback) return false;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (RuntimeException ignored) {
            // Unsupported custom schemes should not crash the app.
        }
        return true;
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode != FILE_CHOOSER_REQUEST) {
            super.onActivityResult(requestCode, resultCode, data);
            return;
        }
        if (filePathCallback == null) {
            return;
        }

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
        if (webView != null) {
            webView.onResume();
        }
    }

    @Override
    protected void onPause() {
        if (webView != null) {
            webView.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (filePathCallback != null) {
            filePathCallback.onReceiveValue(null);
            filePathCallback = null;
        }
        if (assetServer != null) {
            assetServer.stop();
        }
        if (webView != null) {
            webView.destroy();
        }
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    private static final class LocalAssetServer {
        private final Context context;
        private ServerSocket serverSocket;
        private Thread acceptThread;
        private volatile boolean running;

        LocalAssetServer(Context context) {
            this.context = context;
        }

        String start() throws IOException {
            serverSocket = new ServerSocket();
            serverSocket.setReuseAddress(true);
            serverSocket.bind(
                    new InetSocketAddress(InetAddress.getByName("127.0.0.1"), LOCAL_HTTP_PORT),
                    24);
            running = true;
            acceptThread = new Thread(this::acceptLoop, "xyzw-assets");
            acceptThread.setDaemon(true);
            acceptThread.start();
            return "http://127.0.0.1:" + serverSocket.getLocalPort() + "/";
        }

        void stop() {
            running = false;
            if (serverSocket != null) {
                try {
                    serverSocket.close();
                } catch (IOException ignored) {
                }
            }
        }

        private void acceptLoop() {
            while (running) {
                try {
                    Socket socket = serverSocket.accept();
                    Thread requestThread = new Thread(() -> serve(socket), "xyzw-asset-request");
                    requestThread.setDaemon(true);
                    requestThread.start();
                } catch (IOException error) {
                    if (running) {
                        error.printStackTrace();
                    }
                }
            }
        }

        private void serve(Socket socket) {
            try (Socket connection = socket;
                 InputStream input = new BufferedInputStream(connection.getInputStream());
                 OutputStream output = new BufferedOutputStream(connection.getOutputStream())) {
                String requestLine = readLine(input, 4096);
                if (requestLine == null || requestLine.isEmpty()) {
                    return;
                }
                String[] parts = requestLine.split(" ", 3);
                if (parts.length < 2) {
                    writeText(output, 400, "Bad Request", "text/plain; charset=utf-8");
                    return;
                }

                String ignored;
                while ((ignored = readLine(input, 8192)) != null && !ignored.isEmpty()) {
                    // Consume request headers.
                }

                String method = parts[0].toUpperCase(Locale.ROOT);
                if (!"GET".equals(method) && !"HEAD".equals(method)) {
                    writeText(output, 405, "Method Not Allowed", "text/plain; charset=utf-8");
                    return;
                }

                String rawPath = parts[1];
                int query = rawPath.indexOf('?');
                if (query >= 0) {
                    rawPath = rawPath.substring(0, query);
                }
                rawPath = URLDecoder.decode(rawPath, StandardCharsets.UTF_8.name());
                if (rawPath.isEmpty() || "/".equals(rawPath)) {
                    rawPath = "/console.html";
                }
                if (!rawPath.startsWith("/") || rawPath.contains("..") || rawPath.indexOf('\\') >= 0) {
                    writeText(output, 400, "Bad Request", "text/plain; charset=utf-8");
                    return;
                }

                String assetPath = rawPath.substring(1);
                AssetManager assets = context.getAssets();
                try (InputStream asset = assets.open(assetPath)) {
                    byte[] bytes = readAll(asset);
                    writeHeaders(output, 200, "OK", contentType(assetPath), bytes.length);
                    if ("GET".equals(method)) {
                        output.write(bytes);
                    }
                    output.flush();
                } catch (IOException notFound) {
                    if (!"HEAD".equals(method)) {
                        writeText(output, 404, "Not Found", "text/plain; charset=utf-8");
                    }
                }
            } catch (IOException ignored) {
                // The browser can close a connection while navigating away.
            }
        }

        private static String readLine(InputStream input, int maxBytes) throws IOException {
            ByteArrayOutputStream line = new ByteArrayOutputStream();
            int value;
            while ((value = input.read()) != -1) {
                if (value == '\n') {
                    break;
                }
                if (value != '\r') {
                    line.write(value);
                }
                if (line.size() > maxBytes) {
                    throw new IOException("Request line too long");
                }
            }
            if (value == -1 && line.size() == 0) {
                return null;
            }
            return line.toString(StandardCharsets.UTF_8.name());
        }

        private static byte[] readAll(InputStream input) throws IOException {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[16 * 1024];
            int count;
            while ((count = input.read(buffer)) != -1) {
                output.write(buffer, 0, count);
            }
            return output.toByteArray();
        }

        private static void writeText(
                OutputStream output, int status, String message, String contentType) throws IOException {
            byte[] bytes = message.getBytes(StandardCharsets.UTF_8);
            writeHeaders(output, status, message, contentType, bytes.length);
            output.write(bytes);
            output.flush();
        }

        private static void writeHeaders(
                OutputStream output,
                int status,
                String reason,
                String contentType,
                int length) throws IOException {
            String headers = "HTTP/1.1 " + status + " " + reason + "\r\n"
                    + "Content-Type: " + contentType + "\r\n"
                    + "Content-Length: " + length + "\r\n"
                    + "Cache-Control: no-store\r\n"
                    + "X-Content-Type-Options: nosniff\r\n"
                    + "Connection: close\r\n\r\n";
            output.write(headers.getBytes(StandardCharsets.US_ASCII));
        }

        private static String contentType(String path) {
            String lower = path.toLowerCase(Locale.ROOT);
            if (lower.endsWith(".html")) return "text/html; charset=utf-8";
            if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "text/javascript; charset=utf-8";
            if (lower.endsWith(".css")) return "text/css; charset=utf-8";
            if (lower.endsWith(".json")) return "application/json; charset=utf-8";
            if (lower.endsWith(".svg")) return "image/svg+xml";
            if (lower.endsWith(".png")) return "image/png";
            if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
            if (lower.endsWith(".webp")) return "image/webp";
            if (lower.endsWith(".ico")) return "image/x-icon";
            if (lower.endsWith(".woff")) return "font/woff";
            if (lower.endsWith(".woff2")) return "font/woff2";
            return "application/octet-stream";
        }
    }
}
