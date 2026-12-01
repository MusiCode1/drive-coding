package io.drivecoding.android;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import java.util.UUID;

/** The Activity, pending intent delivery, and the foreground lease are all main-thread owned. */
public final class CallService extends Service {
    private static final String CHANNEL = "voice-calls";
    private static final int NOTIFICATION_ID = 1;
    private static final String TOKEN = "token";
    private static final String STOP = "io.drivecoding.android.STOP_CALL";
    private static final long CHECK_NOTIFICATION_MS = 2_000;

    static final class Lease {
        final String token = UUID.randomUUID().toString();
        final AudioBridge owner;

        Lease(AudioBridge owner) {
            this.owner = owner;
        }
    }

    private static Lease queued;
    private static CallService active;
    private Lease lease;
    private boolean notifiedStop;
    private final Handler timer = new Handler(Looper.getMainLooper());
    private final Runnable checkNotification = this::checkNotification;

    static boolean notificationsAvailable(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled()) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true;
        manager.createNotificationChannel(new NotificationChannel(
            CHANNEL, context.getString(R.string.call_channel), NotificationManager.IMPORTANCE_LOW
        ));
        NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
        return channel != null && channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    static boolean requestStart(ProductActivity activity, Lease candidate) {
        if (queued != null || active != null || !candidate.owner.canPromote(candidate)) return false;
        queued = candidate;
        Intent intent = new Intent(activity, CallService.class).putExtra(TOKEN, candidate.token);
        try {
            // Start from the visible Activity. Delivery can be canceled without an Android
            // promotion deadline. Only a still-valid lease is promoted from onStartCommand.
            if (activity.startService(intent) != null) return true;
        } catch (RuntimeException error) {
            // Android can reject the start if visibility changes across the system call.
        }
        queued = null;
        return false;
    }

    static void stop(Lease candidate) {
        if (candidate == null) return;
        if (queued == candidate) queued = null;
        if (active != null && active.lease == candidate) active.finishCall();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String token = intent == null ? null : intent.getStringExtra(TOKEN);
        if (intent != null && STOP.equals(intent.getAction())) {
            if (lease != null && lease.token.equals(token)) requestUserStop();
        } else if (queued != null && queued.token.equals(token)) {
            startQueuedCall();
        }
        // A canceled start can still deliver its intent. A newer queued lease owns its own token.
        if (lease == null && queued == null) stopSelfResult(startId);
        return START_NOT_STICKY;
    }

    private void startQueuedCall() {
        Lease candidate = queued;
        queued = null;
        String error = null;
        try {
            if (!candidate.owner.canPromote(candidate)) {
                error = "Keep drive-coding in the foreground to start a voice call.";
            } else if (!notificationsAvailable(this)) {
                error = AudioBridge.NOTIFICATIONS_REQUIRED;
            } else {
                promote(candidate);
                lease = candidate;
                notifiedStop = false;
                active = this;
                timer.postDelayed(checkNotification, CHECK_NOTIFICATION_MS);
            }
        } catch (RuntimeException failure) {
            error = "Android could not start the microphone service.";
        }
        candidate.owner.onServiceResult(candidate, error);
    }

    private void promote(Lease candidate) {
        Intent stopIntent = new Intent(this, CallService.class)
            .setAction(STOP)
            .setData(Uri.fromParts("drive-coding-call", candidate.token, null))
            .putExtra(TOKEN, candidate.token);
        PendingIntent stop = PendingIntent.getService(this, 0, stopIntent, PendingIntent.FLAG_IMMUTABLE);
        Intent openIntent = new Intent(this, ProductActivity.class);
        PendingIntent open = PendingIntent.getActivity(this, 0, openIntent, PendingIntent.FLAG_IMMUTABLE);
        var notification = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle(getString(R.string.app_name))
            .setContentText(getString(R.string.call_active))
            .setContentIntent(open)
            .setDeleteIntent(stop)
            .setOngoing(true)
            .setSilent(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .addAction(0, getString(R.string.call_stop), stop)
            .build();
        int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
            ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE : 0;
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, type);
    }

    private void checkNotification() {
        if (lease == null || notifiedStop) return;
        var manager = getSystemService(NotificationManager.class);
        boolean posted = false;
        for (var item : manager.getActiveNotifications()) {
            if (item.getId() == NOTIFICATION_ID) posted = true;
        }
        if (!posted || !notificationsAvailable(this) ||
            checkSelfPermission(Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestUserStop();
        } else {
            timer.postDelayed(checkNotification, CHECK_NOTIFICATION_MS);
        }
    }

    private void requestUserStop() {
        if (notifiedStop || lease == null) return;
        notifiedStop = true;
        lease.owner.onNotificationStop(lease);
    }

    private void detachCall() {
        lease = null;
        if (active == this) active = null;
        timer.removeCallbacks(checkNotification);
    }

    private void finishCall() {
        detachCall();
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        Lease previous = lease;
        if (previous != null) {
            finishCall();
            previous.owner.onServiceLost(previous);
        }
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        Lease previous = lease;
        detachCall();
        if (previous != null) previous.owner.onServiceLost(previous);
        super.onDestroy();
    }
}
