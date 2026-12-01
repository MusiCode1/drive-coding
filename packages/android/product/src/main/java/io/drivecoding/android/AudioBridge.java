package io.drivecoding.android;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewFeature;
import java.util.function.Consumer;
import org.json.JSONException;
import org.json.JSONObject;

final class AudioBridge {
    static final String NOTIFICATIONS_REQUIRED = "Enable voice call notifications so you can stop the microphone.";
    private static final String MICROPHONE_CONTRACT = "drive-coding.android.microphone/1";
    private static final long REQUEST_TIMEOUT_MS = 30_000;
    private static final long STOP_GRACE_MS = 1_500;
    private static final int MAX_MESSAGE_SIZE = 2_048;
    private static final int MAX_FIELD_SIZE = 128;

    private record Request(String id, String action, String session, JavaScriptReplyProxy reply) {
        void finish(String error) {
            send(reply, error == null
                ? json("id", id, "ok", true)
                : json("id", id, "ok", false, "error", error));
        }
    }

    private final ProductActivity activity;
    private final Consumer<Consumer<Boolean>> verifyDocument;
    private final Runnable closeUnresponsivePage;
    private final Handler timer = new Handler(Looper.getMainLooper());
    private final CapturePermit permit = new CapturePermit();
    private Request pending;
    private Runnable pendingTimeout;
    private Request returnedPermission;
    private Request call;
    private CallService.Lease lease;

    AudioBridge(ProductActivity activity, Consumer<Consumer<Boolean>> verifyDocument, Runnable closeUnresponsivePage) {
        this.activity = activity;
        this.verifyDocument = verifyDocument;
        this.closeUnresponsivePage = closeUnresponsivePage;
    }

    void onMessage(WebMessageCompat message, JavaScriptReplyProxy reply) {
        if (message.getType() != WebMessageCompat.TYPE_STRING) return;
        String raw = message.getData();
        if (raw == null || raw.length() > MAX_MESSAGE_SIZE) return;
        Request request;
        try {
            var object = new JSONObject(raw);
            String id = checkedString(object, "id");
            if (id == null) return;
            String action = checkedString(object, "action");
            String session = checkedString(object, "session");
            if (!MICROPHONE_CONTRACT.equals(object.opt("contract"))) {
                send(reply, json("id", id, "ok", false, "error", "This page has an incompatible microphone bridge."));
                return;
            }
            if (session == null || action == null || object.length() != 4) {
                send(reply, json("id", id, "ok", false, "error", "Invalid microphone request."));
                return;
            }
            request = new Request(id, action, session, reply);
        } catch (JSONException invalidJson) {
            return;
        }

        switch (request.action) {
            case "prepare" -> prepare(request);
            case "start" -> start(request);
            case "stop" -> stop(request);
            default -> request.finish("Unknown microphone action.");
        }
    }

    private void prepare(Request request) {
        if (!begin(request)) return;
        permit.clear();
        withVerifiedDocument(request, () ->
            withPermission(request, Manifest.permission.RECORD_AUDIO, "Microphone permission was denied."));
    }

    private void start(Request request) {
        if (!begin(request)) return;
        withVerifiedDocument(request, () -> startVerified(request));
    }

    private void startVerified(Request request) {
        if (!permit.beginStart(request.session, SystemClock.elapsedRealtime())) {
            cancelPending("Prepare microphone access for this attempt before starting a voice call.");
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            withPermission(request, Manifest.permission.POST_NOTIFICATIONS, NOTIFICATIONS_REQUIRED);
        } else {
            launchService(request);
        }
    }

    private void withVerifiedDocument(Request request, Runnable continuation) {
        verifyDocument.accept(verified -> {
            if (pending != request) return;
            if (!verified) {
                cancelPending("Reload the drive-coding Android page before using the microphone.");
            } else if (!activity.canStartAudio()) {
                cancelPending("Return to drive-coding before using the microphone.");
            } else {
                continuation.run();
            }
        });
    }

    private boolean begin(Request request) {
        if (pending != null || lease != null) {
            request.finish("A microphone request or call is already active.");
            return false;
        }
        if (!activity.canStartAudio()) {
            request.finish("Return to drive-coding before using the microphone.");
            return false;
        }
        pending = request;
        pendingTimeout = () -> {
            if (pending == request) cancelPending("The microphone request expired.");
        };
        timer.postDelayed(pendingTimeout, REQUEST_TIMEOUT_MS);
        return true;
    }

    private void withPermission(Request request, String permission, String deniedMessage) {
        if (hasPermission(permission)) {
            continueAfterPermission(request);
            return;
        }
        if (!activity.requestAudioPermission(permission, granted -> {
            if (pending != request) return;
            if (!granted) {
                cancelPending(deniedMessage);
            } else if (activity.canStartAudio()) {
                withVerifiedDocument(request, () -> continueAfterPermission(request));
            } else {
                // Android can report the result before the system permission window returns focus.
                returnedPermission = request;
            }
        })) {
            cancelPending(deniedMessage);
        }
    }

    void onForeground() {
        Request request = returnedPermission;
        returnedPermission = null;
        if (request != null && pending == request) {
            withVerifiedDocument(request, () -> continueAfterPermission(request));
        }
    }

    void onBackground() {
        if (pending != null) cancelPending("drive-coding left the foreground.");
        permit.clear();
    }

    private void continueAfterPermission(Request request) {
        if (!activity.canStartAudio() || !hasPermission(Manifest.permission.RECORD_AUDIO)) {
            cancelPending("Return to drive-coding and allow microphone access.");
            return;
        }
        if ("prepare".equals(request.action)) {
            permit.prepare(request.session, SystemClock.elapsedRealtime());
            finishPending(null);
        } else {
            launchService(request);
        }
    }

    CapturePermit.Grant captureGrant() {
        if (!canGrantCapture()) return null;
        return permit.availableGrant(SystemClock.elapsedRealtime());
    }

    boolean consumeCaptureGrant(CapturePermit.Grant expected) {
        return canGrantCapture() && permit.consume(expected, SystemClock.elapsedRealtime());
    }

    private boolean canGrantCapture() {
        return activity.canStartAudio() && hasPermission(Manifest.permission.RECORD_AUDIO);
    }

    private void launchService(Request request) {
        if (!permit.canStart(request.session, SystemClock.elapsedRealtime())) {
            cancelPending("Microphone preparation expired before the voice call could start.");
            return;
        }
        if (!CallService.notificationsAvailable(activity)) {
            cancelPending(NOTIFICATIONS_REQUIRED);
            return;
        }
        lease = new CallService.Lease(this);
        if (!CallService.requestStart(activity, lease)) cancelPending("Android could not start the microphone service.");
    }

    boolean canPromote(CallService.Lease candidate) {
        return lease == candidate && pending != null && "start".equals(pending.action)
            && permit.canStart(pending.session, SystemClock.elapsedRealtime())
            && activity.canStartAudio() && hasPermission(Manifest.permission.RECORD_AUDIO);
    }

    void onServiceResult(CallService.Lease candidate, String error) {
        if (candidate != lease || pending == null) {
            CallService.stop(candidate);
            return;
        }
        if (error != null) {
            cancelPending(error);
            return;
        }
        call = pending;
        permit.clear();
        finishPending(null);
    }

    private void stop(Request request) {
        permit.cancel(request.session);
        if (pending != null && request.session.equals(pending.session)) {
            cancelPending("The microphone request was stopped.");
        }
        if (call != null && request.session.equals(call.session)) stopLease();
        request.finish(null);
    }

    void onNotificationStop(CallService.Lease candidate) {
        if (candidate != lease || call == null) return;
        send(call.reply, json("event", "stopRequested", "session", call.session));
        timer.postDelayed(() -> onServiceLost(candidate), STOP_GRACE_MS);
    }

    void onServiceLost(CallService.Lease candidate) {
        if (lease != candidate) return;
        stopLease();
        // Destroy the WebView if JS could not acknowledge Stop. The Activity remains available.
        closeUnresponsivePage.run();
    }

    void close() {
        if (pending != null) cancelPending("The page closed or reloaded.");
        stopLease();
        permit.clear();
        timer.removeCallbacksAndMessages(null);
    }

    private void cancelPending(String error) {
        permit.cancel(pending.session);
        stopLease();
        finishPending(error);
    }

    private void stopLease() {
        CallService.Lease previous = lease;
        lease = null;
        call = null;
        CallService.stop(previous);
    }

    private void finishPending(String error) {
        Request request = pending;
        timer.removeCallbacks(pendingTimeout);
        pendingTimeout = null;
        pending = null;
        returnedPermission = null;
        request.finish(error);
    }

    private boolean hasPermission(String permission) {
        return activity.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    private static String checkedString(JSONObject object, String key) {
        var value = object.opt(key);
        if (value instanceof String text && !text.trim().isEmpty() && text.length() <= MAX_FIELD_SIZE) return text;
        return null;
    }

    private static JSONObject json(Object... fields) {
        var object = new JSONObject();
        try {
            object.put("contract", MICROPHONE_CONTRACT);
            for (int i = 0; i < fields.length; i += 2) object.put((String) fields[i], fields[i + 1]);
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
        return object;
    }

    private static void send(JavaScriptReplyProxy proxy, JSONObject message) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        try {
            proxy.postMessage(message.toString());
        } catch (RuntimeException unavailableDocument) {
            // The renderer or document has gone away. Lifecycle cleanup still owns the lease.
        }
    }
}
