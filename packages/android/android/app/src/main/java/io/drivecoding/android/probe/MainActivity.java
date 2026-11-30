package io.drivecoding.android.probe;

import android.os.Bundle;
import android.view.ViewGroup;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public final class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MicrophonePlugin.class);
        super.onCreate(savedInstanceState);
        MicrophoneService.setProbeActivity(this);
    }

    @Override
    public void onDestroy() {
        MicrophoneService.onProbeDestroyed(this);
        super.onDestroy();
    }

    boolean requestMicrophoneStop(String session) {
        var handle = getBridge().getPlugin("ProbeMicrophone");
        return handle != null && handle.getInstance() instanceof MicrophonePlugin microphone
            && microphone.requestStop(session);
    }

    /** The notification can end the probe even when JavaScript is suspended. */
    void closeProbe() {
        WebView view = getBridge().getWebView();
        if (view.getParent() instanceof ViewGroup parent) {
            parent.removeView(view);
            view.destroy();
        }
        finishAndRemoveTask();
    }
}
