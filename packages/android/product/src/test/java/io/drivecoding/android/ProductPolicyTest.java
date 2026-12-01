package io.drivecoding.android;

final class ProductPolicyTest {
    private static int assertions;

    public static void main(String[] args) {
        exactOrigins();
        captureIsSingleUseAndScoped();
        cachedWebViewPermissionAllowsStart();
        permissionResultsStayWithTheOriginalRequest();
        System.out.println("Product Java policy: " + assertions + " assertions passed.");
    }

    private static void exactOrigins() {
        var policy = new NavigationPolicy("https://app.example.test", "https://access.example.test");
        check(policy.classify("https://app.example.test:443/chat") == NavigationPolicy.Destination.APP);
        check(policy.classify("https://app.example.test/cdn-cgi/access/logout") == NavigationPolicy.Destination.ACCESS);
        check(policy.classify("https://access.example.test/cdn-cgi/access/login/placeholder") == NavigationPolicy.Destination.ACCESS);
        check(policy.classify("https://access.example.test/cdn-cgi/access/verify") == NavigationPolicy.Destination.ACCESS);
        check(policy.classify("https://access.example.test/unrelated") == NavigationPolicy.Destination.BLOCKED);
        check(policy.classify("https://access.example.test/%2fcdn-cgi/access/verify") == NavigationPolicy.Destination.BLOCKED);
        check(policy.classify("https://127.0.0.1:444") == NavigationPolicy.Destination.BLOCKED);
        check(policy.classify("https://app.localhost") == NavigationPolicy.Destination.BLOCKED);
        check(policy.classify("https://links.example.test/posts") == NavigationPolicy.Destination.EXTERNAL_HTTPS);
        check(policy.isAppOrigin("https://app.example.test"));
        check(policy.isAppOrigin("https://app.example.test:443/"));

        for (String untrusted : new String[] {
            "http://app.example.test", "https://app.example.test:444",
            "https://app.example.test.evil.test", "https://x.app.example.test",
            "https://app.example.test.", "https://access.example.test",
            "https://ignored@app.example.test", "https://app.example.test@elsewhere.test",
            "https://app.example.test:0443", "https://app.example.test/path",
            "https://app.example.test/?flag", "https://app.example.test/#fragment",
            "file:///data/local/tmp/test", "intent://app.example.test", "about:blank"
        }) check(!policy.isAppOrigin(untrusted));
    }

    private static void captureIsSingleUseAndScoped() {
        var permit = new CapturePermit();
        check(!permit.consume(0));
        check(!permit.canStart("first", 0));
        permit.prepare("first", 5);
        check(permit.consume(10));
        check(!permit.consume(11));
        check(!permit.canStart("second", 11));
        check(permit.canStart("first", 11));
        permit.cancel("second");
        check(permit.canStart("first", 11));
        permit.cancel("first");
        check(!permit.canStart("first", 12));
        permit.prepare("next", 13);
        permit.clear(); // Main-document replacement or visibility change.
        check(!permit.consume(14));
        permit.prepare("stale", 0);
        check(!permit.consume(10_000));
        permit.prepare("new", 10_000);
        check(permit.consume(10_000));
        check(!permit.canStart("stale", 10_001));
        check(!permit.canStart("new", 40_000));
    }

    private static void cachedWebViewPermissionAllowsStart() {
        var permit = new CapturePermit();
        permit.prepare("push-to-talk", 0);
        check(permit.consume(1));
        permit.cancel("push-to-talk");
        permit.prepare("codex-live", 10_000);
        // This document already has WebView audio permission, so getUserMedia can skip the callback.
        check(!permit.beginStart("push-to-talk", 10_001));
        check(permit.beginStart("codex-live", 10_001));
        check(!permit.consume(10_002));
        check(permit.canStart("codex-live", 39_999));
        permit.cancel("codex-live");
        check(!permit.canStart("codex-live", 40_000));
        permit.prepare("expired-retry", 50_000);
        check(!permit.beginStart("expired-retry", 60_000));
    }

    private static void permissionResultsStayWithTheOriginalRequest() {
        var prompt = new PermissionPrompt();
        var replies = new java.util.ArrayList<String>();
        int old = prompt.reserve(granted -> replies.add("old:" + granted));
        check(prompt.reserve(granted -> replies.add("unexpected")) == -1);
        prompt.deliver(old + 1, true);
        check(replies.isEmpty());
        prompt.deliver(old, false);
        check(replies.equals(java.util.List.of("old:false")));
        int next = prompt.reserve(granted -> replies.add("new:" + granted));
        prompt.deliver(old, true);
        check(replies.size() == 1);
        prompt.deliver(next, true);
        check(replies.equals(java.util.List.of("old:false", "new:true")));
        int closed = prompt.reserve(granted -> replies.add("closed:" + granted));
        prompt.clear();
        prompt.deliver(closed, true);
        check(replies.size() == 2);
    }

    private static void check(boolean value) {
        if (!value) throw new AssertionError("Failed entry " + (assertions + 1));
        assertions++;
    }
}
