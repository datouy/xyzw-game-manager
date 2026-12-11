package com.datouy.xyzwgame;

import android.content.Context;
import android.content.res.AssetManager;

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

/** Loopback-only static asset server used by the visible and scheduler WebViews. */
final class LocalAssetServer {
    private final Context context;
    private ServerSocket serverSocket;
    private Thread acceptThread;
    private volatile boolean running;

    LocalAssetServer(Context context) {
        this.context = context.getApplicationContext();
    }

    String start() throws IOException {
        if (serverSocket != null && !serverSocket.isClosed()) {
            return baseUrl();
        }
        serverSocket = new ServerSocket();
        serverSocket.setReuseAddress(true);
        // Port 0 gives the visible console and the hidden scheduler separate
        // loopback origins, so their storage and bridges cannot be confused.
        serverSocket.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 24);
        running = true;
        acceptThread = new Thread(this::acceptLoop, "xyzw-assets");
        acceptThread.setDaemon(true);
        acceptThread.start();
        return baseUrl();
    }

    String baseUrl() {
        if (serverSocket == null) return "http://127.0.0.1/";
        return "http://127.0.0.1:" + serverSocket.getLocalPort() + "/";
    }

    void stop() {
        running = false;
        if (serverSocket != null) {
            try { serverSocket.close(); } catch (IOException ignored) { }
        }
        serverSocket = null;
        acceptThread = null;
    }

    private void acceptLoop() {
        final ServerSocket server = serverSocket;
        while (running && server != null && !server.isClosed()) {
            try {
                Socket socket = server.accept();
                Thread requestThread = new Thread(() -> serve(socket), "xyzw-asset-request");
                requestThread.setDaemon(true);
                requestThread.start();
            } catch (IOException error) {
                if (running) error.printStackTrace();
            }
        }
    }

    private void serve(Socket socket) {
        try (Socket connection = socket;
             InputStream input = new BufferedInputStream(connection.getInputStream());
             OutputStream output = new BufferedOutputStream(connection.getOutputStream())) {
            String requestLine = readLine(input, 4096);
            if (requestLine == null || requestLine.isEmpty()) return;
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
            if (query >= 0) rawPath = rawPath.substring(0, query);
            rawPath = URLDecoder.decode(rawPath, StandardCharsets.UTF_8.name());
            if (rawPath.isEmpty() || "/".equals(rawPath)) rawPath = "/console.html";
            if (!rawPath.startsWith("/") || rawPath.contains("..") || rawPath.indexOf('\\') >= 0) {
                writeText(output, 400, "Bad Request", "text/plain; charset=utf-8");
                return;
            }

            String assetPath = rawPath.substring(1);
            AssetManager assets = context.getAssets();
            try (InputStream asset = assets.open(assetPath)) {
                byte[] bytes = readAll(asset);
                writeHeaders(output, 200, "OK", contentType(assetPath), bytes.length);
                if ("GET".equals(method)) output.write(bytes);
                output.flush();
            } catch (IOException notFound) {
                if (!"HEAD".equals(method)) writeText(output, 404, "Not Found", "text/plain; charset=utf-8");
            }
        } catch (IOException ignored) {
            // The WebView can close a connection while navigating away.
        }
    }

    private static String readLine(InputStream input, int maxBytes) throws IOException {
        ByteArrayOutputStream line = new ByteArrayOutputStream();
        int value;
        while ((value = input.read()) != -1) {
            if (value == '\n') break;
            if (value != '\r') line.write(value);
            if (line.size() > maxBytes) throw new IOException("Request line too long");
        }
        if (value == -1 && line.size() == 0) return null;
        return line.toString(StandardCharsets.UTF_8.name());
    }

    private static byte[] readAll(InputStream input) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[16 * 1024];
        int count;
        while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
        return output.toByteArray();
    }

    private static void writeText(OutputStream output, int status, String message, String contentType) throws IOException {
        byte[] bytes = message.getBytes(StandardCharsets.UTF_8);
        writeHeaders(output, status, message, contentType, bytes.length);
        output.write(bytes);
        output.flush();
    }

    private static void writeHeaders(OutputStream output, int status, String reason, String contentType, int length)
            throws IOException {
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
