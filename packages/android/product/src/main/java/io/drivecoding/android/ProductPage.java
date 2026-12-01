package io.drivecoding.android;

import android.graphics.Bitmap;
import android.net.http.SslError;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.util.Collections;
import java.util.function.Consumer;
import org.json.JSONObject;

final class ProductPage {
    private static final String BRIDGE_NAME = "DriveCodingMicrophone";
    private static final long PROFILE_CHECK_TIMEOUT_MS = 3_000;
    // Matches the policy served by registerFrontend and tested against its actual GET.
    private static final String CHECK_AUDIO_PROFILE = """
        expectedUrl => {
            if (window.top !== window || location.href !== expectedUrl || window.length !== 0) return false;
            const meta = document.head?.firstElementChild;
            if (!meta?.matches('meta[http-equiv="Content-Security-Policy"][data-drive-coding-android-profile="3"]')) {
                return false;
            }
            const policy = meta.getAttribute('content') ?? '';
            const prefix = "frame-src 'none'; child-src 'none'; object-src 'none'; script-src 'self' 'wasm-unsafe-eval'";
            const suffix = "; script-src-attr 'none'; worker-src 'self' blob:";
            return policy.startsWith(prefix) && policy.endsWith(suffix)
                && /^(?: 'sha256-[A-Za-z0-9+/]{43}=')*$/.test(policy.slice(prefix.length, -suffix.length));
        }
        """;
    private final ProductActivity activity;
    private final NavigationPolicy navigation = new NavigationPolicy(BuildConfig.APP_ORIGIN, BuildConfig.ACCESS_ORIGIN);
    private final Handler timer = new Handler(Looper.getMainLooper());
    private record PendingCapture(PermissionRequest request, CapturePermit.Grant grant) {}
    private WebView web;
    private AudioBridge audio;
    private PendingCapture pendingCapture;
    private boolean closing;

    ProductPage(ProductActivity activity) {
        this.activity = activity;
    }

    boolean open() {
        try {
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return false;
            web = new WebView(activity);
            configure();
            audio = new AudioBridge(activity, this::verifyAudioDocument,
                () -> activity.showError(this, R.string.renderer_failed));
            WebViewCompat.addWebMessageListener(
                web, BRIDGE_NAME, Collections.singleton(BuildConfig.APP_ORIGIN),
                (view, message, source, mainFrame, reply) -> {
                    if (!closing && view == web && navigation.acceptsAudioMessage(
                        view.getUrl(), mainFrame, source.toString())) {
                        audio.onMessage(message, reply);
                        discardRevokedCapture(audio.captureGrant());
                    }
                }
            );
            activity.setContentView(web);
            String url = BuildConfig.APP_ORIGIN + "/";
            navigation.expectMainFrame(url);
            web.loadUrl(url);
            return true;
        } catch (RuntimeException error) {
            return false;
        }
    }

    @SuppressWarnings("SetJavaScriptEnabled")
    private void configure() {
        WebSettings settings = web.getSettings();
        settings.setUserAgentString(settings.getUserAgentString() + " DriveCodingAndroid/1");
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setGeolocationEnabled(false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) settings.setSafeBrowsingEnabled(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);

        web.setWebViewClient(new ProductNavigation());
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                requestCapture(request);
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingCapture != null && pendingCapture.request() == request) pendingCapture = null;
            }
        });
    }

    private void requestCapture(PermissionRequest request) {
        String[] resources = request.getResources();
        if (closing || !navigation.isAppOrigin(request.getOrigin().toString())
            || resources.length != 1 || !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0])) {
            request.deny();
            return;
        }
        var grant = audio.captureGrant();
        discardRevokedCapture(grant);
        if (grant == null || pendingCapture != null) {
            request.deny();
            return;
        }
        // PermissionRequest exposes origin and resources only. Check the current top-level
        // document again before committing this grant. The served CSP isolates subframes.
        var capture = new PendingCapture(request, grant);
        pendingCapture = capture;
        verifyAudioDocument(verified -> {
            if (pendingCapture != capture) return;
            pendingCapture = null;
            if (verified && audio.consumeCaptureGrant(grant)) {
                request.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
            } else {
                request.deny();
            }
        });
    }

    private void discardRevokedCapture(CapturePermit.Grant currentGrant) {
        if (pendingCapture != null && pendingCapture.grant() != currentGrant) denyPendingCapture();
    }

    private void verifyAudioDocument(Consumer<Boolean> result) {
        WebView view = web;
        var document = closing || view == null ? null : navigation.audioDocument(view.getUrl());
        if (document == null) {
            result.accept(false);
            return;
        }
        class ProfileCheck implements Runnable {
            private boolean completed;

            void finish(boolean verified) {
                if (completed) return;
                completed = true;
                timer.removeCallbacks(this);
                result.accept(verified);
            }

            @Override public void run() { finish(false); }
        }
        var check = new ProfileCheck();
        timer.postDelayed(check, PROFILE_CHECK_TIMEOUT_MS);
        try {
            // Read the actual committed HTML, without a second HTTP request or a cached verdict.
            view.evaluateJavascript("(" + CHECK_AUDIO_PROFILE + ")(" + JSONObject.quote(document.url()) + ")",
                value -> check.finish(!closing && view == web
                    && navigation.acceptsAudioProfile(document, view.getUrl(), value)));
        } catch (RuntimeException unavailableDocument) {
            check.finish(false);
        }
    }

    private void denyPendingCapture() {
        var capture = pendingCapture;
        pendingCapture = null;
        if (capture != null) capture.request().deny();
    }

    private void invalidateAudioDocument() {
        navigation.invalidateDocument();
        timer.removeCallbacksAndMessages(null);
        denyPendingCapture();
        if (audio != null) audio.close();
    }

    void onForeground() {
        if (audio != null) audio.onForeground();
    }

    void onBackground() {
        denyPendingCapture();
        if (audio != null) audio.onBackground();
    }

    private String previousAllowedUrl() {
        if (closing || web == null || !web.canGoBack()) return null;
        var history = web.copyBackForwardList();
        var previous = history.getItemAtIndex(history.getCurrentIndex() - 1);
        return previous != null && navigation.canLoad(previous.getUrl()) ? previous.getUrl() : null;
    }

    boolean canGoBack() {
        return previousAllowedUrl() != null;
    }

    boolean goBack() {
        String url = previousAllowedUrl();
        if (url == null) return false;
        if (!NavigationPolicy.isFragmentNavigation(web.getUrl(), url)) beginMainNavigation(url);
        web.goBack();
        return true;
    }

    void close() {
        closing = true;
        invalidateAudioDocument();
        if (web != null) {
            WebView old = web;
            web = null;
            if (old.getParent() instanceof ViewGroup parent) parent.removeView(old);
            old.destroy();
        }
    }

    private void beginMainNavigation(String url) {
        navigation.expectMainFrame(url);
        invalidateAudioDocument();
    }

    private void showErrorSoon(int message) {
        WebView current = web;
        if (closing || current == null) return;
        closing = true;
        invalidateAudioDocument();
        current.post(() -> activity.showError(this, message));
    }

    private final class ProductNavigation extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (closing || view != web || !request.isForMainFrame()) return true;
            String url = request.getUrl().toString();
            if (navigation.canLoad(url)) {
                if (!NavigationPolicy.isFragmentNavigation(view.getUrl(), url)) beginMainNavigation(url);
                return false;
            }
            if (request.hasGesture() && !request.isRedirect()
                && navigation.classify(url) == NavigationPolicy.Destination.EXTERNAL_HTTPS) {
                activity.openExternal(url);
            } else {
                showErrorSoon(R.string.untrusted_page);
            }
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            if (closing || view != web) return;
            navigation.observeMainFrameStart(url);
            invalidateAudioDocument();
            // The navigation override callback does not see all top-level POSTs.
            if (!navigation.canLoad(url)) {
                view.stopLoading();
                showErrorSoon(R.string.untrusted_page);
            }
        }

        @Override
        public void onPageCommitVisible(WebView view, String url) {
            if (closing || view != web) return;
            if (!navigation.canLoad(url)) {
                view.stopLoading();
                showErrorSoon(R.string.untrusted_page);
                return;
            }
            invalidateAudioDocument();
            navigation.commitMainFrame(url);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (!closing && view == web && navigation.finishMainFrame(url)) {
                showErrorSoon(R.string.secure_connection_failed);
            }
        }

        @Override
        public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
            activity.onHistoryChanged(ProductPage.this);
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (closing || view != web || !request.isForMainFrame()) return;
            String url = request.getUrl().toString();
            boolean tlsFailure = error.getErrorCode() == ERROR_FAILED_SSL_HANDSHAKE
                || navigation.hasPendingCertificateFailure(url);
            showErrorSoon(tlsFailure ? R.string.secure_connection_failed : R.string.load_failed);
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse error) {
            if (request.isForMainFrame() && navigation.classify(request.getUrl().toString())
                != NavigationPolicy.Destination.ACCESS) showErrorSoon(R.string.load_failed);
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();
            // This callback has no frame flag. If a previous document could request this URL,
            // wait for a main-frame failure or finish without a commit before replacing the UI.
            if (!closing && view == web && error != null && navigation.noteCertificateFailure(error.getUrl())) {
                showErrorSoon(R.string.secure_connection_failed);
            }
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            activity.showError(ProductPage.this, R.string.renderer_failed);
            return true;
        }
    }
}
