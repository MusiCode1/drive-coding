package io.drivecoding.android;

import java.util.function.Consumer;

/** Correlates the platform callback even across the replacement of a WebView. */
final class PermissionPrompt {
    private int nextCode = 100;
    private int code;
    private Consumer<Boolean> result;

    int reserve(Consumer<Boolean> callback) {
        if (result != null || nextCode > 65535) return -1;
        code = nextCode++;
        result = callback;
        return code;
    }

    void deliver(int requestCode, boolean granted) {
        if (result == null || requestCode != code) return;
        var callback = result;
        clear();
        callback.accept(granted);
    }

    void clear() {
        result = null;
    }
}
