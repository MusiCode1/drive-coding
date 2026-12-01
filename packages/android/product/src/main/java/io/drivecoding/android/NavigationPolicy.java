package io.drivecoding.android;

import java.net.URI;
import java.util.Objects;
import java.util.regex.Pattern;

final class NavigationPolicy {
    private static final Pattern HOST = Pattern.compile(
        "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+"
    );

    enum Destination { APP, ACCESS, EXTERNAL_HTTPS, BLOCKED }

    private record Origin(String host, int port) {}

    private final Origin app;
    private final Origin access;

    NavigationPolicy(String appUrl, String accessUrl) {
        app = origin(URI.create(appUrl));
        access = origin(URI.create(accessUrl));
        if (app == null || access == null || app.equals(access)) {
            throw new IllegalArgumentException("Invalid product origins");
        }
    }

    private static Origin origin(URI uri) {
        if (uri == null || !"https".equals(uri.getScheme()) || uri.getRawUserInfo() != null) return null;
        String host = uri.getHost();
        if (host == null || !HOST.matcher(host).matches() || host.endsWith(".localhost")
            || Character.isDigit(host.charAt(host.lastIndexOf('.') + 1))) return null;
        int port = uri.getPort();
        if (port == 0 || port > 65535) return null;
        // Reject alternate authority spellings instead of depending on Android URI recovery.
        if (!Objects.equals(uri.getRawAuthority(), port == -1 ? host : host + ":" + port)) return null;
        return new Origin(host, port == -1 ? 443 : port);
    }

    Destination classify(String url) {
        try {
            URI uri = URI.create(url);
            Origin candidate = origin(uri);
            if (candidate == null) return Destination.BLOCKED;
            String path = uri.getRawPath();
            if (app.equals(candidate)) {
                if (isAccessPath(path)) return Destination.ACCESS;
                return Destination.APP;
            }
            if (access.equals(candidate)) {
                return isAccessPath(path) ? Destination.ACCESS : Destination.BLOCKED;
            }
            return Destination.EXTERNAL_HTTPS;
        } catch (IllegalArgumentException | NullPointerException error) {
            return Destination.BLOCKED;
        }
    }

    private static boolean isAccessPath(String path) {
        return path != null && (path.equals("/cdn-cgi/access") || path.startsWith("/cdn-cgi/access/"));
    }

    boolean isAppOrigin(String source) {
        try {
            URI uri = URI.create(source);
            String path = uri.getRawPath();
            return app.equals(origin(uri))
                && (path.isEmpty() || "/".equals(path))
                && uri.getRawQuery() == null && uri.getRawFragment() == null;
        } catch (IllegalArgumentException | NullPointerException error) {
            return false;
        }
    }
}
