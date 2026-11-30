package io.drivecoding.android.probe;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.ResultReceiver;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import java.lang.ref.WeakReference;

public final class MicrophoneService extends Service {
    static final String EXTRA_SESSION = "session";
    static final String EXTRA_RESULT = "result";
    static final int STARTED = 1;
    private static final String ACTION_STOP = "io.drivecoding.android.probe.STOP_MICROPHONE";
    private static final String CHANNEL = "microphone-probe";
    private static final int NOTIFICATION_ID = 1;
    private static final String LOG = "DriveCodingMicProbe";
    private static final long WEB_STOP_GRACE_MS = 1500;

    // All service transitions and calls into the Activity run on the main thread.
    private static WeakReference<MainActivity> probeActivity = new WeakReference<>(null);
    private static MicrophoneService active;
    private String session;

    static void setProbeActivity(MainActivity activity) {
        probeActivity = new WeakReference<>(activity);
    }

    static void onProbeDestroyed(MainActivity activity) {
        if (probeActivity.get() != activity) return;
        probeActivity.clear();
        if (active != null) active.finishProbe();
    }

    static void stopFromProbe(String session) {
        if (active != null && session != null && session.equals(active.session)) active.finishProbe();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            if (session == null) stopSelf();
            return START_NOT_STICKY;
        }
        String requestedSession = intent.getStringExtra(EXTRA_SESSION);
        if (ACTION_STOP.equals(intent.getAction())) {
            if (session != null && session.equals(requestedSession)) {
                Log.i(LOG, "notification-stop");
                MainActivity activity = probeActivity.get();
                if (activity != null && !activity.isDestroyed() && activity.requestMicrophoneStop(requestedSession)) {
                    new Handler(Looper.getMainLooper()).postDelayed(
                        () -> closeUnacknowledgedProbe(requestedSession), WEB_STOP_GRACE_MS
                    );
                } else {
                    closeUnacknowledgedProbe(requestedSession);
                }
            } else if (session == null) {
                stopSelf();
            }
            return START_NOT_STICKY;
        }

        @SuppressWarnings("deprecation") ResultReceiver result = intent.getParcelableExtra(EXTRA_RESULT);
        try {
            if (requestedSession == null || (session != null && !session.equals(requestedSession))) {
                throw new IllegalStateException("Another probe session is active");
            }
            startMicrophoneForegroundService(requestedSession);
            session = requestedSession;
            active = this;
            Log.i(LOG, "foreground-started");
            if (result != null) result.send(STARTED, Bundle.EMPTY);
        } catch (RuntimeException error) {
            Bundle explanation = new Bundle();
            explanation.putString("message", error.getMessage());
            if (result != null) result.send(0, explanation);
            if (session == null) stopSelf();
        }
        return START_NOT_STICKY;
    }

    private void startMicrophoneForegroundService(String requestedSession) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, "Microphone probe", NotificationManager.IMPORTANCE_LOW);
            getSystemService(NotificationManager.class).createNotificationChannel(channel);
        }
        Intent stopIntent = new Intent(this, MicrophoneService.class)
            .setAction(ACTION_STOP)
            .setData(Uri.fromParts("probe-microphone", requestedSession, null))
            .putExtra(EXTRA_SESSION, requestedSession);
        PendingIntent stop = PendingIntent.getService(this, 0, stopIntent, PendingIntent.FLAG_IMMUTABLE);
        var notification = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("drive-coding microphone probe")
            .setContentText("Microphone test is active")
            .setOngoing(true)
            .setSilent(true)
            .addAction(0, "Stop probe", stop)
            .build();
        int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE : 0;
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, type);
    }

    private void closeUnacknowledgedProbe(String requestedSession) {
        if (!requestedSession.equals(session)) return;
        MainActivity activity = probeActivity.get();
        if (activity != null && !activity.isDestroyed()) activity.closeProbe();
        finishProbe();
    }

    private void finishProbe() {
        session = null;
        if (active == this) active = null;
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        stopSelf();
        Log.i(LOG, "foreground-stopped");
    }

    @Override
    public void onDestroy() {
        if (active == this) active = null;
        super.onDestroy();
    }
}
