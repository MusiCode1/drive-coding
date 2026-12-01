package io.drivecoding.android;

/** Owned by one WebView document on the UI thread, with caller-supplied monotonic time. */
final class CapturePermit {
    private static final long PREPARE_MS = 10_000;
    private static final long START_MS = 30_000;

    private String session;
    private long expires;
    private boolean grantAvailable;

    void prepare(String newSession, long now) {
        session = newSession;
        expires = now + PREPARE_MS;
        grantAvailable = true;
    }

    boolean consume(long now) {
        if (!grantAvailable || now >= expires) return false;
        grantAvailable = false;
        expires = now + START_MS;
        return true;
    }

    boolean canStart(String requestedSession, long now) {
        return requestedSession.equals(session) && now < expires;
    }

    boolean beginStart(String requestedSession, long now) {
        if (!canStart(requestedSession, now)) return false;
        // The FE sends start after getUserMedia succeeds, including when WebView skips its callback.
        grantAvailable = false;
        expires = now + START_MS;
        return true;
    }

    void cancel(String requestedSession) {
        if (requestedSession.equals(session)) clear();
    }

    void clear() {
        session = null;
        expires = 0;
        grantAvailable = false;
    }
}
