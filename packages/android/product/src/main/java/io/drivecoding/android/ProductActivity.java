package io.drivecoding.android;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;
import java.util.function.Consumer;

public final class ProductActivity extends ComponentActivity {
    private ProductPage page;
    private boolean resumed;
    private final PermissionPrompt permission = new PermissionPrompt();

    private final OnBackPressedCallback webBack = new OnBackPressedCallback(false) {
        @Override
        public void handleOnBackPressed() {
            if (page != null && page.goBack()) return;
            setEnabled(false);
            getOnBackPressedDispatcher().onBackPressed();
        }
    };

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        WebView.setWebContentsDebuggingEnabled(false);
        getOnBackPressedDispatcher().addCallback(this, webBack);
        openProduct();
    }

    private void openProduct() {
        closePage();
        ProductPage candidate = new ProductPage(this);
        page = candidate;
        if (!candidate.open()) showError(candidate, R.string.update_webview);
    }

    void showError(ProductPage owner, int message) {
        if (page != owner || isFinishing() || isDestroyed()) return;
        closePage();
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setGravity(Gravity.CENTER);
        int padding = Math.round(24 * getResources().getDisplayMetrics().density);
        content.setPadding(padding, padding, padding, padding);
        TextView text = new TextView(this);
        text.setText(message);
        content.addView(text);
        Button retry = new Button(this);
        retry.setText(R.string.retry);
        retry.setOnClickListener(view -> openProduct());
        content.addView(retry);
        Button browser = new Button(this);
        browser.setText(R.string.open_browser);
        browser.setOnClickListener(view -> openExternal(BuildConfig.APP_ORIGIN));
        content.addView(browser);
        setContentView(content);
    }

    void openExternal(String httpsUrl) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(httpsUrl))
                .addCategory(Intent.CATEGORY_BROWSABLE);
            startActivity(intent);
        } catch (ActivityNotFoundException ignored) {
            android.widget.Toast.makeText(this, R.string.load_failed, android.widget.Toast.LENGTH_SHORT).show();
        }
    }

    void onHistoryChanged(ProductPage owner) {
        if (page == owner) webBack.setEnabled(owner.canGoBack());
    }

    private void closePage() {
        webBack.setEnabled(false);
        ProductPage old = page;
        page = null;
        if (old != null) old.close();
    }

    boolean canStartAudio() {
        return resumed && hasWindowFocus() && !isFinishing() && !isDestroyed() && !isInPictureInPictureMode();
    }

    boolean requestAudioPermission(String name, Consumer<Boolean> result) {
        if (!canStartAudio()) return false;
        int code = permission.reserve(result);
        if (code < 0) return false;
        try {
            requestPermissions(new String[] { name }, code);
            return true;
        } catch (RuntimeException error) {
            permission.clear();
            return false;
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        permission.deliver(requestCode, results.length == 1 && results[0] == PackageManager.PERMISSION_GRANTED);
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        resumeAudio();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) resumeAudio();
    }

    private void resumeAudio() {
        if (page != null && canStartAudio()) page.onForeground();
    }

    @Override
    protected void onPause() {
        resumed = false;
        super.onPause();
    }

    @Override
    protected void onStop() {
        if (page != null) page.onBackground();
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        permission.clear();
        closePage();
        super.onDestroy();
    }

}
