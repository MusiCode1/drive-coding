package io.drivecoding.android;

/** Owned by one WebView document on the UI thread, with caller-supplied monotonic time. */
final class CapturePermit {
    private static final long PREPARE_MS = 10_000;
    private static final long START_MS = 30_000;

    private String session;
    private long expires;
    static final class Grant {
        private Grant() {}
    }

    private Grant grant;

    void prepare(String newSession, long now) {
        session = newSession;
        expires = now + PREPARE_MS;
        grant = new Grant();
    }

    Grant availableGrant(long now) {
        return now < expires ? grant : null;
    }

    boolean consume(Grant expected, long now) {
        if (expected == null || expected != availableGrant(now)) return false;
        grant = null;
        expires = now + START_MS;
        return true;
    }

    boolean canStart(String requestedSession, long now) {
        return requestedSession.equals(session) && now < expires;
    }

    boolean beginStart(String requestedSession, long now) {
        if (!canStart(requestedSession, now)) return false;
        // The FE sends start after getUserMedia succeeds, including when WebView skips its callback.
        grant = null;
        expires = now + START_MS;
        return true;
    }

    void cancel(String requestedSession) {
        if (requestedSession.equals(session)) clear();
    }

    void clear() {
        session = null;
        expires = 0;
        grant = null;
    }
}
