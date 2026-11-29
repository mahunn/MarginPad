package com.marginpad.app;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.res.AssetManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.MotionEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

@SuppressWarnings("deprecation")
public class MainActivity extends Activity {
    private static final int FILE_CHOOSER_REQUEST_CODE = 1001;
    private static final String VIRTUAL_HOST = "appassets.marginpad.local";
    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;

    // Hardware S Pen state tracked directly from Samsung Wacom digitizer
    // MotionEvents
    private volatile boolean sPenDetected = false;
    private volatile boolean sPenBarrelDown = false;
    private boolean lastNotifiedBarrel = false;
    private boolean lastNotifiedDetected = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        window.setStatusBarColor(0xFF0A0D14);
        window.setNavigationBarColor(0xFF0A0D14);

        webView = new WebView(this);
        webView.setBackgroundColor(0xFF06070B);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        // Prevent Android WebView from hijacking S Pen barrel-button presses as
        // long-click text selection
        webView.setLongClickable(false);
        webView.setHapticFeedbackEnabled(false);
        webView.setOnLongClickListener(v -> true);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setAllowFileAccessFromFileURLs(true);
        settings.setAllowUniversalAccessFromFileURLs(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        webView.addJavascriptInterface(new AndroidBridge(), "MarginPadAndroid");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && VIRTUAL_HOST.equalsIgnoreCase(uri.getHost())) {
                    String path = uri.getPath();
                    if (path == null || path.isEmpty() || "/".equals(path)) {
                        path = "/index.html";
                    }

                    // Disable PWA service worker inside native APK (all assets are already local)
                    if ("/registerSW.js".equals(path) || "/sw.js".equals(path)) {
                        byte[] noop = "/* native apk */".getBytes(StandardCharsets.UTF_8);
                        return new WebResourceResponse(
                                "application/javascript",
                                "UTF-8",
                                new ByteArrayInputStream(noop));
                    }

                    if (path.startsWith("/api/")) {
                        byte[] body = "{\"error\":\"NO_SERVER_KEY\"}".getBytes(StandardCharsets.UTF_8);
                        WebResourceResponse resp = new WebResourceResponse(
                                "application/json",
                                "UTF-8",
                                new ByteArrayInputStream(body));
                        resp.setStatusCodeAndReasonPhrase(501, "Not Configured");
                        return resp;
                    }

                    String assetPath = "www" + path;
                    try {
                        AssetManager am = getAssets();
                        InputStream is = am.open(assetPath);
                        String mime = guessMimeType(path);
                        WebResourceResponse response = new WebResourceResponse(mime, "UTF-8", is);
                        Map<String, String> headers = new HashMap<>();
                        headers.put("Access-Control-Allow-Origin", "*");
                        headers.put("Cache-Control", "no-cache");
                        response.setResponseHeaders(headers);
                        return response;
                    } catch (Exception e) {
                        byte[] notFound = "Not Found".getBytes(StandardCharsets.UTF_8);
                        WebResourceResponse resp = new WebResourceResponse(
                                "text/plain",
                                "UTF-8",
                                new ByteArrayInputStream(notFound));
                        resp.setStatusCodeAndReasonPhrase(404, "Not Found");
                        return resp;
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(
                    WebView webView,
                    ValueCallback<Uri[]> filePathCallback,
                    FileChooserParams fileChooserParams) {
                if (MainActivity.this.filePathCallback != null) {
                    MainActivity.this.filePathCallback.onReceiveValue(null);
                }
                MainActivity.this.filePathCallback = filePathCallback;

                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                String[] acceptTypes = fileChooserParams != null ? fileChooserParams.getAcceptTypes() : null;
                if (acceptTypes != null && acceptTypes.length > 0 && acceptTypes[0] != null
                        && !acceptTypes[0].isEmpty()) {
                    intent.setType(acceptTypes[0]);
                }

                try {
                    startActivityForResult(Intent.createChooser(intent, "Select File"), FILE_CHOOSER_REQUEST_CODE);
                    return true;
                } catch (Exception e) {
                    MainActivity.this.filePathCallback = null;
                    return false;
                }
            }
        });

        setContentView(webView);
        webView.loadUrl("https://" + VIRTUAL_HOST + "/index.html");
    }

    private boolean inspectSPenMotionEvent(MotionEvent ev) {
        if (ev == null || ev.getPointerCount() == 0)
            return false;
        int toolType = ev.getToolType(0);
        boolean isStylus = toolType == MotionEvent.TOOL_TYPE_STYLUS
                || toolType == MotionEvent.TOOL_TYPE_ERASER;
        if (!isStylus) {
            return false;
        }

        sPenDetected = true;
        int buttonState = ev.getButtonState();
        int actionMasked = ev.getActionMasked();

        boolean barrel = toolType == MotionEvent.TOOL_TYPE_ERASER
                || (buttonState & (MotionEvent.BUTTON_STYLUS_PRIMARY
                        | MotionEvent.BUTTON_STYLUS_SECONDARY
                        | MotionEvent.BUTTON_SECONDARY)) != 0
                || actionMasked == 211
                || actionMasked == 212;

        if (actionMasked == MotionEvent.ACTION_UP || actionMasked == MotionEvent.ACTION_CANCEL) {
            // Keep barrel state true during the final UP event if it was active, then reset
            // after
            boolean wasDown = sPenBarrelDown || barrel;
            sPenBarrelDown = barrel;
            syncSPenStateToJs(sPenDetected, barrel);
            return wasDown;
        }

        sPenBarrelDown = barrel;
        syncSPenStateToJs(sPenDetected, barrel);
        return barrel;
    }

    private void syncSPenStateToJs(boolean detected, boolean barrel) {
        if (webView == null)
            return;
        if (detected == lastNotifiedDetected && barrel == lastNotifiedBarrel)
            return;
        lastNotifiedDetected = detected;
        lastNotifiedBarrel = barrel;
        final String js = "window.__sPenDetected=" + detected
                + ";window.__sPenBarrelActive=" + barrel
                + ";window.dispatchEvent(new CustomEvent('spen-hardware-state',{detail:{detected:"
                + detected + ",barrel:" + barrel + "}}));";
        webView.post(() -> webView.evaluateJavascript(js, null));
    }

    @Override
    public boolean dispatchGenericMotionEvent(MotionEvent ev) {
        inspectSPenMotionEvent(ev);
        return super.dispatchGenericMotionEvent(ev);
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent ev) {
        boolean isBarrelEraser = inspectSPenMotionEvent(ev);
        if (isBarrelEraser && ev != null) {
            // Normalize MotionEvent buttonState to BUTTON_PRIMARY and TOOL_TYPE_STYLUS
            // so Android WebView never blocks the pointer stream or triggers
            // text-selection/contextmenu
            // while JS reads window.__sPenBarrelActive /
            // MarginPadAndroid.isSPenButtonDown() to erase at 120Hz!
            int pointerCount = ev.getPointerCount();
            MotionEvent.PointerProperties[] props = new MotionEvent.PointerProperties[pointerCount];
            MotionEvent.PointerCoords[] coords = new MotionEvent.PointerCoords[pointerCount];
            for (int i = 0; i < pointerCount; i++) {
                props[i] = new MotionEvent.PointerProperties();
                ev.getPointerProperties(i, props[i]);
                if (props[i].toolType == MotionEvent.TOOL_TYPE_ERASER) {
                    props[i].toolType = MotionEvent.TOOL_TYPE_STYLUS;
                }
                coords[i] = new MotionEvent.PointerCoords();
                ev.getPointerCoords(i, coords[i]);
            }
            int cleanAction = ev.getAction();
            MotionEvent cleanEv = MotionEvent.obtain(
                    ev.getDownTime(),
                    ev.getEventTime(),
                    cleanAction,
                    pointerCount,
                    props,
                    coords,
                    ev.getMetaState(),
                    MotionEvent.BUTTON_PRIMARY,
                    ev.getXPrecision(),
                    ev.getYPrecision(),
                    ev.getDeviceId(),
                    ev.getEdgeFlags(),
                    ev.getSource(),
                    ev.getFlags());
            try {
                return super.dispatchTouchEvent(cleanEv);
            } finally {
                cleanEv.recycle();
                if (ev.getActionMasked() == MotionEvent.ACTION_UP
                        || ev.getActionMasked() == MotionEvent.ACTION_CANCEL) {
                    sPenBarrelDown = false;
                    syncSPenStateToJs(sPenDetected, false);
                }
            }
        }
        return super.dispatchTouchEvent(ev);
    }

    private static String guessMimeType(String path) {
        String lower = path.toLowerCase();
        if (lower.endsWith(".html"))
            return "text/html";
        if (lower.endsWith(".js") || lower.endsWith(".mjs"))
            return "application/javascript";
        if (lower.endsWith(".css"))
            return "text/css";
        if (lower.endsWith(".svg"))
            return "image/svg+xml";
        if (lower.endsWith(".json") || lower.endsWith(".webmanifest"))
            return "application/json";
        if (lower.endsWith(".woff2"))
            return "font/woff2";
        if (lower.endsWith(".woff"))
            return "font/woff";
        if (lower.endsWith(".ttf"))
            return "font/ttf";
        if (lower.endsWith(".png"))
            return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg"))
            return "image/jpeg";
        return "application/octet-stream";
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST_CODE) {
            if (filePathCallback != null) {
                Uri[] results = null;
                if (resultCode == Activity.RESULT_OK && data != null && data.getData() != null) {
                    results = new Uri[] { data.getData() };
                }
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    public class AndroidBridge {
        @JavascriptInterface
        public boolean isSPenButtonDown() {
            return sPenBarrelDown;
        }

        @JavascriptInterface
        public boolean isSPenDetected() {
            return sPenDetected;
        }

        @JavascriptInterface
        public void saveBase64File(final String base64OrDataUri, final String fileName, final String mimeType) {
            runOnUiThread(() -> {
                try {
                    String pureBase64 = base64OrDataUri;
                    int commaIdx = pureBase64.indexOf(',');
                    if (commaIdx != -1) {
                        pureBase64 = pureBase64.substring(commaIdx + 1);
                    }
                    byte[] bytes = Base64.decode(pureBase64, Base64.DEFAULT);

                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        ContentValues values = new ContentValues();
                        values.put(MediaStore.Downloads.DISPLAY_NAME, fileName);
                        values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
                        values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);

                        ContentResolver resolver = getContentResolver();
                        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                        if (uri != null) {
                            try (OutputStream os = resolver.openOutputStream(uri)) {
                                if (os != null) {
                                    os.write(bytes);
                                }
                            }
                            Toast.makeText(MainActivity.this, "Saved to Downloads: " + fileName, Toast.LENGTH_SHORT)
                                    .show();
                            return;
                        }
                    }

                    File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                    if (dir != null) {
                        File out = new File(dir, fileName);
                        try (FileOutputStream fos = new FileOutputStream(out)) {
                            fos.write(bytes);
                        }
                        Toast.makeText(MainActivity.this, "Saved: " + out.getAbsolutePath(), Toast.LENGTH_SHORT).show();
                    }
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Save failed: " + e.getMessage(), Toast.LENGTH_SHORT).show();
                }
            });
        }
    }
}
