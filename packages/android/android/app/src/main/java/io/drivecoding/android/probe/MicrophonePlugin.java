package io.drivecoding.android.probe;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ResultReceiver;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(
    name = "ProbeMicrophone",
    permissions = @Permission(alias = "notifications", strings = Manifest.permission.POST_NOTIFICATIONS)
)
public final class MicrophonePlugin extends Plugin {
    @PluginMethod
    public void start(PluginCall call) {
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO)
            != PackageManager.PERMISSION_GRANTED) {
            call.reject("Grant microphone access before starting the service");
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "notificationsResult");
            return;
        }
        startService(call);
    }

    @PermissionCallback
    private void notificationsResult(PluginCall call) {
        if (getPermissionState("notifications") == PermissionState.GRANTED) {
            startService(call);
        } else {
            call.reject("The probe requires notifications so the microphone can be stopped");
        }
    }

    private void startService(PluginCall call) {
        String session = call.getString("session");
        if (session == null || session.isEmpty()) {
            call.reject("Missing probe session");
            return;
        }
        ResultReceiver result = new ResultReceiver(new Handler(Looper.getMainLooper())) {
            @Override
            protected void onReceiveResult(int code, Bundle data) {
                if (code == MicrophoneService.STARTED) call.resolve();
                else call.reject(data == null ? "Service failed to start" : data.getString("message"));
            }
        };
        Intent intent = new Intent(getContext(), MicrophoneService.class)
            .putExtra(MicrophoneService.EXTRA_SESSION, session)
            .putExtra(MicrophoneService.EXTRA_RESULT, result);
        try {
            ContextCompat.startForegroundService(getContext(), intent);
        } catch (RuntimeException error) {
            call.reject("Could not start microphone service", error);
        }
    }

    boolean requestStop(String session) {
        if (!hasListeners("stopRequested")) return false;
        notifyListeners("stopRequested", new JSObject().put("session", session));
        return true;
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            MicrophoneService.stopFromProbe(call.getString("session"));
            call.resolve();
        });
    }
}
