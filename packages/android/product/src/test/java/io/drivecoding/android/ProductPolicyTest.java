package io.drivecoding.android;

final class ProductPolicyTest {
    private static int assertions;

    public static void main(String[] args) {
        exactOrigins();
        certificateFailureTracksMainResource();
        audioProfileIsScopedToCurrentDocument();
        captureIsSingleUseAndScoped();
        staleCaptureCannotConsumeReplacementGrant();
        cachedWebViewPermissionAllowsStart();
        permissionResultsStayWithTheOriginalRequest();
        System.out.println("Product Java policy: " + assertions + " assertions passed.");
    }

    private static void certificateFailureTracksMainResource() {
        String origin = "https://app.example.test";
        String app = origin + "/chat?probe=1";
        String access = "https://access.example.test/cdn-cgi/access/login/fixture";
        var policy = new NavigationPolicy(origin, "https://access.example.test");
        policy.expectMainFrame(app + "#message");
        check(!policy.noteCertificateFailure(app.replace("probe=1", "probe=2")));
        check(!policy.noteCertificateFailure(origin + "/assets/app.js"));
        check(!policy.noteCertificateFailure("https://app.example.test:444/chat?probe=1"));
        check(policy.noteCertificateFailure(app));
        policy.expectMainFrame(access);
        check(!policy.hasPendingCertificateFailure(app));
        check(!policy.noteCertificateFailure(app));
        check(policy.noteCertificateFailure(access));

        policy.commitMainFrame(access);
        check(!policy.noteCertificateFailure(access));
        policy.expectMainFrame(app);
        check(!policy.noteCertificateFailure(app)); // Previous document may also request this URL.
        policy.observeMainFrameStart(app);
        check(policy.hasPendingCertificateFailure(app));
        check(!policy.finishMainFrame(access));
        policy.commitMainFrame(app);
        check(!policy.finishMainFrame(app));
        check(!policy.hasPendingCertificateFailure(app));

        policy.expectMainFrame(app);
        check(!policy.noteCertificateFailure(app));
        check(policy.finishMainFrame(app));
        check(!policy.finishMainFrame(app));

        String external = "https://unrelated.example.test/";
        policy.expectMainFrame(external);
        check(!policy.noteCertificateFailure(external));
        check(!policy.noteCertificateFailure(null));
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

    private static void audioProfileIsScopedToCurrentDocument() {
        String origin = "https://app.example.test";
        String app = origin + "/chat";
        String access = origin + "/cdn-cgi/access/login/fixture";
        var policy = new NavigationPolicy(origin, "https://access.example.test");
        check(!policy.acceptsAudioMessage(app, true, origin));
        policy.commitMainFrame(access);
        check(!policy.acceptsAudioMessage(access, true, origin));
        check(!policy.acceptsAudioMessage(app, true, origin));

        policy.commitMainFrame(app);
        var document = policy.audioDocument(app);
        check(policy.acceptsAudioMessage(app, true, origin));
        check(!policy.acceptsAudioMessage(app, false, origin));
        check(!policy.acceptsAudioMessage(app, true, "https://app.example.test:444"));
        check(!policy.acceptsAudioMessage(access, true, origin));
        check(policy.acceptsAudioProfile(document, app, "true"));
        check(!policy.acceptsAudioProfile(document, app, "false"));
        check(!policy.acceptsAudioProfile(document, app, "\"true\""));
        check(!policy.acceptsAudioProfile(document, app, null));
        check(!policy.acceptsAudioProfile(document, app + "#other", "true"));
        check(!policy.acceptsAudioProfile(document, access, "true"));

        policy.invalidateDocument();
        check(!policy.acceptsAudioProfile(document, app, "true"));
        policy.commitMainFrame(app); // Same URL, different document after reload.
        check(!policy.acceptsAudioProfile(document, app, "true"));
        check(policy.acceptsAudioProfile(policy.audioDocument(app), app, "true"));
        check(NavigationPolicy.isFragmentNavigation(app, app + "#message"));
        check(NavigationPolicy.isFragmentNavigation(app + "#message", app + "#other"));
        check(!NavigationPolicy.isFragmentNavigation(app, app));
        check(!NavigationPolicy.isFragmentNavigation(app, access + "#message"));
    }

    private static void captureIsSingleUseAndScoped() {
        var permit = new CapturePermit();
        check(!permit.consume(null, 0));
        check(!permit.canStart("first", 0));
        permit.prepare("first", 5);
        var first = permit.availableGrant(10);
        check(permit.consume(first, 10));
        check(!permit.consume(first, 11));
        check(!permit.canStart("second", 11));
        check(permit.canStart("first", 11));
        permit.cancel("second");
        check(permit.canStart("first", 11));
        permit.cancel("first");
        check(!permit.canStart("first", 12));
        permit.prepare("next", 13);
        var next = permit.availableGrant(13);
        permit.clear(); // Main-document replacement or visibility change.
        check(!permit.consume(next, 14));
        permit.prepare("stale", 0);
        var stale = permit.availableGrant(0);
        check(!permit.consume(stale, 10_000));
        permit.prepare("new", 10_000);
        check(permit.consume(permit.availableGrant(10_000), 10_000));
        check(!permit.canStart("stale", 10_001));
        check(!permit.canStart("new", 40_000));
    }

    private static void staleCaptureCannotConsumeReplacementGrant() {
        var permit = new CapturePermit();
        permit.prepare("first", 0);
        var first = permit.availableGrant(1);
        permit.cancel("first");
        permit.prepare("retry", 2);
        var retry = permit.availableGrant(3);
        check(!permit.consume(first, 3));
        check(permit.availableGrant(3) == retry);
        check(permit.consume(retry, 3));
    }

    private static void cachedWebViewPermissionAllowsStart() {
        var permit = new CapturePermit();
        permit.prepare("push-to-talk", 0);
        check(permit.consume(permit.availableGrant(1), 1));
        permit.cancel("push-to-talk");
        permit.prepare("codex-live", 10_000);
        var unused = permit.availableGrant(10_001);
        // This document already has WebView audio permission, so getUserMedia can skip the callback.
        check(!permit.beginStart("push-to-talk", 10_001));
        check(permit.beginStart("codex-live", 10_001));
        check(!permit.consume(unused, 10_002));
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
