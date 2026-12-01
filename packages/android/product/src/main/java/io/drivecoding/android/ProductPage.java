package io.drivecoding.android;

import android.graphics.Bitmap;
import android.net.http.SslError;
import android.os.Build;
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

final class ProductPage {
    private static final String BRIDGE_NAME = "DriveCodingMicrophone";
    private final ProductActivity activity;
    private final NavigationPolicy navigation = new NavigationPolicy(BuildConfig.APP_ORIGIN, BuildConfig.ACCESS_ORIGIN);
    private WebView web;
    private AudioBridge audio;
    private boolean committedApp;
    private boolean closing;

    ProductPage(ProductActivity activity) {
        this.activity = activity;
    }

    boolean open() {
        try {
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return false;
            web = new WebView(activity);
            configure();
            audio = new AudioBridge(activity, () -> activity.showError(this, R.string.renderer_failed));
            WebViewCompat.addWebMessageListener(
                web, BRIDGE_NAME, Collections.singleton(BuildConfig.APP_ORIGIN),
                (view, message, source, mainFrame, reply) -> {
                    if (view == web && mainFrame && isAppDocument() && navigation.isAppOrigin(source.toString())) {
                        audio.onMessage(message, reply);
                    }
                }
            );
            activity.setContentView(web);
            web.loadUrl(BuildConfig.APP_ORIGIN + "/");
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
                String[] resources = request.getResources();
                if (isAppDocument() && navigation.isAppOrigin(request.getOrigin().toString())
                    && resources.length == 1 && PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0])
                    && audio.consumeCapturePermit()) {
                    request.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
                } else {
                    request.deny();
                }
            }
        });
    }

    private boolean isAppDocument() {
        return !closing && committedApp && web != null
            && navigation.classify(web.getUrl()) == NavigationPolicy.Destination.APP;
    }

    void onForeground() {
        if (audio != null) audio.onForeground();
    }

    void onBackground() {
        if (audio != null) audio.onBackground();
    }

    boolean canGoBack() {
        if (closing || web == null || !web.canGoBack()) return false;
        var history = web.copyBackForwardList();
        var previous = history.getItemAtIndex(history.getCurrentIndex() - 1);
        return previous != null && canLoad(previous.getUrl());
    }

    boolean goBack() {
        if (!canGoBack()) return false;
        web.goBack();
        return true;
    }

    void close() {
        closing = true;
        committedApp = false;
        if (audio != null) audio.close();
        if (web != null) {
            WebView old = web;
            web = null;
            if (old.getParent() instanceof ViewGroup parent) parent.removeView(old);
            old.destroy();
        }
    }

    private boolean canLoad(String url) {
        var target = navigation.classify(url);
        return target == NavigationPolicy.Destination.APP || target == NavigationPolicy.Destination.ACCESS;
    }

    private void showErrorSoon(int message) {
        WebView current = web;
        if (closing || current == null) return;
        closing = true;
        committedApp = false;
        audio.close();
        current.post(() -> activity.showError(this, message));
    }

    private final class ProductNavigation extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (closing) return true;
            String url = request.getUrl().toString();
            if (!request.isForMainFrame()) {
                // The page's policy keeps active subframes out of the media trust boundary.
                return navigation.classify(url) != NavigationPolicy.Destination.APP;
            }
            if (canLoad(url)) return false;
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
            if (closing) return;
            committedApp = false;
            audio.close();
            // The navigation override callback does not see all top-level POSTs.
            if (!canLoad(url)) {
                view.stopLoading();
                showErrorSoon(R.string.untrusted_page);
            }
        }

        @Override
        public void onPageCommitVisible(WebView view, String url) {
            if (closing) return;
            if (!canLoad(url)) {
                view.stopLoading();
                showErrorSoon(R.string.untrusted_page);
                return;
            }
            committedApp = navigation.classify(url) == NavigationPolicy.Destination.APP;
        }

        @Override
        public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
            activity.onHistoryChanged(ProductPage.this);
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) showErrorSoon(R.string.load_failed);
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse error) {
            if (request.isForMainFrame() && navigation.classify(request.getUrl().toString())
                != NavigationPolicy.Destination.ACCESS) showErrorSoon(R.string.load_failed);
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            activity.showError(ProductPage.this, R.string.renderer_failed);
            return true;
        }
    }
}
